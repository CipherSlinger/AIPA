/**
 * pet-chat-panel.js — the chat panel, hosted in the pet menu.
 *
 * Contract AD/AC. This is "talk, read and answer": a turn that asks a
 * permission question, a plan approval or a user-input question can now finish
 * here instead of blocking until AIPA is opened. It renders:
 *   - user and assistant messages, newest at the bottom;
 *   - streaming assistant text with fenced code blocks preserved verbatim
 *     (there is no Markdown pipeline: prose is pre-wrapped text, fences become
 *     <pre> blocks, everything else is literal);
 *   - tool calls as one quiet line each: "running <tool>" → "used <tool>",
 *     never a card, with a collapsed one-line result preview beneath the line
 *     that expands to the full text (binary output is a placeholder, not
 *     mojibake);
 *   - file diffs as collapsed cards (path, +added/−removed) that expand to the
 *     unified diff in monospace, read-only, with an edit permission card placed
 *     after the diff it refers to;
 *   - three compact answer cards, appended in conversation order: a permission
 *     request (允许 / 始终允许 / 拒绝), a question (single choice, multi choice,
 *     free text) and a plan approval (批准 / 驳回). Every decision goes through
 *     `window.petChatAPI.respond*`, which invokes the same main-process handler
 *     the renderer's own card uses; 始终允许 goes through `respondPermissionAlways`,
 *     so main writes the standing rule and answers with the engine's
 *     standing-allow decision. A request the server settled elsewhere
 *     collapses to "resolved elsewhere" and sends nothing.
 *
 * What this panel still deliberately does NOT do (the honest boundary):
 *   - no Markdown beyond fenced code blocks;
 *   - no file editing, applying or re-running: results and diffs are previews;
 *   - no terminal, no @-mentions, no attachments;
 *   - no model/persona pickers, no session management.
 *
 * The bridge is the renderer's own: `window.petChatAPI` sends through the same
 * main-process send path, subscribes to a narrow event set and exposes the
 * answer methods (respondPermission, respondPermissionAlways, respondElicitation,
 * respondPlanApproval). This module owns no engine and opens no files.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Chat">
    <header class="head">
      <span class="eyebrow" id="eyebrow">CHAT</span>
      <span class="session-pill" id="sessionPill" data-new="true">NEW</span>
      <span class="spacer"></span>
      <button class="ghost new-session" id="newSessionBtn" type="button">New session</button>
    </header>
    <div class="body" id="body">
      <div class="list" id="list" role="log" aria-live="polite"></div>
      <div class="empty" id="empty" hidden>
        <div class="empty-box">
          <span class="empty-title" id="emptyTitle"></span>
          <span class="empty-sub" id="emptySub"></span>
        </div>
      </div>
    </div>
    <!-- The engine's live plan. It sits above the composer because it is the
         work the turn is doing, not a message in the conversation. It is
         rendered from the live planUpdated event only; the task desk reads
         the persisted snapshot and is a separate surface. -->
    <div class="plan-card" id="planCard" hidden>
      <button class="plan-head" id="planHead" type="button" aria-expanded="true">
        <span class="plan-eyebrow" id="planEyebrow">PLAN</span>
        <span class="plan-count" id="planCount"></span>
        <span class="plan-current" id="planCurrent"></span>
        <span class="plan-chev" id="planChev" aria-hidden="true">▾</span>
      </button>
      <ol class="plan-steps" id="planSteps"></ol>
    </div>
    <div class="composer" id="composer">
      <div class="composer-field">
        <textarea id="input" rows="2" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
        <button class="send" id="sendBtn" type="button">Send</button>
        <button class="stop" id="stopBtn" type="button" hidden>Stop</button>
      </div>
      <div class="composer-line">
        <span class="composer-hint" id="composerHint"></span>
        <span class="spacer"></span>
        <span class="composer-count" id="composerCount" aria-hidden="true"></span>
      </div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "CHAT",
      sessionContinue: "CONTINUE",
      sessionNew: "NEW",
      newSession: "New session",
      placeholder: "Message AIPA…",
      send: "Send",
      stop: "Stop",
      stopping: "Stopping…",
      composerHint: "Enter to send · Shift+Enter for a new line",
      readOnly: "Talk & answer · results and diffs are read-only",
      cannotAnswerHere: "This request can't be answered here.",
      emptyTitle: "Start a conversation",
      emptySub: "The turn runs in AIPA's own conversation, so it is here when you reopen this panel.",
      loading: "Loading the conversation…",
      loadFailed: "Could not load the conversation.",
      sendFailed: "The turn could not start.",
      turnFailed: "The turn failed.",
      stopped: "Stopped.",
      connectionClosed: "The engine connection closed.",
      engineUnavailable: "No signed-in engine. Add a key in Settings.",
      engineProbeFailed: "Could not check the engine. Open Settings.",
      runningTool: "running {name}",
      usedTool: "used {name}",
      you: "YOU",
      assistant: "AIPA",
      allow: "Allow",
      alwaysAllow: "Always allow",
      deny: "Deny",
      permissionNeeded: "PERMISSION",
      permissionDetail: "This turn needs your approval to continue.",
      alwaysAllowHint: "Allows this request and remembers the same tool/command for future turns.",
      alwaysDeny: "Always deny",
      alwaysDenyHint: "Denies this request and remembers the same tool/command for future turns.",
      questionNeeded: "QUESTION · {name}",
      planNeeded: "PLAN APPROVAL",
      planFrom: "From {name}",
      submit: "Submit",
      decline: "Decline",
      approve: "Approve",
      reject: "Reject",
      yes: "Yes",
      no: "No",
      other: "Other",
      freeText: "Your answer…",
      secretText: "Secret answer…",
      answerRequired: "Answer every question first",
      multiHint: "Pick one or more",
      resolvedElsewhere: "Resolved elsewhere",
      staleNotice: "The engine may have moved on. This request can no longer be answered here.",
      requestExpired: "Timed out",
      requestEnded: "Request ended",
      answeredAllowed: "Allowed",
      answeredDenied: "Denied",
      answeredAccepted: "Answer sent",
      answeredDeclined: "Declined",
      answeredApproved: "Approved",
      answeredRejected: "Rejected",
      sending: "Sending…",
      answerFailed: "The answer could not be sent.",
      answerFirst: "Answer the request above to continue",
      answersNeeded: "{n} requests are waiting for an answer",
      openUrlHint: "Open this link in your browser to finish the sign-in.",
      showAllLines: "Show all {n} lines",
      showLess: "Show less",
      showResult: "Show result",
      hideResult: "Hide result",
      resultEmpty: "No output",
      resultTruncated: "… {n} more lines not shown",
      resultBinary: "Binary output ({n} bytes) — not shown",
      resultImage: "Image output — not shown here",
      showDiff: "Show diff",
      hideDiff: "Hide diff",
      turnChanges: "Turn changes",
      diffTruncated: "… diff truncated by the engine",
      freshBusy: "Finish or stop the current turn before starting this task.",
      // Live plan checklist above the composer. The numeric `2/5` is
      // locale-neutral; these are the words around it.
      planLabel: "PLAN",
      planStepDone: "Done",
      planStepCurrent: "In progress",
      planStepPending: "Pending",
      planShow: "Show the plan",
      planHide: "Hide the plan",
      planFeedback: "Optional rejection feedback…",
    },
    zh: {
      eyebrow: "对话",
      sessionContinue: "继续",
      sessionNew: "新会话",
      newSession: "新会话",
      placeholder: "给 AIPA 发消息…",
      send: "发送",
      stop: "停止",
      stopping: "正在停止…",
      composerHint: "Enter 发送 · Shift+Enter 换行",
      readOnly: "对话与回答 · 结果与差异只读",
      cannotAnswerHere: "此请求无法在这里回答。",
      emptyTitle: "开始一段对话",
      emptySub: "这一轮在 AIPA 自己的会话里运行，重新打开面板时也会在这里。",
      loading: "正在载入会话…",
      loadFailed: "无法载入会话。",
      sendFailed: "这一轮没能开始。",
      turnFailed: "这一轮失败了。",
      stopped: "已停止。",
      connectionClosed: "引擎连接已断开。",
      engineUnavailable: "没有已登录的引擎。请在设置中添加密钥。",
      engineProbeFailed: "无法检查引擎。请打开设置。",
      runningTool: "正在运行 {name}",
      usedTool: "已使用 {name}",
      you: "你",
      assistant: "AIPA",
      allow: "允许",
      alwaysAllow: "始终允许",
      deny: "拒绝",
      permissionNeeded: "需要授权",
      permissionDetail: "这一轮需要你确认后才能继续。",
      alwaysAllowHint: "批准本次请求，并记住这个工具/命令，以后自动允许。",
      alwaysDeny: "始终拒绝",
      alwaysDenyHint: "拒绝本次请求，并记住这个工具/命令，以后自动拒绝。",
      questionNeeded: "提问 · {name}",
      planNeeded: "需要批准计划",
      planFrom: "来自 {name}",
      submit: "提交",
      decline: "拒绝回答",
      approve: "批准",
      reject: "驳回",
      yes: "是",
      no: "否",
      other: "其他",
      freeText: "你的回答…",
      secretText: "私密回答…",
      answerRequired: "请先回答所有问题",
      multiHint: "可多选",
      resolvedElsewhere: "已在别处处理",
      staleNotice: "引擎可能已经越过这个请求，无法再从这里回答。",
      requestExpired: "已超时",
      requestEnded: "请求已结束",
      answeredAllowed: "已允许",
      answeredDenied: "已拒绝",
      answeredAccepted: "已提交回答",
      answeredDeclined: "已拒绝回答",
      answeredApproved: "已批准",
      answeredRejected: "已驳回",
      sending: "正在发送…",
      answerFailed: "回答未能送达。",
      answerFirst: "先回答上面的请求再继续",
      answersNeeded: "还有 {n} 个请求等待回答",
      openUrlHint: "请在浏览器中打开下面的链接完成登录。",
      showAllLines: "展开全部 {n} 行",
      showLess: "收起",
      showResult: "展开结果",
      hideResult: "收起结果",
      resultEmpty: "无输出",
      resultTruncated: "… 还有 {n} 行未显示",
      resultBinary: "二进制输出（{n} 字节），不显示",
      resultImage: "图片输出，不在此显示",
      showDiff: "展开差异",
      hideDiff: "收起差异",
      turnChanges: "本轮改动",
      diffTruncated: "… 差异已被引擎截断",
      freshBusy: "请先完成或停止当前这一轮，再开始这个任务。",
      planLabel: "计划",
      planStepDone: "已完成",
      planStepCurrent: "进行中",
      planStepPending: "待开始",
      planShow: "展开计划",
      planHide: "收起计划",
      planFeedback: "可选的驳回说明…",
    },
    ko: {
      eyebrow: "대화",
      sessionContinue: "계속",
      sessionNew: "새 대화",
      newSession: "새 대화",
      placeholder: "AIPA에 메시지…",
      send: "보내기",
      stop: "중지",
      stopping: "중지 중…",
      composerHint: "Enter 전송 · Shift+Enter 줄바꿈",
      readOnly: "대화와 응답 · 결과와 변경은 읽기 전용",
      cannotAnswerHere: "이 요청은 여기에서 답할 수 없습니다.",
      emptyTitle: "대화를 시작하세요",
      emptySub: "턴은 AIPA의 대화에서 실행되므로 이 패널을 다시 열 때도 여기에 있습니다.",
      loading: "대화를 불러오는 중…",
      loadFailed: "대화를 불러오지 못했습니다.",
      sendFailed: "턴을 시작하지 못했습니다.",
      turnFailed: "턴이 실패했습니다.",
      stopped: "중지됨.",
      connectionClosed: "엔진 연결이 종료되었습니다.",
      engineUnavailable: "로그인된 엔진이 없습니다. 설정에서 키를 추가하세요.",
      engineProbeFailed: "엔진을 확인하지 못했습니다. 설정을 여세요.",
      runningTool: "실행 중 {name}",
      usedTool: "사용함 {name}",
      you: "나",
      assistant: "AIPA",
      allow: "허용",
      alwaysAllow: "항상 허용",
      deny: "거부",
      permissionNeeded: "권한 승인 필요",
      permissionDetail: "계속하려면 승인이 필요합니다.",
      alwaysAllowHint: "이번 요청을 승인하고 같은 도구/명령을 다음에도 자동으로 허용합니다.",
      alwaysDeny: "항상 거부",
      alwaysDenyHint: "이번 요청을 거부하고 같은 도구/명령을 다음에도 자동으로 거부합니다.",
      questionNeeded: "질문 · {name}",
      planNeeded: "계획 승인 필요",
      planFrom: "보낸 곳: {name}",
      submit: "제출",
      decline: "거절",
      approve: "승인",
      reject: "반려",
      yes: "예",
      no: "아니오",
      other: "기타",
      freeText: "답변…",
      secretText: "비밀 답변…",
      answerRequired: "모든 질문에 먼저 답하세요",
      multiHint: "하나 이상 선택",
      resolvedElsewhere: "다른 곳에서 처리됨",
      staleNotice: "엔진이 이미 이 요청을 넘겼을 수 있어 여기서 답할 수 없습니다.",
      requestExpired: "시간 초과",
      requestEnded: "요청 종료됨",
      answeredAllowed: "허용됨",
      answeredDenied: "거부됨",
      answeredAccepted: "답변 전송됨",
      answeredDeclined: "거절됨",
      answeredApproved: "승인됨",
      answeredRejected: "반려됨",
      sending: "전송 중…",
      answerFailed: "답변을 보내지 못했습니다.",
      answerFirst: "계속하려면 위 요청에 먼저 답하세요",
      answersNeeded: "보내기 전에 {n}개의 답변이 필요합니다",
      openUrlHint: "로그인을 마치려면 브라우저에서 아래 링크를 여세요.",
      showAllLines: "전체 {n}줄 보기",
      showLess: "접기",
      showResult: "결과 펼치기",
      hideResult: "결과 접기",
      resultEmpty: "출력 없음",
      resultTruncated: "… {n}줄 더 표시되지 않음",
      resultBinary: "바이너리 출력({n} 바이트) — 표시하지 않음",
      resultImage: "이미지 출력 — 여기서 표시하지 않음",
      showDiff: "변경 펼치기",
      hideDiff: "변경 접기",
      turnChanges: "이번 턴 변경",
      diffTruncated: "… 엔진이 변경 내용을 잘랐습니다",
      freshBusy: "이 작업을 시작하려면 현재 턴을 끝내거나 중지하세요.",
      planLabel: "계획",
      planStepDone: "완료",
      planStepCurrent: "진행 중",
      planStepPending: "대기 중",
      planShow: "계획 펼치기",
      planHide: "계획 접기",
      planFeedback: "선택적 반려 사유…",
    },
  };

  // The hosted window's ceiling is 620px; the panel asks for the content that
  // reaches it (620 - PANEL_TOP - PANEL_BOTTOM = 594) so a conversation has room
  // to breathe while the menu's own geometry still owns the clamp.
  var CHAT_CONTENT_MIN = 594;
  // A tool result is a preview, not a transcript: the collapsed line is one
  // clipped line, and the expanded block stops at 400 lines with an explicit
  // "not shown" line instead of growing without bound.
  var RESULT_PREVIEW_CHARS = 160;
  var RESULT_MAX_LINES = 400;
  // A reveal directive names one conversation; the same safe id shape main's
  // directive sanitizer and the session store accept.
  var SESSION_DIRECTIVE_ID_RE = /^[A-Za-z0-9_-]{1,300}$/;

  function mount(host, options) {
    var hostOptions = options || {};
    // AG: the one-shot instruction from this open. `fresh` starts a new
    // conversation; `cwd` roots it in the task folder and `prefill` fills the
    // composer without sending. An older host that sends none boots exactly as
    // before.
    var directive = hostOptions.directive && typeof hostOptions.directive === "object"
      ? hostOptions.directive
      : null;
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-chat-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.petChatAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var sessionPill = sh.getElementById("sessionPill");
    var newSessionBtn = sh.getElementById("newSessionBtn");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var emptyTitle = sh.getElementById("emptyTitle");
    var emptySub = sh.getElementById("emptySub");
    var composer = sh.getElementById("composer");
    var input = sh.getElementById("input");
    var sendBtn = sh.getElementById("sendBtn");
    var stopBtn = sh.getElementById("stopBtn");
    var composerHint = sh.getElementById("composerHint");
    var composerCount = sh.getElementById("composerCount");
    var footNote = sh.getElementById("footNote");
    var planCard = sh.getElementById("planCard");
    var planHead = sh.getElementById("planHead");
    var planEyebrow = sh.getElementById("planEyebrow");
    var planCount = sh.getElementById("planCount");
    var planCurrent = sh.getElementById("planCurrent");
    var planChev = sh.getElementById("planChev");
    var planStepsEl = sh.getElementById("planSteps");

    var state = {
      closing: false,
      booted: false,
      running: false,
      stopping: false,
      // "新会话" was chosen: the next prompt starts a fresh thread and asks
      // main to forget the followed conversation.
      pendingNew: false,
      // A task dispatch's folder for the fresh thread. Main re-validates it;
      // this only says which folder the panel's next send should ask for.
      turnCwd: "",
      // The task this conversation was opened for (a fresh task start), so
      // main can run the turn as the task's department agent and link the
      // resulting session. Empty for ordinary chats.
      turnTaskId: "",
      sessionId: "",
      engine: { available: true, kind: "codex" },
      messages: [],
      // Answer requests that are still drawn in the conversation, in arrival
      // order. They are conversation content like a message: they decide the
      // empty state, the composer lock and what an external resolution retires.
      answers: [],
      // File diffs the engine has reported this conversation. They are
      // conversation content like a message or an answer card: read-only and
      // painted in arrival order.
      diffs: [],
      // A request main kept while this menu was closed, handed over by
      // `pet-chat:history`. Consumed once by the boot paint.
      pendingSeed: null,
      current: null,
      errorNotice: null,
      infoNotice: null,
      // A result already arrived for the current turn; a following processExit
      // must not report a second failure.
      sawResult: false,
      // Stop was pressed for this turn; a late error is "stopped", not a failure.
      cancelled: false,
      stopTimer: null,
      renderFrame: 0,
      heightFrame: 0,
      // Follow the tail until the user deliberately scrolls up. A programmatic
      // scroll must not count as that choice.
      userScrolled: false,
      programmaticScroll: false,
      unsub: null,
      // The live plan checklist above the composer. It is rendered from the
      // engine's `planUpdated` event only and is never persisted here; a task
      // desk reads main's snapshot instead. `collapsed` survives updates
      // within one turn and resets when a new plan opens.
      plan: null,
      // A reveal can ask for another conversation while a history read is in
      // flight. The token makes the newest request win and drops stale answers.
      loadToken: 0,
      sessionLoading: false,
    };
    var observer = null;

    function lang() {
      var code = (document.documentElement.lang || "en").toLowerCase();
      if (code.indexOf("zh") === 0) return "zh";
      if (code.indexOf("ko") === 0) return "ko";
      return "en";
    }
    function t() { return STRINGS[lang()] || STRINGS.en; }
    function fmt(template, values) {
      var out = String(template || "");
      for (var key in values) {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
          out = out.split("{" + key + "}").join(String(values[key]));
        }
      }
      return out;
    }
    function asArray(value) { return Array.isArray(value) ? value : []; }
    function isObject(value) { return !!value && typeof value === "object"; }

    // ── History normalization ────────────────────────────────────────────────
    // `session:load` returns Claude-shaped entries for both engines:
    // `{ type:'user'|'assistant', message:{ role, content }, timestamp }`, where
    // content is a string or an array of text/tool_use/tool_result blocks.
    // Only text and tool_use are painted; a tool_result-only user entry is
    // skipped (the issuing assistant card is not a card here).
    function textOfBlock(block) {
      if (typeof block === "string") return block;
      if (isObject(block) && typeof block.text === "string") return block.text;
      return "";
    }
    // The engine prepends the app's system envelope to the first prompt of a
    // session. It is context for the model, not something the user typed, so
    // a restored bubble must not show it. Only leading blocks are stripped:
    // the same tag mentioned later in a message is the user's own text.
    function stripSystemContext(text) {
      if (typeof text !== "string") return text;
      var out = text;
      while (true) {
        var match = /^\s*<system_context>[\s\S]*?<\/system_context>/.exec(out);
        if (!match) break;
        out = out.slice(match[0].length);
      }
      return out.replace(/^\s+/, "");
    }
    function normalizeEntry(entry) {
      if (!isObject(entry)) return null;
      var message = isObject(entry.message) ? entry.message : null;
      var role = entry.type === "user" ? "user" : entry.type === "assistant" ? "assistant" : (message && message.role);
      if (role !== "user" && role !== "assistant") return null;
      var content = message && message.content !== undefined ? message.content : entry.content;
      if (typeof content === "string") {
        if (!content.trim()) return null;
        if (role === "user") {
          var plain = stripSystemContext(content);
          return plain.trim() ? { role: "user", text: plain } : null;
        }
        return { role: "assistant", parts: [{ type: "text", text: content }] };
      }
      if (!Array.isArray(content)) return null;
      if (role === "user") {
        var pieces = [];
        for (var i = 0; i < content.length; i++) {
          if (isObject(content[i]) && content[i].type === "text") {
            var value = textOfBlock(content[i]);
            if (value) pieces.push(value);
          }
        }
        var userText = stripSystemContext(pieces.join("\n"));
        return userText.trim() ? { role: "user", text: userText } : null;
      }
      var parts = [];
      for (var j = 0; j < content.length; j++) {
        var block = content[j];
        if (!isObject(block)) continue;
        if (block.type === "text") {
          var text = textOfBlock(block);
          if (text) parts.push({ type: "text", text: text });
        } else if (block.type === "tool_use") {
          parts.push({
            type: "tool",
            id: typeof block.id === "string" ? block.id : "",
            name: typeof block.name === "string" && block.name ? block.name : "tool",
            // History has the call; the matching result is in a later entry the
            // panel does not show, so the quiet line reads as "used".
            done: true,
          });
        }
      }
      return parts.length ? { role: "assistant", parts: parts } : null;
    }
    function normalizeHistory(messages) {
      var out = [];
      var rows = asArray(messages);
      for (var i = 0; i < rows.length; i++) {
        var row = normalizeEntry(rows[i]);
        if (row) out.push(row);
      }
      return out;
    }

    // ── Fenced code, verbatim ─────────────────────────────────────────────────
    // No Markdown pipeline. A line beginning with ``` toggles a code region; the
    // code text is copied exactly (including its own newlines). The closing
    // fence is the only thing dropped, because it is the marker, not the code.
    function splitFences(text) {
      var out = [];
      var buf = "";
      var code = false;
      var label = "";
      var lines = String(text || "").split("\n");
      for (var i = 0; i < lines.length; i++) {
        var fence = /^```(.*)$/.exec(lines[i]);
        if (fence) {
          if (buf || out.length === 0) {
            out.push({ code: code, text: buf, label: label });
            buf = "";
          }
          code = !code;
          label = code ? fence[1].trim() : "";
          continue;
        }
        buf += lines[i];
        if (i < lines.length - 1) buf += "\n";
      }
      out.push({ code: code, text: buf, label: label });
      return out;
    }
    function renderRich(container, text) {
      container.textContent = "";
      var parts = splitFences(text);
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (!part.text && !part.code) continue;
        if (part.code) {
          var wrap = document.createElement("div");
          wrap.className = "code-block";
          if (part.label) {
            var tag = document.createElement("span");
            tag.className = "code-lang";
            tag.textContent = part.label;
            wrap.appendChild(tag);
          }
          var pre = document.createElement("pre");
          pre.className = "code";
          var code = document.createElement("code");
          code.textContent = part.text;
          pre.appendChild(code);
          wrap.appendChild(pre);
          container.appendChild(wrap);
        } else {
          var prose = document.createElement("span");
          prose.className = "prose";
          prose.textContent = part.text;
          container.appendChild(prose);
        }
      }
    }

    // ── Tool results ──────────────────────────────────────────────────────────
    // A result is a read-only companion to its "used <tool>" line: the first
    // line collapsed, the full text behind a quiet toggle. Anything that does
    // not decode as text is a placeholder; the panel never paints mojibake.
    function byteLength(text) {
      try {
        if (typeof TextEncoder === "function") return new TextEncoder().encode(text).length;
      } catch (err) { /* fall through */ }
      return String(text || "").length;
    }
    // Shell output often carries ANSI colour codes. They are not text the user
    // can read, so drop the control sequences rather than paint stray escapes;
    // genuine binary data still trips `looksBinary` below.
    function stripControlSequences(text) {
      return String(text || "")
        .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
        .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
        .replace(/\u001b/g, "");
    }
    function looksBinary(text) {
      var value = String(text || "");
      if (!value) return false;
      var sample = value.length > 4096 ? value.slice(0, 4096) : value;
      var bad = 0;
      for (var i = 0; i < sample.length; i++) {
        var code = sample.charCodeAt(i);
        if (code === 0) return true;
        if ((code < 9) || (code > 13 && code < 32) || code === 0xfffd) bad++;
      }
      return bad / sample.length > 0.02;
    }
    function decodeResult(content) {
      var text = "";
      var images = 0;
      if (typeof content === "string") {
        text = content;
      } else if (Array.isArray(content)) {
        var pieces = [];
        for (var i = 0; i < content.length; i++) {
          var block = content[i];
          if (typeof block === "string") pieces.push(block);
          else if (isObject(block)) {
            if (block.type === "image") images++;
            else if (typeof block.text === "string") pieces.push(block.text);
          }
        }
        text = pieces.join("\n");
      } else if (typeof content === "number" || typeof content === "boolean") {
        text = String(content);
      } else if (isObject(content)) {
        try { text = JSON.stringify(content, null, 2); } catch (err) { text = String(content); }
      }
      text = stripControlSequences(text);
      return { text: text, images: images, binary: looksBinary(text) };
    }
    function toolResultPart(content, isError) {
      var decoded = decodeResult(content);
      return {
        text: decoded.text,
        images: decoded.images,
        binary: decoded.binary,
        isError: isError === true,
        expanded: false,
      };
    }
    function appendToolResult(container, part, message, key) {
      var result = part.result;
      if (!result) return;
      if (!result.text && !result.images) return;
      var wrap = make("div", "tool-result" + (result.isError ? " is-error" : ""));
      if (result.binary || (!result.text && result.images)) {
        var placeholder = result.binary
          ? fmt(t().resultBinary, { n: byteLength(result.text) })
          : t().resultImage;
        wrap.appendChild(make("div", "tool-result-preview is-binary", placeholder));
        container.appendChild(wrap);
        return;
      }
      var lines = result.text.split("\n");
      var firstLine = lines[0] || "";
      if (!firstLine.trim()) {
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].trim()) { firstLine = lines[i]; break; }
        }
      }
      firstLine = firstLine.trim();
      var previewText = firstLine
        ? (firstLine.length > RESULT_PREVIEW_CHARS ? firstLine.slice(0, RESULT_PREVIEW_CHARS) + "…" : firstLine)
        : t().resultEmpty;
      var head = make("div", "tool-result-head");
      var preview = make("span", "tool-result-preview", previewText);
      preview.title = previewText;
      head.appendChild(preview);
      var toggle = make("button", "tool-result-toggle", result.expanded ? "▾" : "▸");
      toggle.type = "button";
      toggle.setAttribute("data-result-key", key || "");
      toggle.setAttribute("aria-expanded", result.expanded ? "true" : "false");
      toggle.setAttribute("aria-label", result.expanded ? t().hideResult : t().showResult);
      toggle.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        result.expanded = !result.expanded;
        renderAssistant(message);
        // renderAssistant rebuilds the message body; put keyboard focus back on
        // the same toggle instead of dropping it to the document.
        var body = message._body;
        if (!body) return;
        var toggles = body.querySelectorAll(".tool-result-toggle");
        for (var ti = 0; ti < toggles.length; ti++) {
          if (toggles[ti].getAttribute("data-result-key") !== (key || "")) continue;
          try { toggles[ti].focus({ preventScroll: true }); } catch (err) { try { toggles[ti].focus(); } catch (err2) { /* gone */ } }
          break;
        }
      });
      head.appendChild(toggle);
      wrap.appendChild(head);
      if (result.expanded) {
        var shown = lines.length > RESULT_MAX_LINES ? lines.slice(0, RESULT_MAX_LINES) : lines;
        var body = make("div", "tool-result-body");
        body.appendChild(make("pre", "tool-result-pre", shown.join("\n")));
        if (lines.length > RESULT_MAX_LINES) {
          body.appendChild(make("div", "tool-result-more",
            fmt(t().resultTruncated, { n: lines.length - RESULT_MAX_LINES })));
        }
        wrap.appendChild(body);
      }
      container.appendChild(wrap);
    }

    // ── Diff cards ────────────────────────────────────────────────────────────
    // A patch is conversation content like a message: one collapsed card per
    // changed file, read-only. Nothing here applies, saves or re-runs an edit.
    function countDiffLines(diff) {
      var added = 0;
      var removed = 0;
      var lines = String(diff || "").split("\n");
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf("+++") === 0 || line.indexOf("---") === 0) continue;
        if (line.charAt(0) === "+") added++;
        else if (line.charAt(0) === "-") removed++;
      }
      return { added: added, removed: removed };
    }
    function pathFromGitLine(line) {
      var match = /\sb\/(.+)$/.exec(line);
      return match ? match[1].trim() : "";
    }
    function pathFromMarker(line) {
      var value = line.slice(4).trim();
      if (!value || value === "/dev/null") return "";
      if (value.indexOf("b/") === 0 || value.indexOf("a/") === 0) value = value.slice(2);
      return value;
    }
    function splitTurnDiff(diff) {
      var lines = String(diff || "").split("\n");
      var sections = [];
      var current = null;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf("diff --git ") === 0) {
          if (current) sections.push(current);
          current = { path: pathFromGitLine(line), lines: [] };
          continue;
        }
        if (!current) current = { path: "", lines: [] };
        current.lines.push(line);
        if (!current.path && line.indexOf("+++ ") === 0) current.path = pathFromMarker(line);
        else if (!current.path && line.indexOf("--- ") === 0) current.path = pathFromMarker(line);
      }
      if (current) sections.push(current);
      var out = [];
      for (var j = 0; j < sections.length; j++) {
        var text = sections[j].lines.join("\n");
        if (!text.trim()) continue;
        var stats = countDiffLines(text);
        out.push({
          path: sections[j].path || t().turnChanges,
          diff: text,
          added: stats.added,
          removed: stats.removed,
        });
      }
      return out;
    }
    function diffLineClass(line) {
      if (line.indexOf("@@") === 0) return "diff-line is-hunk";
      if (line.indexOf("diff --git") === 0 || line.indexOf("index ") === 0 ||
          line.indexOf("--- ") === 0 || line.indexOf("+++ ") === 0) return "diff-line is-meta";
      if (line.charAt(0) === "+") return "diff-line is-add";
      if (line.charAt(0) === "-") return "diff-line is-del";
      return "diff-line is-ctx";
    }
    function paintDiffBody(card) {
      var body = card._body;
      if (!body) return;
      body.textContent = "";
      var lines = String(card.diff || "").split("\n");
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        body.appendChild(make("div", diffLineClass(line), line === "" ? " " : line));
      }
      if (card.truncated) body.appendChild(make("div", "diff-truncated", t().diffTruncated));
    }
    function setDiffExpanded(card, open) {
      card.expanded = !!open;
      if (!card._body) return;
      card._body.hidden = !card.expanded;
      card._toggle.textContent = card.expanded ? "▾" : "▸";
      card._toggle.setAttribute("aria-expanded", card.expanded ? "true" : "false");
      card._toggle.setAttribute("aria-label", card.expanded ? t().hideDiff : t().showDiff);
      if (card.expanded) paintDiffBody(card);
    }
    function paintDiffCard(card) {
      if (!card._node) return;
      card._path.textContent = card.path || t().turnChanges;
      card._path.title = card.path || "";
      card._stats.textContent = "";
      card._stats.appendChild(make("span", "diff-stat is-add", "+" + card.added));
      card._stats.appendChild(make("span", "diff-stat is-del", "-" + card.removed));
      setDiffExpanded(card, card.expanded);
    }
    function buildDiffCardNode(card) {
      var node = make("div", "diff-card");
      node.setAttribute("role", "group");
      var head = make("div", "diff-head");
      var toggle = make("button", "diff-toggle", "▸");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", t().showDiff);
      head.appendChild(toggle);
      var pathEl = make("span", "diff-path", card.path || t().turnChanges);
      pathEl.title = card.path || "";
      head.appendChild(pathEl);
      var stats = make("span", "diff-stats");
      head.appendChild(stats);
      node.appendChild(head);
      var body = make("div", "diff-body");
      body.hidden = true;
      node.appendChild(body);
      card._node = node;
      card._head = head;
      card._path = pathEl;
      card._stats = stats;
      card._body = body;
      card._toggle = toggle;
      toggle.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        setDiffExpanded(card, !card.expanded);
      });
      head.addEventListener("click", function (event) {
        if (event.target === toggle) return;
        event.preventDefault();
        setDiffExpanded(card, !card.expanded);
      });
      return node;
    }
    function findDiffCard(key) {
      for (var i = 0; i < state.diffs.length; i++) {
        if (state.diffs[i].key === key) return state.diffs[i];
      }
      return null;
    }
    function latestEditPermissionNode(itemId, path) {
      var fallback = null;
      for (var i = state.answers.length - 1; i >= 0; i--) {
        var answer = state.answers[i];
        if (!answer.isEdit || !answer._node || answer._node.parentNode !== listEl) continue;
        // Prefer the approval that names the same item, then the same path.
        if (itemId && answer.editItemId && answer.editItemId === itemId) return answer._node;
        if (path && answer.editPath && answer.editPath === path) return answer._node;
        if (!fallback) fallback = answer._node;
      }
      return fallback;
    }
    function insertDiffNode(node, itemId, path) {
      // An edit approval must be read after the change it approves. The engine
      // usually sends the patch snapshot first, but that order is not promised
      // by the protocol, so a late diff is placed before the matching card (and,
      // failing that, before the most recent edit approval).
      var before = latestEditPermissionNode(itemId, path);
      if (before) listEl.insertBefore(node, before);
      else listEl.appendChild(node);
      listEl.hidden = false;
      emptyEl.hidden = true;
    }
    function upsertDiffCard(key, path, diff, truncated, turnId, source, itemId) {
      var card = findDiffCard(key);
      var stats = countDiffLines(diff);
      if (!card) {
        card = {
          key: key,
          path: path,
          diff: diff,
          added: stats.added,
          removed: stats.removed,
          truncated: truncated === true,
          turnId: turnId || "",
          source: source || "patch",
          expanded: false,
          _node: null,
          _head: null,
          _path: null,
          _stats: null,
          _body: null,
          _toggle: null,
        };
        state.diffs.push(card);
        card._node = buildDiffCardNode(card);
        insertDiffNode(card._node, itemId, path);
      } else {
        card.path = path;
        card.diff = diff;
        card.added = stats.added;
        card.removed = stats.removed;
        card.truncated = truncated === true;
        card.turnId = turnId || card.turnId;
      }
      paintDiffCard(card);
      return card;
    }
    function removeDiffCard(card) {
      if (!card) return;
      var index = state.diffs.indexOf(card);
      if (index !== -1) state.diffs.splice(index, 1);
      if (card._node && card._node.parentNode) card._node.parentNode.removeChild(card._node);
      card._node = null;
    }
    function removeTurnDiffCards(turnId) {
      if (!turnId) return;
      for (var i = state.diffs.length - 1; i >= 0; i--) {
        var card = state.diffs[i];
        if (card.source === "turn" && card.turnId === turnId) removeDiffCard(card);
      }
    }
    function applyPatchUpdate(payload) {
      var changes = Array.isArray(payload.changes) ? payload.changes : [];
      var turnId = typeof payload.turnId === "string" ? payload.turnId : "";
      var itemId = typeof payload.itemId === "string" ? payload.itemId : "";
      for (var i = 0; i < changes.length; i++) {
        var change = isObject(changes[i]) ? changes[i] : {};
        var path = typeof change.path === "string" ? change.path : "";
        var diff = typeof change.diff === "string" ? change.diff : "";
        if (!path || !diff) continue;
        // Per-file snapshots are authoritative; drop a same-turn aggregate card
        // so one edit is never painted twice.
        removeTurnDiffCards(turnId);
        upsertDiffCard("patch:" + itemId + ":" + path, path, diff,
          change.truncated === true, turnId, "patch", itemId);
      }
    }
    function hasPatchCardsForTurn(turnId) {
      if (!turnId) return false;
      for (var i = 0; i < state.diffs.length; i++) {
        if (state.diffs[i].source === "patch" && state.diffs[i].turnId === turnId) return true;
      }
      return false;
    }
    function applyTurnDiff(payload) {
      var diff = typeof payload.diff === "string" ? payload.diff : "";
      var turnId = typeof payload.turnId === "string" ? payload.turnId : "";
      if (!diff || hasPatchCardsForTurn(turnId)) return;
      var sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
      var files = splitTurnDiff(diff);
      var base = "turn:" + (turnId || sessionId || "turn");
      for (var i = 0; i < files.length; i++) {
        // Key by path, not position: a later snapshot may reorder or grow the
        // file list, and the same file must update its existing card.
        upsertDiffCard(base + ":" + files[i].path,
          files[i].path, files[i].diff, payload.truncated === true, turnId, "turn", "");
      }
    }

    // ── Message nodes ─────────────────────────────────────────────────────────
    function buildNoticeNode(message) {
      var node = document.createElement("div");
      node.className = "notice " + (message.kind || "info");
      var text = document.createElement("span");
      text.className = "notice-text";
      text.textContent = message.text || "";
      node.appendChild(text);
      message._textNode = text;
      return node;
    }
    function renderAssistant(message) {
      var body = message._body;
      if (!body) return;
      body.textContent = "";
      var parts = asArray(message.parts);
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (part.type === "text") {
          if (!part.text) continue;
          var text = document.createElement("div");
          text.className = "text-part";
          renderRich(text, part.text);
          body.appendChild(text);
        } else if (part.type === "tool") {
          var line = document.createElement("div");
          line.className = "tool-line " + (part.done ? "is-done" : "is-running");
          line.dataset.toolId = part.id || "";
          var dot = document.createElement("span");
          dot.className = "tool-dot";
          dot.setAttribute("aria-hidden", "true");
          var label = document.createElement("span");
          label.className = "tool-text";
          label.textContent = fmt(part.done ? t().usedTool : t().runningTool, {
            name: part.name || "tool",
          });
          line.appendChild(dot);
          line.appendChild(label);
          body.appendChild(line);
          // The result belongs under the line it answers, collapsed to one
          // clipped line until the user asks for the text.
          appendToolResult(body, part, message, (part.id || "tool") + ":" + i);
        }
      }
    }
    function buildMessageNode(message) {
      if (message.role === "notice") return buildNoticeNode(message);
      var node = document.createElement("div");
      node.className = "msg " + message.role + (message.streaming ? " is-streaming" : "");
      var who = document.createElement("span");
      who.className = "who";
      who.textContent = message.role === "user" ? t().you : t().assistant;
      node.appendChild(who);
      var body = document.createElement("div");
      body.className = "msg-body";
      node.appendChild(body);
      message._body = body;
      if (message.role === "user") {
        var prose = document.createElement("span");
        prose.className = "prose";
        prose.textContent = message.text || "";
        body.appendChild(prose);
      } else {
        renderAssistant(message);
      }
      return node;
    }
    function updateNotice(message) {
      if (message._textNode) message._textNode.textContent = message.text || "";
    }
    function appendMessage(message, stick) {
      state.messages.push(message);
      var node = buildMessageNode(message);
      message._node = node;
      listEl.appendChild(node);
      // A conversation that started empty must reveal the list the moment it
      // gains its first row; `showEmpty` is the only other place that toggles
      // this, and it is not called on every append.
      listEl.hidden = false;
      emptyEl.hidden = true;
      if (stick) scrollToEnd(true);
      return node;
    }
    function removeMessage(message) {
      if (!message) return;
      var index = state.messages.indexOf(message);
      if (index !== -1) state.messages.splice(index, 1);
      if (message._node && message._node.parentNode) message._node.parentNode.removeChild(message._node);
      message._node = null;
      if (!state.messages.length && !state.answers.length && !state.diffs.length) showEmpty();
    }
    function clearError() {
      removeMessage(state.errorNotice);
      state.errorNotice = null;
    }
    function clearInfo() {
      removeMessage(state.infoNotice);
      state.infoNotice = null;
    }
    function showError(text) {
      var value = String(text || "").trim() || t().turnFailed;
      if (state.errorNotice && state.messages.indexOf(state.errorNotice) !== -1) {
        state.errorNotice.text = value;
        updateNotice(state.errorNotice);
      } else {
        state.errorNotice = { role: "notice", kind: "error", text: value };
        appendMessage(state.errorNotice, true);
      }
      scrollToEnd(false);
    }
    function showInfo(text) {
      var value = String(text || "").trim();
      if (!value) return;
      if (state.infoNotice && state.messages.indexOf(state.infoNotice) !== -1) {
        state.infoNotice.text = value;
        updateNotice(state.infoNotice);
      } else {
        state.infoNotice = { role: "notice", kind: "info", text: value };
        appendMessage(state.infoNotice, true);
      }
      scrollToEnd(false);
    }

    // ── Answer cards ───────────────────────────────────────────────────────────
    // A request is conversation content, not an overlay. It arrives in engine
    // order, owns the composer until it is answered or retired, and every
    // decision leaves through the bridge's narrow `respond*` methods —
    // the same handlers the renderer's own PermissionCard / ElicitationCard /
    // PlanApprovalCard call. There is no local "pretend" decision: a card is
    // only marked answered after the invoke resolves.

    function clipText(value, max) {
      var text = String(value == null ? "" : value);
      return text.length > max ? text.slice(0, max) + "…" : text;
    }
    function make(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }
    function makeButton(className, text, onClick) {
      var button = make("button", className, text);
      button.type = "button";
      button.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return button;
    }
    function hasAnswer(value) {
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "boolean" || typeof value === "number") return true;
      return typeof value === "string" && value.trim() !== "";
    }
    function answerRequestId(payload) {
      var value = payload && payload.requestId;
      if (typeof value === "string") return value;
      if (typeof value === "number") return String(value);
      return "";
    }
    function answerSessionId(payload) {
      return payload && typeof payload.sessionId === "string" ? payload.sessionId : "";
    }
    function pendingAnswerCount() {
      var count = 0;
      for (var i = 0; i < state.answers.length; i++) {
        var status = state.answers[i].status;
        if (status === "pending" || status === "answering") count++;
      }
      return count;
    }
    function findAnswer(requestId) {
      if (!requestId) return null;
      for (var i = state.answers.length - 1; i >= 0; i--) {
        if (state.answers[i].requestId === requestId) return state.answers[i];
      }
      return null;
    }
    function removeAnswer(request) {
      if (!request) return;
      var index = state.answers.indexOf(request);
      if (index !== -1) state.answers.splice(index, 1);
      if (request._node && request._node.parentNode) request._node.parentNode.removeChild(request._node);
      request._node = null;
    }
    function addAnswer(request) {
      // A replay and a live event can name the same request (the menu opened
      // just as the engine asked). Draw it once; a fresh live request replaces
      // a stale replay of the same id, since the turn is evidently still alive.
      if (request.requestId) {
        var existing = findAnswer(request.requestId);
        if (existing) {
          if (existing.status !== "stale" || request.status !== "pending") return;
          removeAnswer(existing);
        }
      }
      // Any text that follows the request belongs after the card, not above it
      // (the engine may continue in a new assistant block once it is answered).
      // Paint any pending delta first: clearing `state.current` would make the
      // queued frame drop the text that preceded the card.
      flushPendingRender();
      state.current = null;
      state.answers.push(request);
      listEl.appendChild(request._node);
      listEl.hidden = false;
      emptyEl.hidden = true;
      updateComposer();
      scrollToEnd(true);
    }
    function setAnswerStatus(request, status, label) {
      request.status = status;
      request._node.classList.add("is-settled");
      if (request._actions) request._actions.hidden = true;
      if (request._setEnabled) request._setEnabled(false);
      if (request._status) {
        var positive = status === "allowed" || status === "accepted" || status === "approved";
        var negative = status === "denied" || status === "declined" || status === "rejected" || status === "expired";
        request._status.hidden = false;
        request._status.textContent = label || "";
        request._status.className = "answer-status " + (positive ? "is-good" : negative ? "is-bad" : "is-muted");
      }
      updateComposer();
    }
    function settlePendingAnswers(label) {
      var changed = false;
      for (var i = 0; i < state.answers.length; i++) {
        var status = state.answers[i].status;
        if (status === "pending" || status === "answering") {
          setAnswerStatus(state.answers[i], "ended", label);
          changed = true;
        }
      }
      if (changed) updateComposer();
    }
    function settleAnswerElsewhere(requestId, status, label) {
      var request = findAnswer(answerRequestId({ requestId: requestId }));
      if (!request) return;
      // Never overwrite a decision this panel already sent. An answer in flight
      // is retired as well: the request is closed, so its invoke must not turn
      // into a second decision.
      if (request.status === "pending" || request.status === "answering") {
        setAnswerStatus(request, status, label);
      }
    }
    function invokeAnswer(method, args) {
      if (!api || typeof api[method] !== "function") return Promise.resolve(false);
      try {
        return Promise.resolve(api[method](args));
      } catch (err) {
        return Promise.reject(err);
      }
    }
    function failAnswer(request) {
      if (request.status !== "answering") return;
      request.status = "pending";
      if (request._setEnabled) request._setEnabled(true);
      if (request._status) {
        request._status.hidden = false;
        request._status.textContent = t().answerFailed;
        request._status.className = "answer-status is-bad";
      }
      updateComposer();
      // Disabling the pressed button dropped focus to the document; put it
      // back on the card so a keyboard user can retry immediately.
      if (request._node) {
        var activeEl = sh.activeElement;
        if (!activeEl || activeEl === document.body || activeEl === panel || request._node.contains(activeEl)) {
          var target = firstFocusable(request._node);
          if (target) {
            try { target.focus({ preventScroll: true }); } catch (err) { try { target.focus(); } catch (err2) { /* gone */ } }
          }
        }
      }
    }
    function firstFocusable(root) {
      if (!root) return null;
      var nodes = root.querySelectorAll("button, input, textarea, select, [tabindex]");
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (node.disabled || node.hidden || node.tabIndex < 0) continue;
        if (node.closest && node.closest("[hidden]")) continue;
        return node;
      }
      return null;
    }
    function focusPendingAnswerOrComposer() {
      for (var i = 0; i < state.answers.length; i++) {
        var answer = state.answers[i];
        if ((answer.status === "pending" || answer.status === "answering") &&
            answer._node && answer._node.parentNode === listEl) {
          var target = firstFocusable(answer._node);
          if (target) {
            try { target.focus({ preventScroll: true }); } catch (err) { try { target.focus(); } catch (err2) { /* gone */ } }
            return;
          }
        }
      }
      focusInput();
    }
    function restoreFocusAfterAnswer(request) {
      var activeEl = sh.activeElement;
      // Leave focus alone if the user already moved on to another control.
      if (activeEl && activeEl !== document.body && activeEl !== panel &&
          !(request._node && request._node.contains(activeEl))) return;
      focusPendingAnswerOrComposer();
    }
    function sendAnswer(request, method, args, status, label) {
      if (!request || request.status !== "pending") return;
      request.status = "answering";
      if (request._setEnabled) request._setEnabled(false);
      if (request._status) {
        request._status.hidden = false;
        request._status.textContent = t().sending;
        request._status.className = "answer-status is-muted";
      }
      updateComposer();
      invokeAnswer(method, args).then(function (result) {
        if (state.closing) return;
        // A rejected bridge shape is a failed answer, not a decision: preloads
        // return `false`, a main handler may return `{ ok: false, error }`.
        if (result === false || (isObject(result) && result.ok === false)) { failAnswer(request); return; }
        // The request may have been retired by the server while the invoke was
        // in flight; that outcome wins and no local decision is painted.
        if (request.status !== "answering") return;
        setAnswerStatus(request, status, label);
        restoreFocusAfterAnswer(request);
      }).catch(function () {
        if (state.closing) return;
        failAnswer(request);
      });
    }
    function answerPermission(request, allowed, status, label) {
      sendAnswer(request, "respondPermission", {
        sessionId: request.sessionId,
        requestId: request.requestId,
        allowed: allowed,
      }, status, label);
    }
    // "Always allow/deny": the same answer, plus the tool identity main needs
    // to write the standing rule (Claude permissions.allow/deny, Codex
    // execpolicy / session approval). Falls back to the one-shot answer on a
    // bridge that predates the method.
    function answerPermissionAlways(request, allowed, status, label) {
      if (!api || typeof api.respondPermissionAlways !== "function") {
        answerPermission(request, allowed, status, label);
        return;
      }
      sendAnswer(request, "respondPermissionAlways", {
        sessionId: request.sessionId,
        requestId: request.requestId,
        allowed: allowed,
        toolName: request.toolName,
        toolInput: request.toolInput,
      }, status, label);
    }
    function answerElicitation(request, result, status, label) {
      sendAnswer(request, "respondElicitation", {
        sessionId: request.sessionId,
        requestId: request.requestId,
        result: result,
      }, status, label);
    }
    function answerPlan(request, approved, feedback, status, label) {
      var args = {
        sessionId: request.sessionId,
        requestId: request.requestId,
        approved: approved,
      };
      if (!approved && typeof feedback === "string" && feedback.trim()) {
        args.feedback = feedback.trim();
      }
      sendAnswer(request, "respondPlanApproval", args, status, label);
    }
    function answerHandoff(actions) {
      actions.appendChild(make("div", "answer-sub", t().cannotAnswerHere));
    }

    // ── Permission card ────────────────────────────────────────────────────────
    function permissionTarget(payload) {
      var input = isObject(payload.toolInput) ? payload.toolInput : {};
      var command = typeof input.command === "string" ? input.command : "";
      if (command) {
        var cwd = typeof input.cwd === "string" && input.cwd ? "\n" + input.cwd : "";
        return clipText(command, 400) + cwd;
      }
      var path = input.path || input.file_path || input.grantRoot || input.itemId;
      if (typeof path === "string" && path) return clipText(path, 400);
      if (input.permissions) {
        try { return clipText(JSON.stringify(input.permissions), 400); } catch (err) { /* fall through */ }
      }
      try {
        var raw = JSON.stringify(input);
        return raw && raw !== "{}" ? clipText(raw, 400) : "";
      } catch (err) {
        return "";
      }
    }
    function buildPermissionCard(payload) {
      var toolName = typeof payload.toolName === "string" && payload.toolName ? payload.toolName : "tool";
      var title = typeof payload.title === "string" && payload.title ? payload.title : toolName;
      var toolInput = isObject(payload.toolInput) ? payload.toolInput : {};
      var target = permissionTarget(payload);
      var answerable = !!(answerSessionId(payload) && answerRequestId(payload));
      var request = {
        kind: "permission",
        sessionId: answerSessionId(payload),
        requestId: answerRequestId(payload),
        // Kept for "Always allow/deny": main builds the standing rule from
        // the same tool identity the engine sent in the request. Never send
        // the display fallback "tool" as a rule identity.
        toolName: typeof payload.toolName === "string" ? payload.toolName.trim() : "",
        toolInput: toolInput,
        // A malformed request has no path to an answer; it must not count as
        // pending and lock the composer forever.
        status: answerable ? "pending" : "handoff",
        // An edit approval must sit after the diff it approves. The diff
        // inserter looks for this flag on the card.
        isEdit: /^(Edit|Write|MultiEdit|apply_patch)$/i.test(toolName) ||
          !!toolInput.file_path || !!toolInput.path || !!toolInput.itemId || !!toolInput.grantRoot ||
          /file change|patch|edit|write/i.test(title),
        // The patch event names the same item (and often the same path); keep
        // both so a late diff can be placed before *its* approval.
        editItemId: typeof toolInput.itemId === "string" ? toolInput.itemId : "",
        editPath: typeof toolInput.file_path === "string"
          ? toolInput.file_path
          : typeof toolInput.path === "string"
            ? toolInput.path
            : (typeof toolInput.grantRoot === "string" ? toolInput.grantRoot : ""),
        _node: null,
        _actions: null,
        _status: null,
        _setEnabled: null,
      };
      var node = make("div", "answer-card is-permission");
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", t().permissionNeeded + ": " + clipText(title, 160));
      var head = make("div", "answer-head");
      // The eyebrow names the engine's own tool, the title the friendly action.
      head.appendChild(make("span", "answer-eyebrow", t().permissionNeeded + " · " + clipText(toolName, 40)));
      head.appendChild(make("span", "answer-title", clipText(title, 160)));
      node.appendChild(head);
      if (typeof payload.description === "string" && payload.description) {
        node.appendChild(make("div", "answer-sub", clipText(payload.description, 240)));
      } else if (answerable) {
        node.appendChild(make("div", "answer-sub", t().permissionDetail));
      }
      if (target) node.appendChild(make("pre", "answer-target", target));

      var actions = make("div", "answer-actions");
      var status = make("div", "answer-status");
      status.hidden = true;
      if (answerable) {
        var allowBtn = makeButton("answer-btn allow", t().allow, function () {
          answerPermission(request, true, "allowed", t().answeredAllowed);
        });
        var alwaysBtn = makeButton("answer-btn always", t().alwaysAllow, function () {
          // Main writes the standing rule and answers with the engine's
          // standing-allow decision (Claude permissions.allow, Codex
          // execpolicy amendment / session approval).
          answerPermissionAlways(request, true, "allowed", t().answeredAllowed);
        });
        alwaysBtn.title = t().alwaysAllowHint;
        alwaysBtn.setAttribute("aria-label", t().alwaysAllow + " — " + t().alwaysAllowHint);
        var denyBtn = makeButton("answer-btn deny", t().deny, function () {
          answerPermission(request, false, "denied", t().answeredDenied);
        });
        var alwaysDenyBtn = makeButton("answer-btn deny always-deny", t().alwaysDeny, function () {
          // Same standing-rule path as Always allow, answering with deny.
          answerPermissionAlways(request, false, "denied", t().answeredDenied);
        });
        alwaysDenyBtn.title = t().alwaysDenyHint;
        alwaysDenyBtn.setAttribute("aria-label", t().alwaysDeny + " — " + t().alwaysDenyHint);
        actions.appendChild(allowBtn);
        actions.appendChild(alwaysBtn);
        actions.appendChild(denyBtn);
        actions.appendChild(alwaysDenyBtn);
        request._setEnabled = function (enabled) {
          allowBtn.disabled = !enabled;
          alwaysBtn.disabled = !enabled;
          denyBtn.disabled = !enabled;
          alwaysDenyBtn.disabled = !enabled;
        };
      } else {
        // A malformed request cannot be answered on this bridge. Keep the
        // context and offer the one honest path.
        answerHandoff(actions);
      }
      node.appendChild(actions);
      node.appendChild(status);
      request._node = node;
      request._actions = actions;
      request._status = status;
      return request;
    }

    // ── Question card ──────────────────────────────────────────────────────────
    function questionId(question, index) {
      return question && typeof question.id === "string" && question.id ? question.id : "q" + index;
    }
    function questionOptions(question) {
      var out = [];
      if (!isObject(question) || !Array.isArray(question.options)) return out;
      for (var i = 0; i < question.options.length; i++) {
        var option = question.options[i];
        if (isObject(option) && typeof option.label === "string" && option.label) {
          out.push({
            label: clipText(option.label, 200),
            description: typeof option.description === "string" ? clipText(option.description, 240) : "",
          });
        }
      }
      return out;
    }
    function questionAnswer(question, draft) {
      var options = questionOptions(question);
      var multi = question.multiple === true || question.multiSelect === true;
      if (options.length && multi) {
        var picked = Array.isArray(draft.selected) ? draft.selected.slice() : [];
        if (draft.other) {
          // An "Other" tick with no text is still an incomplete answer.
          var custom = draft.text.trim();
          if (!custom) return [];
          picked.push(custom);
        }
        return picked;
      }
      if (options.length) return draft.other ? draft.text.trim() : (draft.option || "");
      return draft.text.trim();
    }
    function collectCodexAnswers(request) {
      var content = {};
      var questions = request._questions || [];
      for (var i = 0; i < questions.length; i++) {
        var id = questionId(questions[i], i);
        var answer = questionAnswer(questions[i], request._drafts[id] || {});
        if (hasAnswer(answer)) content[id] = answer;
      }
      return content;
    }
    function refreshAnswerComplete(request) {
      var complete = true;
      if (request._formMode === "codex") {
        var questions = request._questions || [];
        for (var i = 0; i < questions.length; i++) {
          var id = questionId(questions[i], i);
          if (!hasAnswer(questionAnswer(questions[i], request._drafts[id] || {}))) {
            complete = false;
            break;
          }
        }
      } else if (request._formMode === "schema") {
        var required = request._required || [];
        for (var j = 0; j < required.length; j++) {
          var key = required[j];
          var draftValue = request._drafts[key];
          if (!hasAnswer(draftValue)) {
            complete = false;
            break;
          }
          var prop = request._schemaProperties ? request._schemaProperties[key] : null;
          var propType = isObject(prop) ? prop.type : "";
          if ((propType === "number" || propType === "integer") && typeof draftValue === "string") {
            var parsed = Number(draftValue.trim());
            if (!isFinite(parsed) || (propType === "integer" && Math.floor(parsed) !== parsed)) {
              complete = false;
              break;
            }
          }
        }
      }
      request._submitComplete = complete;
      if (request._submit) request._submit.disabled = !complete;
      if (request._requiredHint) request._requiredHint.hidden = complete;
    }
    function buildChoiceRow(className, text) {
      var row = make("button", "answer-choice" + (className ? " " + className : ""), "");
      row.type = "button";
      return row;
    }
    function renderCodexQuestions(request, body, questions) {
      request._formMode = "codex";
      request._questions = questions;
      request._drafts = {};
      for (var i = 0; i < questions.length; i++) {
        // One scope per question: every draft, row list and sync() closure must
        // belong to its own field, not be shared by the last question painted.
        (function (question, index) {
          var id = questionId(question, index);
          var header = typeof question.header === "string" && question.header ? clipText(question.header, 160) : id;
          var text = question && typeof question.question === "string" && question.question ? clipText(question.question, 600) : header;
          var options = questionOptions(question);
          var multi = !!question && (question.multiple === true || question.multiSelect === true);
          var secret = !!question && question.isSecret === true;
          var draft = { option: "", other: false, text: "", selected: [] };
          request._drafts[id] = draft;
          var field = make("div", "answer-field");
          field.appendChild(make("div", "answer-qhead", header));
          field.appendChild(make("div", "answer-qtext", text));
          if (options.length) {
            var choices = make("div", "answer-choices");
            choices.setAttribute("role", multi ? "group" : "radiogroup");
            choices.setAttribute("aria-label", text);
            var rows = [];
            for (var j = 0; j < options.length; j++) {
              (function (option) {
                var row = buildChoiceRow(multi ? "is-multi" : "", "");
                row.setAttribute("role", multi ? "checkbox" : "radio");
                row.setAttribute("aria-checked", "false");
                var mark = make("span", multi ? "answer-box" : "answer-radio");
                row.appendChild(mark);
                var copy = make("span", "answer-choice-copy");
                copy.appendChild(make("span", "answer-choice-label", option.label));
                if (option.description) copy.appendChild(make("span", "answer-choice-desc", option.description));
                row.appendChild(copy);
                row.addEventListener("click", function (event) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (multi) {
                    var at = draft.selected.indexOf(option.label);
                    if (at === -1) draft.selected.push(option.label);
                    else draft.selected.splice(at, 1);
                  } else {
                    draft.option = option.label;
                    draft.other = false;
                  }
                  sync();
                });
                choices.appendChild(row);
                rows.push({ row: row, value: option.label });
              })(options[j]);
            }
            var otherRow = null;
            var otherInput = null;
            var sync = function (focusOther) {
              for (var k = 0; k < rows.length; k++) {
                var selected = multi
                  ? draft.selected.indexOf(rows[k].value) !== -1
                  : !draft.other && draft.option === rows[k].value;
                rows[k].row.classList.toggle("is-selected", selected);
                rows[k].row.setAttribute("aria-checked", selected ? "true" : "false");
              }
              if (otherRow) {
                otherRow.classList.toggle("is-selected", draft.other);
                otherRow.setAttribute("aria-checked", draft.other ? "true" : "false");
              }
              if (otherInput) {
                otherInput.hidden = !draft.other;
                if (focusOther && draft.other) {
                  try { otherInput.focus({ preventScroll: true }); } catch (err) { /* gone */ }
                }
              }
              refreshAnswerComplete(request);
            };
            if (question.isOther === true) {
              otherRow = buildChoiceRow(multi ? "is-multi" : "", "");
              otherRow.setAttribute("role", multi ? "checkbox" : "radio");
              otherRow.setAttribute("aria-checked", "false");
              otherRow.appendChild(make("span", multi ? "answer-box" : "answer-radio"));
              var otherCopy = make("span", "answer-choice-copy");
              otherCopy.appendChild(make("span", "answer-choice-label", t().other));
              otherRow.appendChild(otherCopy);
              otherRow.addEventListener("click", function (event) {
                event.preventDefault();
                event.stopPropagation();
                draft.other = multi ? !draft.other : true;
                sync(true);
              });
              choices.appendChild(otherRow);
              otherInput = make("input", "answer-input");
              otherInput.type = secret ? "password" : "text";
              otherInput.placeholder = secret ? t().secretText : t().freeText;
              otherInput.setAttribute("aria-label", t().other);
              otherInput.value = draft.text;
              otherInput.hidden = true;
              otherInput.addEventListener("input", function () {
                draft.text = otherInput.value;
                refreshAnswerComplete(request);
              });
            }
            field.appendChild(choices);
            if (otherInput) field.appendChild(otherInput);
            if (multi) field.appendChild(make("div", "answer-hint", t().multiHint));
          } else {
            var inputEl = make("input", "answer-input");
            inputEl.type = secret ? "password" : "text";
            inputEl.placeholder = secret ? t().secretText : t().freeText;
            inputEl.setAttribute("aria-label", text);
            inputEl.value = "";
            inputEl.addEventListener("input", function () {
              draft.text = inputEl.value;
              refreshAnswerComplete(request);
            });
            field.appendChild(inputEl);
          }
          body.appendChild(field);
        })(isObject(questions[i]) ? questions[i] : {}, i);
      }
      request._refreshComplete = function () { refreshAnswerComplete(request); };
    }

    function schemaChoices(prop) {
      var out = [];
      function push(value, label) {
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
        var key = typeof value + ":" + String(value);
        for (var i = 0; i < out.length; i++) if (out[i].key === key) return;
        out.push({ key: key, value: value, label: clipText(label == null ? value : label, 200) });
      }
      if (!isObject(prop)) return out;
      if (Array.isArray(prop.enum)) {
        for (var i = 0; i < prop.enum.length; i++) push(prop.enum[i], prop.enum[i]);
      }
      var list = Array.isArray(prop.oneOf) ? prop.oneOf : Array.isArray(prop.anyOf) ? prop.anyOf : null;
      if (list) {
        for (var j = 0; j < list.length; j++) {
          var item = list[j];
          if (!isObject(item)) continue;
          if (item.const !== undefined) push(item.const, item.title || item.const);
          else if (Array.isArray(item.enum) && item.enum.length) push(item.enum[0], item.title || item.enum[0]);
        }
      }
      return out;
    }
    function renderSchemaChoices(request, body, key, prop, choices, multi) {
      var draft = multi ? [] : undefined;
      request._drafts[key] = draft;
      var field = make("div", "answer-field");
      var label = typeof prop.title === "string" && prop.title ? clipText(prop.title, 160) : key;
      var head = make("div", "answer-qhead", label);
      if ((request._required || []).indexOf(key) !== -1) head.appendChild(make("span", "answer-req", " *"));
      field.appendChild(head);
      if (typeof prop.description === "string" && prop.description) {
        field.appendChild(make("div", "answer-qtext", clipText(prop.description, 400)));
      }
      var group = make("div", "answer-choices");
      group.setAttribute("role", multi ? "group" : "radiogroup");
      group.setAttribute("aria-label", label);
      var rows = [];
      for (var i = 0; i < choices.length; i++) {
        (function (choice) {
          var row = buildChoiceRow(multi ? "is-multi" : "", "");
          row.setAttribute("role", multi ? "checkbox" : "radio");
          row.setAttribute("aria-checked", "false");
          row.appendChild(make("span", multi ? "answer-box" : "answer-radio"));
          var copy = make("span", "answer-choice-copy");
          copy.appendChild(make("span", "answer-choice-label", choice.label));
          row.appendChild(copy);
          row.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (multi) {
              var at = draft.indexOf(choice.value);
              if (at === -1) draft.push(choice.value);
              else draft.splice(at, 1);
            } else {
              request._drafts[key] = choice.value;
            }
            sync();
          });
          group.appendChild(row);
          rows.push({ row: row, choice: choice });
        })(choices[i]);
      }
      var sync = function () {
        for (var j = 0; j < rows.length; j++) {
          var value = request._drafts[key];
          var selected = multi
            ? Array.isArray(value) && value.indexOf(rows[j].choice.value) !== -1
            : value === rows[j].choice.value;
          rows[j].row.classList.toggle("is-selected", selected);
          rows[j].row.setAttribute("aria-checked", selected ? "true" : "false");
        }
        refreshAnswerComplete(request);
      };
      field.appendChild(group);
      if (multi) field.appendChild(make("div", "answer-hint", t().multiHint));
      body.appendChild(field);
    }
    function renderSchemaFreeField(request, body, key, prop, format) {
      request._drafts[key] = "";
      var field = make("div", "answer-field");
      var label = typeof prop.title === "string" && prop.title ? clipText(prop.title, 160) : key;
      var head = make("div", "answer-qhead", label);
      if ((request._required || []).indexOf(key) !== -1) head.appendChild(make("span", "answer-req", " *"));
      field.appendChild(head);
      if (typeof prop.description === "string" && prop.description) {
        field.appendChild(make("div", "answer-qtext", clipText(prop.description, 400)));
      }
      var inputEl;
      if (format === "array") {
        inputEl = make("textarea", "answer-input answer-textarea");
        inputEl.rows = 3;
        inputEl.placeholder = t().freeText;
        inputEl.setAttribute("aria-label", label);
        inputEl.addEventListener("input", function () {
          request._drafts[key] = inputEl.value;
          refreshAnswerComplete(request);
        });
      } else {
        inputEl = make("input", "answer-input");
        var numeric = prop.type === "number" || prop.type === "integer";
        inputEl.type = prop.format === "password" ? "password" : numeric ? "number" : "text";
        if (numeric && prop.format !== "password") {
          inputEl.step = prop.type === "integer" ? "1" : "any";
          inputEl.setAttribute("inputmode", "decimal");
        }
        inputEl.placeholder = prop.format === "password" ? t().secretText : t().freeText;
        inputEl.setAttribute("aria-label", label);
        inputEl.addEventListener("input", function () {
          request._drafts[key] = inputEl.value;
          refreshAnswerComplete(request);
        });
      }
      field.appendChild(inputEl);
      body.appendChild(field);
    }
    function renderSchemaQuestions(request, body, schema, message) {
      request._formMode = "schema";
      request._drafts = {};
      request._schemaProperties = schema && isObject(schema.properties) ? schema.properties : {};
      // Only a required key that actually has a field can be blocking; a
      // malformed schema must not leave Submit disabled forever.
      request._required = schema && Array.isArray(schema.required)
        ? schema.required.filter(function (key) {
            return typeof key === "string" &&
              Object.prototype.hasOwnProperty.call(request._schemaProperties, key);
          })
        : [];
      var keys = Object.keys(request._schemaProperties);
      if (!keys.length) {
        // No usable schema: show the engine's own words with one free-text
        // field, never an empty form that pretends it knows the question.
        var prompt = typeof message === "string" && message ? clipText(message, 1000) : t().freeText;
        body.appendChild(make("div", "answer-qtext", prompt));
        request._drafts._text = "";
        request._required = ["_text"];
        var inputEl = make("input", "answer-input");
        inputEl.type = "text";
        inputEl.placeholder = t().freeText;
        inputEl.setAttribute("aria-label", t().freeText);
        inputEl.addEventListener("input", function () {
          request._drafts._text = inputEl.value;
          refreshAnswerComplete(request);
        });
        body.appendChild(inputEl);
      } else {
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          var prop = isObject(request._schemaProperties[key]) ? request._schemaProperties[key] : {};
          var choices = schemaChoices(prop);
          var itemChoices = prop.type === "array" ? schemaChoices(isObject(prop.items) ? prop.items : {}) : [];
          if (prop.type === "array" && itemChoices.length) {
            renderSchemaChoices(request, body, key, prop, itemChoices, true);
          } else if (choices.length) {
            renderSchemaChoices(request, body, key, prop, choices, false);
          } else if (prop.type === "boolean") {
            renderSchemaChoices(request, body, key, prop, [
              { key: "boolean:true", value: true, label: t().yes },
              { key: "boolean:false", value: false, label: t().no },
            ], false);
          } else if (prop.type === "array") {
            renderSchemaFreeField(request, body, key, prop, "array");
          } else {
            renderSchemaFreeField(request, body, key, prop, "text");
          }
        }
      }
      request._refreshComplete = function () { refreshAnswerComplete(request); };
    }
    function collectSchemaAnswers(request) {
      var content = {};
      var drafts = request._drafts || {};
      var properties = request._schemaProperties || {};
      var keys = Object.keys(properties);
      if (!keys.length) {
        var text = drafts._text;
        if (typeof text === "string" && text.trim()) content._text = text.trim();
        return content;
      }
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var value = drafts[key];
        if (Array.isArray(value)) {
          if (value.length) content[key] = value.slice();
        } else if (typeof value === "boolean" || typeof value === "number") {
          content[key] = value;
        } else if (typeof value === "string" && value.trim()) {
          var prop = isObject(properties[key]) ? properties[key] : {};
          var trimmed = value.trim();
          if (prop.type === "number" || prop.type === "integer") {
            // JSON schema numbers must cross the bridge as numbers, not strings.
            var numeric = Number(trimmed);
            if (isFinite(numeric)) content[key] = numeric;
          } else if (prop.type === "array") {
            // An array-shaped property without an enum is answered line by line.
            content[key] = trimmed.split("\n").map(function (line) { return line.trim(); }).filter(Boolean);
          } else {
            content[key] = trimmed;
          }
        }
      }
      return content;
    }
    function buildElicitationCard(payload) {
      var serverName = typeof payload.serverName === "string" && payload.serverName ? payload.serverName : "AIPA";
      var message = typeof payload.message === "string" ? payload.message : "";
      var firstLine = message.split("\n")[0];
      var request = {
        kind: "elicitation",
        sessionId: answerSessionId(payload),
        requestId: answerRequestId(payload),
        status: "pending",
        _node: null,
        _actions: null,
        _status: null,
        _setEnabled: null,
        _formMode: "",
        _drafts: {},
        _questions: [],
        _required: [],
        _submit: null,
        _requiredHint: null,
      };
      var node = make("div", "answer-card is-elicitation");
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", fmt(t().questionNeeded, { name: serverName }));
      var head = make("div", "answer-head");
      head.appendChild(make("span", "answer-eyebrow", fmt(t().questionNeeded, { name: serverName })));
      if (firstLine) head.appendChild(make("span", "answer-title", clipText(firstLine, 160)));
      node.appendChild(head);
      var body = make("div", "answer-body");
      node.appendChild(body);

      var actions = make("div", "answer-actions");
      var status = make("div", "answer-status");
      status.hidden = true;
      var answerable = !!(request.sessionId && request.requestId);
      if (!answerable) request.status = "handoff";
      if (!answerable) {
        var raw = message || (Array.isArray(payload.codexQuestions)
          ? payload.codexQuestions.map(function (q) { return q && (q.question || q.header || q.id); }).filter(Boolean).join("\n")
          : "");
        if (raw) body.appendChild(make("div", "answer-qtext", clipText(raw, 1200)));
        answerHandoff(actions);
      } else if (payload.mode === "url") {
        if (message) body.appendChild(make("div", "answer-qtext", clipText(message, 800)));
        var url = typeof payload.url === "string" ? payload.url : "";
        if (url) body.appendChild(make("pre", "answer-target", clipText(url, 1200)));
        body.appendChild(make("div", "answer-sub", t().openUrlHint));
        actions.appendChild(makeButton("answer-btn", t().submit, function () {
          answerElicitation(request, { action: "accept", content: {} }, "accepted", t().answeredAccepted);
        }));
        actions.appendChild(makeButton("answer-btn deny", t().decline, function () {
          answerElicitation(request, { action: "decline" }, "declined", t().answeredDeclined);
        }));
        request._setEnabled = function (enabled) {
          var buttons = actions.querySelectorAll("button");
          for (var i = 0; i < buttons.length; i++) buttons[i].disabled = !enabled;
        };
      } else if (Array.isArray(payload.codexQuestions) && payload.codexQuestions.some(isObject)) {
        renderCodexQuestions(request, body, payload.codexQuestions.filter(isObject));
      } else {
        renderSchemaQuestions(request, body, payload.requestedSchema, message);
      }

      if (answerable && payload.mode !== "url") {
        var requiredHint = make("div", "answer-required", t().answerRequired);
        body.appendChild(requiredHint);
        request._requiredHint = requiredHint;
        var submitBtn = makeButton("answer-btn", t().submit, function () {
          var content = request._formMode === "schema"
            ? collectSchemaAnswers(request)
            : collectCodexAnswers(request);
          answerElicitation(request, { action: "accept", content: content }, "accepted", t().answeredAccepted);
        });
        submitBtn.disabled = true;
        request._submit = submitBtn;
        actions.appendChild(submitBtn);
        var declineBtn = makeButton("answer-btn deny", t().decline, function () {
          answerElicitation(request, { action: "decline" }, "declined", t().answeredDeclined);
        });
        actions.appendChild(declineBtn);
        request._setEnabled = function (enabled) {
          submitBtn.disabled = !enabled || !request._submitComplete;
          declineBtn.disabled = !enabled;
        };
        // `_refreshComplete` is defined by the body builder; run it after the
        // submit button exists so its initial disabled state is correct.
        if (request._refreshComplete) request._refreshComplete();
      }
      node.appendChild(actions);
      node.appendChild(status);
      request._node = node;
      request._actions = actions;
      request._status = status;
      return request;
    }

    // ── Plan card ───────────────────────────────────────────────────────────────
    function buildPlanCard(payload) {
      var content = typeof payload.planContent === "string" ? payload.planContent : "";
      var from = typeof payload.from === "string" ? payload.from : "";
      var filePath = typeof payload.planFilePath === "string" ? payload.planFilePath : "";
      var answerable = !!(answerSessionId(payload) && answerRequestId(payload));
      var request = {
        kind: "plan",
        sessionId: answerSessionId(payload),
        requestId: answerRequestId(payload),
        status: answerable ? "pending" : "handoff",
        _node: null,
        _actions: null,
        _status: null,
        _setEnabled: null,
      };
      var node = make("div", "answer-card is-plan");
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", t().planNeeded);
      var head = make("div", "answer-head");
      head.appendChild(make("span", "answer-eyebrow", t().planNeeded));
      if (from) head.appendChild(make("span", "answer-title", fmt(t().planFrom, { name: from })));
      node.appendChild(head);
      if (filePath) node.appendChild(make("div", "answer-sub", clipText(filePath, 300)));
      var lines = content.split("\n");
      var expanded = false;
      var pre = make("pre", "answer-plan", "");
      var toggle = makeButton("answer-link", "", function () {
        expanded = !expanded;
        paintPlan();
      });
      function paintPlan() {
        pre.hidden = !content;
        pre.textContent = (expanded || lines.length <= 6)
          ? content
          : clipText(lines.slice(0, 6).join("\n"), 2000) + "\n…";
        toggle.hidden = lines.length <= 6;
        toggle.textContent = expanded ? t().showLess : fmt(t().showAllLines, { n: lines.length });
      }
      paintPlan();
      node.appendChild(pre);
      node.appendChild(toggle);

      // Optional rejection feedback: forwarded with a Reject, ignored on
      // Approve (matching the renderer's own plan approval card).
      var feedbackEl = make("textarea", "answer-input answer-textarea plan-feedback");
      feedbackEl.rows = 2;
      feedbackEl.placeholder = t().planFeedback;
      feedbackEl.setAttribute("aria-label", t().planFeedback);
      feedbackEl.disabled = !answerable;
      feedbackEl.hidden = !answerable;
      node.appendChild(feedbackEl);

      var actions = make("div", "answer-actions");
      var status = make("div", "answer-status");
      status.hidden = true;
      if (answerable) {
        var approveBtn = makeButton("answer-btn allow", t().approve, function () {
          answerPlan(request, true, "", "approved", t().answeredApproved);
        });
        var rejectBtn = makeButton("answer-btn deny", t().reject, function () {
          answerPlan(request, false, feedbackEl.value, "rejected", t().answeredRejected);
        });
        actions.appendChild(approveBtn);
        actions.appendChild(rejectBtn);
        request._setEnabled = function (enabled) {
          approveBtn.disabled = !enabled;
          rejectBtn.disabled = !enabled;
          feedbackEl.disabled = !enabled;
        };
      } else {
        answerHandoff(actions);
      }
      node.appendChild(actions);
      node.appendChild(status);
      request._node = node;
      request._actions = actions;
      request._status = status;
      return request;
    }

    // ── Replayed request (history) ─────────────────────────────────────────────
    // `pet-chat:history` returns the request main is still holding after the
    // menu was closed. A fresh one renders exactly like a live card, answerable.
    // A stale one is collapsed and inert: the controls are omitted rather than
    // disabled, because a disabled button still says "this is the one".
    function pendingKindOf(seed) {
      var kind = seed && seed.kind;
      return kind === "permission" || kind === "elicitation" || kind === "plan" ? kind : "";
    }
    function buildStaleCard(kind, payload) {
      var staleInput = isObject(payload.toolInput) ? payload.toolInput : {};
      var staleTool = typeof payload.toolName === "string" ? payload.toolName : "";
      var request = {
        kind: kind,
        sessionId: answerSessionId(payload),
        requestId: answerRequestId(payload),
        status: "stale",
        isEdit: kind === "permission" &&
          (/^(Edit|Write|MultiEdit|apply_patch)$/i.test(staleTool) ||
            !!staleInput.file_path || !!staleInput.path || !!staleInput.itemId || !!staleInput.grantRoot),
        editItemId: typeof staleInput.itemId === "string" ? staleInput.itemId : "",
        editPath: typeof staleInput.file_path === "string"
          ? staleInput.file_path
          : typeof staleInput.path === "string"
            ? staleInput.path
            : (typeof staleInput.grantRoot === "string" ? staleInput.grantRoot : ""),
        _node: null,
        _actions: null,
        _status: null,
        _setEnabled: null,
      };
      var node = make("div", "answer-card is-stale is-settled is-" + kind);
      node.setAttribute("role", "group");
      var head = make("div", "answer-head");
      var eyebrow = kind === "permission"
        ? t().permissionNeeded
        : kind === "plan"
          ? t().planNeeded
          : fmt(t().questionNeeded, {
              name: typeof payload.serverName === "string" && payload.serverName ? payload.serverName : "AIPA",
            });
      head.appendChild(make("span", "answer-eyebrow", eyebrow));
      var title = "";
      if (kind === "permission") {
        title = (typeof payload.title === "string" && payload.title) ||
          (typeof payload.toolName === "string" ? payload.toolName : "");
      } else if (kind === "plan") {
        title = typeof payload.from === "string" ? fmt(t().planFrom, { name: payload.from }) : "";
      } else if (typeof payload.message === "string") {
        title = payload.message.split("\n")[0];
      }
      if (title) head.appendChild(make("span", "answer-title", clipText(title, 160)));
      node.appendChild(head);
      node.appendChild(make("div", "answer-stale", t().staleNotice));
      request._node = node;
      return request;
    }
    function buildReplayedRequest(seed) {
      if (!isObject(seed)) return null;
      var kind = pendingKindOf(seed);
      if (!kind) return null;
      var payload = isObject(seed.payload) ? seed.payload : {};
      if (seed.stale === true) return buildStaleCard(kind, payload);
      if (kind === "permission") return buildPermissionCard(payload);
      if (kind === "elicitation") return buildElicitationCard(payload);
      return buildPlanCard(payload);
    }

    // ── Streaming state ───────────────────────────────────────────────────────
    function ensureCurrent() {
      if (state.current) return state.current;
      var message = { role: "assistant", parts: [], streaming: true };
      appendMessage(message, false);
      state.current = message;
      return message;
    }
    function appendAssistantText(text) {
      if (!text) return;
      var message = ensureCurrent();
      var parts = message.parts;
      var last = parts[parts.length - 1];
      if (last && last.type === "text") last.text += text;
      else parts.push({ type: "text", text: text });
      scheduleRender();
    }
    function markToolDone(toolId, result) {
      if (!toolId) return false;
      for (var i = state.messages.length - 1; i >= 0; i--) {
        var message = state.messages[i];
        if (message.role !== "assistant") continue;
        var parts = message.parts;
        for (var j = parts.length - 1; j >= 0; j--) {
          if (parts[j].type === "tool" && parts[j].id === toolId && !parts[j].done) {
            parts[j].done = true;
            if (result) parts[j].result = result;
            // The issuing assistant block may not be the one currently
            // streaming (a turn can contain several), but its line still has
            // to stop claiming it is running.
            renderAssistant(message);
            return true;
          }
        }
      }
      return false;
    }
    function markRunningToolsDone() {
      for (var i = 0; i < state.messages.length; i++) {
        var message = state.messages[i];
        if (message.role !== "assistant") continue;
        var hadRunning = false;
        for (var j = 0; j < message.parts.length; j++) {
          if (message.parts[j].type === "tool" && !message.parts[j].done) {
            message.parts[j].done = true;
            hadRunning = true;
          }
        }
        if (hadRunning) renderAssistant(message);
      }
    }
    function pruneEmptyAssistant() {
      var message = state.current;
      if (!message) return;
      var hasContent = false;
      for (var i = 0; i < message.parts.length; i++) {
        if (message.parts[i].type === "tool") hasContent = true;
        else if (message.parts[i].type === "text" && message.parts[i].text) hasContent = true;
      }
      if (!hasContent) {
        removeMessage(message);
        state.current = null;
      }
    }
    function scheduleRender() {
      if (state.renderFrame || state.closing) return;
      state.renderFrame = requestAnimationFrame(function () {
        state.renderFrame = 0;
        if (state.closing || !state.current) return;
        var stick = atBottom() && !state.userScrolled;
        renderAssistant(state.current);
        if (stick) pinToEnd();
      });
    }
    function flushPendingRender() {
      if (!state.renderFrame) return;
      cancelAnimationFrame(state.renderFrame);
      state.renderFrame = 0;
      if (state.closing || !state.current) return;
      var stick = atBottom() && !state.userScrolled;
      renderAssistant(state.current);
      if (stick) pinToEnd();
    }
    function onMessageStart() {
      // A turn boundary starts a new assistant block. An empty previous block
      // (started and then abandoned) is removed rather than left as a gap.
      flushPendingRender();
      pruneEmptyAssistant();
      state.current = null;
      ensureCurrent();
    }
    function endTurn() {
      if (state.stopTimer) {
        clearTimeout(state.stopTimer);
        state.stopTimer = null;
      }
      var activeBefore = sh.activeElement;
      var activeInPending = !!(activeBefore && activeBefore.closest &&
        activeBefore.closest(".answer-card") && !activeBefore.closest(".answer-card.is-settled"));
      state.running = false;
      state.stopping = false;
      markRunningToolsDone();
      // A turn boundary ends every answer request it was waiting on. Nothing
      // can answer them any more, so retire the controls instead of leaving a
      // dead button that would write into a finished turn.
      settlePendingAnswers(t().requestEnded);
      pruneEmptyAssistant();
      // Close every assistant block the turn streamed (an answer card can have
      // detached the current block), and start the next turn on a clean slate.
      for (var si = 0; si < state.messages.length; si++) {
        var smsg = state.messages[si];
        if (smsg.role === "assistant" && smsg.streaming) {
          smsg.streaming = false;
          if (smsg._node) smsg._node.classList.remove("is-streaming");
        }
      }
      // `result` can arrive in the same frame as the final text delta. The
      // scheduled paint would see `state.current === null` below and drop the
      // last text, so flush it synchronously before the current block is
      // released.
      flushPendingRender();
      state.current = null;
      // The checklist describes the turn that just ended. Nothing is in
      // progress any more, so the card goes away with the turn.
      clearPlan();
      updateComposer();
      if (activeInPending) focusInput();
    }

    // ── Live plan checklist ────────────────────────────────────────────────────
    // One card above the composer, updated in place from `planUpdated`, cleared
    // with the turn. The conversation's own text is not touched: the plan is a
    // status of the work, not a message.
    function normalizePlan(payload) {
      var rows = Array.isArray(payload.plan) ? payload.plan : [];
      var steps = [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!isObject(row)) continue;
        var text = typeof row.content === "string"
          ? row.content
          : typeof row.step === "string" ? row.step : "";
        text = text.replace(/\s+/g, " ").trim();
        if (!text) continue;
        steps.push({
          step: text.length > 300 ? text.slice(0, 300) + "…" : text,
          status: row.status === "completed" ? "completed"
            : row.status === "in_progress" || row.status === "inProgress" ? "in_progress" : "pending",
        });
        if (steps.length >= 20) break;
      }
      if (!steps.length) return null;
      return {
        steps: steps,
        explanation: typeof payload.explanation === "string" ? payload.explanation : "",
      };
    }
    function planSummary(plan) {
      var done = 0;
      var current = "";
      for (var i = 0; i < plan.steps.length; i++) {
        var step = plan.steps[i];
        if (step.status === "completed") done++;
        else if (!current && step.status === "in_progress") current = step.step;
      }
      if (!current) {
        for (var j = 0; j < plan.steps.length; j++) {
          if (plan.steps[j].status !== "completed") { current = plan.steps[j].step; break; }
        }
      }
      return { done: done, total: plan.steps.length, current: current };
    }
    function clearPlan() {
      if (!state.plan && planCard.hidden) return;
      state.plan = null;
      planCard.hidden = true;
      planStepsEl.textContent = "";
      reportHeight();
    }
    function renderPlan() {
      var plan = state.plan;
      if (!plan) {
        planCard.hidden = true;
        return;
      }
      var copy = t();
      var summary = planSummary(plan);
      var collapsed = plan.collapsed === true;
      planEyebrow.textContent = copy.planLabel;
      planCount.textContent = summary.done + "/" + summary.total;
      planCurrent.textContent = summary.current || "";
      planCurrent.title = summary.current || "";
      planHead.setAttribute("aria-expanded", collapsed ? "false" : "true");
      planHead.setAttribute("aria-label", collapsed ? copy.planShow : copy.planHide);
      planChev.textContent = collapsed ? "▸" : "▾";
      planStepsEl.hidden = collapsed;
      planStepsEl.textContent = "";
      for (var i = 0; i < plan.steps.length; i++) {
        var step = plan.steps[i];
        var row = make("li", "plan-step is-" + step.status);
        row.title = step.status === "completed" ? copy.planStepDone
          : step.status === "in_progress" ? copy.planStepCurrent
          : copy.planStepPending;
        var mark = make("span", "plan-mark");
        mark.setAttribute("aria-hidden", "true");
        mark.textContent = step.status === "completed" ? "✓"
          : step.status === "in_progress" ? "●" : "○";
        row.appendChild(mark);
        row.appendChild(make("span", "plan-step-text", step.step));
        planStepsEl.appendChild(row);
      }
      planCard.hidden = false;
      reportHeight();
    }
    function applyPlan(payload) {
      var plan = normalizePlan(payload);
      // An empty plan is not a state: it never clears a checklist a live turn
      // is still showing. The turn's end is what clears it.
      if (!plan) return;
      var wasShowing = !!state.plan;
      state.plan = {
        steps: plan.steps,
        explanation: plan.explanation,
        collapsed: wasShowing ? state.plan.collapsed === true : false,
      };
      renderPlan();
    }
    function errorFromResult(data) {
      if (typeof data.error === "string" && data.error) return data.error;
      var event = isObject(data.event) ? data.event : null;
      var turn = event && isObject(event.turn) ? event.turn : null;
      var error = (turn && isObject(turn.error) ? turn.error : null) || (event && isObject(event.error) ? event.error : null);
      if (error && typeof error.message === "string" && error.message) return error.message;
      if (event && event.is_error === true && typeof event.result === "string" && event.result) return event.result;
      return t().turnFailed;
    }
    // An adopted live turn (history found a live bridge) may start streaming
    // while the panel never sent it. Show its stop button and lock the composer
    // exactly as if this panel had started it.
    function noteTurnActivity() {
      if (state.running || state.stopping) return;
      state.running = true;
      state.cancelled = false;
      state.sawResult = false;
      updateComposer();
    }

    // ── Scrolling ──────────────────────────────────────────────────────────────
    function atBottom() {
      return listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 56;
    }
    function pinToEnd() {
      if (state.closing) return;
      state.programmaticScroll = true;
      try { listEl.scrollTop = listEl.scrollHeight; } catch (err) { /* gone */ }
      requestAnimationFrame(function () { state.programmaticScroll = false; });
    }
    function scrollToEnd(force) {
      if (!force && state.userScrolled) return;
      if (!force && !atBottom()) return;
      pinToEnd();
    }
    // The list gains its real height only after the hosted window resizes. The
    // first paint therefore scrolls to the end, then again after layout and
    // once more after the resize has settled. `userScrolled` stops this once the
    // user has deliberately moved up.
    function forceScrollSoon() {
      pinToEnd();
      setTimeout(function () { if (!state.userScrolled) pinToEnd(); }, 80);
      setTimeout(function () { if (!state.userScrolled) pinToEnd(); }, 240);
    }

    // ── Chrome ────────────────────────────────────────────────────────────────
    function engineAvailable() {
      return !state.engine || state.engine.available !== false;
    }
    function engineReasonText() {
      var reason = state.engine && state.engine.reason;
      if (reason === "probe_failed") return t().engineProbeFailed;
      if (reason === "load_failed") return t().loadFailed;
      return t().engineUnavailable;
    }
    function showEmpty() {
      var hasContent = state.messages.length > 0 || state.answers.length > 0 || state.diffs.length > 0;
      listEl.hidden = !hasContent;
      emptyEl.hidden = hasContent;
      if (hasContent) return;
      emptyTitle.textContent = state.booted ? t().emptyTitle : t().loading;
      if (!state.booted) emptySub.textContent = "";
      else if (!engineAvailable()) emptySub.textContent = engineReasonText();
      else emptySub.textContent = t().emptySub;
    }
    function updateChrome() {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      sessionPill.textContent = state.sessionId && !state.pendingNew ? copy.sessionContinue : copy.sessionNew;
      sessionPill.dataset.new = state.sessionId && !state.pendingNew ? "false" : "true";
      newSessionBtn.textContent = copy.newSession;
      input.placeholder = copy.placeholder;
      input.setAttribute("aria-label", copy.placeholder);
      sendBtn.textContent = copy.send;
      stopBtn.textContent = state.stopping ? copy.stopping : copy.stop;
      footNote.textContent = copy.readOnly;
      showEmpty();
    }
    function growInput() {
      input.style.height = "auto";
      var next = input.scrollHeight + 2;
      if (next < 38) next = 38;
      if (next > 96) next = 96;
      input.style.height = next + "px";
    }
    function updateComposer() {
      var unavailable = !engineAvailable();
      var pending = pendingAnswerCount();
      input.disabled = unavailable;
      // While an answer is pending the turn is paused: sending is blocked, but
      // Enter keeps its normal Send meaning and never approves. A session
      // switch in flight also locks Send until the history read resolves.
      sendBtn.disabled = unavailable || !state.booted || state.running || state.stopping ||
        state.sessionLoading || pending > 0 || !input.value.trim();
      stopBtn.hidden = !state.running;
      stopBtn.disabled = state.stopping;
      newSessionBtn.disabled = !state.booted || state.running || state.stopping || pending > 0;
      composer.classList.toggle("is-unavailable", unavailable);
      composer.classList.toggle("is-blocked", !unavailable && pending > 0);
      if (unavailable) composerHint.textContent = engineReasonText();
      else if (pending > 0) {
        composerHint.textContent = pending === 1
          ? t().answerFirst
          : fmt(t().answersNeeded, { n: pending });
      } else composerHint.textContent = t().composerHint;
      composerCount.textContent = input.value.length ? String(input.value.length) : "";
      stopBtn.textContent = state.stopping ? t().stopping : t().stop;
      growInput();
    }
    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) { try { panel.focus(); } catch (err2) { /* gone */ } }
    }
    function focusInput() {
      if (!state.booted || !engineAvailable()) { focusPanel(); return; }
      try { input.focus({ preventScroll: true }); } catch (err) { focusPanel(); }
    }
    // ── Sending ────────────────────────────────────────────────────────────────
    function sendPrompt() {
      if (state.closing) return;
      // A pending answer owns the turn. Enter still means Send here, never
      // Approve: it simply declines to start a second turn until the card above
      // is answered.
      if (pendingAnswerCount() > 0) { updateComposer(); return; }
      if (state.running || state.stopping || state.sessionLoading || !state.booted || !engineAvailable()) return;
      var text = input.value.trim();
      if (!text) return;
      var userMessage = { role: "user", text: text };
      appendMessage(userMessage, true);
      input.value = "";
      clearError();
      clearInfo();
      state.current = null;
      state.running = true;
      state.stopping = false;
      state.sawResult = false;
      state.cancelled = false;
      state.userScrolled = false;
      updateComposer();
      focusInput();
      scrollToEnd(true);

      var options = {};
      if (state.pendingNew) options.newConversation = true;
      // The task folder belongs to the fresh conversation only. Once a thread
      // exists, main reads its recorded folder, so later sends need no cwd.
      if (state.pendingNew && state.turnCwd) options.cwd = state.turnCwd;
      // A task conversation keeps its task identity for continuations too;
      // main also resolves it through the linked session when the panel was
      // reopened on an existing task thread.
      if (state.turnTaskId) options.taskId = state.turnTaskId;

      var pending;
      try {
        pending = api.send(text, options);
      } catch (err) {
        pending = Promise.reject(err);
      }
      Promise.resolve(pending).then(function (result) {
        if (state.closing) return;
        if (!result || result.success !== true) {
          var reason = result && typeof result.error === "string" ? result.error : "";
          state.running = false;
          state.stopping = false;
          if (reason === "no_authenticated_engine") {
            state.engine = { available: false, kind: "none", reason: reason };
          }
          restoreAfterFailedSend(userMessage, text, reason);
          return;
        }
        // The send was accepted. The turn's end is owned by `result` /
        // `processExit`; nothing here clears the composer's running state.
        state.pendingNew = false;
        updateChrome();
      }).catch(function (err) {
        if (state.closing) return;
        state.running = false;
        state.stopping = false;
        restoreAfterFailedSend(userMessage, text, String(err));
      });
    }

    // A turn that never started must not keep the optimistic user row or
    // swallow what the user typed: drop the row, put the draft back, and say
    // why it failed.
    function restoreAfterFailedSend(userMessage, text, reason) {
      removeMessage(userMessage);
      if (!input.value.trim()) input.value = text;
      showError(t().sendFailed + (reason ? ": " + reason : ""));
      updateChrome();
      updateComposer();
      focusInput();
    }

    function stopTurn() {
      if (!state.running || state.stopping) return;
      state.stopping = true;
      state.cancelled = true;
      updateComposer();
      focusInput();
      // If the engine never answers the abort (a dead app-server), stop the UI
      // from claiming a turn that cannot be stopped any more.
      state.stopTimer = setTimeout(function () {
        state.stopTimer = null;
        if (state.closing) return;
        state.running = false;
        state.stopping = false;
        showInfo(t().stopped);
        updateComposer();
      }, 1800);
      var pending;
      try {
        pending = api && typeof api.abort === "function" ? api.abort() : false;
      } catch (err) {
        pending = false;
      }
      Promise.resolve(pending).then(function (stopped) {
        if (state.closing) return;
        if (stopped === false) {
          if (state.stopTimer) { clearTimeout(state.stopTimer); state.stopTimer = null; }
          state.running = false;
          state.stopping = false;
          showInfo(t().stopped);
          updateComposer();
        }
      }).catch(function () {
        if (state.closing) return;
        if (state.stopTimer) { clearTimeout(state.stopTimer); state.stopTimer = null; }
        state.running = false;
        state.stopping = false;
        showInfo(t().stopped);
        updateComposer();
      });
    }

    function newSession() {
      if (state.closing || !state.booted || state.running || state.stopping || pendingAnswerCount() > 0) return;
      state.loadToken += 1;
      state.sessionLoading = false;
      state.messages = [];
      state.answers = [];
      state.diffs = [];
      state.pendingSeed = null;
      state.current = null;
      state.sessionId = "";
      state.pendingNew = true;
      // "New session" from the panel is not a task dispatch: drop the task
      // folder the composer may have been carrying.
      state.turnCwd = "";
      state.turnTaskId = "";
      clearPlan();
      state.errorNotice = null;
      state.infoNotice = null;
      state.sawResult = false;
      state.cancelled = false;
      state.userScrolled = false;
      listEl.textContent = "";
      updateChrome();
      updateComposer();
      focusInput();
    }

    // ── Events from the narrow bridge ──────────────────────────────────────────
    function handleEvent(event, data) {
      if (state.closing) return;
      var payload = isObject(data) ? data : {};
      switch (event) {
        case "messageStart":
          noteTurnActivity();
          // A new turn owns the checklist slot; the previous turn's plan is not
          // this turn's state even when the engine has not sent a new one yet.
          clearPlan();
          onMessageStart();
          break;
        case "planUpdated":
          noteTurnActivity();
          applyPlan(payload);
          break;
        case "assistantText":
          noteTurnActivity();
          appendAssistantText(typeof payload.text === "string" ? payload.text : "");
          break;
        case "modelFallback": {
          // The equipped model was rejected and the turn continued on the
          // engine's default. One honest line, rendered verbatim, never an
          // error card: the turn did not fail. The sentence is built in main
          // from the engine id and the rejected id.
          noteTurnActivity();
          if (typeof payload.message === "string" && payload.message) showInfo(payload.message);
          break;
        }
        case "toolUse": {
          noteTurnActivity();
          var used = isObject(payload.event) ? payload.event : {};
          var toolId = typeof used.id === "string" ? used.id : "";
          var toolName = typeof used.name === "string" && used.name ? used.name : "tool";
          // Codex announces a file change on item/started and again on
          // item/completed with the same card id (the final input replaces the
          // partial one). Reuse the existing line instead of drawing a second
          // one, and leave a line that already finished finished.
          if (toolId) {
            var existing = null;
            for (var mi = state.messages.length - 1; mi >= 0 && !existing; mi--) {
              var emsg = state.messages[mi];
              if (emsg.role !== "assistant") continue;
              var eparts = asArray(emsg.parts);
              for (var pi = eparts.length - 1; pi >= 0; pi--) {
                if (eparts[pi].type === "tool" && eparts[pi].id === toolId) {
                  existing = { message: emsg, part: eparts[pi] };
                  break;
                }
              }
            }
            if (existing) {
              if (existing.part.name !== toolName) {
                existing.part.name = toolName;
                renderAssistant(existing.message);
              }
              scrollToEnd(false);
              break;
            }
          }
          var current = ensureCurrent();
          current.parts.push({
            type: "tool",
            id: toolId,
            name: toolName,
            done: false,
          });
          renderAssistant(current);
          scrollToEnd(false);
          break;
        }
        case "toolResult": {
          var result = isObject(payload.event) ? payload.event : {};
          markToolDone(
            typeof result.tool_use_id === "string" ? result.tool_use_id : "",
            toolResultPart(result.content, result.is_error === true),
          );
          break;
        }
        case "patchUpdated": {
          applyPatchUpdate(payload);
          break;
        }
        case "turnDiffUpdated": {
          applyTurnDiff(payload);
          break;
        }
        case "messageEnd":
          break;
        case "turnError": {
          // A retrying error is Codex reconnecting; it is not a failed turn.
          if (payload.willRetry === true) break;
          var cancelled = state.cancelled;
          endTurn();
          if (cancelled) {
            showInfo(t().stopped);
            break;
          }
          var detail = typeof payload.details === "string" && payload.details ? " — " + payload.details : "";
          showError((typeof payload.message === "string" && payload.message ? payload.message : t().turnFailed) + detail);
          break;
        }
        case "permissionRequest": {
          var permissionCard = buildPermissionCard(payload);
          if (permissionCard.status !== "handoff") noteTurnActivity();
          addAnswer(permissionCard);
          break;
        }
        case "elicitation": {
          var elicitCard = buildElicitationCard(payload);
          if (elicitCard.status !== "handoff") noteTurnActivity();
          addAnswer(elicitCard);
          break;
        }
        case "planApprovalRequest": {
          var planCardReq = buildPlanCard(payload);
          if (planCardReq.status !== "handoff") noteTurnActivity();
          addAnswer(planCardReq);
          break;
        }
        case "serverRequestResolved": {
          // The server, the renderer or a timeout settled it. Retire the card
          // without writing an answer for an id that is already closed.
          settleAnswerElsewhere(payload.requestId, "resolved", t().resolvedElsewhere);
          break;
        }
        case "serverRequestTimedOut": {
          settleAnswerElsewhere(payload.requestId, "expired", t().requestExpired);
          break;
        }
        case "result": {
          state.sawResult = true;
          var subtype = typeof payload.subtype === "string" ? payload.subtype : "";
          var outcome = typeof payload.outcome === "string"
            ? payload.outcome
            : (subtype === "success" ? "success" : subtype.indexOf("error") === 0 ? "error" : "unknown");
          var cancelledTurn = state.cancelled;
          // Learn the conversation the turn actually ran on. A fresh thread is
          // named here first; resuming a thread keeps the id the history gave.
          var thread = payload.codexThreadId || payload.threadId || payload.claudeSessionId;
          if (typeof thread === "string" && thread) {
            state.sessionId = thread;
            state.pendingNew = false;
          }
          endTurn();
          if (cancelledTurn) showInfo(t().stopped);
          else if (outcome === "error" || outcome === "failed") showError(errorFromResult(payload));
          else if (outcome === "interrupted" || outcome === "cancelled") showInfo(t().stopped);
          updateChrome();
          scrollToEnd(false);
          break;
        }
        case "processExit": {
          var wasRunning = state.running;
          var cancelledExit = state.cancelled;
          endTurn();
          if (cancelledExit) showInfo(t().stopped);
          else if (wasRunning && !state.sawResult) showError(t().connectionClosed);
          scrollToEnd(false);
          break;
        }
        default:
          break;
      }
    }

    // ── Height ─────────────────────────────────────────────────────────────────
    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = 0;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        hostOptions.reportHeight(Math.ceil(Math.max(rect.height, CHAT_CONTENT_MIN)));
        if (state.booted && !state.userScrolled) pinToEnd();
      });
    }

    // ── Composer and keyboard ───────────────────────────────────────────────────
    input.addEventListener("input", updateComposer);
    input.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        sendPrompt();
        return;
      }
      if (event.key === "Escape") {
        // Escape is the panel's first layering: return to the ring. It does not
        // discard the draft into the menu's level stack.
        event.preventDefault();
        event.stopPropagation();
        if (typeof hostOptions.close === "function") hostOptions.close();
      }
    });
    planHead.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (!state.plan) return;
      state.plan.collapsed = state.plan.collapsed !== true;
      renderPlan();
    });
    sendBtn.addEventListener("click", function (event) {
      event.preventDefault();
      sendPrompt();
    });
    stopBtn.addEventListener("click", function (event) {
      event.preventDefault();
      stopTurn();
    });
    newSessionBtn.addEventListener("click", function (event) {
      event.preventDefault();
      newSession();
    });
    // Follow the tail until the user scrolls up. Programmatic scrolls set a
    // flag first so they never count as the user leaving the bottom.
    var lastScrollTop = 0;
    listEl.addEventListener("scroll", function () {
      var top = listEl.scrollTop;
      if (!state.programmaticScroll) {
        // Scrolling up leaves the tail; returning to the bottom resumes it.
        if (top < lastScrollTop - 1) state.userScrolled = true;
        else if (atBottom() && top >= lastScrollTop - 1) state.userScrolled = false;
        else if (!atBottom()) state.userScrolled = true;
      }
      lastScrollTop = top;
    }, { passive: true });
    listEl.addEventListener("wheel", function (event) {
      if (event.deltaY < 0) state.userScrolled = true;
    }, { passive: true });
    listEl.addEventListener("touchstart", function () {
      if (!atBottom()) state.userScrolled = true;
    }, { passive: true });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      var target = event.target;
      var editable = !!(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable));
      // The menu's document handler steps back on 0/Backspace before it checks
      // whether the focus is editable; in a chat field those are text.
      if (editable && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // A field inside an answer card is its own Escape layer: leave the
        // field (keeping the draft) and return to the composer, rather than
        // closing the whole panel while the user is only cancelling typing.
        if (editable && target && target.closest && target.closest(".answer-card")) {
          try { target.blur(); } catch (err) { /* gone */ }
          focusInput();
          return;
        }
        if (typeof hostOptions.close === "function") hostOptions.close();
      }
    });

    // ── Re-open directive (an already-mounted surface) ─────────────────────────
    // A task dispatch's two facts: the folder the fresh thread runs in, and the
    // brief the user will see. They are applied even when the engine is not
    // available, so the task still opens where the user expects; sending is
    // what fails, not the draft.
    function seedFreshComposer(source) {
      if (!source || source.fresh !== true) return;
      state.turnCwd = typeof source.cwd === "string" ? source.cwd : "";
      state.turnTaskId = typeof source.taskId === "string" ? source.taskId.trim() : "";
      if (typeof source.prefill === "string" && source.prefill) {
        input.value = source.prefill;
      }
    }

    // The conversation a reveal directive names, if it is well-shaped. `fresh`
    // always wins: a task start must never be redirected by a session id.
    function directiveSessionId(source) {
      if (!source || typeof source !== "object" || source.fresh === true) return "";
      var id = typeof source.openSessionId === "string" ? source.openSessionId.trim() : "";
      return SESSION_DIRECTIVE_ID_RE.test(id) ? id : "";
    }

    // Load one conversation's history into the already-mounted panel. This is
    // the reveal path for a reused chat surface: the same read `boot` uses,
    // with the same in-flight-turn guard as a fresh task start, and the fresh
    // task draft state is dropped so the next send continues this session.
    function loadSessionInPlace(sessionId) {
      if (state.running || state.stopping || pendingAnswerCount() > 0) {
        showInfo(t().freshBusy);
        focusInput();
        return;
      }
      state.loadToken += 1;
      var token = state.loadToken;
      state.sessionLoading = true;
      updateComposer();
      var pending;
      try {
        pending = api && typeof api.load === "function"
          ? api.load(sessionId)
          : Promise.reject(new Error("missing bridge"));
      } catch (err) {
        pending = Promise.reject(err);
      }
      Promise.resolve(pending).then(function (reply) {
        if (state.closing || token !== state.loadToken) return;
        state.sessionLoading = false;
        if (!reply || reply.ok === false) {
          showError(t().loadFailed);
          updateComposer();
          focusInput();
          return;
        }
        state.engine = isObject(reply.engine) ? reply.engine : { available: true, kind: "codex" };
        state.sessionId = typeof reply.sessionId === "string" && reply.sessionId
          ? reply.sessionId
          : sessionId;
        state.pendingNew = !state.sessionId;
        // The folder and task identity belong to a fresh task start; an opened
        // session continues with whatever main recorded for it.
        state.turnCwd = "";
        state.turnTaskId = "";
        state.messages = normalizeHistory(reply.messages);
        state.pendingSeed = isObject(reply.pending) ? reply.pending : null;
        state.current = null;
        state.stopping = false;
        state.running = reply.running === true ||
          !!(state.pendingSeed && state.pendingSeed.stale !== true);
        state.cancelled = false;
        state.sawResult = false;
        clearPlan();
        state.errorNotice = null;
        state.infoNotice = null;
        state.userScrolled = false;
        // A stale draft from the previous conversation or task must not follow
        // the user into this session.
        input.value = "";
        renderAll();
        reportHeight();
        focusInput();
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.sessionLoading = false;
        showError(t().loadFailed);
        updateComposer();
        focusInput();
      });
    }

    // The surface window is reused, so a second "start this task" must reset
    // the panel in place: drop the previous conversation, take the task folder,
    // and fill the composer. Nothing is sent. A turn already in flight is left
    // alone; discarding it would orphan work the user did not cancel.
    function applyDirective(next) {
      if (!next || typeof next !== "object") return;
      if (!state.booted) {
        // The boot read has not resolved yet: let it apply this instead of the
        // mount directive, in the same one-shot place.
        directive = next;
        return;
      }
      if (next.fresh !== true) {
        var openId = directiveSessionId(next);
        if (openId) loadSessionInPlace(openId);
        return;
      }
      if (state.running || state.stopping || pendingAnswerCount() > 0) {
        showInfo(t().freshBusy);
        focusInput();
        return;
      }
      state.loadToken += 1;
      state.sessionLoading = false;
      state.messages = [];
      state.answers = [];
      state.diffs = [];
      state.pendingSeed = null;
      state.current = null;
      state.sessionId = "";
      state.pendingNew = true;
      clearPlan();
      state.errorNotice = null;
      state.infoNotice = null;
      state.sawResult = false;
      state.cancelled = false;
      state.userScrolled = false;
      listEl.textContent = "";
      input.value = "";
      seedFreshComposer(next);
      updateChrome();
      updateComposer();
      focusInput();
    }

    // ── Boot ───────────────────────────────────────────────────────────────────
    function renderAll() {
      // This is the boot paint (history has no pending answer cards). Start with
      // an empty card list so a stale card can never outlive a reload.
      state.answers = [];
      state.diffs = [];
      listEl.textContent = "";
      for (var i = 0; i < state.messages.length; i++) {
        var message = state.messages[i];
        message._node = buildMessageNode(message);
        listEl.appendChild(message._node);
      }
      // The engine may still be waiting on the request main kept for us. The
      // seed is one-shot: a later reload reads the cache again from main.
      var seed = state.pendingSeed;
      state.pendingSeed = null;
      if (seed) {
        var replayed = buildReplayedRequest(seed);
        if (replayed) addAnswer(replayed);
      }
      updateChrome();
      updateComposer();
      state.userScrolled = false;
      forceScrollSoon();
    }

    function requestHistory(sessionId) {
      var pending;
      try {
        pending = sessionId ? api.load(sessionId) : api.load();
      } catch (err) {
        pending = Promise.reject(err);
      }
      return Promise.resolve(pending);
    }

    function finishBoot(reply, requestedSessionId) {
      state.booted = true;
      // The draft is the user's even when the engine needs attention.
      seedFreshComposer(directive);
      if (!reply || reply.ok === false) {
        state.engine = { available: false, kind: "none", reason: "load_failed" };
        showError(t().loadFailed);
      } else if (directive && directive.fresh === true) {
        // 新任务: a fresh conversation, not the tail of the active one. This
        // is the same local state its 新会话 button sets — the first send
        // asks main for a new thread. The loaded history and any pending
        // answer from the previous conversation are deliberately dropped.
        state.engine = isObject(reply.engine) ? reply.engine : { available: true, kind: "codex" };
        state.sessionId = "";
        state.messages = [];
        state.pendingNew = true;
        state.pendingSeed = null;
        state.running = false;
        state.current = null;
      } else {
        state.engine = isObject(reply.engine) ? reply.engine : { available: true, kind: "codex" };
        state.sessionId = typeof reply.sessionId === "string" && reply.sessionId
          ? reply.sessionId
          : (requestedSessionId || "");
        state.pendingNew = !state.sessionId;
        // A tab opened on an existing session (e.g. the Tasks panel's
        // "Continue adjusting") continues that thread: its folder comes from
        // main's task/session record, never from a stale fresh-task draft.
        state.turnCwd = "";
        state.turnTaskId = "";
        state.messages = normalizeHistory(reply.messages);
        state.pendingSeed = isObject(reply.pending) ? reply.pending : null;
        // A fresh replay means the turn is still waiting: show the same Stop
        // affordance a live request gets. A turn in flight without a pending
        // request (a reopened panel on a streaming conversation) is also
        // running, so Stop is available and a second send is refused. A stale
        // replay is not a live turn.
        state.running = reply.running === true ||
          !!(state.pendingSeed && state.pendingSeed.stale !== true);
        state.current = null;
      }
      renderAll();
      panel.classList.add("visible");
      reportHeight();
      focusInput();
    }

    function boot() {
      if (!api) {
        state.booted = true;
        state.engine = { available: false, kind: "none", reason: "bridge_missing" };
        renderAll();
        panel.classList.add("visible");
        reportHeight();
        focusPanel();
        return;
      }
      if (typeof api.onEvent === "function") {
        var off = api.onEvent(function (payload) {
          if (!isObject(payload)) return;
          handleEvent(typeof payload.event === "string" ? payload.event : "", payload.data);
        });
        if (typeof off === "function") state.unsub = off;
      }
      state.engine = { available: true, kind: "codex" };
      var bootSessionId = directiveSessionId(directive);
      requestHistory(bootSessionId).then(function (reply) {
        if (state.closing) return;
        // A reveal directive that arrived while the first read was in flight
        // names the conversation to show; fetch it before painting.
        var latestSessionId = directiveSessionId(directive);
        if (latestSessionId && latestSessionId !== bootSessionId) {
          bootSessionId = latestSessionId;
          return requestHistory(latestSessionId).then(function (latest) {
            if (state.closing) return;
            finishBoot(latest, latestSessionId);
          });
        }
        finishBoot(reply, bootSessionId);
      }).catch(function () {
        if (state.closing) return;
        state.booted = true;
        seedFreshComposer(directive);
        state.engine = { available: false, kind: "none", reason: "load_failed" };
        showError(t().loadFailed);
        renderAll();
        panel.classList.add("visible");
        reportHeight();
        focusPanel();
      });
    }

    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    window.addEventListener("resize", reportHeight);

    function destroy() {
      state.closing = true;
      if (state.renderFrame) {
        cancelAnimationFrame(state.renderFrame);
        state.renderFrame = 0;
      }
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = 0;
      }
      if (state.stopTimer) {
        clearTimeout(state.stopTimer);
        state.stopTimer = null;
      }
      if (typeof state.unsub === "function") {
        try { state.unsub(); } catch (err) { /* gone */ }
        state.unsub = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    // Paint the chrome before the first async load so the panel never appears
    // as an unstyled blank while the session store is read.
    updateChrome();
    updateComposer();
    showEmpty();
    panel.classList.add("visible");
    reportHeight();
    var sheetLink = sh.querySelector("link");
    if (sheetLink) sheetLink.addEventListener("load", growInput);
    boot();

    return {
      focus: focusInput,
      destroy: destroy,
      applyDirective: applyDirective,
    };
  }

  window.PetChatPanel = {
    available: true,
    mount: mount,
  };
})();
