/**
 * pet-notes-panel.js — the Notes page, hosted in the pet surface.
 *
 * Notes are the `notes` preference and their categories the
 * `noteCategories` preference. Both are read through `prefs:get` and written
 * through the same `prefs:set` pair the React Notes page used; no new channel
 * exists and no other key is reachable from this bridge.
 *
 * The pet surface is now the editor:
 *   - create a note, edit its title and body, move it to a category;
 *   - reorder it in the stored array, pin state untouched;
 *   - delete it after an in-panel confirmation.
 *
 * Changes save on their own. One write is in flight at a time; keystrokes that
 * arrive during a write coalesce into the next snapshot. A response never
 * replaces local state — the editor is the newer authority and a refusal only
 * paints "failed". Unknown fields on a note or category are kept because the
 * panel mutates the stored objects instead of rebuilding them; the preload
 * copies those unknown fields through its whole-document validation.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Notes">
    <header class="head">
      <span class="eyebrow" id="eyebrow">NOTES</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools" id="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search notes" placeholder="Search notes" title="Search notes" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost ghost-primary" id="newBtn" type="button">New note</button>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "NOTES",
      scope: "NOTES",
      searchPlaceholder: "Search notes",
      searchLabel: "Search notes",
      clearSearch: "Clear search",
      footIdle: "Editable here · changes save automatically",
      footReadOnly: "Read-only bridge · writing is unavailable",
      emptyTitle: "No notes yet",
      emptySub: "Create one here. Notes save as you type.",
      noMatches: "No matching notes",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      detailBadge: "NOTE",
      newNote: "New note",
      titleLabel: "Title",
      titlePlaceholder: "Note title",
      bodyLabel: "Content",
      bodyPlaceholder: "Write something…",
      categoryLabel: "Category",
      uncategorized: "Uncategorized",
      untitled: "Untitled",
      pinned: "Pinned",
      moveUp: "Move up",
      moveDown: "Move down",
      delete: "Delete",
      deleteTitle: "Delete this note?",
      deleteBody: "“{title}” will be deleted permanently. This cannot be undone.",
      deleteConfirm: "Delete note",
      cancel: "Cancel",
      confirm: "Confirm",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "Save failed",
      invalidDocument: "The document was refused.",
      writeFailed: "Could not write preferences.",
      limitReached: "100 notes is the limit.",
      created: "Note created",
      deleted: "Note deleted",
      moved: "Order updated",
      autoSaveHint: "Changes save automatically. Ctrl+Enter saves now.",
      wordsOne: "{n} word",
      wordsMany: "{n} words",
      noWords: "empty",
      ageNow: "now",
      minutesAgo: "{n}m ago",
      hoursAgo: "{n}h ago",
      daysAgo: "{n}d ago",
      createdLabel: "Created {when}",
      updatedLabel: "Updated {when}",
      orderLabel: "Order {n}/{total}",
      readOnly: "Read-only bridge",
    },
    zh: {
      eyebrow: "笔记",
      scope: "笔记",
      searchPlaceholder: "搜索笔记",
      searchLabel: "搜索笔记",
      clearSearch: "清除搜索",
      footIdle: "可在此编辑 · 更改会自动保存",
      footReadOnly: "只读桥接 · 无法写入",
      emptyTitle: "还没有笔记",
      emptySub: "可以在这里创建；输入时自动保存。",
      noMatches: "没有匹配的笔记",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      detailBadge: "笔记",
      newNote: "新建笔记",
      titleLabel: "标题",
      titlePlaceholder: "笔记标题",
      bodyLabel: "内容",
      bodyPlaceholder: "写点什么…",
      categoryLabel: "分类",
      uncategorized: "未分类",
      untitled: "无标题",
      pinned: "置顶",
      moveUp: "上移",
      moveDown: "下移",
      delete: "删除",
      deleteTitle: "删除这篇笔记？",
      deleteBody: "“{title}”将被永久删除，无法恢复。",
      deleteConfirm: "删除笔记",
      cancel: "取消",
      confirm: "确认",
      saving: "正在保存…",
      saved: "已保存",
      saveFailed: "保存失败",
      invalidDocument: "文档被拒绝。",
      writeFailed: "无法写入偏好设置。",
      limitReached: "最多 100 篇笔记。",
      created: "笔记已创建",
      deleted: "笔记已删除",
      moved: "顺序已更新",
      autoSaveHint: "更改会自动保存。Ctrl+Enter 立即保存。",
      wordsOne: "{n} 个词",
      wordsMany: "{n} 个词",
      noWords: "空",
      ageNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
      createdLabel: "创建于 {when}",
      updatedLabel: "更新于 {when}",
      orderLabel: "顺序 {n}/{total}",
      readOnly: "只读桥接",
    },
    ko: {
      eyebrow: "노트",
      scope: "노트",
      searchPlaceholder: "노트 검색",
      searchLabel: "노트 검색",
      clearSearch: "검색 지우기",
      footIdle: "여기서 편집 가능 · 변경 사항은 자동 저장됩니다",
      footReadOnly: "읽기 전용 브리지 · 쓰기 불가",
      emptyTitle: "아직 노트가 없습니다",
      emptySub: "여기서 만드세요. 입력하는 대로 저장됩니다.",
      noMatches: "일치하는 노트가 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      detailBadge: "노트",
      newNote: "새 노트",
      titleLabel: "제목",
      titlePlaceholder: "노트 제목",
      bodyLabel: "내용",
      bodyPlaceholder: "무언가 적어 보세요…",
      categoryLabel: "분류",
      uncategorized: "분류 없음",
      untitled: "제목 없음",
      pinned: "고정",
      moveUp: "위로",
      moveDown: "아래로",
      delete: "삭제",
      deleteTitle: "이 노트를 삭제할까요?",
      deleteBody: "“{title}”이(가) 영구 삭제됩니다. 되돌릴 수 없습니다.",
      deleteConfirm: "노트 삭제",
      cancel: "취소",
      confirm: "확인",
      saving: "저장 중…",
      saved: "저장됨",
      saveFailed: "저장 실패",
      invalidDocument: "문서가 거부되었습니다.",
      writeFailed: "환경설정을 쓸 수 없습니다.",
      limitReached: "노트는 100개까지입니다.",
      created: "노트가 생성되었습니다",
      deleted: "노트가 삭제되었습니다",
      moved: "순서를 업데이트했습니다",
      autoSaveHint: "변경 사항은 자동 저장됩니다. Ctrl+Enter로 즉시 저장합니다.",
      wordsOne: "{n}단어",
      wordsMany: "{n}단어",
      noWords: "비어 있음",
      ageNow: "방금",
      minutesAgo: "{n}분 전",
      hoursAgo: "{n}시간 전",
      daysAgo: "{n}일 전",
      createdLabel: "{when}에 생성",
      updatedLabel: "{when}에 업데이트",
      orderLabel: "순서 {n}/{total}",
      readOnly: "읽기 전용 브리지",
    },
  };

  var MAX_NOTES = 100;
  var SAVE_DELAY_MS = 600;
  var SAVED_CLEAR_MS = 3200;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-notes-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.notesPanelAPI || null;
    var editable = !!(api && typeof api.save === "function");

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var toolsEl = sh.getElementById("tools");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var newBtn = sh.getElementById("newBtn");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      notes: [],
      categories: [],
      categoryById: {},
      query: "",
      view: "list",
      selectedId: "",
      booted: false,
      closing: false,
      loading: false,
      edited: false,
      loadToken: 0,
      dialog: null,
      notice: null,
      save: {
        inflight: false,
        pending: false,
        status: "idle",
        error: "",
        timer: null,
        savedTimer: null,
      },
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
    function asText(value) { return typeof value === "string" ? value : ""; }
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
    function genId(prefix) {
      return prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    }

    // ── Normalization ────────────────────────────────────────────────────────
    // The stored objects are kept whole. A field the panel cannot paint is
    // filled with the model's default, and a category id whose category no
    // longer exists is cleared — otherwise the whole document would fail the
    // preload's "known category" check on every save. Unknown keys stay.
    function adoptCategories(categories) {
      var rows = [];
      var seen = {};
      var now = Date.now();
      var incoming = asArray(categories);
      for (var i = 0; i < incoming.length; i++) {
        var raw = incoming[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        if (typeof raw.id !== "string" || !raw.id || seen[raw.id]) continue;
        if (typeof raw.name !== "string" || !raw.name.trim()) continue;
        seen[raw.id] = true;
        if (typeof raw.color !== "string") raw.color = "";
        if (raw.emoji !== undefined && typeof raw.emoji !== "string") delete raw.emoji;
        if (typeof raw.createdAt !== "number" || !isFinite(raw.createdAt)) raw.createdAt = now;
        rows.push(raw);
      }
      state.categories = rows;
      state.categoryById = {};
      for (var c = 0; c < rows.length; c++) state.categoryById[rows[c].id] = rows[c];
    }
    function adoptNotes(notes) {
      var rows = [];
      var seen = {};
      var now = Date.now();
      var incoming = asArray(notes);
      for (var i = 0; i < incoming.length; i++) {
        var raw = incoming[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        if (typeof raw.id !== "string" || !raw.id || seen[raw.id]) continue;
        seen[raw.id] = true;
        if (typeof raw.title !== "string") raw.title = "";
        if (typeof raw.content !== "string") raw.content = "";
        if (typeof raw.createdAt !== "number" || !isFinite(raw.createdAt)) raw.createdAt = now;
        if (typeof raw.updatedAt !== "number" || !isFinite(raw.updatedAt)) raw.updatedAt = raw.createdAt;
        if (raw.categoryId !== undefined && raw.categoryId !== null) {
          if (typeof raw.categoryId !== "string" || !state.categoryById[raw.categoryId]) {
            delete raw.categoryId;
          }
        }
        if (raw.pinned !== undefined && typeof raw.pinned !== "boolean") raw.pinned = false;
        rows.push(raw);
      }
      state.notes = rows;
    }
    function noteById(id) {
      for (var i = 0; i < state.notes.length; i++) {
        if (state.notes[i].id === id) return state.notes[i];
      }
      return null;
    }
    function noteIndex(id) {
      for (var i = 0; i < state.notes.length; i++) {
        if (state.notes[i].id === id) return i;
      }
      return -1;
    }
    function categoryFor(note) {
      return note && note.categoryId ? state.categoryById[note.categoryId] || null : null;
    }
    function categoryText(note) {
      var category = categoryFor(note);
      return category ? category.name : t().uncategorized;
    }
    function titleText(note) {
      var title = asText(note && note.title).trim();
      if (title) return title;
      var content = asText(note && note.content);
      var lines = content.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line) return line.slice(0, 40);
      }
      return t().untitled;
    }
    function wordCount(note) {
      var content = asText(note && note.content).trim();
      return content ? content.split(/\s+/).length : 0;
    }
    function wordText(n) {
      if (!n) return t().noWords;
      return n === 1 ? fmt(t().wordsOne, { n: n }) : fmt(t().wordsMany, { n: n });
    }

    // ── Dates ────────────────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function localDayKey(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }
    function formatWhen(ms) {
      if (!ms) return "—";
      var date = new Date(ms);
      return localDayKey(date) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }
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

    // ── Filtering ────────────────────────────────────────────────────────────
    function rowMatches(note, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (titleText(note).toLowerCase().indexOf(q) !== -1) return true;
      if (asText(note.content).toLowerCase().indexOf(q) !== -1) return true;
      if (asText(note.id).toLowerCase().indexOf(q) !== -1) return true;
      return categoryText(note).toLowerCase().indexOf(q) !== -1;
    }
    function visibleNotes() {
      return state.notes.filter(function (note) { return rowMatches(note, state.query); });
    }

    // ── Status ───────────────────────────────────────────────────────────────
    function clearSavedTimer() {
      if (state.save.savedTimer) {
        clearTimeout(state.save.savedTimer);
        state.save.savedTimer = null;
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
      }, SAVED_CLEAR_MS);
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
    function errorText(code) {
      if (code === "invalid_document") return t().invalidDocument;
      if (code === "write_failed") return t().writeFailed;
      return t().saveFailed;
    }
    function paintStatus() {
      var copy = t();
      var text;
      var isError = false;
      var isOk = false;
      if (state.save.status === "failed" && !state.save.inflight && !state.save.pending && !state.save.timer) {
        text = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        isError = true;
      } else if (state.notice) {
        text = state.notice.text;
        isError = state.notice.error;
      } else if (state.save.inflight || state.save.pending || state.save.timer) {
        text = copy.saving;
      } else if (state.save.status === "saved") {
        text = copy.saved;
        isOk = true;
      } else {
        text = editable ? copy.footIdle : copy.footReadOnly;
      }
      footNoteEl.textContent = text;
      footNoteEl.classList.toggle("is-error", isError);
      footNoteEl.classList.toggle("is-ok", isOk);
      var detailStatus = sh.getElementById("detailStatus");
      if (detailStatus) {
        detailStatus.textContent = copy.autoSaveHint;
        detailStatus.classList.toggle("is-error", false);
      }
    }

    // ── Saving ───────────────────────────────────────────────────────────────
    // One write in flight. Edits made while it is away leave `pending` set;
    // when the answer returns, only the newest document is written. A response
    // never replaces `state.notes`: the local objects are the newer authority.
    function clearSaveTimer() {
      if (state.save.timer) {
        clearTimeout(state.save.timer);
        state.save.timer = null;
      }
    }
    function markEdited() {
      state.edited = true;
      clearSavedTimer();
      if (!state.save.inflight && !state.save.pending && state.save.status === "saved") {
        state.save.status = "idle";
      }
      paintStatus();
    }
    function scheduleSave(delay) {
      markEdited();
      clearSaveTimer();
      state.save.timer = setTimeout(function () {
        state.save.timer = null;
        enqueueSave();
      }, typeof delay === "number" ? delay : SAVE_DELAY_MS);
    }
    function flushSaveNow() {
      clearSaveTimer();
      enqueueSave();
    }
    function enqueueSave() {
      state.save.pending = true;
      if (!state.save.inflight) flushSave();
      else paintStatus();
    }
    function flushSave() {
      if (state.save.inflight || !state.save.pending || state.closing) return;
      state.save.pending = false;
      state.save.inflight = true;
      state.save.status = "saving";
      state.save.error = "";
      clearSavedTimer();
      paintStatus();
      if (!editable) {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        paintStatus();
        return;
      }
      var finish = function (result) {
        state.save.inflight = false;
        if (state.closing) return;
        if (result && result.ok === true) {
          if (state.save.pending) {
            flushSave();
            return;
          }
          state.save.status = "saved";
          scheduleSavedClear();
        } else {
          state.save.status = "failed";
          state.save.error = result && result.error ? result.error : "write_failed";
          state.save.pending = false;
        }
        paintStatus();
      };
      var fail = function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        state.save.pending = false;
        paintStatus();
      };
      try {
        // The invoke serializes the current arrays immediately; later edits
        // mutate the live state and are not part of this request.
        Promise.resolve(api.save({
          notes: state.notes,
          categories: state.categories,
        })).then(finish).catch(fail);
      } catch (err) {
        fail();
      }
    }

    // ── Chrome ───────────────────────────────────────────────────────────────
    function paintChrome(rows) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(rows.length);
      countEl.setAttribute("data-zero", rows.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      toolsEl.hidden = state.view === "detail";
      // The surface's bridge writes; an older menu bridge only reads and gets
      // the one hand-off that is still honest in that host.
      if (editable) {
        newBtn.textContent = copy.newNote;
        newBtn.hidden = state.view === "detail";
        newBtn.disabled = false;
      } else {
        // A read-only host has nowhere to hand the create gesture: hide it
        // rather than offering a button that would do nothing.
        newBtn.hidden = true;
        newBtn.disabled = true;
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
    function makeRow(note) {
      var copy = t();
      var btn = button("row", "", function () { openNote(note.id); });
      btn.dataset.id = note.id;
      btn.setAttribute("aria-label", titleText(note));

      var body = div("row-body");
      body.appendChild(span("title", titleText(note)));

      var meta = div("meta");
      var category = categoryFor(note);
      if (category) {
        var dot = span("cat-dot");
        if (category.color) dot.style.background = category.color;
        meta.appendChild(dot);
      }
      meta.appendChild(span("category", categoryText(note)));
      appendSep(meta);
      meta.appendChild(span("", relativeAge(note.updatedAt) || formatWhen(note.updatedAt)));
      appendSep(meta);
      meta.appendChild(span("", wordText(wordCount(note))));
      if (note.pinned === true) {
        appendSep(meta);
        meta.appendChild(span("pinned", copy.pinned));
      }
      body.appendChild(meta);
      btn.appendChild(body);
      return btn;
    }

    function hideAllViews() {
      listEl.hidden = true;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      listEl.textContent = "";
      emptyEl.textContent = "";
      detailEl.textContent = "";
    }

    function paintList() {
      hideAllViews();
      listEl.hidden = false;
      paintChrome(visibleNotes());
      var rows = visibleNotes();
      if (!rows.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : "empty"));
        reportHeight();
        return;
      }
      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i]));
      reportHeight();
    }

    // ── Detail / editor ──────────────────────────────────────────────────────
    function makeInput(value, placeholder, maxLength) {
      var input = document.createElement("input");
      input.className = "field-input";
      input.type = "text";
      input.value = value || "";
      input.placeholder = placeholder || "";
      input.maxLength = maxLength || 2000;
      input.autocomplete = "off";
      input.spellcheck = false;
      return input;
    }
    function makeTextarea(value, placeholder) {
      var area = document.createElement("textarea");
      area.className = "field-textarea";
      area.value = value || "";
      area.placeholder = placeholder || "";
      area.rows = 12;
      area.spellcheck = false;
      return area;
    }
    function field(labelText, control) {
      var wrap = document.createElement("label");
      wrap.className = "field";
      wrap.appendChild(span("field-label", labelText));
      wrap.appendChild(control);
      return wrap;
    }

    function paintDetail() {
      var copy = t();
      var note = noteById(state.selectedId);
      if (!note) {
        state.view = "list";
        state.selectedId = "";
        paintList();
        return;
      }
      hideAllViews();
      detailEl.hidden = false;
      paintChrome(visibleNotes());

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.back, function () { backToList(); });
      back.id = "backBtn";
      head.appendChild(back);
      head.appendChild(span("detail-badge", categoryText(note)));
      detailEl.appendChild(head);

      var titleInput = makeInput(note.title, copy.titlePlaceholder, 2000);
      titleInput.id = "noteTitleInput";
      titleInput.disabled = !editable;
      titleInput.addEventListener("input", function () {
        note.title = titleInput.value;
        touch(note);
        scheduleSave();
      });
      titleInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          flushSaveNow();
        }
      });
      detailEl.appendChild(field(copy.titleLabel, titleInput));

      var meta = div("detail-meta");
      meta.appendChild(span("", fmt(copy.createdLabel, { when: formatWhen(note.createdAt) })));
      appendSep(meta);
      meta.appendChild(span("", fmt(copy.updatedLabel, { when: formatWhen(note.updatedAt) })));
      appendSep(meta);
      meta.appendChild(span("", wordText(wordCount(note))));
      if (note.pinned === true) {
        appendSep(meta);
        meta.appendChild(span("", copy.pinned));
      }
      var index = noteIndex(note.id);
      if (index >= 0) {
        appendSep(meta);
        meta.appendChild(span("", fmt(copy.orderLabel, { n: index + 1, total: state.notes.length })));
      }
      detailEl.appendChild(meta);

      if (editable) {
        var actions = div("detail-actions");
        var up = button("act", copy.moveUp, function () { moveNote(note.id, -1); });
        up.dataset.move = "up";
        up.disabled = index <= 0;
        actions.appendChild(up);
        var down = button("act", copy.moveDown, function () { moveNote(note.id, 1); });
        down.dataset.move = "down";
        down.disabled = index < 0 || index >= state.notes.length - 1;
        actions.appendChild(down);
        actions.appendChild(button("act is-danger", copy.delete, function () { confirmDelete(note); }));
        detailEl.appendChild(actions);
      }

      var categoryField = div("field");
      categoryField.appendChild(span("field-label", copy.categoryLabel));
      var select = document.createElement("select");
      select.className = "field-select";
      select.id = "noteCategorySelect";
      var none = document.createElement("option");
      none.value = "";
      none.textContent = copy.uncategorized;
      select.appendChild(none);
      for (var c = 0; c < state.categories.length; c++) {
        var option = document.createElement("option");
        option.value = state.categories[c].id;
        option.textContent = state.categories[c].name;
        select.appendChild(option);
      }
      select.value = note.categoryId && state.categoryById[note.categoryId] ? note.categoryId : "";
      select.disabled = !editable;
      select.addEventListener("change", function () {
        if (select.value) note.categoryId = select.value;
        else delete note.categoryId;
        touch(note);
        scheduleSave(0);
        paintDetailHeading(note);
      });
      categoryField.appendChild(select);
      detailEl.appendChild(categoryField);

      var bodyArea = makeTextarea(note.content, copy.bodyPlaceholder);
      bodyArea.id = "noteBodyInput";
      bodyArea.addEventListener("input", function () {
        note.content = bodyArea.value;
        touch(note);
        scheduleSave();
      });
      bodyArea.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          flushSaveNow();
        }
      });
      if (!editable) bodyArea.readOnly = true;
      detailEl.appendChild(field(copy.bodyLabel, bodyArea));

      var status = span("field-note", copy.autoSaveHint);
      status.id = "detailStatus";
      detailEl.appendChild(status);

      reportHeight();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
      }
    }
    function paintDetailHeading(note) {
      var head = detailEl.querySelector(".detail-head .detail-badge");
      if (head) head.textContent = categoryText(note);
      paintChrome(visibleNotes());
    }

    // ── Mutations ────────────────────────────────────────────────────────────
    function touch(note) {
      note.updatedAt = Date.now();
    }
    function openNote(id) {
      if (!noteById(id)) return;
      state.view = "detail";
      state.selectedId = id;
      state.notice = null;
      state.focusRequest = { selector: "#noteTitleInput" };
      render();
    }
    function backToList() {
      var keep = state.selectedId;
      // Leaving is a save point: a pending debounce must not be abandoned.
      if (state.save.timer) flushSaveNow();
      state.view = "list";
      state.selectedId = "";
      state.focusRequest = null;
      render();
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) tryFocus(row);
      else focusPanel();
    }
    function createNote() {
      if (!editable) return;
      if (state.notes.length >= MAX_NOTES) {
        setNotice(t().limitReached, true);
        return;
      }
      var now = Date.now();
      var note = {
        id: genId("note"),
        title: "",
        content: "",
        createdAt: now,
        updatedAt: now,
      };
      state.notes = [note].concat(state.notes);
      state.edited = true;
      // A filter that hides the note just created is confusing once the
      // editor closes and the filtered list comes back; clear it so the new
      // note is the first row the user sees.
      if (state.query) {
        state.query = "";
        searchInput.value = "";
      }
      state.view = "detail";
      state.selectedId = note.id;
      scheduleSave(0);
      setNotice(t().created, false);
      state.focusRequest = { selector: "#noteTitleInput" };
      render();
    }
    function moveNote(id, delta) {
      var index = noteIndex(id);
      var next = index + delta;
      if (index < 0 || next < 0 || next >= state.notes.length) return;
      var rows = state.notes.slice();
      var moved = rows.splice(index, 1)[0];
      rows.splice(next, 0, moved);
      state.notes = rows;
      state.edited = true;
      scheduleSave(0);
      setNotice(t().moved, false);
      // At either end the button that was pressed becomes disabled; park focus
      // on the opposite move button so the re-render never drops it to body.
      var atTop = delta < 0 && next === 0;
      var atBottom = delta > 0 && next === state.notes.length - 1;
      var dir = (atTop || atBottom) ? (delta < 0 ? "down" : "up") : (delta < 0 ? "up" : "down");
      var selector = '.detail-actions .act[data-move="' + dir + '"]';
      state.focusRequest = { selector: selector };
      render();
    }
    function confirmDelete(note) {
      openDialog({
        title: t().deleteTitle,
        body: fmt(t().deleteBody, { title: titleText(note) }),
        confirm: t().deleteConfirm,
        cancel: t().cancel,
        danger: true,
        onConfirm: function () { deleteNote(note.id); },
      });
    }
    function deleteNote(id) {
      var index = noteIndex(id);
      if (index < 0) return;
      state.notes = state.notes.filter(function (note) { return note.id !== id; });
      state.edited = true;
      if (state.selectedId === id) {
        state.view = "list";
        state.selectedId = "";
      }
      scheduleSave(0);
      setNotice(t().deleted, false);
      state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      render();
    }
    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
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
      var el = request.selector ? sh.querySelector(request.selector) : null;
      if (!el && request.fallback) el = sh.querySelector(request.fallback);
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
    function reload() {
      if (state.closing || !api || typeof api.load !== "function") {
        adoptCategories([]);
        adoptNotes([]);
        render();
        return;
      }
      var token = ++state.loadToken;
      state.loading = true;
      Promise.resolve(api.load()).then(function (data) {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        // A load that answers after an edit started must not replace the newer
        // local state. Boot is the only load this panel performs.
        if (state.edited || state.save.inflight || state.save.pending) return;
        var notes = Array.isArray(data) ? data : (data && Array.isArray(data.notes) ? data.notes : []);
        var categories = !Array.isArray(data) && data && Array.isArray(data.categories) ? data.categories : [];
        adoptCategories(categories);
        adoptNotes(notes);
        render();
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        if (state.edited || state.save.inflight || state.save.pending) return;
        adoptCategories([]);
        adoptNotes([]);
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
        var scroller = !listEl.hidden ? listEl : (!detailEl.hidden ? detailEl : null);
        var hiddenByScroll = scroller
          ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          : 0;
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function render() {
      if (state.view === "detail" && !noteById(state.selectedId)) {
        state.view = "list";
        state.selectedId = "";
      }
      if (state.view === "detail") paintDetail();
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
        state.selectedId = "";
      }
      render();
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
    newBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (!editable) return;
      createNote();
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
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
          confirmDialog();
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

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in a field those are text.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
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
        if (state.view === "list" && !listEl.hidden) {
          var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
          if (!rows.length) return;
          var index = rows.indexOf(sh.activeElement);
          index = index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          tryFocus(rows[index]);
        } else if (!detailEl.hidden) {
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
          openNote(active.dataset.id);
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
      // Best-effort last write: a pending debounce or queued snapshot must not
      // be dropped just because the host closed the surface. The invoke is
      // dispatched before the shadow tree goes away.
      if (state.save.timer || state.save.pending) {
        clearSaveTimer();
        enqueueSave();
      }
      state.closing = true;
      state.loadToken += 1;
      clearSaveTimer();
      clearSavedTimer();
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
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

  window.PetNotesPanel = {
    available: true,
    mount: mount,
  };
})();
