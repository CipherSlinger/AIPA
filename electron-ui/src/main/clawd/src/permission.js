// src/permission.js — Permission bubble management (stacking, show/hide, responses)
// Extracted from main.js L349-357, L1594-1746

const { BrowserWindow, globalShortcut, ipcMain } = require("electron");
const path = require("path");
const http = require("http");
const {
  CLAWD_SERVER_HEADER,
  CLAWD_SERVER_ID,
} = require("../hooks/server-config");
const { getBubbleTheme } = require("./bubble-theme");
const { validateQuestionAnswers } = require("./agent-question-wire");

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";
const isWin = process.platform === "win32";
const { execFile } = require("child_process");

// Bubble geometry, in CSS pixels (DIP when textScale is 1).
//   - Compact cards stay at the ring's lane width.
//   - The expanded card gets enough width for a real command/path and for the
//     elicitation form; it is still capped by the work area in repositionBubbles.
const BUBBLE_BASE_WIDTH = 340;
const BUBBLE_EXPANDED_WIDTH = 500;
const BUBBLE_STACK_GAP = 6;
const BUBBLE_STACK_MARGIN = 8;
// Keep a single card clear of both work-area edges. The card itself is capped
// here; the renderer scrolls its detail area inside the resulting window.
const BUBBLE_HEIGHT_RESERVE = 24;
// Before the expanded card reports its natural height, open at a readable
// height instead of the compact estimate so the first expanded paint is usable.
const BUBBLE_EXPANDED_FALLBACK_HEIGHT = 620;
const BUBBLE_EXPANDED_CHROME_FALLBACK = 190;
const BUBBLE_EXPANDED_DETAIL_LINE_FALLBACK = 18;
const BUBBLE_EXPANDED_MIN_DETAIL_LINES = 5;

let permissionExpansionIpcRegistered = false;

// Fallback height before the renderer reports its first measurement.
function estimateBubbleHeight(sugCount) {
  return 200 + (sugCount || 0) * 37;
}

// The renderer reports {height,state,measurementEpoch,chromeHeight,
// detailLineHeight} on every paint. The presentation fence drops a report for
// a state that has since been superseded (expand/collapse races), so a stale
// compact measurement can never shrink a card the user just expanded.
function ensureBubblePresentationState(perm) {
  if (!perm || typeof perm !== "object") return;
  if (!Number.isInteger(perm.measurementEpoch) || perm.measurementEpoch < 0) {
    perm.measurementEpoch = 0;
  }
  if (perm.expanded !== true) perm.expanded = false;
}

function currentBubbleState(perm) {
  return perm && perm.expanded === true ? "expanded" : "compact";
}

// Whether a permission bubble renders a text field the user must be able to
// type into: the injected "Other" textarea in an elicitation form, or the
// ExitPlanMode "Tell Claude what to change" feedback textarea. Mirrors the
// renderer's own gating (elicitationMode / canPlanFeedback) so the window only
// becomes keyboard-focusable when a text field is actually on screen.
function bubbleNeedsTextInput(permEntry) {
  const interaction = permEntry && permEntry.interaction;
  if (!interaction || typeof interaction !== "object") return false;
  const capabilities = interaction.capabilities;
  if (!capabilities || typeof capabilities !== "object") return false;
  return capabilities.answerQuestions === true || capabilities.planFeedback === true;
}

// Focusability / panel options for a permission bubble window. Extracted as a
// pure helper so the non-focusable-by-default policy can be unit-tested
// without Electron:
//   - macOS: every bubble is focusable (panels need activation to receive
//     clicks); acceptFirstMouse lets the first click hit an inactive panel.
//   - Windows/Linux: ordinary Allow/Deny bubbles stay focusable:false so they
//     never steal focus from the terminal. Only text-input forms (elicitation
//     "Other", plan feedback) opt into keyboard focus.
function bubbleFocusOptions(permEntry, platform = process.platform) {
  const mac = platform === "darwin";
  return {
    focusable: mac ? true : bubbleNeedsTextInput(permEntry),
    ...(mac ? { type: "panel", acceptFirstMouse: true } : {}),
  };
}

// The largest window a card may occupy in the current work area. Exported via
// the presentation event so the renderer reports the same cap it paints under.
function bubbleHeightCapFor(workArea) {
  const area = Math.floor(Number(workArea && workArea.height) || 0);
  return area > 0 ? Math.max(1, area - BUBBLE_HEIGHT_RESERVE) : 0;
}

function naturalBubbleHeight(perm) {
  if (perm && perm.expanded === true) {
    if (Number.isFinite(perm.expandedMeasuredHeight) && perm.expandedMeasuredHeight > 0) {
      return perm.expandedMeasuredHeight;
    }
    // Before the first expanded report, open at a readable height. The floor
    // keeps at least BUBBLE_EXPANDED_MIN_DETAIL_LINES of detail visible even
    // if a skin's chrome is taller than the default.
    const readableFloor = (perm.expandedChromeHeight || BUBBLE_EXPANDED_CHROME_FALLBACK)
      + (perm.expandedDetailLineHeight || BUBBLE_EXPANDED_DETAIL_LINE_FALLBACK)
        * BUBBLE_EXPANDED_MIN_DETAIL_LINES;
    return Math.max(readableFloor, BUBBLE_EXPANDED_FALLBACK_HEIGHT);
  }
  const compact = Number(perm && (perm.compactMeasuredHeight || perm.measuredHeight));
  if (Number.isFinite(compact) && compact > 0) return compact;
  return estimateBubbleHeight(((perm && perm.suggestions) || []).length);
}

function capBubbleHeight(naturalHeight, workAreaHeight) {
  const natural = Math.ceil(Number(naturalHeight) || 0);
  if (natural <= 0) return 1;
  const area = Math.floor(Number(workAreaHeight) || 0);
  if (area <= 0) return natural;
  return Math.max(1, Math.min(natural, area - BUBBLE_HEIGHT_RESERVE));
}

// The renderer only measures; main decides the on-screen bounds. Sending the
// same {expanded, measurementEpoch} pair back after every transition is what
// lets the renderer fence its own stale rAF reports. `maxHeight` is the
// work-area cap (DIP) so the renderer can report the height it will actually
// paint: min(content, cap). Without it the renderer would report a 3000px
// document for a 1016px window and the report would stop describing the card.
function sendPermissionPresentation(perm, maxHeight) {
  if (!perm || !perm.bubble || perm.bubble.isDestroyed()) return;
  try {
    perm.bubble.webContents.send("permission-presentation", {
      expanded: perm.expanded === true,
      measurementEpoch: perm.measurementEpoch || 0,
      maxHeight: maxHeight > 0 ? maxHeight : undefined,
    });
  } catch { /* window went away mid-send */ }
}

function captureFrontApp(cb) {
  if (!isMac) { cb(null); return; }
  execFile("osascript", ["-e",
    'tell application "System Events" to get name of first application process whose frontmost is true'
  ], { timeout: 500 }, (err, stdout) => {
    cb(err ? null : stdout.trim());
  });
}

function restoreFrontApp(appName) {
  if (!isMac || !appName) return;
  execFile("osascript", ["-e",
    `tell application "${appName.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" to activate`
  ], { timeout: 1000 }, () => {});
}

const RESTORE_FOCUS_DELAY_MS = 300;
const CODEX_NOTIFY_EXPIRE_MS = 30000;
const MAC_FLOATING_TOPMOST_DELAY_MS = 120;
const WIN_TOPMOST_LEVEL = "pop-up-menu";
const LINUX_WINDOW_TYPE = "toolbar";

function deferMacFloatingVisibility(ctx, win) {
  if (!isMac || !win || win.isDestroyed()) return;
  const deferUntil = Date.now() + MAC_FLOATING_TOPMOST_DELAY_MS;
  win.__clawdMacDeferredVisibilityUntil = deferUntil;
  setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    if (win.__clawdMacDeferredVisibilityUntil === deferUntil) {
      delete win.__clawdMacDeferredVisibilityUntil;
    }
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }, MAC_FLOATING_TOPMOST_DELAY_MS);
}

// Codex doesn't come through /permission, so its sub-gate is checked at
// the bubble-creation callsite instead of at the route entrance.
function shouldSuppressCodexNotifyBubble(ctx) {
  const codexBubblesEnabled =
    typeof ctx.isAgentPermissionsEnabled !== "function" ||
    ctx.isAgentPermissionsEnabled("codex");
  let notificationAllowed = !ctx.hideBubbles;
  if (typeof ctx.getBubblePolicy === "function") {
    try {
      const policy = ctx.getBubblePolicy("notification");
      if (policy && typeof policy.enabled === "boolean") notificationAllowed = policy.enabled;
    } catch {}
  }
  return !!(ctx.doNotDisturb || !notificationAllowed || !codexBubblesEnabled);
}

// The Settings → Notifications bubble policy for one category. Falls back to
// "hidden follows ctx.hideBubbles, no auto-close" when no policy is injected.
function getPermissionPolicy(ctx) {
  if (typeof ctx.getBubblePolicy === "function") {
    try {
      const policy = ctx.getBubblePolicy("permission");
      if (policy && typeof policy.enabled === "boolean" && typeof policy.autoCloseMs === "number") {
        return policy;
      }
    } catch {}
  }
  return { enabled: !ctx.hideBubbles, autoCloseMs: 0 };
}

function getNotificationPolicy(ctx) {
  if (typeof ctx.getBubblePolicy === "function") {
    try {
      const policy = ctx.getBubblePolicy("notification");
      if (policy && typeof policy.enabled === "boolean" && typeof policy.autoCloseMs === "number") {
        return policy;
      }
    } catch {}
  }
  return { enabled: !ctx.hideBubbles, autoCloseMs: CODEX_NOTIFY_EXPIRE_MS };
}

// Pure layout calculator for the permission bubble stack. Extracted out of
// repositionBubbles() so the geometry can be unit-tested without spinning up
// real Electron BrowserWindows. Returns one bounds object per height in the
// input array, in the same (oldest→newest) order.
//
// Layout priority when followPet=true:
//   1. below pet     — stack hangs from hitRect.bottom (oldest closest to
//                       the pet body, newest at the bottom of the stack)
//   2. side of pet   — pick the side with more horizontal room (right wins
//                       on ties), vertically anchored on the pet center and
//                       clamped to the work area
//   3. corner fallback — only when neither side has bw of clearance, fall
//                         back to the work area's bottom-right corner
//
// followPet=false → bottom-right of the work area (default Clawd behavior).
//
// Visual invariant across ALL branches: bubbles[0] (oldest) ends up at the
// highest y, bubbles[N-1] (newest) at the lowest y. Crossing a layout
// threshold only translates the anchor — it does NOT reverse the visual
// order. PR #89 fixed the original below↔degraded order-flip; this guards
// the same bug from regressing.
//
// Degenerate case (totalH > usable work area height): the second clamp on
// yBottom intentionally wins, anchoring the stack to the TOP of the work
// area. The OLDEST bubble stays visible while newer ones overflow off the
// bottom. Rationale: oldest is the request that has been waiting longest,
// and Claude Code re-sends on timeout if newest gets dropped — losing
// oldest is harder to recover. See test
// "anchors stack top when totalH overflows the work area".
function computeBubbleStackLayout({
  followPet,
  followPreference = "auto",
  fixedCorner = "bottom-right",
  bubbleHeights,
  bubbleWidth: bw,
  bubbleWidths,
  margin,
  gap,
  workArea: wa,
  hitRect,
}) {
  const N = bubbleHeights.length;
  const bounds = new Array(N);
  if (N === 0) return bounds;

  // Lanes are laid out at the widest card's width (an expanded card is wider
  // than its compact siblings); every narrower card is aligned inside that
  // lane so the stack keeps one edge instead of ragged gaps.
  const hasWidths = Array.isArray(bubbleWidths) && bubbleWidths.length === N;
  const widthAt = (i) => {
    if (!hasWidths) return bw;
    return Math.max(1, Math.round(Number(bubbleWidths[i]) || bw));
  };
  const laneWidth = hasWidths
    ? Math.max(bw, ...bubbleWidths.map((w) => Math.max(1, Math.round(Number(w) || bw))))
    : bw;

  // totalH = sum of heights + (N-1) gaps. The previous in-place loop in
  // repositionBubbles added a gap after every bubble (N gaps total), which
  // over-counted by one gap and slightly skewed both the below/side cutoff
  // and the side vertical centering. Fixed here.
  let totalH = 0;
  for (let i = 0; i < N; i++) {
    totalH += bubbleHeights[i];
    if (i < N - 1) totalH += gap;
  }

  const preferredSide = followPreference === "left" || followPreference === "right"
    ? followPreference : null;
  const corner = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(fixedCorner)
    ? fixedCorner : "bottom-right";

  let xFor = null;
  let yBottom;
  if (followPet && hitRect) {
    const hitBottom = Math.round(hitRect.bottom);
    const hitLeft = Math.round(hitRect.left);
    const hitRight = Math.round(hitRect.right);
    const hitCx = Math.round((hitRect.left + hitRect.right) / 2);
    const hitCy = Math.round((hitRect.top + hitRect.bottom) / 2);
    const spaceRight = wa.x + wa.width - hitRight;
    const spaceLeft = hitLeft - wa.x;
    const sideFor = (side, allowAuto) => {
      if (side === "right" && spaceRight >= laneWidth) {
        const laneRight = Math.min(hitRight, wa.x + wa.width - laneWidth) + laneWidth;
        return (i) => Math.max(wa.x, laneRight - widthAt(i));
      }
      if (side === "left" && spaceLeft >= laneWidth) {
        const laneLeft = Math.max(wa.x, hitLeft - laneWidth);
        return (i) => Math.max(
          wa.x,
          Math.min(laneLeft + (laneWidth - widthAt(i)), wa.x + wa.width - widthAt(i))
        );
      }
      if (!allowAuto) return null;
      // Auto: pick the side with more room (right wins on ties).
      if (spaceRight >= laneWidth && spaceRight >= spaceLeft) {
        const laneRight = Math.min(hitRight, wa.x + wa.width - laneWidth) + laneWidth;
        return (i) => Math.max(wa.x, laneRight - widthAt(i));
      }
      if (spaceLeft >= laneWidth) {
        const laneLeft = Math.max(wa.x, hitLeft - laneWidth);
        return (i) => Math.max(
          wa.x,
          Math.min(laneLeft + (laneWidth - widthAt(i)), wa.x + wa.width - widthAt(i))
        );
      }
      return null;
    };
    const belowFits = wa.y + wa.height - hitBottom >= totalH;

    // A user-chosen preferred side wins over the default "below pet" when it
    // fits; otherwise fall back to the ordinary priority order.
    if (preferredSide) {
      const preferred = sideFor(preferredSide, false);
      if (preferred) xFor = preferred;
    }
    if (!xFor && !preferredSide && belowFits) {
      // 1. Below pet — enough vertical room to hang the stack from the hitbox.
      //    Iterate oldest→newest growing downward so the visual order matches
      //    the side/corner branches' upward-stacking loop below.
      let yTop = hitBottom;
      for (let i = 0; i < N; i++) {
        const bh = bubbleHeights[i];
        const w = widthAt(i);
        const x = Math.max(wa.x, Math.min(hitCx - Math.round(w / 2), wa.x + wa.width - w));
        bounds[i] = { x, y: yTop, width: w, height: bh };
        yTop += bh + gap;
      }
      return bounds;
    }
    if (!xFor) {
      // 2. Side — preferred side first, then the roomier side.
      xFor = sideFor("right", false) || sideFor("left", false) || sideFor("right", true);
    }
    if (!xFor) {
      // 3. Corner fallback — neither side has laneWidth of clearance.
      const left = corner.endsWith("left");
      const laneLeft = wa.x + margin;
      const laneRight = wa.x + wa.width - margin;
      xFor = (i) => left
        ? Math.max(wa.x, laneLeft + (laneWidth - widthAt(i)))
        : Math.max(wa.x, laneRight - widthAt(i));
      if (corner.startsWith("top")) {
        let yTop = wa.y + margin;
        for (let i = 0; i < N; i++) {
          const bh = bubbleHeights[i];
          bounds[i] = { x: xFor(i), y: yTop, width: widthAt(i), height: bh };
          yTop += bh + gap;
        }
        return bounds;
      }
      yBottom = wa.y + wa.height - margin;
    }

    if (yBottom === undefined) {
      // Side vertical anchor: center the stack on the pet, then clamp to
      // the work area. When totalH > usable height, minBottom > maxBottom
      // and the second clamp wins on purpose (see header comment for the
      // degenerate-case rationale).
      yBottom = hitCy + Math.round(totalH / 2);
      const maxBottom = wa.y + wa.height - margin;
      const minBottom = wa.y + margin + totalH;
      if (yBottom > maxBottom) yBottom = maxBottom;
      if (yBottom < minBottom) yBottom = minBottom;
    }
  } else {
    // followPet=off (or no hit rect): the chosen work-area corner, default
    // bottom-right.
    const left = corner.endsWith("left");
    const laneLeft = wa.x + margin;
    const laneRight = wa.x + wa.width - margin;
    xFor = (i) => left
      ? Math.max(wa.x, laneLeft + (laneWidth - widthAt(i)))
      : Math.max(wa.x, laneRight - widthAt(i));
    if (corner.startsWith("top")) {
      let yTop = wa.y + margin;
      for (let i = 0; i < N; i++) {
        const bh = bubbleHeights[i];
        bounds[i] = { x: xFor(i), y: yTop, width: widthAt(i), height: bh };
        yTop += bh + gap;
      }
      return bounds;
    }
    yBottom = wa.y + wa.height - margin;
  }

  // Degenerate case (totalH taller than the usable work area): anchor the
  // stack to the TOP of the work area so the OLDEST request stays reachable
  // and newer ones overflow off the bottom (matching the followPet side
  // branch). Without this a fixed-corner or corner-fallback stack pushed the
  // oldest bubble above wa.y entirely off-screen.
  const minYBottom = wa.y + margin + totalH;
  if (yBottom < minYBottom) yBottom = minYBottom;

  // Default upward stacking loop: newest (i=N-1) sits at yBottom, the rest
  // grow upward. Combined with the below-branch's downward iteration above,
  // the invariant holds: oldest highest on screen, newest lowest.
  for (let i = N - 1; i >= 0; i--) {
    const bh = bubbleHeights[i];
    const y = yBottom - bh;
    yBottom = y - gap;
    bounds[i] = { x: xFor(i), y, width: widthAt(i), height: bh };
  }
  return bounds;
}

function buildElicitationUpdatedInput(toolInput, answers) {
  const input = toolInput && typeof toolInput === "object" ? toolInput : {};
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const normalizedAnswers = {};

  questions.forEach((question, index) => {
    if (!question || typeof question.question !== "string" || !question.question) return;
    // The renderer keys answers by question index ("0", "1", …); older
    // callers keyed by question text. Accept both so a submitted elicitation
    // is never silently emptied.
    let answer;
    if (answers) {
      if (Object.prototype.hasOwnProperty.call(answers, question.question)) {
        answer = answers[question.question];
      } else if (Object.prototype.hasOwnProperty.call(answers, String(index))) {
        answer = answers[String(index)];
      } else if (Object.prototype.hasOwnProperty.call(answers, index)) {
        answer = answers[index];
      }
    }
    if (typeof answer === "string" && answer.trim()) {
      normalizedAnswers[question.question] = answer.trim();
    }
  });

  return {
    ...input,
    questions,
    answers: normalizedAnswers,
  };
}

module.exports = function initPermission(ctx) {

// Each entry: { res, abortHandler, suggestions, sessionId, bubble, hideTimer,
//   toolName, toolInput, resolvedSuggestion, createdAt, measuredHeight,
//   compactMeasuredHeight, expandedMeasuredHeight, expanded, measurementEpoch }
const pendingPermissions = [];
// Pure-metadata tools auto-allowed without showing a bubble (zero side effects)
const PASSTHROUGH_TOOLS = new Set([
  "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskStop", "TaskOutput",
]);

// The clawd factory owns bubble-height / permission-decide. Expansion is
// registered here so the window-sizing owner also owns the presentation
// state it fences its measurements with.
if (!permissionExpansionIpcRegistered) {
  permissionExpansionIpcRegistered = true;
  ipcMain.on("permission-set-expanded", (event, expanded) => handleBubbleExpanded(event, expanded));
  ipcMain.on("bubble-ime-editing", (event, editing) => handleImeEditing(event, editing));
  ipcMain.on("bubble-composition-active", (event, active) => handleCompositionActive(event, active));
}

// ── Permission hotkeys (defaults: Ctrl+Shift+Y = Allow, Ctrl+Shift+N = Deny) ──
// The Settings → Shortcuts page stores custom chords under
// prefs.shortcuts.permissionAllow / permissionDeny; a null value clears the
// binding. ctx.getShortcutSetting is optional so harnesses keep the defaults.
const DEFAULT_HOTKEY_ALLOW = "CommandOrControl+Shift+Y";
const DEFAULT_HOTKEY_DENY  = "CommandOrControl+Shift+N";
let _parseShortcutAccelerator;
try {
  ({ parseAccelerator: _parseShortcutAccelerator } = require("./shortcut-actions"));
} catch { _parseShortcutAccelerator = null; }
function normalizeHotkeyChord(chord) {
  if (typeof chord !== "string" || !chord.trim()) return null;
  if (typeof _parseShortcutAccelerator === "function") {
    try {
      const parsed = _parseShortcutAccelerator(chord);
      if (parsed && parsed.accelerator) return parsed.accelerator;
    } catch { /* fall through to raw value */ }
  }
  return chord;
}
function resolvePermissionHotkey(actionId, fallback) {
  if (typeof ctx.getShortcutSetting !== "function") return normalizeHotkeyChord(fallback);
  let stored;
  try { stored = ctx.getShortcutSetting(actionId); } catch { return normalizeHotkeyChord(fallback); }
  if (stored === undefined) return normalizeHotkeyChord(fallback);
  if (stored === null || stored === "") return null;
  return typeof stored === "string" ? normalizeHotkeyChord(stored) : normalizeHotkeyChord(fallback);
}
let registeredHotkeys = { allow: null, deny: null };

function getActionablePermissions() {
  return pendingPermissions.filter(
    p => !p.isElicitation && !p.isCodexNotify && p.toolName !== "ExitPlanMode"
  );
}

function unregisterPermissionHotkeys() {
  for (const chord of [registeredHotkeys.allow, registeredHotkeys.deny]) {
    if (!chord) continue;
    try { globalShortcut.unregister(chord); } catch {}
  }
  registeredHotkeys = { allow: null, deny: null };
}

function syncPermissionShortcuts() {
  const permissionPolicy = getPermissionPolicy(ctx);
  const shouldRegister = permissionPolicy.enabled && !ctx.petHidden
    && getActionablePermissions().length > 0;
  const desiredAllow = resolvePermissionHotkey("permissionAllow", DEFAULT_HOTKEY_ALLOW);
  const desiredDeny = resolvePermissionHotkey("permissionDeny", DEFAULT_HOTKEY_DENY);
  // Any configuration change re-binds from scratch so a custom chord or a
  // cleared one in Settings takes effect immediately.
  if (!shouldRegister || !desiredAllow && !desiredDeny) {
    unregisterPermissionHotkeys();
    return;
  }
  if (registeredHotkeys.allow === desiredAllow && registeredHotkeys.deny === desiredDeny) return;
  unregisterPermissionHotkeys();
  try {
    if (desiredAllow) {
      if (globalShortcut.register(desiredAllow, hotkeyAllow)) registeredHotkeys.allow = desiredAllow;
    }
    if (desiredDeny) {
      if (globalShortcut.register(desiredDeny, hotkeyDeny)) registeredHotkeys.deny = desiredDeny;
    }
  } catch {}
}

function hotkeyResolve(behavior, message) {
  const targets = getActionablePermissions();
  if (!targets.length) return;
  const perm = targets[targets.length - 1]; // newest
  captureFrontApp((appName) => {
    resolvePermissionEntry(perm, behavior, message);
    if (appName) {
      setTimeout(() => restoreFrontApp(appName), RESTORE_FOCUS_DELAY_MS);
    } else if (isMac) {
      // macOS only: osascript failed — fall back to terminal focus
      setTimeout(() => ctx.focusTerminalForSession(perm.sessionId), RESTORE_FOCUS_DELAY_MS);
    }
    // non-macOS: no focus change (matches pre-PR behavior)
  });
}

function hotkeyAllow() { hotkeyResolve("allow"); }
function hotkeyDeny()  { hotkeyResolve("deny", "Denied via hotkey"); }

// Work-area cap for the bubble nearest the pet, in DIP. Sent to the renderer
// with each presentation so its reported height equals the painted card.
function getCurrentBubbleHeightCap() {
  if (!ctx.win || ctx.win.isDestroyed()) return 0;
  const bounds = ctx.win.getBounds();
  const wa = ctx.getNearestWorkArea(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  );
  return bubbleHeightCapFor(wa);
}

function repositionBubbles() {
  // Thin wrapper around computeBubbleStackLayout (top of file). All the
  // geometry lives there so it can be unit-tested without Electron windows.
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const margin = BUBBLE_STACK_MARGIN;
  const gap = BUBBLE_STACK_GAP;
  const petBounds = ctx.win.getBounds();
  const cx = petBounds.x + petBounds.width / 2;
  const cy = petBounds.y + petBounds.height / 2;
  const wa = ctx.getNearestWorkArea(cx, cy);
  const hitRect = ctx.bubbleFollowPet ? ctx.getHitRectScreen(petBounds) : null;

  // The natural height is content-driven; the work area is the hard ceiling.
  // Past it the renderer scrolls its detail area inside this window, so the
  // Allow/Deny row and the tool name are never the things that get cut off.
  const bubbleHeights = pendingPermissions.map(perm =>
    capBubbleHeight(naturalBubbleHeight(perm), wa && wa.height)
  );
  // Width follows the expansion state but never exceeds the work area.
  const widthCap = wa && Number.isFinite(wa.width)
    ? Math.max(160, wa.width - margin * 2)
    : Infinity;
  const bubbleWidths = pendingPermissions.map(perm => Math.min(
    perm.expanded === true ? BUBBLE_EXPANDED_WIDTH : BUBBLE_BASE_WIDTH,
    widthCap
  ));
  const laneWidth = bubbleWidths.reduce((max, w) => Math.max(max, w), BUBBLE_BASE_WIDTH);

  const bounds = computeBubbleStackLayout({
    followPet: !!ctx.bubbleFollowPet,
    followPreference: ctx.bubbleFollowPreference || "auto",
    fixedCorner: ctx.bubbleFixedCorner || "bottom-right",
    bubbleHeights,
    bubbleWidth: laneWidth,
    bubbleWidths,
    margin,
    gap,
    workArea: wa,
    hitRect,
  });

  for (let i = 0; i < pendingPermissions.length; i++) {
    const perm = pendingPermissions[i];
    if (perm.bubble && !perm.bubble.isDestroyed() && bounds[i]) {
      perm.bubble.setBounds(bounds[i]);
    }
  }
}

// Everything the renderer needs for one card. The renderer treats every field
// as optional, so only the keys this entry actually has are forwarded; the
// important ones are detailText (the uncapped content the expanded card
// shows), interaction (plan/elicitation semantics) and presentation (the
// expand fence).
function buildPermissionBubblePayload(permEntry) {
  ensureBubblePresentationState(permEntry);
  // Session disambiguation: same as Sessions submenu (state.js:648-649) so the
  // bubble matches what the user sees in the right-click menu. Lets users tell
  // apart multiple permission requests from the same project directory.
  const sess = ctx.sessions.get(permEntry.sessionId);
  const sessionFolder = sess && sess.cwd ? path.basename(sess.cwd) : null;
  const sessionShortId = permEntry.sessionId
    ? String(permEntry.sessionId).slice(-3)
    : null;
  const reminder = permEntry.permissionReminder;
  const review = permEntry.permissionReview;

  const payload = {
    toolName: permEntry.toolName,
    toolInput: permEntry.toolInput,
    suggestions: permEntry.suggestions || [],
    lang: ctx.lang,
    sessionFolder,
    sessionShortId,
    detailText: typeof permEntry.detailText === "string" ? permEntry.detailText : null,
    detailTruncated: permEntry.detailTruncated === true,
    elicitationDetailInput: permEntry.elicitationDetailInput || null,
    interaction: permEntry.interaction && typeof permEntry.interaction === "object"
      ? permEntry.interaction
      : null,
    presentation: {
      expanded: permEntry.expanded === true,
      measurementEpoch: permEntry.measurementEpoch || 0,
      maxHeight: getCurrentBubbleHeightCap(),
    },
    reminderTag: reminder && reminder.hold === true && typeof reminder.tag === "string"
      ? reminder.tag
      : null,
    reviewTag: review && review.hold === true ? "external-review" : null,
    reviewNote: review && typeof review.note === "string" ? review.note : null,
    reviewWarning: !!(review && review.warning === true),
    canOfferSessionTrust: typeof ctx.canOfferSessionTrust === "function"
      && ctx.canOfferSessionTrust(permEntry) === true,
    sessionTrustError: typeof permEntry.sessionTrustError === "string"
      ? permEntry.sessionTrustError
      : null,
    isElicitation: permEntry.isElicitation === true,
    isFamilyQuestion: permEntry.isFamilyQuestion === true,
    isOpencode: permEntry.isOpencode === true,
    opencodeAlways: permEntry.opencodeAlwaysCandidates || [],
    opencodePatterns: permEntry.opencodePatterns || [],
  };

  // Agent / card-kind flags the renderer switches on. Copy only when present
  // so an older entry shape keeps its old presentation.
  for (const key of [
    "isCodex",
    "isAntigravity",
    "isHermes",
    "isDsh",
    "isZcode",
    "isKiroDesktopNotify",
    "isCodexUserInputNotify",
    "isClaudeTurnAskNotify",
    "isRemote",
    "nativeQuestionFocusUnavailable",
    "questionAwaitingDelivery",
    "questionDeliveryUnconfirmed",
    "isCodexSubagent",
    "codexAgentNickname",
    "sessionProfileLabel",
    "displayToolName",
    "displayToolInput",
    "displayHost",
  ]) {
    if (permEntry[key] !== undefined) payload[key] = permEntry[key];
  }

  return payload;
}

function showPermissionBubble(permEntry) {
  const sugCount = (permEntry.suggestions || []).length;
  // Temporary size — repositionBubbles() finalizes once the renderer reports
  // the real content height. Cap the estimate too so a many-suggestion card
  // never opens taller than the work area even for one frame.
  const petBounds = ctx.win && !ctx.win.isDestroyed() ? ctx.win.getBounds() : null;
  const wa = petBounds
    ? ctx.getNearestWorkArea(petBounds.x + petBounds.width / 2, petBounds.y + petBounds.height / 2)
    : null;
  const bh = capBubbleHeight(estimateBubbleHeight(sugCount), wa && wa.height);
  const widthCap = wa && Number.isFinite(wa.width)
    ? Math.max(160, wa.width - BUBBLE_STACK_MARGIN * 2)
    : Infinity;
  // Temporary position — repositionBubbles() will finalize after renderer reports real height
  const pos = { x: 0, y: 0, width: Math.min(BUBBLE_BASE_WIDTH, widthCap), height: bh };

  const bub = new BrowserWindow({
    width: pos.width,
    height: pos.height,
    x: pos.x,
    y: pos.y,
    show: false, // Fix lost focus
    frame: false,
    transparent: true,
    alwaysOnTop: !isMac,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
    // Elicitation needs keyboard focus for the Other/textarea input path.
    // Permission prompts need focusable: true on macOS to receive clicks,
    // while acceptFirstMouse lets the first click hit the inactive panel.
    // ExitPlanMode needs keyboard focus for the "Tell Claude what to change"
    // textarea feedback path on other platforms.
    ...bubbleFocusOptions(permEntry),
    webPreferences: {
      preload: path.join(__dirname, "preload-bubble.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  permEntry.bubble = bub;

  if (isWin) {
    bub.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
  }

  // The skin is read from the URL because the card is built at load time and
  // the payload below only arrives after `did-finish-load`; passing it here
  // means the very first paint is already in the right colours.
  bub.loadFile(path.join(__dirname, "bubble.html"), {
    query: { theme: getBubbleTheme() },
  });

  bub.webContents.once("did-finish-load", () => {
    bub.webContents.send("permission-show", buildPermissionBubblePayload(permEntry));
    // Don't call bub.focus() — it steals focus from terminal and can trigger
    // false "User answered in terminal" denials in Claude Code, wasting tokens.
  });

  repositionBubbles();
  bub.showInactive();
  // Linux WMs may reset skipTaskbar after showInactive — re-apply explicitly
  if (isLinux) bub.setSkipTaskbar(true);
  // macOS: constructing/raising a topmost panel too early can still activate
  // Clawd on some setups. Defer topmost restoration until after showInactive.
  if (isMac) deferMacFloatingVisibility(ctx, bub);
  else ctx.reapplyMacVisibility();

  bub.on("closed", () => {
    // A destroyed window can no longer send focusout: drop the mac editing
    // flag so it cannot strand reapplyMacVisibility / roam's IME hold.
    const hadMacImeEditing = bub.__clawdMacImeEditing === true;
    if (hadMacImeEditing) delete bub.__clawdMacImeEditing;
    if (hadMacImeEditing && isMac && typeof ctx.reapplyMacVisibility === "function") {
      try { ctx.reapplyMacVisibility(); } catch { /* app is quitting */ }
    }
    const idx = pendingPermissions.indexOf(permEntry);
    if (idx !== -1) {
      resolvePermissionEntry(permEntry, "deny", "Bubble window closed by user");
    }
  });

  ctx.guardAlwaysOnTop(bub);
  syncPermissionShortcuts();
  armPermissionAutoCloseTimer(permEntry);
}

function clearPermissionAutoCloseTimer(permEntry) {
  if (permEntry && permEntry.autoCloseTimer) {
    clearTimeout(permEntry.autoCloseTimer);
    permEntry.autoCloseTimer = null;
  }
}

// Optional auto-dismiss for stuck permission bubbles (Settings → Notifications
// "Permission bubbles seconds"; 0 = never). Uses a "no-decision" resolution so
// the agent falls back to its own native prompt instead of an explicit deny.
function armPermissionAutoCloseTimer(permEntry) {
  if (!permEntry || permEntry.isCodexNotify || permEntry.isElicitation) return;
  clearPermissionAutoCloseTimer(permEntry);
  if (!pendingPermissions.includes(permEntry)) return;
  const policy = getPermissionPolicy(ctx);
  if (!policy.enabled || !(policy.autoCloseMs > 0)) return;
  const age = Date.now() - (permEntry.createdAt || 0);
  const remaining = Math.max(0, policy.autoCloseMs - Math.max(0, age));
  if (remaining === 0) {
    resolvePermissionEntry(permEntry, "no-decision", "Auto-closed after configured timeout");
    return;
  }
  permEntry.autoCloseTimer = setTimeout(() => {
    permEntry.autoCloseTimer = null;
    resolvePermissionEntry(permEntry, "no-decision", "Auto-closed after configured timeout");
  }, remaining);
}

function refreshPermissionAutoCloseForPolicy() {
  for (const perm of [...pendingPermissions]) armPermissionAutoCloseTimer(perm);
}

// All pending interactive permission bubbles dismissed without a decision
// (Settings turned the permission-bubble category off, or "Hide bubbles").
function dismissInteractivePermissionBubbles() {
  const toDismiss = pendingPermissions.filter((p) => p && !p.isCodexNotify);
  if (!toDismiss.length) return 0;
  for (const perm of toDismiss) {
    resolvePermissionEntry(perm, "no-decision", "Permission bubbles disabled");
  }
  return toDismiss.length;
}

function resolvePermissionEntry(permEntry, behavior, message) {
  // Codex notify bubbles have no HTTP connection — route to dedicated cleanup
  if (permEntry.isCodexNotify) {
    dismissCodexNotify(permEntry);
    return;
  }
  const idx = pendingPermissions.indexOf(permEntry);
  if (idx === -1) return;

  // Minimum display time: if bubble just appeared and dismiss is automatic
  // (client disconnect / terminal answer), delay so user can see it briefly
  const MIN_BUBBLE_DISPLAY_MS = 2000;
  const age = Date.now() - (permEntry.createdAt || 0);
  const isAutoResolve = message === "Client disconnected";
  if (isAutoResolve && permEntry.bubble && age < MIN_BUBBLE_DISPLAY_MS && !permEntry._delayedResolve) {
    permEntry._delayedResolve = true;
    permEntry._delayTimer = setTimeout(() => resolvePermissionEntry(permEntry, behavior, message), MIN_BUBBLE_DISPLAY_MS - age);
    return;
  }

  pendingPermissions.splice(idx, 1);
  clearPermissionAutoCloseTimer(permEntry);

  const { res, abortHandler, bubble: bub } = permEntry;
  if (res && abortHandler) res.removeListener("close", abortHandler);

  // Hide this bubble (fade out + destroy)
  if (bub && !bub.isDestroyed()) {
    bub.webContents.send("permission-hide");
    if (permEntry.hideTimer) clearTimeout(permEntry.hideTimer);
    permEntry.hideTimer = setTimeout(() => {
      if (bub && !bub.isDestroyed()) bub.destroy();
    }, 250);
  }

  // Reposition remaining bubbles to fill the gap
  repositionBubbles();
  syncPermissionShortcuts();

  // opencode: decisions go back via the plugin's reverse bridge (Bun.serve
  // on a random localhost port). The plugin then calls opencode's in-process
  // Hono route. Plugin sent us a fire-and-forget POST — no HTTP response to
  // complete on this connection.
  if (permEntry.isOpencode) {
    let reply;
    if (behavior === "deny") reply = "reject";
    else if (permEntry.opencodeAlwaysPicked) reply = "always";
    else reply = "once";
    replyOpencodePermission({
      bridgeUrl: permEntry.opencodeBridgeUrl,
      bridgeToken: permEntry.opencodeBridgeToken,
      requestId: permEntry.opencodeRequestId,
      reply,
      toolName: permEntry.toolName,
    });
    return;
  }

  // Guard: client may have disconnected
  if (!res || res.writableEnded || res.destroyed) return;

  // A no-decision resolution (auto-close, bubbles-disabled, terminal fallback)
  // must not forge an allow or deny: Codex-family callers expect 204 (native
  // prompt), Claude Code-family callers expect the socket dropped so the hook
  // falls back to its own chat prompt.
  if (behavior === "no-decision") {
    if (permEntry.isElicitation) {
      try { res.destroy(); } catch {}
      ctx.focusTerminalForSession(permEntry.sessionId);
      return;
    }
    if (permEntry.isCodex || permEntry.isQwenCode || permEntry.isZcode
      || permEntry.isCopilotCli || permEntry.isHermes || permEntry.isDsh) {
      try {
        res.writeHead(204, { [CLAWD_SERVER_HEADER]: CLAWD_SERVER_ID });
        res.end();
      } catch {}
      return;
    }
    try { res.destroy(); } catch {}
    return;
  }

  if (permEntry.isElicitation) {
    if (behavior === "allow" && permEntry.resolvedUpdatedInput) {
      sendPermissionResponse(res, {
        behavior: "allow",
        updatedInput: permEntry.resolvedUpdatedInput,
      });
    } else {
      sendPermissionResponse(res, "deny", message, "Elicitation");
      ctx.focusTerminalForSession(permEntry.sessionId);
    }
    return;
  }

  const decision = { behavior: behavior === "deny" ? "deny" : "allow" };
  if (behavior === "deny" && message) decision.message = message;
  if (permEntry.resolvedSuggestion) {
    decision.updatedPermissions = [permEntry.resolvedSuggestion];
  }

  sendPermissionResponse(res, decision);
}

function permLog(msg) {
  if (!ctx.permDebugLog) return;
  const { rotatedAppend } = require("./log-rotate");
  rotatedAppend(ctx.permDebugLog, `[${new Date().toISOString()}] ${msg}\n`);
}

// Fire-and-forget POST to the opencode plugin's reverse bridge. The plugin
// runs inside opencode's Bun process and does NOT expose opencode's own
// permission route externally — TUI mode has no TCP listener at all (see
// Phase 2 Spike in docs/plan-opencode-integration.md). Instead the plugin
// starts its own Bun.serve on a random localhost port and forwards our
// decision to opencode's in-process Hono router via ctx.client._client.post().
//
// Shape: POST http://127.0.0.1:<plugin-port>/reply
//   Authorization: Bearer <hex token>
//   { "request_id": "per_xxx", "reply": "once" | "always" | "reject" }
//
// Uses raw http.request (not fetch) to avoid Electron main-process fetch
// polyfill concerns. Bridge is always 127.0.0.1 bound by the plugin so no
// IPv4/IPv6 gotcha. 5s timeout — on failure the opencode TUI still falls
// back to terminal-based approval.
function replyOpencodePermission({ bridgeUrl, bridgeToken, requestId, reply, toolName }) {
  if (!bridgeUrl || !bridgeToken || !requestId) {
    const missing = !bridgeUrl ? "bridgeUrl" : (!bridgeToken ? "bridgeToken" : "requestId");
    permLog(`opencode reply skipped: missing ${missing}`);
    return;
  }
  const fullUrl = `${bridgeUrl.replace(/\/$/, "")}/reply`;
  permLog(`opencode reply: tool=${toolName || "?"} request=${requestId} reply=${reply} url=${fullUrl}`);

  let parsed;
  try { parsed = new URL(fullUrl); } catch {
    permLog(`opencode reply skipped: invalid bridge URL ${fullUrl}`);
    return;
  }
  const body = JSON.stringify({ request_id: requestId, reply });
  const req = http.request({
    hostname: parsed.hostname,
    port: parsed.port || 80,
    path: parsed.pathname + parsed.search,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      Authorization: `Bearer ${bridgeToken}`,
    },
    timeout: 5000,
    family: 4,
  }, (res) => {
    let respBody = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => { if (respBody.length < 500) respBody += chunk; });
    res.on("end", () => {
      permLog(`opencode reply status=${res.statusCode} request=${requestId} body=${respBody.trim() || "(empty)"}`);
    });
  });
  req.on("error", (err) => {
    const info = err
      ? `code=${err.code || ""} errno=${err.errno || ""} syscall=${err.syscall || ""} msg=${err.message || ""}`
      : "null";
    permLog(`opencode reply ERR ${info} request=${requestId}`);
  });
  req.on("timeout", () => {
    req.destroy();
    permLog(`opencode reply timeout request=${requestId}`);
  });
  req.write(body);
  req.end();
}

function sendPermissionResponse(res, decisionOrBehavior, message, hookEventName = "PermissionRequest") {
  let decision;
  if (typeof decisionOrBehavior === "string") {
    decision = { behavior: decisionOrBehavior };
    if (message) decision.message = message;
  } else {
    decision = decisionOrBehavior;
  }
  const responseBody = JSON.stringify({
    hookSpecificOutput: { hookEventName, decision },
  });
  permLog(`response: ${responseBody}`);
  res.writeHead(200, {
    "Content-Type": "application/json",
    [CLAWD_SERVER_HEADER]: CLAWD_SERVER_ID,
  });
  res.end(responseBody);
}

// Renderer IME composition state for a bubble (CJK input methods). Kept on the
// entry so other consumers can tell a composition is in progress.
function handleCompositionActive(event, active) {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const perm = pendingPermissions.find((entry) => entry.bubble === senderWin);
  if (!perm) return;
  ensureBubblePresentationState(perm);
  perm.compositionActive = active === true;
}

// The renderer focuses/blurs a text field inside the bubble. On macOS the flag
// marks IME editing so visibility/topmost handling can drop the bubble out of
// always-on-top and keep the pet still (clawd-factory reads __clawdMacImeEditing
// via isImeEditingActive; the topmost runtime checks it before re-topping).
function handleImeEditing(event, editing) {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const perm = pendingPermissions.find(p => p.bubble === senderWin);
  if (!perm || !perm.bubble || perm.bubble.isDestroyed()) return;
  perm.textInputActive = editing === true;
  syncPermissionShortcuts();
  if (!isMac) return;
  const wasEditing = perm.bubble.__clawdMacImeEditing === true;
  if (editing) perm.bubble.__clawdMacImeEditing = true;
  else delete perm.bubble.__clawdMacImeEditing;
  if (typeof ctx.reapplyMacVisibility === "function") {
    try { ctx.reapplyMacVisibility(); } catch { /* app is quitting */ }
  }
  if (!editing && wasEditing) {
    if (typeof ctx.repositionFloatingBubbles === "function") {
      try { ctx.repositionFloatingBubbles(); } catch {}
    } else {
      repositionBubbles();
    }
  }
}

function handleBubbleHeight(event, measurement) {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const perm = pendingPermissions.find(p => p.bubble === senderWin);
  if (!perm) return;
  ensureBubblePresentationState(perm);

  // The renderer sends an object; a bare number is the legacy compact report.
  const legacyHeight = typeof measurement === "number" ? measurement : null;
  const height = legacyHeight !== null ? legacyHeight : Number(measurement && measurement.height);
  const state = legacyHeight !== null
    ? "compact"
    : (measurement && measurement.state) || currentBubbleState(perm);
  const epoch = legacyHeight !== null
    ? perm.measurementEpoch
    : Number(measurement && measurement.measurementEpoch);
  if (!(height > 0)) return;
  // A report belongs to the state that asked for it. Without this fence an
  // in-flight compact frame can resize (and clip) a card the user has just
  // expanded, and a stale expanded frame can leave the collapsed card tall.
  if (state !== currentBubbleState(perm)) return;
  if (!Number.isInteger(epoch) || epoch !== perm.measurementEpoch) return;

  if (state === "expanded") {
    perm.expandedMeasuredHeight = Math.ceil(height);
    const chromeHeight = Number(measurement && measurement.chromeHeight);
    const detailLineHeight = Number(measurement && measurement.detailLineHeight);
    if (chromeHeight > 0) perm.expandedChromeHeight = Math.ceil(chromeHeight);
    if (detailLineHeight > 0) perm.expandedDetailLineHeight = Math.ceil(detailLineHeight);
  } else {
    perm.compactMeasuredHeight = Math.ceil(height);
    // Kept for older callers/tests that read measuredHeight directly.
    perm.measuredHeight = perm.compactMeasuredHeight;
  }
  repositionBubbles();
}

// The renderer's View details / Collapse / Answer controls. The window is
// content-sized in both states: expansion widens it and lets main cap the
// height to the work area (the renderer then scrolls .detail-scroll); collapse
// returns to the last compact measurement, so no stale tall frame remains.
// The renderer waits for this channel after an explicit expand to focus the
// newly visible radio/textarea (preload-bubble.js onRestoreActiveControl).
function restoreBubbleActiveControl(perm, senderWin) {
  const interaction = perm && perm.interaction;
  const capabilities = interaction && typeof interaction === "object"
    && interaction.capabilities && typeof interaction.capabilities === "object"
    ? interaction.capabilities
    : {};
  if (capabilities.answerQuestions !== true && capabilities.planFeedback !== true) return;
  if (!senderWin || !senderWin.webContents || typeof senderWin.webContents.send !== "function") return;
  try { senderWin.webContents.send("permission-restore-active-control"); } catch { /* window went away */ }
}

function handleBubbleExpanded(event, expanded) {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const perm = pendingPermissions.find(p => p.bubble === senderWin);
  if (!perm) return false;
  // Notify cards are read-only in the bubble (Codex/Kimi/Kiro/native question
  // boxes): their real action is in the agent's own UI, so an expand gesture
  // must not turn them into actionable-looking cards.
  if (perm.isCodexNotify || perm.isKiroDesktopNotify
    || perm.isCodexUserInputNotify || perm.isClaudeTurnAskNotify) {
    sendPermissionPresentation(perm, getCurrentBubbleHeightCap());
    return false;
  }
  ensureBubblePresentationState(perm);
  const wantsExpanded = expanded === true;
  if (wantsExpanded === perm.expanded) {
    sendPermissionPresentation(perm, getCurrentBubbleHeightCap());
    if (wantsExpanded) {
      if (typeof senderWin.focus === "function") {
        try { senderWin.focus(); } catch { /* focus is best-effort */ }
      }
      restoreBubbleActiveControl(perm, senderWin);
    }
    return true;
  }

  if (wantsExpanded) {
    // Switching expanded cards while an IME composition is active would
    // collapse the bubble the user is typing into and abort the composition.
    const expandedSiblings = pendingPermissions.filter(
      (other) => other !== perm && other && other.expanded === true
    );
    if (expandedSiblings.some((other) => other.compositionActive === true)) {
      for (const other of expandedSiblings) {
        sendPermissionPresentation(other, getCurrentBubbleHeightCap());
      }
      sendPermissionPresentation(perm, getCurrentBubbleHeightCap());
      return false;
    }
    // One expanded card at a time: collapse siblings first so the stack still
    // reads oldest→newest and the expanded card owns the work-area budget.
    for (const other of expandedSiblings) {
      ensureBubblePresentationState(other);
      other.expanded = false;
      other.measurementEpoch += 1;
      sendPermissionPresentation(other, getCurrentBubbleHeightCap());
    }
    perm.expanded = true;
    perm.expandedMeasuredHeight = 0;
    perm.expandedChromeHeight = 0;
    perm.expandedDetailLineHeight = 0;
    perm.measurementEpoch += 1;
    sendPermissionPresentation(perm, getCurrentBubbleHeightCap());
    repositionBubbles();
    if (typeof senderWin.focus === "function") {
      try { senderWin.focus(); } catch { /* focus is best-effort */ }
    }
    restoreBubbleActiveControl(perm, senderWin);
  } else {
    perm.expanded = false;
    perm.measurementEpoch += 1;
    sendPermissionPresentation(perm, getCurrentBubbleHeightCap());
    repositionBubbles();
  }
  return true;
}

function handleDecide(event, behavior) {
  // Identify which permission this bubble belongs to via sender webContents
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const perm = pendingPermissions.find(p => p.bubble === senderWin);
  permLog(`IPC permission-decide: behavior=${behavior} matched=${!!perm}`);
  if (!perm) return;
  if (perm.isCodexNotify) {
    dismissCodexNotify(perm);
    return;
  }
  // Native family questions (opencode/MiMo) travel over their own wire; the
  // renderer returns { "0": ["label"], … } and the wire validator turns it
  // into the indexed arrays the host expects. Anything invalid falls back to
  // the agent's native prompt rather than guessing.
  if (perm.isFamilyQuestion) {
    if (perm.questionAwaitingDelivery && behavior !== "deny-and-focus") return;
    const answers = !perm.questionDeliveryUnconfirmed
      && behavior && typeof behavior === "object"
      && behavior.type === "elicitation-submit"
      ? validateQuestionAnswers(perm.familyQuestionWire, behavior.answers)
      : null;
    if (answers && typeof perm.submitQuestionAnswers === "function") {
      perm.submitQuestionAnswers(answers);
      return;
    }
    resolvePermissionEntry(perm, "no-decision", "Question native fallback");
    if (behavior === "deny-and-focus") ctx.focusTerminalForSession(perm.sessionId);
    return;
  }
  if (perm.isElicitation && behavior && typeof behavior === "object" && behavior.type === "elicitation-submit") {
    perm.resolvedUpdatedInput = buildElicitationUpdatedInput(perm.toolInput, behavior.answers);
    resolvePermissionEntry(perm, "allow");
    return;
  }
  // Plan feedback: deny with the feedback as the reason so the agent revises
  // the plan. An empty message means "go to the terminal".
  if (behavior && typeof behavior === "object" && behavior.type === "plan-feedback") {
    const feedback = typeof behavior.feedback === "string" ? behavior.feedback.trim() : "";
    if (!feedback) return;
    resolvePermissionEntry(perm, "deny", feedback);
    return;
  }
  // opencode "Always" button — map to reply="always" via resolvePermissionEntry
  if (behavior === "opencode-always") {
    perm.opencodeAlwaysPicked = true;
    resolvePermissionEntry(perm, "allow");
    return;
  }
  // "suggestion:N" — user picked a permission suggestion
  if (typeof behavior === "string" && behavior.startsWith("suggestion:")) {
    const idx = parseInt(behavior.split(":")[1], 10);
    const suggestion = perm.suggestions?.[idx];
    if (!suggestion) { resolvePermissionEntry(perm, "deny", "Invalid suggestion index"); return; }
    permLog(`suggestion raw: ${JSON.stringify(suggestion)}`);
    if (suggestion.type === "addRules") {
      const rules = Array.isArray(suggestion.rules) ? suggestion.rules
        : [{ toolName: suggestion.toolName, ruleContent: suggestion.ruleContent }];
      perm.resolvedSuggestion = {
        type: "addRules",
        destination: suggestion.destination || "localSettings",
        behavior: suggestion.behavior || "allow",
        rules,
      };
    } else if (suggestion.type === "setMode") {
      perm.resolvedSuggestion = {
        type: "setMode",
        mode: suggestion.mode,
        destination: suggestion.destination || "localSettings",
      };
    }
    resolvePermissionEntry(perm, "allow");
  } else if (behavior === "deny-and-focus") {
    // Dismiss bubble without responding — let user decide in terminal.
    // Keep abortHandler registered so socket cleanup happens when Claude Code disconnects.
    const idx = pendingPermissions.indexOf(perm);
    if (idx !== -1) pendingPermissions.splice(idx, 1);
    clearPermissionAutoCloseTimer(perm);
    if (perm.bubble && !perm.bubble.isDestroyed()) {
      perm.bubble.webContents.send("permission-hide");
      if (perm.hideTimer) clearTimeout(perm.hideTimer);
      const bub = perm.bubble;
      perm.hideTimer = setTimeout(() => { if (!bub.isDestroyed()) bub.destroy(); }, 250);
    }
    repositionBubbles();
    syncPermissionShortcuts();
    ctx.focusTerminalForSession(perm.sessionId);
  } else {
    resolvePermissionEntry(perm, behavior === "allow" ? "allow" : "deny");
  }
}

function showCodexNotifyBubble({ sessionId, command }) {
  if (shouldSuppressCodexNotifyBubble(ctx)) {
    permLog(`codex notify suppressed: session=${sessionId} dnd=${ctx.doNotDisturb} hideBubbles=${ctx.hideBubbles}`);
    return;
  }
  const permEntry = {
    res: null,
    abortHandler: null, suggestions: [],
    sessionId, bubble: null, hideTimer: null,
    toolName: "CodexExec",
    toolInput: { command: command || "(unknown)" },
    resolvedSuggestion: null, createdAt: Date.now(),
    isElicitation: false, isCodexNotify: true,
    agentId: "codex",
    autoExpireTimer: null,
  };
  pendingPermissions.push(permEntry);
  showPermissionBubble(permEntry);
  // Settings → Notifications configures the notification auto-close seconds;
  // fall back to the historical 30s when no policy is injected.
  const notificationPolicy = getNotificationPolicy(ctx);
  const expireMs = notificationPolicy.enabled && notificationPolicy.autoCloseMs > 0
    ? Math.min(notificationPolicy.autoCloseMs, CODEX_NOTIFY_EXPIRE_MS)
    : CODEX_NOTIFY_EXPIRE_MS;
  permEntry.autoExpireTimer = setTimeout(() => {
    dismissCodexNotify(permEntry);
  }, expireMs);
}

function dismissCodexNotify(permEntry) {
  const idx = pendingPermissions.indexOf(permEntry);
  if (idx === -1) return;
  pendingPermissions.splice(idx, 1);
  if (permEntry.autoExpireTimer) clearTimeout(permEntry.autoExpireTimer);
  if (permEntry.hideTimer) clearTimeout(permEntry.hideTimer);
  if (permEntry.bubble && !permEntry.bubble.isDestroyed()) {
    permEntry.bubble.webContents.send("permission-hide");
    const bub = permEntry.bubble;
    setTimeout(() => { if (!bub.isDestroyed()) bub.destroy(); }, 250);
  }
  repositionBubbles();
  syncPermissionShortcuts();
}

// Mirrors the DND dispatcher: CC res.destroy() so it falls back to chat,
// opencode skips the bridge reply so TUI takes over, codex just closes.
function dismissPermissionsByAgent(agentId) {
  if (!agentId) return 0;
  const toDismiss = pendingPermissions.filter((p) => p && p.agentId === agentId);
  if (toDismiss.length === 0) return 0;
  for (const perm of toDismiss) {
    if (perm.isCodexNotify) {
      dismissCodexNotify(perm);
      continue;
    }
    const idx = pendingPermissions.indexOf(perm);
    if (idx !== -1) pendingPermissions.splice(idx, 1);
    clearPermissionAutoCloseTimer(perm);
    if (perm._delayTimer) { clearTimeout(perm._delayTimer); perm._delayTimer = null; }
    if (perm.abortHandler && perm.res) {
      try { perm.res.removeListener("close", perm.abortHandler); } catch {}
    }
    if (perm.bubble && !perm.bubble.isDestroyed()) {
      try { perm.bubble.webContents.send("permission-hide"); } catch {}
      if (perm.hideTimer) clearTimeout(perm.hideTimer);
      const bub = perm.bubble;
      perm.hideTimer = setTimeout(() => {
        if (bub && !bub.isDestroyed()) bub.destroy();
      }, 250);
    }
    // opencode: skip bridge reply — TUI has its own fallback prompt.
    // CC / codebuddy / elicitation: destroy the connection so CC falls back
    //   to its built-in chat permission prompt (same pattern as DND, see
    //   commit 9f90... spike 2026-04-07).
    if (!perm.isOpencode && perm.res && !perm.res.destroyed) {
      try { perm.res.destroy(); } catch {}
    }
  }
  repositionBubbles();
  syncPermissionShortcuts();
  permLog(`dismissPermissionsByAgent(${agentId}): cleared ${toDismiss.length}`);
  return toDismiss.length;
}

function clearCodexNotifyBubbles(sessionId) {
  if (!pendingPermissions.some(p => p.isCodexNotify)) return;
  const toRemove = pendingPermissions.filter(
    p => p.isCodexNotify && (sessionId === undefined || p.sessionId === sessionId)
  );
  for (const perm of toRemove) dismissCodexNotify(perm);
}

// Re-arm the auto-expire timers of visible Codex notify bubbles when the
// notification-bubble seconds setting changes (Settings → Notifications).
function refreshPassiveNotifyAutoClose() {
  for (const perm of [...pendingPermissions]) {
    if (!perm || !perm.isCodexNotify) continue;
    if (perm.autoExpireTimer) {
      clearTimeout(perm.autoExpireTimer);
      perm.autoExpireTimer = null;
    }
    const policy = getNotificationPolicy(ctx);
    if (!policy.enabled) {
      dismissCodexNotify(perm);
      continue;
    }
    const expireMs = policy.autoCloseMs > 0
      ? Math.min(policy.autoCloseMs, CODEX_NOTIFY_EXPIRE_MS)
      : CODEX_NOTIFY_EXPIRE_MS;
    const age = Date.now() - (perm.createdAt || 0);
    perm.autoExpireTimer = setTimeout(() => {
      perm.autoExpireTimer = null;
      dismissCodexNotify(perm);
    }, Math.max(0, expireMs - age));
  }
}

function cleanup() {
  // Unregister hotkeys
  unregisterPermissionHotkeys();
  // Clean up all pending permission requests — send explicit deny so Claude Code doesn't hang
  for (const perm of [...pendingPermissions]) {
    if (perm._delayTimer) clearTimeout(perm._delayTimer);
    resolvePermissionEntry(perm, "deny", "Clawd is quitting");
  }
}

return {
  showPermissionBubble, resolvePermissionEntry,
  sendPermissionResponse, repositionBubbles, permLog,
  pendingPermissions, PASSTHROUGH_TOOLS,
  handleBubbleHeight, handleBubbleExpanded, handleDecide, handleImeEditing, handleCompositionActive, cleanup,
  showCodexNotifyBubble, clearCodexNotifyBubbles, refreshPassiveNotifyAutoClose,
  dismissPermissionsByAgent,
  dismissInteractivePermissionBubbles,
  refreshPermissionAutoCloseForPolicy,
  syncPermissionShortcuts,
  replyOpencodePermission,
};

};

// Test-only exports — bypasses the initPermission factory so unit tests can
// hit the pure layout function without standing up Electron / ctx mocks.
module.exports.__test = {
  computeBubbleStackLayout,
  shouldSuppressCodexNotifyBubble,
  buildElicitationUpdatedInput,
  bubbleNeedsTextInput,
  bubbleFocusOptions,
};
