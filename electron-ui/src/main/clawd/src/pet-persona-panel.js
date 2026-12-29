/**
 * pet-persona-panel.js — the persona catalogue, hosted in the pet surface.
 *
 * Personas were the last AIPA page with no pet surface. This module owns the
 * same records the React Experts page edits, through the narrow
 * `personaPanelAPI` bridge (one fixed `prefs:set('personas')`, validated in
 * the preload).
 *
 * What this module owns:
 *   - list, search and order; create, edit, duplicate, delete (in-panel
 *     confirm) and reorder;
 *   - every field the React editor edits — name, emoji, model, system prompt,
 *     colour, output style — plus the optional description the catalogue can
 *     carry;
 *   - read-modify-write that spreads every original object, so unknown fields
 *     (import metadata, future keys) survive a save, and `presetKey` is never
 *     removed or invented.
 *
 * What it deliberately does not do: activate a persona for a chat or a
 * workflow. That stays with the conversation and the scheduler; this surface
 * is the catalogue editor.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Experts">
    <header class="head">
      <span class="eyebrow" id="eyebrow">EXPERTS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools" id="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search experts" placeholder="Search experts" title="Search experts" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="sortControl" role="group" aria-label="Sort">
        <button class="seg is-active" type="button" data-sort="order" aria-pressed="true"></button>
        <button class="seg" type="button" data-sort="name" aria-pressed="false"></button>
        <button class="seg" type="button" data-sort="updated" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
      <div class="editor" id="editor" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost ghost-primary" id="newBtn" type="button"></button>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "EXPERTS",
      scope: "EXPERTS",
      sortGroup: "Sort",
      sortOrder: "Order",
      sortName: "Name",
      sortUpdated: "Updated",
      searchPlaceholder: "Search experts",
      searchLabel: "Search experts",
      clearSearch: "Clear search",
      readOnly: "Read-only bridge · open AIPA to edit",
      footIdle: "Editable here",
      loading: "Loading…",
      loadFailed: "Couldn't load experts",
      loadFailedSub: "Check the preferences store and try again.",
      retry: "Retry",
      back: "Back",
      cancel: "Cancel",
      confirm: "Confirm",
      detailBadge: "EXPERT",
      promptTitle: "SYSTEM PROMPT",
      promptEmpty: "No system prompt.",
      presetBadge: "PRESET",
      emptyTitle: "No experts yet",
      emptySub: "Create one here, or in AIPA.",
      noMatches: "No matching experts",
      noMatchesSub: "Try a shorter search.",
      modelUnset: "No model",
      styleDefault: "Default",
      styleExplanatory: "Explanatory",
      styleLearning: "Learning",
      ageNow: "just now",
      minutesAgo: "{n}m ago",
      hoursAgo: "{n}h ago",
      daysAgo: "{n}d ago",
      newPersona: "New expert",
      edit: "Edit",
      duplicate: "Duplicate",
      moveUp: "Move up",
      moveDown: "Move down",
      delete: "Delete",
      createTitle: "NEW EXPERT",
      editTitle: "EDIT EXPERT",
      nameLabel: "Name",
      namePlaceholder: "Expert name",
      descLabel: "Description",
      descPlaceholder: "What this expert is for",
      emojiLabel: "Avatar",
      colorLabel: "Badge colour",
      modelLabel: "Preferred model",
      styleLabel: "Output style",
      promptLabel: "System prompt",
      promptPlaceholder: "Describe how this expert should behave…",
      characterCount: "{n} / {m}",
      presetLocked: "Preset key is fixed; its name and prompt resolve from the preset in AIPA.",
      save: "Save",
      create: "Create",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "Save failed",
      invalidDocument: "The document was refused.",
      writeFailed: "Could not write preferences.",
      invalidName: "Name is required.",
      invalidPrompt: "A system prompt is required.",
      limitReached: "10 experts is the limit.",
      created: "Expert created",
      updated: "Expert saved",
      duplicated: "Expert duplicated",
      deleted: "Expert deleted",
      moved: "Order updated",
      discardTitle: "Discard changes?",
      discardBody: "Your edits to this expert will be lost.",
      discard: "Discard",
      keepEditing: "Keep editing",
      confirmDeleteTitle: "Delete expert?",
      confirmDeleteBody: "“{name}” will be deleted. This cannot be undone.",
      copySuffix: " (copy)",
    },
    zh: {
      eyebrow: "专家",
      scope: "专家",
      sortGroup: "排序",
      sortOrder: "顺序",
      sortName: "名称",
      sortUpdated: "最近更新",
      searchPlaceholder: "搜索专家",
      searchLabel: "搜索专家",
      clearSearch: "清除搜索",
      readOnly: "只读桥接 · 打开 AIPA 编辑",
      footIdle: "可在此编辑",
      loading: "载入中…",
      loadFailed: "没能载入专家",
      loadFailedSub: "检查偏好设置后重试。",
      retry: "重试",
      back: "返回",
      cancel: "取消",
      confirm: "确认",
      detailBadge: "专家",
      promptTitle: "系统提示词",
      promptEmpty: "没有系统提示词。",
      presetBadge: "预设",
      emptyTitle: "还没有专家",
      emptySub: "可以在这里或 AIPA 中创建。",
      noMatches: "没有匹配的专家",
      noMatchesSub: "换个更短的词试试。",
      modelUnset: "未指定模型",
      styleDefault: "默认",
      styleExplanatory: "讲解",
      styleLearning: "学习",
      ageNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
      newPersona: "新建专家",
      edit: "编辑",
      duplicate: "复制",
      moveUp: "上移",
      moveDown: "下移",
      delete: "删除",
      createTitle: "新建专家",
      editTitle: "编辑专家",
      nameLabel: "名称",
      namePlaceholder: "专家名称",
      descLabel: "描述",
      descPlaceholder: "这个专家的用途",
      emojiLabel: "头像",
      colorLabel: "标记颜色",
      modelLabel: "首选模型",
      styleLabel: "输出风格",
      promptLabel: "系统提示词",
      promptPlaceholder: "描述这个专家应该怎样工作…",
      characterCount: "{n} / {m}",
      presetLocked: "预设标识固定；名称与提示词在 AIPA 中按预设解析。",
      save: "保存",
      create: "创建",
      saving: "正在保存…",
      saved: "已保存",
      saveFailed: "保存失败",
      invalidDocument: "文档被拒绝。",
      writeFailed: "无法写入偏好设置。",
      invalidName: "名称不能为空。",
      invalidPrompt: "系统提示词不能为空。",
      limitReached: "最多 10 个专家。",
      created: "专家已创建",
      updated: "专家已保存",
      duplicated: "专家已复制",
      deleted: "专家已删除",
      moved: "顺序已更新",
      discardTitle: "放弃更改？",
      discardBody: "对这个专家的编辑将丢失。",
      discard: "放弃",
      keepEditing: "继续编辑",
      confirmDeleteTitle: "删除专家？",
      confirmDeleteBody: "“{name}”将被删除，且无法恢复。",
      copySuffix: "（副本）",
    },
    ko: {
      eyebrow: "전문가",
      scope: "전문가",
      sortGroup: "정렬",
      sortOrder: "순서",
      sortName: "이름",
      sortUpdated: "최근 업데이트",
      searchPlaceholder: "전문가 검색",
      searchLabel: "전문가 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 브리지 · AIPA에서 편집",
      footIdle: "여기서 편집 가능",
      loading: "불러오는 중…",
      loadFailed: "전문가를 불러오지 못했습니다",
      loadFailedSub: "환경설정을 확인한 뒤 다시 시도하세요.",
      retry: "다시 시도",
      back: "뒤로",
      cancel: "취소",
      confirm: "확인",
      detailBadge: "전문가",
      promptTitle: "시스템 프롬프트",
      promptEmpty: "시스템 프롬프트가 없습니다.",
      presetBadge: "프리셋",
      emptyTitle: "아직 전문가가 없습니다",
      emptySub: "여기서 또는 AIPA에서 만드세요.",
      noMatches: "일치하는 전문가가 없습니다",
      noMatchesSub: "더 짧은 검색어를 시도하세요.",
      modelUnset: "모델 없음",
      styleDefault: "기본",
      styleExplanatory: "설명형",
      styleLearning: "학습형",
      ageNow: "방금 전",
      minutesAgo: "{n}분 전",
      hoursAgo: "{n}시간 전",
      daysAgo: "{n}일 전",
      newPersona: "새 전문가",
      edit: "편집",
      duplicate: "복제",
      moveUp: "위로",
      moveDown: "아래로",
      delete: "삭제",
      createTitle: "새 전문가",
      editTitle: "전문가 편집",
      nameLabel: "이름",
      namePlaceholder: "전문가 이름",
      descLabel: "설명",
      descPlaceholder: "이 전문가의 용도",
      emojiLabel: "아바타",
      colorLabel: "배지 색",
      modelLabel: "선호 모델",
      styleLabel: "출력 스타일",
      promptLabel: "시스템 프롬프트",
      promptPlaceholder: "이 전문가가 어떻게 행동해야 하는지 설명하세요…",
      characterCount: "{n} / {m}",
      presetLocked: "프리셋 키는 고정입니다. 이름과 프롬프트는 AIPA의 프리셋에서 해석됩니다.",
      save: "저장",
      create: "만들기",
      saving: "저장 중…",
      saved: "저장됨",
      saveFailed: "저장 실패",
      invalidDocument: "문서가 거부되었습니다.",
      writeFailed: "환경설정을 쓸 수 없습니다.",
      invalidName: "이름이 필요합니다.",
      invalidPrompt: "시스템 프롬프트가 필요합니다.",
      limitReached: "전문가는 10명까지입니다.",
      created: "전문가가 생성되었습니다",
      updated: "전문가가 저장되었습니다",
      duplicated: "전문가가 복제되었습니다",
      deleted: "전문가가 삭제되었습니다",
      moved: "순서를 업데이트했습니다",
      discardTitle: "변경 사항을 버릴까요?",
      discardBody: "이 전문가에 대한 편집 내용이 사라집니다.",
      discard: "버리기",
      keepEditing: "계속 편집",
      confirmDeleteTitle: "전문가를 삭제할까요?",
      confirmDeleteBody: "“{name}”이(가) 삭제되며 복원할 수 없습니다.",
      copySuffix: " (사본)",
    },
  };

  // The same emoji and colour palettes the React editor offers, so a persona
  // edited in either place looks the same.
  var EMOJI_PRESETS = [
    "\u{1F9D1}‍\u{1F4BC}", "\u{1F4DD}", "\u{1F9D1}‍\u{1F3EB}", "\u{1F9D1}‍\u{1F52C}",
    "\u{1F3A8}", "\u{1F4DA}", "\u{1F9D1}‍\u{1F4BB}", "\u{1F680}",
    "\u{1F9E0}", "\u{1F916}", "✨", "\u{1F30D}",
    "\u{1F3AF}", "\u{1F4CA}", "❤️", "\u{1F4A1}",
  ];
  var PERSONA_COLORS = [
    "#3b82f6", "#22c55e", "#f59e0b", "#ef4444",
    "#8b5cf6", "#ec4899", "#06b6d4", "#f97316",
  ];
  var BUILTIN_MODELS = [
    { id: "claude-opus-4-6", label: "Opus 4.6" },
    { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
    { id: "claude-haiku-4-5", label: "Haiku 4.5" },
    { id: "claude-opus-4", label: "Opus 4" },
    { id: "claude-sonnet-4-5", label: "Sonnet 4.5" },
    { id: "claude-3-7-sonnet-20250219", label: "Sonnet 3.7" },
    { id: "claude-3-5-sonnet-20241022", label: "Sonnet 3.5" },
    { id: "claude-3-5-haiku-20241022", label: "Haiku 3.5" },
  ];
  var DEFAULT_EMOJI = "\u{1F9D1}‍\u{1F4BC}";
  var DEFAULT_COLOR = "#6366f1";
  var DEFAULT_MODEL = "claude-sonnet-4-6";
  var DEFAULT_STYLE = "default";
  var OUTPUT_STYLES = ["default", "explanatory", "learning"];
  var MAX_PERSONAS = 10;
  var MAX_NAME = 30;
  var MAX_DESC = 200;
  var MAX_PROMPT = 2000;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-persona-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.personaPanelAPI || null;
    var editable = !!(api && typeof api.save === "function");

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var toolsEl = sh.getElementById("tools");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var sortControl = sh.getElementById("sortControl");
    var sortButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg"));
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var editorEl = sh.getElementById("editor");
    var footNoteEl = sh.getElementById("footNote");
    var newBtn = sh.getElementById("newBtn");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      personas: [],
      models: [],
      query: "",
      sort: "order",
      view: "list",
      selectedId: null,
      draft: null,
      dialog: null,
      notice: null,
      save: {
        inflight: false,
        pending: null,
        status: "idle",
        error: "",
        savedTimer: null,
      },
      loadToken: 0,
      loading: false,
      // Nothing may be written until the first read has answered: an empty
      // local list saved over the store would erase every stored expert.
      loaded: false,
      loadFailed: false,
      booted: false,
      closing: false,
      heightFrame: null,
      focusRequest: null,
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
    function asText(value) { return typeof value === "string" ? value.trim() : ""; }
    function ownKeys(obj) {
      return obj && typeof obj === "object" && !Array.isArray(obj) ? Object.keys(obj) : [];
    }
    function copyOwn(source, target) {
      var keys = ownKeys(source);
      for (var i = 0; i < keys.length; i++) target[keys[i]] = source[keys[i]];
      return target;
    }
    function genId() {
      return "persona-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    }
    function div(className) { var el = document.createElement("div"); el.className = className; return el; }
    function span(className, textValue) {
      var el = document.createElement("span");
      if (className) el.className = className;
      if (textValue !== undefined) el.textContent = textValue;
      return el;
    }
    function button(className, label, onClick) {
      var el = document.createElement("button");
      el.type = "button";
      el.className = className;
      el.textContent = label;
      el.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick(event);
      });
      return el;
    }
    function tryFocus(el) {
      if (!el) return false;
      try { el.focus({ preventScroll: true }); return true; } catch (err) { /* fall through */ }
      try { el.focus(); return true; } catch (err2) { return false; }
    }

    // ── Persona model helpers ────────────────────────────────────────────────
    function personaName(raw) { return asText(raw && raw.name); }
    function personaDescription(raw) { return asText(raw && raw.description); }
    function personaPrompt(raw) {
      return raw && typeof raw.systemPrompt === "string" ? raw.systemPrompt : "";
    }
    function personaEmoji(raw) { return asText(raw && raw.emoji) || DEFAULT_EMOJI; }
    function personaColor(raw) { return asText(raw && raw.color) || DEFAULT_COLOR; }
    function personaModel(raw) { return asText(raw && raw.model); }
    function personaStyle(raw) {
      var value = raw && raw.outputStyle;
      return OUTPUT_STYLES.indexOf(value) !== -1 ? value : DEFAULT_STYLE;
    }
    function personaUpdated(raw) {
      if (raw && typeof raw.updatedAt === "number" && isFinite(raw.updatedAt)) return raw.updatedAt;
      if (raw && typeof raw.createdAt === "number" && isFinite(raw.createdAt)) return raw.createdAt;
      return 0;
    }
    function personaPresetKey(raw) { return asText(raw && raw.presetKey); }
    function findPersona(id) {
      for (var i = 0; i < state.personas.length; i++) {
        if (state.personas[i] && state.personas[i].id === id) return state.personas[i];
      }
      return null;
    }
    function personaIndex(id) {
      for (var i = 0; i < state.personas.length; i++) {
        if (state.personas[i] && state.personas[i].id === id) return i;
      }
      return -1;
    }
    function modelLabel(id) {
      if (!id) return t().modelUnset;
      for (var i = 0; i < BUILTIN_MODELS.length; i++) {
        if (BUILTIN_MODELS[i].id === id) return BUILTIN_MODELS[i].label;
      }
      for (var m = 0; m < state.models.length; m++) {
        if (state.models[m] && state.models[m].id === id) {
          return asText(state.models[m].name) || id;
        }
      }
      return id;
    }
    function styleLabel(style) {
      if (style === "explanatory") return t().styleExplanatory;
      if (style === "learning") return t().styleLearning;
      return t().styleDefault;
    }
    function summary(raw) {
      var description = personaDescription(raw);
      if (description) return description;
      var prompt = personaPrompt(raw).replace(/\s+/g, " ").trim();
      return prompt.length > 120 ? prompt.slice(0, 119) + "…" : prompt;
    }

    // ── Formatting ───────────────────────────────────────────────────────────
    function relativeAge(ms) {
      if (!ms) return "";
      var delta = Date.now() - ms;
      if (delta < 60000) return t().ageNow;
      var mins = Math.floor(delta / 60000);
      if (mins < 60) return fmt(t().minutesAgo, { n: mins });
      var hours = Math.floor(mins / 60);
      if (hours < 24) return fmt(t().hoursAgo, { n: hours });
      return fmt(t().daysAgo, { n: Math.floor(hours / 24) });
    }
    function errorText(code) {
      if (code === "invalid_document") return t().invalidDocument;
      if (code === "write_failed") return t().writeFailed;
      return t().saveFailed;
    }

    // ── Filtering and sorting ────────────────────────────────────────────────
    function visibleRows() {
      var q = state.query.toLowerCase();
      var rows = state.personas.filter(function (row) {
        if (!row || typeof row !== "object") return false;
        if (!q) return true;
        return personaName(row).toLowerCase().indexOf(q) !== -1 ||
          personaDescription(row).toLowerCase().indexOf(q) !== -1 ||
          personaPrompt(row).toLowerCase().indexOf(q) !== -1 ||
          personaModel(row).toLowerCase().indexOf(q) !== -1;
      });
      if (state.sort === "order") return rows;
      rows.sort(function (a, b) {
        if (state.sort === "updated" && personaUpdated(a) !== personaUpdated(b)) {
          return personaUpdated(b) - personaUpdated(a);
        }
        var byName = personaName(a).localeCompare(personaName(b));
        if (byName !== 0) return byName;
        return personaDescription(a).localeCompare(personaDescription(b));
      });
      return rows;
    }

    // ── Status and saving ────────────────────────────────────────────────────
    function clearSavedTimer() {
      if (state.save.savedTimer) {
        clearTimeout(state.save.savedTimer);
        state.save.savedTimer = null;
      }
    }
    function setNotice(text, isError) {
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
      state.notice = { text: text, error: isError === true, timer: null };
      state.notice.timer = setTimeout(function () {
        if (!state.notice) return;
        state.notice = null;
        paintStatus();
      }, 5000);
      paintStatus();
    }
    function paintStatus() {
      var copy = t();
      var text = "";
      var isError = false;
      var isOk = false;
      if (!state.loaded) {
        text = state.loadFailed ? copy.loadFailed : copy.loading;
        isError = state.loadFailed;
      } else if (state.save.status === "failed" && !state.save.inflight && !state.save.pending) {
        text = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        isError = true;
      } else if (state.notice) {
        text = state.notice.text;
        isError = state.notice.error;
      } else if (state.save.inflight || state.save.pending) {
        text = copy.saving;
      } else if (state.save.status === "saved") {
        text = copy.saved;
        isOk = true;
      } else {
        text = editable ? copy.footIdle : copy.readOnly;
      }
      footNoteEl.textContent = text;
      footNoteEl.classList.toggle("is-error", isError);
      footNoteEl.classList.toggle("is-ok", isOk);

      var editorStatus = sh.getElementById("editorStatus");
      if (editorStatus && state.draft) {
        var message = state.draft.error || "";
        if (!message) {
          if (state.save.inflight || state.save.pending) message = copy.saving;
          else if (state.save.status === "saved") message = copy.saved;
          else if (state.save.status === "failed") message = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        }
        editorStatus.textContent = message;
        editorStatus.classList.toggle("is-error", !!state.draft.error || state.save.status === "failed");
        editorStatus.classList.toggle("is-ok", !state.draft.error && state.save.status === "saved");
      }
    }
    function scheduleSavedClear() {
      clearSavedTimer();
      state.save.savedTimer = setTimeout(function () {
        state.save.savedTimer = null;
        if (state.save.status === "saved" && !state.save.inflight && !state.save.pending) {
          state.save.status = "idle";
          paintStatus();
        }
      }, 3500);
    }
    function markDraftDirty() {
      if (!state.draft) return;
      state.draft.dirty = true;
      state.draft.rev = (state.draft.rev || 0) + 1;
      state.draft.error = "";
      clearSavedTimer();
      if (!state.save.inflight && !state.save.pending && state.save.status === "saved") {
        state.save.status = "idle";
      }
      paintStatus();
    }

    // One save in flight. A second request replaces the pending snapshot
    // instead of stacking: only the newest document is written after the first
    // answer returns. A response is never applied over local state — the panel
    // is the newer authority, and a refusal only paints "failed".
    function enqueueSave(personas, exit, rev) {
      state.save.pending = {
        personas: personas,
        exit: typeof exit === "function" ? exit : null,
        rev: typeof rev === "number" ? rev : 0,
      };
      state.save.status = "saving";
      state.save.error = "";
      clearSavedTimer();
      paintStatus();
      if (!state.save.inflight) flushSave();
    }
    function flushSave() {
      if (state.save.inflight || !state.save.pending) return;
      var job = state.save.pending;
      state.save.pending = null;
      state.save.inflight = true;
      state.save.status = "saving";
      paintStatus();

      var finish = function (result) {
        state.save.inflight = false;
        if (result && result.ok) {
          var hasPending = !!state.save.pending;
          var draftUnchanged = !state.draft || state.draft.rev === job.rev;
          if (!hasPending) {
            if (job.exit && draftUnchanged && !(state.draft && state.draft.dirty)) {
              state.save.status = "saved";
              scheduleSavedClear();
              job.exit();
            } else if (state.draft && state.draft.dirty) {
              // The save answered, but the user typed after it left. Keep the
              // editor and say the newer local state still needs a save.
              state.save.status = "idle";
            } else {
              state.save.status = "saved";
              scheduleSavedClear();
            }
          }
        } else {
          state.save.status = "failed";
          state.save.error = result && result.error ? result.error : "write_failed";
          state.save.pending = null;
        }
        if (state.save.pending) flushSave();
        else paintStatus();
      };
      var fail = function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        state.save.pending = null;
        paintStatus();
      };

      if (!api || typeof api.save !== "function") {
        fail();
        return;
      }
      try {
        Promise.resolve(api.save(job.personas)).then(finish).catch(fail);
      } catch (err) {
        fail();
      }
    }

    // ── Rendering chrome ─────────────────────────────────────────────────────
    function paintChrome() {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      var rows = visibleRows();
      countEl.textContent = String(rows.length);
      countEl.setAttribute("data-zero", rows.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      sortControl.setAttribute("aria-label", copy.sortGroup);
      for (var i = 0; i < sortButtons.length; i++) {
        var btn = sortButtons[i];
        btn.textContent = btn.dataset.sort === "updated" ? copy.sortUpdated
          : (btn.dataset.sort === "name" ? copy.sortName : copy.sortOrder);
        var active = btn.dataset.sort === state.sort;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      toolsEl.hidden = state.view === "editor";

      if (!editable) {
        newBtn.hidden = true;
        newBtn.disabled = true;
      } else {
        newBtn.textContent = copy.newPersona;
        newBtn.hidden = state.view === "editor";
        newBtn.disabled = !state.loaded || state.personas.length >= MAX_PERSONAS;
        newBtn.title = !state.loaded ? (state.loadFailed ? copy.loadFailed : copy.loading)
          : (state.personas.length >= MAX_PERSONAS ? copy.limitReached : copy.newPersona);
      }
      paintStatus();
    }

    function makeEmpty(kind) {
      var copy = t();
      var wrap = div("empty-box");
      var title = span("empty-title");
      var sub = span("empty-sub");
      if (kind === "search") {
        title.textContent = copy.noMatches;
        sub.textContent = copy.noMatchesSub;
      } else if (kind === "failed") {
        title.textContent = copy.loadFailed;
        sub.textContent = copy.loadFailedSub;
        wrap.appendChild(title);
        wrap.appendChild(sub);
        wrap.appendChild(button("act", copy.retry, function () { reload(); }));
        return wrap;
      } else {
        title.textContent = copy.emptyTitle;
        sub.textContent = copy.emptySub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    function appendSep(parent) {
      parent.appendChild(span("sep", "·"));
    }

    function hideAllViews() {
      listEl.hidden = true;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      editorEl.hidden = true;
      listEl.textContent = "";
      emptyEl.textContent = "";
      detailEl.textContent = "";
      editorEl.textContent = "";
    }

    function makeAvatar(raw, className) {
      var avatar = span(className || "row-avatar", personaEmoji(raw));
      avatar.style.setProperty("--persona-color", personaColor(raw));
      avatar.setAttribute("aria-hidden", "true");
      return avatar;
    }

    function makeRow(row, index) {
      var btn = button("row", "", function () { openDetail(row.id); });
      btn.dataset.index = String(index);
      btn.dataset.id = row.id;
      btn.setAttribute("aria-label", personaName(row));

      btn.appendChild(makeAvatar(row, "row-avatar"));

      var body = div("row-body");
      var titleLine = div("title-line");
      titleLine.appendChild(span("title", personaName(row)));
      if (personaPresetKey(row)) titleLine.appendChild(span("preset-flag", t().presetBadge));
      body.appendChild(titleLine);

      var text = summary(row);
      if (text) body.appendChild(span("description", text));

      var meta = div("meta");
      meta.appendChild(span("stat", modelLabel(personaModel(row))));
      appendSep(meta);
      meta.appendChild(span("stat", styleLabel(personaStyle(row))));
      var age = relativeAge(personaUpdated(row));
      if (age) {
        appendSep(meta);
        meta.appendChild(span("stat age", age));
      }
      body.appendChild(meta);
      btn.appendChild(body);
      btn.appendChild(span("chevron", "›"));
      return btn;
    }

    function paintList() {
      hideAllViews();
      listEl.hidden = false;
      paintChrome();
      var rows = visibleRows();
      if (!rows.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : (state.loadFailed ? "failed" : "empty")));
        reportHeight();
        return;
      }
      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i], i));
      reportHeight();
    }

    // ── Detail ───────────────────────────────────────────────────────────────
    function paintDetail() {
      var copy = t();
      var raw = findPersona(state.selectedId);
      if (!raw) {
        state.selectedId = null;
        state.view = "list";
        paintList();
        return;
      }
      hideAllViews();
      detailEl.hidden = false;
      paintChrome();

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.back, function () { backToList(); });
      back.id = "backBtn";
      head.appendChild(back);
      head.appendChild(span("detail-badge", copy.detailBadge));
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.appendChild(makeAvatar(raw, "detail-avatar"));
      title.appendChild(document.createTextNode(personaName(raw)));
      detailEl.appendChild(title);

      if (personaDescription(raw)) {
        detailEl.appendChild(span("detail-meta", personaDescription(raw)));
      }

      var stats = div("detail-stats");
      stats.appendChild(span("", modelLabel(personaModel(raw))));
      appendSep(stats);
      stats.appendChild(span("", styleLabel(personaStyle(raw))));
      var age = relativeAge(personaUpdated(raw));
      if (age) {
        appendSep(stats);
        stats.appendChild(span("", age));
      }
      detailEl.appendChild(stats);

      if (personaPresetKey(raw)) {
        detailEl.appendChild(span("detail-flag", copy.presetBadge));
      }

      if (editable && state.loaded) {
        var actions = div("detail-actions");
        actions.appendChild(button("act is-primary", copy.edit, function () { openEditor(raw.id); }));
        var duplicate = button("act", copy.duplicate, function () { duplicatePersona(raw.id); });
        duplicate.disabled = state.personas.length >= MAX_PERSONAS;
        actions.appendChild(duplicate);
        var index = personaIndex(raw.id);
        var up = button("act", copy.moveUp, function () { movePersona(raw.id, -1); });
        up.disabled = index <= 0;
        actions.appendChild(up);
        var down = button("act", copy.moveDown, function () { movePersona(raw.id, 1); });
        down.disabled = index < 0 || index >= state.personas.length - 1;
        actions.appendChild(down);
        actions.appendChild(button("act is-danger", copy.delete, function () { confirmDeletePersona(raw.id); }));
        detailEl.appendChild(actions);
      }

      var section = document.createElement("section");
      section.className = "section";
      section.appendChild(span("section-title", copy.promptTitle));
      var prompt = personaPrompt(raw);
      var promptEl = document.createElement("pre");
      promptEl.className = "prompt-text";
      if (prompt) promptEl.textContent = prompt;
      else {
        promptEl.textContent = copy.promptEmpty;
        promptEl.classList.add("is-quiet");
      }
      section.appendChild(promptEl);
      detailEl.appendChild(section);
      reportHeight();
    }

    // ── Editor ───────────────────────────────────────────────────────────────
    function makeInput(value, placeholder, maxLength) {
      var input = document.createElement("input");
      input.className = "field-input";
      input.type = "text";
      input.value = value || "";
      input.placeholder = placeholder || "";
      input.maxLength = maxLength || 500;
      input.autocomplete = "off";
      input.spellcheck = false;
      return input;
    }
    function makeTextarea(value, placeholder, maxLength, rows) {
      var area = document.createElement("textarea");
      area.className = "field-textarea";
      area.value = value || "";
      area.placeholder = placeholder || "";
      area.maxLength = maxLength || 4000;
      area.rows = rows || 3;
      area.spellcheck = false;
      return area;
    }
    function field(labelText, control, className) {
      var wrap = document.createElement("label");
      wrap.className = "field" + (className ? " " + className : "");
      wrap.appendChild(span("field-label", labelText));
      wrap.appendChild(control);
      return wrap;
    }
    function enterSaves(input) {
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commitDraft(true);
        }
      });
    }
    function ctrlEnterSaves(area) {
      area.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commitDraft(true);
        }
      });
    }

    function modelOptions(current) {
      var options = [];
      var seen = {};
      for (var i = 0; i < BUILTIN_MODELS.length; i++) {
        seen[BUILTIN_MODELS[i].id] = true;
        options.push({ id: BUILTIN_MODELS[i].id, label: BUILTIN_MODELS[i].label });
      }
      for (var m = 0; m < state.models.length; m++) {
        var model = state.models[m];
        if (!model || typeof model.id !== "string" || seen[model.id]) continue;
        seen[model.id] = true;
        options.push({ id: model.id, label: asText(model.name) || model.id });
      }
      if (current && !seen[current]) options.push({ id: current, label: current });
      return options;
    }

    function makeChoiceGrid(draft, kind) {
      var values = kind === "emoji" ? EMOJI_PRESETS.slice() : PERSONA_COLORS.slice();
      var current = kind === "emoji" ? draft.emoji : draft.color;
      if (current && values.indexOf(current) === -1) values.push(current);
      var grid = div(kind + "-grid");
      for (var i = 0; i < values.length; i++) {
        (function (value) {
          var choice = button(kind + "-choice", kind === "emoji" ? value : "", function () {
            if (kind === "emoji") draft.emoji = value;
            else draft.color = value;
            markDraftDirty();
            state.focusRequest = { selector: "." + kind + "-choice.is-active" };
            render();
          });
          if (kind === "color") {
            choice.style.setProperty("--swatch", value);
            var dot = span("color-dot");
            dot.style.setProperty("--swatch", value);
            choice.appendChild(dot);
          }
          var active = current === value || (!current && kind === "emoji" && value === DEFAULT_EMOJI) ||
            (!current && kind === "color" && value === DEFAULT_COLOR);
          if (active) {
            choice.classList.add("is-active");
            choice.dataset.active = "true";
          }
          choice.setAttribute("aria-label", value);
          choice.title = value;
          grid.appendChild(choice);
        })(values[i]);
      }
      return grid;
    }

    function paintEditor() {
      var copy = t();
      var draft = state.draft;
      if (!draft) {
        state.view = state.selectedId ? "detail" : "list";
        render();
        return;
      }
      hideAllViews();
      editorEl.hidden = false;
      paintChrome();

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.cancel, function () { cancelEditor(); });
      back.id = "editorBack";
      head.appendChild(back);
      head.appendChild(span("detail-badge", draft.mode === "create" ? copy.createTitle : copy.editTitle));
      editorEl.appendChild(head);

      var h = document.createElement("h2");
      h.className = "detail-title editor-title";
      h.textContent = draft.mode === "create" ? copy.newPersona : (asText(draft.name) || copy.editTitle);
      editorEl.appendChild(h);

      var identity = div("identity");
      var preview = div("emoji-preview");
      preview.textContent = asText(draft.emoji) || DEFAULT_EMOJI;
      preview.style.setProperty("--persona-color", asText(draft.color) || DEFAULT_COLOR);
      identity.appendChild(preview);
      var nameWrap = div("identity-name");
      var nameInput = makeInput(draft.name, copy.namePlaceholder, MAX_NAME);
      nameInput.id = "personaNameInput";
      nameInput.addEventListener("input", function () {
        draft.name = nameInput.value;
        markDraftDirty();
      });
      enterSaves(nameInput);
      nameWrap.appendChild(field(copy.nameLabel, nameInput));
      if (draft.presetKey) nameWrap.appendChild(span("field-note", copy.presetLocked));
      identity.appendChild(nameWrap);
      editorEl.appendChild(identity);

      var descInput = makeInput(draft.description, copy.descPlaceholder, MAX_DESC);
      descInput.id = "personaDescInput";
      descInput.addEventListener("input", function () {
        draft.description = descInput.value;
        markDraftDirty();
      });
      enterSaves(descInput);
      editorEl.appendChild(field(copy.descLabel, descInput));

      var emojiBlock = div("choice-block");
      emojiBlock.appendChild(span("field-label", copy.emojiLabel));
      emojiBlock.appendChild(makeChoiceGrid(draft, "emoji"));
      editorEl.appendChild(emojiBlock);

      var colorBlock = div("choice-block");
      colorBlock.appendChild(span("field-label", copy.colorLabel));
      colorBlock.appendChild(makeChoiceGrid(draft, "color"));
      editorEl.appendChild(colorBlock);

      var modelSelect = document.createElement("select");
      modelSelect.className = "field-select";
      modelSelect.id = "personaModelSelect";
      var options = modelOptions(asText(draft.model));
      for (var m = 0; m < options.length; m++) {
        var option = document.createElement("option");
        option.value = options[m].id;
        option.textContent = options[m].label;
        modelSelect.appendChild(option);
      }
      modelSelect.value = asText(draft.model) || DEFAULT_MODEL;
      modelSelect.addEventListener("change", function () {
        draft.model = modelSelect.value;
        markDraftDirty();
      });
      editorEl.appendChild(field(copy.modelLabel, modelSelect));

      var styleSelect = document.createElement("select");
      styleSelect.className = "field-select";
      styleSelect.id = "personaStyleSelect";
      var styleValues = [["default", copy.styleDefault], ["explanatory", copy.styleExplanatory], ["learning", copy.styleLearning]];
      for (var s = 0; s < styleValues.length; s++) {
        var styleOption = document.createElement("option");
        styleOption.value = styleValues[s][0];
        styleOption.textContent = styleValues[s][1];
        styleSelect.appendChild(styleOption);
      }
      styleSelect.value = personaStyle(draft);
      styleSelect.addEventListener("change", function () {
        draft.outputStyle = styleSelect.value;
        markDraftDirty();
      });
      editorEl.appendChild(field(copy.styleLabel, styleSelect));

      var prompt = makeTextarea(draft.prompt, copy.promptPlaceholder, MAX_PROMPT, 6);
      prompt.id = "personaPromptInput";
      var counter = span("field-count", fmt(copy.characterCount, { n: draft.prompt.length, m: MAX_PROMPT }));
      counter.id = "personaPromptCount";
      prompt.addEventListener("input", function () {
        draft.prompt = prompt.value;
        counter.textContent = fmt(copy.characterCount, { n: prompt.value.length, m: MAX_PROMPT });
        markDraftDirty();
      });
      ctrlEnterSaves(prompt);
      var promptWrap = field(copy.promptLabel, prompt, "prompt-field");
      promptWrap.appendChild(counter);
      editorEl.appendChild(promptWrap);

      var actions = div("editor-actions");
      // SAO's disc pair, compact so the editor row keeps its height.
      var commitLabel = draft.mode === "create" ? copy.create : copy.save;
      var commit = button("sao-circle sao-circle--ok is-compact", "", function () {
        commitDraft(true);
      });
      commit.id = "editorCommit";
      commit.setAttribute("aria-label", commitLabel);
      commit.title = commitLabel;
      actions.appendChild(commit);
      var cancel = button("sao-circle sao-circle--cancel is-compact", "", function () { cancelEditor(); });
      cancel.id = "editorCancel";
      cancel.setAttribute("aria-label", copy.cancel);
      cancel.title = copy.cancel;
      actions.appendChild(cancel);
      editorEl.appendChild(actions);
      var status = span("save-status", "");
      status.id = "editorStatus";
      editorEl.appendChild(status);
      paintStatus();
      reportHeight();
    }

    function openEditor(id) {
      if (!editable || !state.loaded) return;
      var raw = id ? findPersona(id) : null;
      if (id && !raw) return;
      state.view = "editor";
      state.draft = raw ? {
        mode: "edit",
        base: raw,
        id: raw.id,
        name: personaName(raw),
        description: personaDescription(raw),
        emoji: personaEmoji(raw),
        model: personaModel(raw) || DEFAULT_MODEL,
        prompt: personaPrompt(raw),
        color: personaColor(raw),
        outputStyle: personaStyle(raw),
        presetKey: personaPresetKey(raw),
        dirty: false,
        rev: 0,
        error: "",
      } : {
        mode: "create",
        base: null,
        id: genId(),
        name: "",
        description: "",
        emoji: DEFAULT_EMOJI,
        model: DEFAULT_MODEL,
        prompt: "",
        color: DEFAULT_COLOR,
        outputStyle: DEFAULT_STYLE,
        presetKey: "",
        dirty: false,
        rev: 0,
        error: "",
      };
      state.save.status = "idle";
      state.save.error = "";
      clearSavedTimer();
      render();
      state.focusRequest = {
        selector: "#personaNameInput:not([disabled])",
        fallback: "#editor .field-input:not([disabled])",
      };
      applyFocus();
    }

    function buildPersona() {
      var copy = t();
      var draft = state.draft;
      var name = asText(draft.name);
      if (!name) return { ok: false, error: copy.invalidName };
      var prompt = draft.prompt.trim();
      if (!prompt) return { ok: false, error: copy.invalidPrompt };
      var description = asText(draft.description).slice(0, MAX_DESC);
      var base = draft.base;
      var now = Date.now();
      var persona = copyOwn(base || {}, {});
      persona.id = draft.mode === "create" ? draft.id : base.id;
      persona.name = name.slice(0, MAX_NAME);
      if (description) persona.description = description;
      else delete persona.description;
      persona.emoji = asText(draft.emoji) || DEFAULT_EMOJI;
      persona.model = asText(draft.model) || DEFAULT_MODEL;
      persona.systemPrompt = prompt;
      persona.color = asText(draft.color) || DEFAULT_COLOR;
      persona.outputStyle = OUTPUT_STYLES.indexOf(draft.outputStyle) !== -1 ? draft.outputStyle : DEFAULT_STYLE;
      persona.createdAt = draft.mode === "create"
        ? now
        : (typeof base.createdAt === "number" && isFinite(base.createdAt) ? base.createdAt : now);
      persona.updatedAt = now;
      // The flag is identity, never a field the editor writes. A preset keeps
      // its key; a custom persona never gains one.
      if (base && personaPresetKey(base)) persona.presetKey = base.presetKey;
      else delete persona.presetKey;
      return { ok: true, persona: persona };
    }

    function commitDraft(exitAfter) {
      var draft = state.draft;
      if (!draft || !editable || !state.loaded) return;
      if (draft.mode === "create" && state.personas.length >= MAX_PERSONAS) {
        draft.error = t().limitReached;
        paintStatus();
        return;
      }
      var built = buildPersona();
      if (!built.ok) {
        draft.error = built.error;
        paintStatus();
        return;
      }
      draft.error = "";
      var persona = built.persona;
      var personas;
      if (draft.mode === "create") {
        personas = [persona].concat(state.personas);
      } else {
        personas = state.personas.map(function (entry) {
          return entry.id === draft.base.id ? persona : entry;
        });
      }
      state.personas = personas;
      state.selectedId = persona.id;
      // Keep editing against the object just saved, so a second save in the
      // same visit preserves the fields the first one wrote.
      draft.base = persona;
      draft.id = persona.id;
      draft.mode = "edit";
      draft.presetKey = personaPresetKey(persona);
      draft.dirty = false;
      var rev = draft.rev || 0;
      enqueueSave(personas, exitAfter ? function () {
        exitEditorToDetail(persona.id);
      } : null, rev);
    }

    function exitEditorToDetail(id) {
      state.draft = null;
      state.selectedId = id;
      state.view = "detail";
      focusListOrDetail();
      render();
    }
    function closeEditorNow() {
      var wasEdit = state.draft && state.draft.mode === "edit";
      var id = state.draft && state.draft.base ? state.draft.base.id : state.selectedId;
      state.draft = null;
      if (wasEdit && findPersona(id)) {
        state.selectedId = id;
        state.view = "detail";
        focusListOrDetail();
      } else {
        state.selectedId = null;
        state.view = "list";
        state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      }
      render();
    }
    function focusListOrDetail() {
      state.focusRequest = state.view === "detail" ? { selector: "#backBtn" } : { selector: ".row", fallback: "#newBtn" };
    }
    function cancelEditor() {
      if (!state.draft) { backToList(); return; }
      if (state.draft.dirty) {
        openDialog({
          title: t().discardTitle,
          body: t().discardBody,
          confirm: t().discard,
          cancel: t().keepEditing,
          danger: true,
          onConfirm: closeEditorNow,
        });
      } else {
        closeEditorNow();
      }
    }

    // ── Persona actions ──────────────────────────────────────────────────────
    function openDetail(id) {
      if (!findPersona(id)) return;
      state.selectedId = id;
      state.view = "detail";
      state.notice = null;
      state.focusRequest = { selector: "#backBtn" };
      render();
    }
    function backToList() {
      var keep = state.selectedId;
      state.view = "list";
      state.selectedId = null;
      state.focusRequest = null;
      render();
      var rows = visibleRows();
      var index = -1;
      for (var i = 0; i < rows.length; i++) if (rows[i].id === keep) { index = i; break; }
      var row = index >= 0 ? listEl.querySelector('.row[data-index="' + index + '"]') : null;
      if (row) tryFocus(row);
      else focusPanel();
    }

    function confirmDeletePersona(id) {
      var raw = findPersona(id);
      if (!raw) return;
      openDialog({
        title: t().confirmDeleteTitle,
        body: fmt(t().confirmDeleteBody, { name: personaName(raw) }),
        confirm: t().delete,
        cancel: t().cancel,
        danger: true,
        onConfirm: function () { deletePersona(id); },
      });
    }
    function deletePersona(id) {
      if (!findPersona(id)) return;
      state.personas = state.personas.filter(function (entry) { return entry.id !== id; });
      if (state.selectedId === id) state.selectedId = null;
      state.view = "list";
      enqueueSave(state.personas, null, 0);
      setNotice(t().deleted, false);
      state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      render();
    }

    function duplicatePersona(id) {
      var raw = findPersona(id);
      if (!raw) return;
      if (state.personas.length >= MAX_PERSONAS) {
        setNotice(t().limitReached, true);
        return;
      }
      var now = Date.now();
      var copy = copyOwn(raw, {});
      copy.id = genId();
      var suffix = t().copySuffix;
      var baseName = personaName(raw);
      copy.name = baseName.slice(0, Math.max(1, MAX_NAME - suffix.length)) + suffix;
      copy.createdAt = now;
      copy.updatedAt = now;
      // A duplicate is a custom expert, not a second copy of the preset: the
      // key is identity, so it must not travel to the new id.
      delete copy.presetKey;
      state.personas = [copy].concat(state.personas);
      state.selectedId = copy.id;
      state.view = "detail";
      enqueueSave(state.personas, null, 0);
      setNotice(t().duplicated, false);
      state.focusRequest = { selector: "#backBtn" };
      render();
    }

    function movePersona(id, delta) {
      var index = personaIndex(id);
      var next = index + delta;
      if (index < 0 || next < 0 || next >= state.personas.length) return;
      var personas = state.personas.slice();
      var moved = personas.splice(index, 1)[0];
      personas.splice(next, 0, moved);
      state.personas = personas;
      // Moving is an order gesture; show the order it just changed.
      state.sort = "order";
      enqueueSave(state.personas, null, 0);
      setNotice(t().moved, false);
      var same = delta < 0 ? "nth-child(3)" : "nth-child(4)";
      var other = delta < 0 ? "nth-child(4)" : "nth-child(3)";
      state.focusRequest = {
        selector: ".detail-actions .act:" + same + ":not([disabled])",
        fallback: [".detail-actions .act:" + other + ":not([disabled])", "#backBtn"],
      };
      render();
    }

    // ── Dialogs ──────────────────────────────────────────────────────────────
    var dialogCloseTimer = null;

    function prefersReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (err) {
        return false;
      }
    }

    function openDialog(options) {
      if (state.dialog) closeDialog(false);
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      dialogLayer.classList.remove("is-closing");
      var opener = sh.activeElement || document.activeElement;
      state.dialog = {
        title: options.title || "",
        body: options.body || "",
        confirm: options.confirm || t().confirm,
        cancel: options.cancel || t().cancel,
        danger: options.danger === true,
        onConfirm: options.onConfirm,
        opener: opener && opener !== sh ? opener : null,
      };
      paintDialog();
    }
    function paintDialog() {
      var dialog = state.dialog;
      dialogLayer.textContent = "";
      if (!dialog) {
        dialogLayer.hidden = true;
        return;
      }
      dialogLayer.hidden = false;
      var box = div("dialog sao-dialog is-confirm");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.dataset.danger = dialog.danger ? "true" : "false";
      var titleBand = div("sao-band sao-band-title");
      var title = document.createElement("h2");
      title.className = "dialog-title sao-title";
      title.id = "dialogTitle";
      title.textContent = dialog.title;
      titleBand.appendChild(title);
      box.setAttribute("aria-labelledby", "dialogTitle");
      box.appendChild(titleBand);
      var bodyBand = div("sao-band sao-band-body");
      var body = document.createElement("p");
      body.className = "dialog-body";
      body.textContent = dialog.body;
      bodyBand.appendChild(body);
      box.appendChild(bodyBand);
      var actions = div("sao-band sao-band-actions dialog-actions");
      var cancel = button("sao-circle sao-circle--cancel", "", function () { closeDialog(true); });
      cancel.id = "dialogCancel";
      cancel.setAttribute("aria-label", dialog.cancel);
      cancel.title = dialog.cancel;
      var confirm = button("sao-circle sao-circle--ok", "", function () {
        confirmDialog();
      });
      confirm.id = "dialogConfirm";
      confirm.setAttribute("aria-label", dialog.confirm);
      confirm.title = dialog.confirm;
      actions.appendChild(cancel);
      actions.appendChild(confirm);
      box.appendChild(actions);
      dialogLayer.appendChild(box);
      tryFocus(confirm);
    }
    function confirmDialog() {
      if (!state.dialog) return;
      var action = state.dialog.onConfirm;
      closeDialog(false);
      if (typeof action === "function") action();
    }
    function closeDialog(restoreFocus) {
      var opener = state.dialog ? state.dialog.opener : null;
      state.dialog = null;
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      var box = dialogLayer.querySelector(".sao-dialog");
      if (!prefersReducedMotion() && box) {
        box.classList.add("is-closing");
        dialogLayer.classList.add("is-closing");
        dialogCloseTimer = setTimeout(function () {
          dialogCloseTimer = null;
          dialogLayer.hidden = true;
          dialogLayer.textContent = "";
          dialogLayer.classList.remove("is-closing");
        }, 180);
      } else {
        dialogLayer.hidden = true;
        dialogLayer.textContent = "";
        dialogLayer.classList.remove("is-closing");
      }
      if (restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
        tryFocus(opener);
      } else if (restoreFocus) {
        focusPanel();
      }
    }

    // ── Focus ────────────────────────────────────────────────────────────────
    function applyFocus() {
      var request = state.focusRequest;
      state.focusRequest = null;
      if (!request) return;
      if (typeof request === "string") request = { selector: request };
      function pick(selector) {
        if (!selector) return null;
        var candidates = Array.prototype.slice.call(sh.querySelectorAll(selector));
        for (var i = 0; i < candidates.length; i++) {
          if (!candidates[i].disabled) return candidates[i];
        }
        return null;
      }
      var el = pick(request.selector);
      if (!el && request.fallback) {
        var fallbacks = Array.isArray(request.fallback) ? request.fallback : [request.fallback];
        for (var f = 0; f < fallbacks.length && !el; f++) el = pick(fallbacks[f]);
      }
      if (el) tryFocus(el);
      else focusPanel();
    }
    function focusPanel() {
      tryFocus(panel);
    }
    function focusSearch(selectAll) {
      try {
        searchInput.focus({ preventScroll: true });
        if (selectAll) searchInput.select();
      } catch (err) { /* gone */ }
    }
    function isEditable(target) {
      var el = target;
      while (el) {
        if (el === sh) break;
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
            el.isContentEditable === true) return true;
        el = el.parentNode;
      }
      return false;
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function adopt(payload) {
      var incoming = payload && Array.isArray(payload.personas) ? payload.personas : [];
      var personas = [];
      var seen = {};
      for (var i = 0; i < incoming.length; i++) {
        var row = incoming[i];
        if (!row || typeof row !== "object") continue;
        if (typeof row.id !== "string" || !row.id || seen[row.id]) continue;
        if (typeof row.name !== "string" || !row.name.trim()) continue;
        seen[row.id] = true;
        personas.push(row);
      }
      var models = payload && Array.isArray(payload.availableModels) ? payload.availableModels : [];
      state.personas = personas;
      state.models = models.filter(function (model) {
        return model && typeof model === "object" && typeof model.id === "string";
      });
    }
    function reload() {
      if (state.closing) return;
      var token = ++state.loadToken;
      if (!api) {
        state.loading = false;
        state.loaded = false;
        state.loadFailed = true;
        state.personas = [];
        state.models = [];
        render();
        return;
      }
      state.loading = true;
      var request;
      if (typeof api.load === "function") request = Promise.resolve(api.load());
      else request = Promise.resolve({ ok: false, personas: [], availableModels: [] });
      request.then(function (payload) {
        if (state.closing || token !== state.loadToken) return;
        // A load that answers after the user started editing must not replace
        // the newer local state.
        if (state.save.inflight || state.save.pending || state.draft) {
          state.loading = false;
          return;
        }
        state.loading = false;
        if (!payload || payload.ok === false) {
          // A failed read is not an empty catalogue. Keep the gate closed so
          // the first save cannot write an empty list over the real store.
          state.loadFailed = true;
          state.loaded = false;
          state.personas = [];
          state.models = [];
          render();
          return;
        }
        state.loaded = true;
        state.loadFailed = false;
        adopt(payload);
        render();
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        state.loadFailed = true;
        state.loaded = false;
        state.personas = [];
        state.models = [];
        render();
      });
    }

    // ── Height reporting ─────────────────────────────────────────────────────
    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var scroller = !listEl.hidden ? listEl
          : (!detailEl.hidden ? detailEl : (!editorEl.hidden ? editorEl : null));
        var hiddenByScroll = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
    }

    function render() {
      if (state.view === "editor" && !state.draft) state.view = state.selectedId ? "detail" : "list";
      if (state.view === "detail" && !findPersona(state.selectedId)) {
        state.view = "list";
        state.selectedId = null;
      }
      if (state.view === "editor") paintEditor();
      else if (state.view === "detail") paintDetail();
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
      applyFocus();
      reportHeight();
    }

    function selectFromSearch(query) {
      state.query = query;
      if (state.view !== "list") {
        state.view = "list";
        state.selectedId = null;
        state.draft = null;
      }
      render();
    }
    function setSort(sort) {
      if (sort !== "order" && sort !== "name" && sort !== "updated") return;
      if (sort === state.sort) return;
      state.sort = sort;
      render();
      var active = sortControl.querySelector('.seg[data-sort="' + state.sort + '"]');
      if (active) tryFocus(active);
      else focusPanel();
    }

    // ── Events ───────────────────────────────────────────────────────────────
    searchInput.addEventListener("input", function () {
      selectFromSearch(searchInput.value);
    });
    searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.query) {
        event.preventDefault();
        event.stopPropagation();
        searchInput.value = "";
        selectFromSearch("");
      }
    });
    searchClear.addEventListener("click", function (event) {
      event.preventDefault();
      searchInput.value = "";
      selectFromSearch("");
      focusSearch(false);
    });
    for (var s = 0; s < sortButtons.length; s++) {
      (function (btn) {
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          setSort(btn.dataset.sort);
        });
      })(sortButtons[s]);
    }
    newBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (!editable) return;
      if (state.personas.length >= MAX_PERSONAS) {
        setNotice(t().limitReached, true);
        return;
      }
      openEditor(null);
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    editorEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    dialogLayer.addEventListener("click", function (event) {
      if (event.target === dialogLayer) closeDialog(true);
    });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // A dialog owns Escape and Enter. Escape cancels and returns focus to
      // the opener; Enter submits the in-panel action.
      if (state.dialog) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeDialog(true);
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          var active = sh.activeElement;
          if (active && active.id === "dialogCancel") closeDialog(true);
          else confirmDialog();
          return;
        }
        if (event.key === "Tab") {
          var focusables = Array.prototype.slice.call(
            dialogLayer.querySelectorAll("button:not([disabled])"),
          );
          if (focusables.length) {
            var at = focusables.indexOf(sh.activeElement);
            var next = event.shiftKey
              ? (at <= 0 ? focusables.length - 1 : at - 1)
              : (at < 0 || at >= focusables.length - 1 ? 0 : at + 1);
            event.preventDefault();
            event.stopPropagation();
            tryFocus(focusables[next]);
          }
          return;
        }
        return;
      }

      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (state.view === "editor") {
          cancelEditor();
          return;
        }
        if (state.view === "detail") {
          backToList();
          return;
        }
        if (state.query) {
          searchInput.value = "";
          selectFromSearch("");
          return;
        }
        if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }

      if (isEditable(event.target)) return;

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && state.view === "list") {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }

      if ((event.key === "ArrowUp" || event.key === "ArrowDown") &&
          (state.view === "list" || state.view === "detail")) {
        event.preventDefault();
        event.stopPropagation();
        if (state.view === "list") {
          var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
          if (!rows.length) return;
          var index = rows.indexOf(sh.activeElement);
          index = index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          tryFocus(rows[index]);
        } else {
          detailEl.scrollTop += event.key === "ArrowDown" ? 48 : -48;
        }
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = sh.activeElement;
        if (active && active.classList && active.classList.contains("row")) {
          event.preventDefault();
          event.stopPropagation();
          openDetail(active.dataset.id);
        }
      }
    });

    // ── Boot ─────────────────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    window.addEventListener("resize", reportHeight);

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
      clearSavedTimer();
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      reload();
    }
    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    setTimeout(start, 150);

    return {
      focus: focusPanel,
      destroy: destroy,
    };
  }

  window.PetPersonaPanel = {
    available: true,
    mount: mount,
  };
})();
