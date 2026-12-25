// src/mini.js — Mini mode (edge snap, crabwalk, peek, window animations)
// Extracted from main.js L315-331, L2700-2911

const { screen } = require("electron");

module.exports = function initMini(ctx) {

const PEEK_OFFSET = 25;
const SNAP_TOLERANCE = 30;
const JUMP_PEAK_HEIGHT = 40;
const JUMP_DURATION = 350;
const CRABWALK_SPEED = 0.12;  // px/ms
const DEFAULT_MINI_OFFSET_RATIO = 0.486;
const EDGES = ["left", "right", "top", "bottom"];

function readOffsetRatio() {
  const ratio = ctx.theme && ctx.theme.miniMode && ctx.theme.miniMode.offsetRatio;
  return Number.isFinite(ratio) ? ratio : DEFAULT_MINI_OFFSET_RATIO;
}
let MINI_OFFSET_RATIO = readOffsetRatio();

let miniMode = false;
let miniEdge = "right";  // "left" | "right" | "top" | "bottom"
let miniTransitioning = false;
let miniSleepPeeked = false;
let miniPeeked = false;
let preMiniX = 0, preMiniY = 0;
let currentMiniX = 0;  // kept for getCurrentMiniX(); mirrors miniSnap.x
let miniSnap = null;   // { x, y, width, height } — canonical dock rect (prevents DPI drift)
let miniTransitionTimer = null;
let peekAnimTimer = null;
let isAnimating = false;

function refreshTheme() {
  MINI_OFFSET_RATIO = readOffsetRatio();
}

function isVerticalEdge(edge = miniEdge) {
  return edge === "top" || edge === "bottom";
}

function normalizeEdge(edge) {
  return EDGES.includes(edge) ? edge : "right";
}

// ── Window animation ──
// Shared single-axis slide: horizontal edges move X, vertical edges move Y,
// and the canonical dock rect supplies the other axes / window size.
function animateWindowAxis(axis, target, durationMs) {
  if (peekAnimTimer) { clearTimeout(peekAnimTimer); peekAnimTimer = null; }
  const bounds = ctx.win.getBounds();
  const start = axis === "y" ? bounds.y : bounds.x;
  const snapX = miniSnap ? miniSnap.x : bounds.x;
  const snapY = miniSnap ? miniSnap.y : bounds.y;
  const snapW = miniSnap ? miniSnap.width : bounds.width;
  const snapH = miniSnap ? miniSnap.height : bounds.height;
  if (start === target) {
    isAnimating = false;
    if (miniSnap && ctx.win && !ctx.win.isDestroyed()) {
      try {
        ctx.win.setBounds({
          x: axis === "x" ? target : snapX,
          y: axis === "y" ? target : snapY,
          width: snapW,
          height: snapH,
        });
      } catch { /* window gone */ }
      ctx.syncHitWin();
    }
    return;
  }
  isAnimating = true;
  const startTime = Date.now();
  let frameCount = 0;
  const step = () => {
    if (!ctx.win || ctx.win.isDestroyed()) { peekAnimTimer = null; isAnimating = false; return; }
    const t = Math.min(1, (Date.now() - startTime) / durationMs);
    const eased = t * (2 - t);
    const value = Math.round(start + (target - start) * eased);
    const x = axis === "x" ? value : snapX;
    const y = axis === "y" ? value : snapY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) { peekAnimTimer = null; isAnimating = false; return; }
    try {
      ctx.win.setBounds({ x, y, width: snapW, height: snapH });
    } catch { peekAnimTimer = null; isAnimating = false; return; }
    ctx.syncHitWin();
    // Throttle bubble reposition to every 3rd frame (~20fps) — visually identical, less overhead
    if (ctx.bubbleFollowPet && ctx.pendingPermissions.length && (++frameCount % 3 === 0 || t >= 1)) ctx.repositionBubbles();
    if (t < 1) {
      peekAnimTimer = setTimeout(step, 16);
    } else {
      peekAnimTimer = null;
      isAnimating = false;
    }
  };
  step();
}

function animateWindowX(targetX, durationMs) {
  animateWindowAxis("x", targetX, durationMs);
}

function animateWindowY(targetY, durationMs) {
  animateWindowAxis("y", targetY, durationMs);
}

function animateWindowParabola(targetX, targetY, durationMs, onDone) {
  if (peekAnimTimer) { clearTimeout(peekAnimTimer); peekAnimTimer = null; }
  const bounds = ctx.win.getBounds();
  const startX = bounds.x, startY = bounds.y;
  if (startX === targetX && startY === targetY) {
    isAnimating = false;
    if (onDone) onDone();
    return;
  }
  isAnimating = true;
  const startTime = Date.now();
  let frameCount = 0;
  const step = () => {
    if (!ctx.win || ctx.win.isDestroyed()) { peekAnimTimer = null; isAnimating = false; return; }
    const t = Math.min(1, (Date.now() - startTime) / durationMs);
    const eased = t * (2 - t);
    const x = Math.round(startX + (targetX - startX) * eased);
    const arc = -4 * JUMP_PEAK_HEIGHT * t * (t - 1);
    const y = Math.round(startY + (targetY - startY) * eased - arc);
    if (!Number.isFinite(x) || !Number.isFinite(y)) { peekAnimTimer = null; isAnimating = false; if (onDone) onDone(); return; }
    try {
      ctx.win.setPosition(x, y);
    } catch { peekAnimTimer = null; isAnimating = false; if (onDone) onDone(); return; }
    ctx.syncHitWin();
    // Throttle bubble reposition to every 3rd frame (~20fps) — visually identical, less overhead
    if (ctx.bubbleFollowPet && ctx.pendingPermissions.length && (++frameCount % 3 === 0 || t >= 1)) ctx.repositionBubbles();
    if (t < 1) {
      peekAnimTimer = setTimeout(step, 16);
    } else {
      peekAnimTimer = null;
      isAnimating = false;
      if (onDone) onDone();
    }
  };
  step();
}

// ── Dock geometry ──
// Horizontal edges dock along X (offsetRatio from the edge) and clamp Y inside
// the work area; vertical edges dock along Y and clamp X inside the work area.
function calcMiniX(wa, size, edge = miniEdge) {
  if (edge === "left") return wa.x - Math.round(size.width * MINI_OFFSET_RATIO);
  return wa.x + wa.width - Math.round(size.width * (1 - MINI_OFFSET_RATIO));
}

function calcMiniY(wa, size, edge = miniEdge) {
  if (edge === "top") return wa.y - Math.round(size.height * MINI_OFFSET_RATIO);
  return wa.y + wa.height - Math.round(size.height * (1 - MINI_OFFSET_RATIO));
}

function calcDockRect(wa, size, edge, bounds) {
  if (isVerticalEdge(edge)) {
    return {
      x: Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - size.width)),
      y: calcMiniY(wa, size, edge),
      width: size.width,
      height: size.height,
    };
  }
  return {
    x: calcMiniX(wa, size, edge),
    y: Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - size.height)),
    width: size.width,
    height: size.height,
  };
}

// Margins matching clawd-factory's clampToScreen / drag clamp (edge pinning
// lets the pet overhang further, especially at the top).
function getSnapMargins(size) {
  const pinning = ctx.allowEdgePinning === true;
  return {
    side: Math.round(size.width * 0.25),
    top: Math.round(size.height * (pinning ? 0.6 : 0.25)),
    bottom: Math.round(size.height * (pinning ? 0.25 : 0.04)),
  };
}

// Bottom edge is also the gravity floor. With edge pinning off the floor sits
// at the small 0.04h margin, so require dragging past it (one tolerance)
// rather than docking a pet that merely rests at the bottom.
function bottomSnapOverhang(size) {
  const mBot = getSnapMargins(size).bottom;
  return mBot > SNAP_TOLERANCE ? mBot - SNAP_TOLERANCE : mBot + SNAP_TOLERANCE;
}

// Peek slides the window inward along the edge normal: left/top use +,
// right/bottom use -.
function peekOffset(edge = miniEdge) {
  return edge === "left" || edge === "top" ? PEEK_OFFSET : -PEEK_OFFSET;
}

function miniPeekIn() {
  const base = miniSnap || { x: currentMiniX, y: ctx.win.getBounds().y };
  if (isVerticalEdge()) animateWindowY(base.y + peekOffset(), 200);
  else animateWindowX(base.x + peekOffset(), 200);
}

function miniPeekOut() {
  const base = miniSnap;
  if (!base) return;
  if (isVerticalEdge()) animateWindowY(base.y, 200);
  else animateWindowX(base.x, 200);
}

function cancelMiniTransition() {
  miniTransitioning = false;
  if (miniTransitionTimer) { clearTimeout(miniTransitionTimer); miniTransitionTimer = null; }
  if (peekAnimTimer) { clearTimeout(peekAnimTimer); peekAnimTimer = null; }
  isAnimating = false;
}

function _getSize() {
  return ctx.getCurrentPixelSize ? ctx.getCurrentPixelSize() : ctx.SIZES[ctx.currentSize];
}

function checkMiniModeSnap() {
  if (miniMode) return;
  const bounds = ctx.win.getBounds();
  const size = _getSize();
  const margins = getSnapMargins(size);
  const centerX = bounds.x + size.width / 2;
  const centerY = bounds.y + size.height / 2;
  let best = null;
  for (const d of screen.getAllDisplays()) {
    const wa = d.workArea;
    if (!wa) continue;
    // Test rect overlap rather than centre containment: the top overhang can
    // put the window centre above the work area edge.
    if (bounds.x >= wa.x + wa.width || bounds.x + bounds.width <= wa.x) continue;
    if (bounds.y >= wa.y + wa.height || bounds.y + bounds.height <= wa.y) continue;
    const candidates = [];
    if (bounds.x <= wa.x - margins.side + SNAP_TOLERANCE) {
      candidates.push({ edge: "left", dist: centerX - wa.x });
    }
    if (bounds.x >= wa.x + wa.width - size.width + margins.side - SNAP_TOLERANCE) {
      candidates.push({ edge: "right", dist: wa.x + wa.width - centerX });
    }
    if (bounds.y <= wa.y - margins.top + SNAP_TOLERANCE) {
      candidates.push({ edge: "top", dist: centerY - wa.y });
    }
    if (bounds.y >= wa.y + wa.height - size.height + bottomSnapOverhang(size)) {
      candidates.push({ edge: "bottom", dist: wa.y + wa.height - centerY });
    }
    for (const candidate of candidates) {
      if (!best || candidate.dist < best.dist) best = { ...candidate, wa };
    }
  }
  if (best) enterMiniMode(best.wa, false, best.edge);
}

function enterMiniMode(wa, viaMenu, edge) {
  if (miniMode && !viaMenu) return;
  const bounds = ctx.win.getBounds();
  if (!viaMenu) {
    preMiniX = bounds.x;
    preMiniY = bounds.y;
  }
  miniMode = true;
  if (edge) miniEdge = normalizeEdge(edge);
  const size = _getSize();
  const rect = calcDockRect(wa, size, miniEdge, bounds);
  miniSnap = rect;
  currentMiniX = rect.x;

  ctx.stopWakePoll();

  ctx.sendToRenderer("mini-mode-change", true, miniEdge);
  ctx.sendToHitWin("hit-state-sync", { miniMode: true });
  miniTransitioning = true;
  ctx.buildContextMenu();
  ctx.buildTrayMenu();

  const enterSvgState = ctx.doNotDisturb ? "mini-enter-sleep" : "mini-enter";

  if (viaMenu) {
    const displays = screen.getAllDisplays();
    let jumpX = bounds.x, jumpY = bounds.y;
    if (miniEdge === "right") {
      let maxRight = 0;
      for (const d of displays) maxRight = Math.max(maxRight, d.bounds.x + d.bounds.width);
      jumpX = maxRight;
    } else if (miniEdge === "left") {
      let minLeft = Infinity;
      for (const d of displays) minLeft = Math.min(minLeft, d.bounds.x);
      jumpX = minLeft - size.width;
    } else if (miniEdge === "bottom") {
      let maxBottom = 0;
      for (const d of displays) maxBottom = Math.max(maxBottom, d.bounds.y + d.bounds.height);
      jumpY = maxBottom;
    } else {
      let minTop = Infinity;
      for (const d of displays) minTop = Math.min(minTop, d.bounds.y);
      jumpY = minTop - size.height;
    }
    animateWindowParabola(jumpX, jumpY, JUMP_DURATION, () => {
      ctx.applyState(enterSvgState);
      miniTransitionTimer = setTimeout(() => {
        miniSnap = rect;
        currentMiniX = rect.x;
        ctx.win.setBounds(rect);
        miniTransitionTimer = setTimeout(() => {
          miniTransitioning = false;
          ctx.applyState(ctx.doNotDisturb ? "mini-sleep" : "mini-idle");
        }, 3200);
      }, 300);
    });
  } else {
    if (isVerticalEdge()) animateWindowY(rect.y, 100);
    else animateWindowX(rect.x, 100);
    ctx.applyState(enterSvgState);
    miniTransitionTimer = setTimeout(() => {
      miniTransitioning = false;
      ctx.applyState(ctx.doNotDisturb ? "mini-sleep" : "mini-idle");
    }, 3200);
  }
}

function exitMiniMode() {
  if (!miniMode) return;
  cancelMiniTransition();
  // Keep miniMode = true and miniTransitioning = true during exit parabola.
  // This blocks ALL paths that check miniMode (always-on-top-changed,
  // display-metrics-changed, move-window-by, checkMiniModeSnap, etc.)
  // from interfering with the animation. Both flags clear in onDone.
  miniTransitioning = true;
  miniSnap = null;
  miniSleepPeeked = false;
  miniPeeked = false;

  const size = _getSize();
  const clamped = ctx.clampToScreen(preMiniX, preMiniY, size.width, size.height);
  const wa = ctx.getNearestWorkArea(clamped.x + size.width / 2, clamped.y + size.height / 2);
  const margins = getSnapMargins(size);
  // Prevent immediate re-snap on any of the four edges.
  const leftThreshold = wa.x - margins.side + SNAP_TOLERANCE;
  const rightThreshold = wa.x + wa.width - size.width + margins.side - SNAP_TOLERANCE;
  const topThreshold = wa.y - margins.top + SNAP_TOLERANCE;
  const bottomThreshold = wa.y + wa.height - size.height + bottomSnapOverhang(size);
  if (clamped.x >= rightThreshold) clamped.x = rightThreshold - 100;
  if (clamped.x <= leftThreshold) clamped.x = leftThreshold + 100;
  if (clamped.y <= topThreshold) clamped.y = topThreshold + 100;
  if (clamped.y >= bottomThreshold) clamped.y = bottomThreshold - 100;

  animateWindowParabola(clamped.x, clamped.y, JUMP_DURATION, () => {
    miniMode = false;
    miniTransitioning = false;
    ctx.sendToRenderer("mini-mode-change", false);
    ctx.sendToHitWin("hit-state-sync", { miniMode: false });
    ctx.buildContextMenu();
    ctx.buildTrayMenu();
    if (ctx.doNotDisturb) {
      ctx.doNotDisturb = false;
      ctx.sendToRenderer("dnd-change", false);
      ctx.sendToHitWin("hit-state-sync", { dndEnabled: false });
      ctx.buildContextMenu();
      ctx.buildTrayMenu();
      ctx.applyState("waking");
    } else {
      const resolved = ctx.resolveDisplayState();
      ctx.applyState(resolved, ctx.getSvgOverride(resolved));
    }
  });
}

function enterMiniViaMenu() {
  const bounds = ctx.win.getBounds();
  const size = _getSize();
  const wa = ctx.getNearestWorkArea(bounds.x + size.width / 2, bounds.y + size.height / 2);

  // Auto-detect the nearest of the four edges to the pet center.
  const centerX = bounds.x + size.width / 2;
  const centerY = bounds.y + size.height / 2;
  const edge = [
    { edge: "left", d: centerX - wa.x },
    { edge: "right", d: wa.x + wa.width - centerX },
    { edge: "top", d: centerY - wa.y },
    { edge: "bottom", d: wa.y + wa.height - centerY },
  ].reduce((best, cur) => (cur.d < best.d ? cur : best)).edge;
  miniEdge = edge;

  preMiniX = bounds.x;
  preMiniY = bounds.y;
  miniTransitioning = true;

  // Send edge before crabwalk so CSS flip applies before animation starts
  ctx.sendToRenderer("mini-mode-change", true, edge);
  ctx.sendToHitWin("hit-state-sync", { miniMode: true });

  ctx.applyState("mini-crabwalk");

  // Walk to the drag-snap limit on that edge (sides walk along X, vertical
  // edges slide the window along Y) before the menu jump takes over.
  const margins = getSnapMargins(size);
  const vertical = isVerticalEdge(edge);
  const targetX = edge === "right"
    ? wa.x + wa.width - size.width + margins.side
    : wa.x - margins.side;
  const targetY = edge === "bottom"
    ? wa.y + wa.height - size.height + margins.bottom
    : wa.y - margins.top;
  const walkDist = vertical ? Math.abs(bounds.y - targetY) : Math.abs(bounds.x - targetX);
  const walkDuration = walkDist / CRABWALK_SPEED;
  if (vertical) animateWindowY(targetY, walkDuration);
  else animateWindowX(targetX, walkDuration);

  miniTransitionTimer = setTimeout(() => {
    enterMiniMode(wa, true, edge);
  }, walkDuration + 50);
}

function handleDisplayChange() {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  if (!miniMode) return;
  const size = _getSize();
  const bounds = ctx.win.getBounds();
  const ref = miniSnap || { x: currentMiniX, y: bounds.y };
  const wa = ctx.getNearestWorkArea(ref.x + size.width / 2, ref.y + size.height / 2);
  const rect = calcDockRect(wa, size, miniEdge, ref);
  miniSnap = rect;
  currentMiniX = rect.x;
  ctx.win.setBounds(rect);
}

function handleResize(sizeKey) {
  const size = ctx.SIZES[sizeKey] || _getSize();
  if (!miniMode) return false;
  const bounds = ctx.win.getBounds();
  const ref = miniSnap || bounds;
  const wa = ctx.getNearestWorkArea(ref.x + size.width / 2, ref.y + size.height / 2);
  const rect = calcDockRect(wa, size, miniEdge, ref);
  miniSnap = rect;
  currentMiniX = rect.x;
  ctx.win.setBounds(rect);
  return true;
}

function restoreFromPrefs(prefs, size) {
  preMiniX = prefs.preMiniX || 0;
  preMiniY = prefs.preMiniY || 0;
  miniEdge = normalizeEdge(prefs.miniEdge);
  const ref = { x: prefs.x, y: prefs.y };
  const wa = ctx.getNearestWorkArea(prefs.x + size.width / 2, prefs.y + size.height / 2);
  const rect = calcDockRect(wa, size, miniEdge, ref);
  miniSnap = rect;
  currentMiniX = rect.x;
  miniMode = true;
  return { x: rect.x, y: rect.y };
}

function getMiniMode() { return miniMode; }

// The pet is hidden because a fullscreen app owns the foreground (#935). This
// is a display-only override: it never touches the user's Hide Pet flag, and
// when fullscreen ends the pet comes back exactly as it was.
function setFullscreenAutoHidden(hidden) {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const next = !!hidden;
  if (next) {
    if (miniMode) return;
    ctx.win.hide();
    if (ctx.hitWin && !ctx.hitWin.isDestroyed()) ctx.hitWin.hide();
    return;
  }
  // Restore only if the pet is not otherwise hidden; `petHidden` is the user's
  // own switch, which this override must not undo.
  if (ctx.petHidden) return;
  ctx.win.showInactive();
  if (ctx.hitWin && !ctx.hitWin.isDestroyed()) ctx.hitWin.showInactive();
}
function getMiniEdge() { return miniEdge; }
function getMiniTransitioning() { return miniTransitioning; }
function getMiniSleepPeeked() { return miniSleepPeeked; }
function setMiniSleepPeeked(v) { miniSleepPeeked = v; }
function getMiniPeeked() { return miniPeeked; }
function setMiniPeeked(v) { miniPeeked = v; }
function getIsAnimating() { return isAnimating; }
function getPreMiniX() { return preMiniX; }
function getPreMiniY() { return preMiniY; }
function getCurrentMiniX() { return currentMiniX; }
function getMiniSnap() { return miniSnap; }

function cleanup() {
  if (miniTransitionTimer) { clearTimeout(miniTransitionTimer); miniTransitionTimer = null; }
  if (peekAnimTimer) { clearTimeout(peekAnimTimer); peekAnimTimer = null; }
}

return {
  enterMiniMode, exitMiniMode, enterMiniViaMenu,
  miniPeekIn, miniPeekOut, checkMiniModeSnap, cancelMiniTransition,
  animateWindowX, animateWindowY, animateWindowParabola,
  refreshTheme,
  handleDisplayChange, handleResize, restoreFromPrefs,
  getMiniMode, getMiniEdge, getMiniTransitioning, getMiniSleepPeeked, setMiniSleepPeeked, getMiniPeeked, setMiniPeeked,
  setFullscreenAutoHidden,
  getIsAnimating, getPreMiniX, getPreMiniY, getCurrentMiniX, getMiniSnap,
  get MINI_OFFSET_RATIO() { return MINI_OFFSET_RATIO; },
  PEEK_OFFSET,
  cleanup,
};

};
