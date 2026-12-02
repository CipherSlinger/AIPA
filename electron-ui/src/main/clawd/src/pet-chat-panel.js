/**
 * pet-chat-panel.js — the chat panel, hosted in the pet menu.
 *
 * Contract AD, v1. This is "talk and read", deliberately not a replacement for
 * AIPA's main chat. It renders:
 *   - user and assistant messages, newest at the bottom;
 *   - streaming assistant text with fenced code blocks preserved verbatim
 *     (there is no Markdown pipeline: prose is pre-wrapped text, fences become
 *     <pre> blocks, everything else is literal);
 *   - tool calls as one quiet line each: "running <tool>" → "used <tool>",
 *     never a card;
 *   - a hand-off line when the engine asks a question, with one button back to
 *     AIPA.
 *
 * What v1 deliberately does NOT do (the honest boundary):
 *   - no Markdown beyond fenced code blocks;
 *   - no tool cards, diffs, patch previews or file previews;
 *   - no permission/question/plan forms — a turn that needs an answer says so
 *     in one line and offers "Answer in AIPA";
 *   - no terminal, no @-mentions, no attachments;
 *   - no model/persona pickers.
 *
 * The bridge is the renderer's own: `window.petChatAPI` sends through the same
 * main-process send path and subscribes to a narrow event set. This module
 * owns no engine, opens no files and answers nothing on the engine's behalf.
 * It follows the other hosted guests: a shadow tree, the menu's tokens,
 * `data-mode`, `hostOptions.reportHeight`, `hostOptions.close` and Escape.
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
      <button class="ghost" id="openAipaBtn" type="button">Open AIPA</button>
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
      readOnly: "Talk & read · forms and diffs open in AIPA",
      openAipa: "Open AIPA",
      emptyTitle: "Start a conversation",
      emptySub: "The turn runs in AIPA's own conversation, so it is here when you open the app.",
      loading: "Loading the conversation…",
      loadFailed: "Could not load the conversation.",
      sendFailed: "The turn could not start.",
      turnFailed: "The turn failed.",
      stopped: "Stopped.",
      connectionClosed: "The engine connection closed.",
      handoff: "This turn needs an answer in AIPA.",
      answerInAipa: "Answer in AIPA",
      engineUnavailable: "No signed-in engine. Open AIPA to sign in.",
      engineProbeFailed: "Could not check the engine. Open AIPA.",
      runningTool: "running {name}",
      usedTool: "used {name}",
      you: "YOU",
      assistant: "AIPA",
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
      readOnly: "对话与阅读 · 表单与差异请在 AIPA 操作",
      openAipa: "打开 AIPA",
      emptyTitle: "开始一段对话",
      emptySub: "这一轮在 AIPA 自己的会话里运行，打开应用时也会在这里。",
      loading: "正在载入会话…",
      loadFailed: "无法载入会话。",
      sendFailed: "这一轮没能开始。",
      turnFailed: "这一轮失败了。",
      stopped: "已停止。",
      connectionClosed: "引擎连接已断开。",
      handoff: "这一轮需要在 AIPA 中回答。",
      answerInAipa: "在 AIPA 中回答",
      engineUnavailable: "没有已登录的引擎。请在 AIPA 中登录。",
      engineProbeFailed: "无法检查引擎。请打开 AIPA。",
      runningTool: "正在运行 {name}",
      usedTool: "已使用 {name}",
      you: "你",
      assistant: "AIPA",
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
      readOnly: "대화와 읽기 · 양식과 변경은 AIPA에서",
      openAipa: "AIPA 열기",
      emptyTitle: "대화를 시작하세요",
      emptySub: "턴은 AIPA의 대화에서 실행되므로 앱을 열 때도 여기에 있습니다.",
      loading: "대화를 불러오는 중…",
      loadFailed: "대화를 불러오지 못했습니다.",
      sendFailed: "턴을 시작하지 못했습니다.",
      turnFailed: "턴이 실패했습니다.",
      stopped: "중지됨.",
      connectionClosed: "엔진 연결이 종료되었습니다.",
      handoff: "이 턴은 AIPA에서 답해야 합니다.",
      answerInAipa: "AIPA에서 답하기",
      engineUnavailable: "로그인된 엔진이 없습니다. AIPA에서 로그인하세요.",
      engineProbeFailed: "엔진을 확인하지 못했습니다. AIPA를 여세요.",
      runningTool: "실행 중 {name}",
      usedTool: "사용함 {name}",
      you: "나",
      assistant: "AIPA",
    },
  };

  // The hosted window's ceiling is 620px; the panel asks for the content that
  // reaches it (620 - PANEL_TOP - PANEL_BOTTOM = 594) so a conversation has room
  // to breathe while the menu's own geometry still owns the clamp.
  var CHAT_CONTENT_MIN = 594;

  function mount(host, options) {
    var hostOptions = options || {};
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
    var openAipaBtn = sh.getElementById("openAipaBtn");

    var state = {
      closing: false,
      booted: false,
      running: false,
      stopping: false,
      // "新会话" was chosen: the next prompt starts a fresh thread and asks
      // main to forget the followed conversation.
      pendingNew: false,
      sessionId: "",
      engine: { available: true, kind: "codex" },
      messages: [],
      current: null,
      errorNotice: null,
      handoffNotice: null,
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
    function normalizeEntry(entry) {
      if (!isObject(entry)) return null;
      var message = isObject(entry.message) ? entry.message : null;
      var role = entry.type === "user" ? "user" : entry.type === "assistant" ? "assistant" : (message && message.role);
      if (role !== "user" && role !== "assistant") return null;
      var content = message && message.content !== undefined ? message.content : entry.content;
      if (typeof content === "string") {
        return content.trim() ? { role: role, text: content } : null;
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
        var userText = pieces.join("\n");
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

    // ── Message nodes ─────────────────────────────────────────────────────────
    function buildNoticeNode(message) {
      var node = document.createElement("div");
      node.className = "notice " + (message.kind || "info");
      var text = document.createElement("span");
      text.className = "notice-text";
      text.textContent = message.text || "";
      node.appendChild(text);
      if (message.kind === "handoff") {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "notice-btn";
        button.textContent = t().answerInAipa;
        button.addEventListener("click", function (event) {
          event.preventDefault();
          openAipa();
        });
        node.appendChild(button);
      }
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
        }
      }
    }
    function buildMessageNode(message) {
      if (message.role === "notice") return buildNoticeNode(message);
      var node = document.createElement("div");
      node.className = "msg " + message.role;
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
      if (!state.messages.length) showEmpty();
    }
    function clearError() {
      removeMessage(state.errorNotice);
      state.errorNotice = null;
    }
    function clearHandoff() {
      removeMessage(state.handoffNotice);
      state.handoffNotice = null;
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
    function showHandoff(toolName) {
      var text = t().handoff + (toolName ? " · " + toolName : "");
      if (state.handoffNotice && state.messages.indexOf(state.handoffNotice) !== -1) {
        state.handoffNotice.text = text;
        updateNotice(state.handoffNotice);
      } else {
        state.handoffNotice = { role: "notice", kind: "handoff", text: text };
        appendMessage(state.handoffNotice, true);
      }
      scrollToEnd(false);
    }

    // ── Streaming state ───────────────────────────────────────────────────────
    function ensureCurrent() {
      if (state.current) return state.current;
      var message = { role: "assistant", parts: [] };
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
    function markToolDone(toolId) {
      if (!toolId) return false;
      for (var i = state.messages.length - 1; i >= 0; i--) {
        var message = state.messages[i];
        if (message.role !== "assistant") continue;
        var parts = message.parts;
        for (var j = parts.length - 1; j >= 0; j--) {
          if (parts[j].type === "tool" && parts[j].id === toolId && !parts[j].done) {
            parts[j].done = true;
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
    function onMessageStart() {
      // A turn boundary starts a new assistant block. An empty previous block
      // (started and then abandoned) is removed rather than left as a gap.
      pruneEmptyAssistant();
      state.current = null;
      ensureCurrent();
    }
    function endTurn() {
      if (state.stopTimer) {
        clearTimeout(state.stopTimer);
        state.stopTimer = null;
      }
      state.running = false;
      state.stopping = false;
      markRunningToolsDone();
      clearHandoff();
      pruneEmptyAssistant();
      updateComposer();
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
    // Text or a tool call after a hand-off means the question was answered
    // (probably in AIPA) and the turn is moving again; the one-line offer is
    // stale.
    function noteTurnProgress() {
      if (state.handoffNotice) clearHandoff();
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
      return t().engineUnavailable;
    }
    function showEmpty() {
      listEl.hidden = state.messages.length === 0;
      emptyEl.hidden = state.messages.length !== 0;
      if (state.messages.length) return;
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
      openAipaBtn.textContent = copy.openAipa;
      showEmpty();
    }
    function updateComposer() {
      var unavailable = !engineAvailable();
      input.disabled = unavailable;
      sendBtn.disabled = unavailable || !state.booted || state.running || state.stopping || !input.value.trim();
      stopBtn.hidden = !state.running;
      stopBtn.disabled = state.stopping;
      newSessionBtn.disabled = state.running || state.stopping;
      composer.classList.toggle("is-unavailable", unavailable);
      composerHint.textContent = unavailable ? engineReasonText() : t().composerHint;
      composerCount.textContent = input.value.length ? String(input.value.length) : "";
      stopBtn.textContent = state.stopping ? t().stopping : t().stop;
    }
    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) { try { panel.focus(); } catch (err2) { /* gone */ } }
    }
    function focusInput() {
      if (!state.booted || !engineAvailable()) { focusPanel(); return; }
      try { input.focus({ preventScroll: true }); } catch (err) { focusPanel(); }
    }
    function openAipa() {
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
      }
    }

    // ── Sending ────────────────────────────────────────────────────────────────
    function sendPrompt() {
      if (state.closing || state.running || state.stopping || !state.booted || !engineAvailable()) return;
      var text = input.value.trim();
      if (!text) return;
      var userMessage = { role: "user", text: text };
      appendMessage(userMessage, true);
      input.value = "";
      clearError();
      clearHandoff();
      clearInfo();
      state.current = null;
      state.running = true;
      state.stopping = false;
      state.sawResult = false;
      state.cancelled = false;
      state.userScrolled = false;
      updateComposer();
      scrollToEnd(true);

      var options = {};
      if (state.pendingNew) options.newConversation = true;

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
          showError(t().sendFailed + (reason ? ": " + reason : ""));
          updateComposer();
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
        showError(t().sendFailed + ": " + String(err));
        updateComposer();
      });
    }

    function stopTurn() {
      if (!state.running || state.stopping) return;
      state.stopping = true;
      state.cancelled = true;
      updateComposer();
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
      if (state.closing || state.running || state.stopping) return;
      state.messages = [];
      state.current = null;
      state.sessionId = "";
      state.pendingNew = true;
      state.errorNotice = null;
      state.handoffNotice = null;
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
          noteTurnProgress();
          onMessageStart();
          break;
        case "assistantText":
          noteTurnActivity();
          noteTurnProgress();
          appendAssistantText(typeof payload.text === "string" ? payload.text : "");
          break;
        case "toolUse": {
          noteTurnActivity();
          noteTurnProgress();
          var used = isObject(payload.event) ? payload.event : {};
          var current = ensureCurrent();
          current.parts.push({
            type: "tool",
            id: typeof used.id === "string" ? used.id : "",
            name: typeof used.name === "string" && used.name ? used.name : "tool",
            done: false,
          });
          renderAssistant(current);
          scrollToEnd(false);
          break;
        }
        case "toolResult": {
          var result = isObject(payload.event) ? payload.event : {};
          markToolDone(typeof result.tool_use_id === "string" ? result.tool_use_id : "");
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
        case "permissionRequest":
        case "elicitation": {
          noteTurnActivity();
          var toolName = typeof payload.toolName === "string" && payload.toolName
            ? payload.toolName
            : (typeof payload.serverName === "string" ? payload.serverName : "");
          showHandoff(toolName);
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
          else if (outcome === "error") showError(errorFromResult(payload));
          else if (outcome === "interrupted") showInfo(t().stopped);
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
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      openAipa();
    });
    // Follow the tail until the user scrolls up. Programmatic scrolls set a
    // flag first so they never count as the user leaving the bottom.
    listEl.addEventListener("scroll", function () {
      if (!state.programmaticScroll && !atBottom()) state.userScrolled = true;
    }, { passive: true });
    listEl.addEventListener("wheel", function () { state.userScrolled = true; }, { passive: true });
    listEl.addEventListener("touchstart", function () { state.userScrolled = true; }, { passive: true });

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
        if (typeof hostOptions.close === "function") hostOptions.close();
      }
    });

    // ── Boot ───────────────────────────────────────────────────────────────────
    function renderAll() {
      listEl.textContent = "";
      for (var i = 0; i < state.messages.length; i++) {
        var message = state.messages[i];
        message._node = buildMessageNode(message);
        listEl.appendChild(message._node);
      }
      updateChrome();
      updateComposer();
      state.userScrolled = false;
      forceScrollSoon();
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
      var pending;
      try {
        pending = api.load();
      } catch (err) {
        pending = Promise.reject(err);
      }
      Promise.resolve(pending).then(function (reply) {
        if (state.closing) return;
        state.booted = true;
        if (!reply || reply.ok === false) {
          state.engine = { available: false, kind: "none", reason: "load_failed" };
          showError(t().loadFailed);
        } else {
          state.engine = isObject(reply.engine) ? reply.engine : { available: true, kind: "codex" };
          state.sessionId = typeof reply.sessionId === "string" ? reply.sessionId : "";
          state.pendingNew = !state.sessionId;
          state.messages = normalizeHistory(reply.messages);
          state.current = null;
        }
        renderAll();
        panel.classList.add("visible");
        reportHeight();
        focusInput();
      }).catch(function () {
        if (state.closing) return;
        state.booted = true;
        state.engine = { available: false, kind: "none", reason: "load_failed" };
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
    boot();

    return {
      focus: focusInput,
      destroy: destroy,
    };
  }

  window.PetChatPanel = {
    available: true,
    mount: mount,
  };
})();
