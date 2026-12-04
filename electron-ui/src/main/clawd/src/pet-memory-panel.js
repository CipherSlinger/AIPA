/**
 * pet-memory-panel.js — the Memory page, hosted in the pet surface.
 *
 * The list is still `memory:list` and the detail still asks `memory:read` for
 * the authoritative bytes. The difference is that the panel now owns the
 * edits, through the same three channels the React console used:
 *
 *   memory:create   a new file (name, scope, description, type, body)
 *   memory:write    the file's exact bytes, with the read SHA as CAS token
 *   memory:delete   the selected file, after an in-panel confirmation
 *
 * There is no rename channel. A rename is a `memory:write` of the same path
 * with the frontmatter `name:` line changed, so the path stays on screen in
 * the editor and never moves. Description, type and unknown frontmatter keys
 * are preserved verbatim: only the `name:` line and the body are rewritten.
 *
 * Every edit form carries the scope and the destination path (or the folder a
 * create will land in), so a save is never a write to somewhere unnamed.
 * Validation also exists in the preload; main remains the authority.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Memory">
    <header class="head">
      <span class="eyebrow" id="eyebrow">MEMORY</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools" id="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search memory" placeholder="Search memory" title="Search memory" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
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
      <button class="ghost" id="newBtn" type="button">New memory</button>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "MEMORY",
      scope: "FILES",
      searchPlaceholder: "Search memory",
      searchLabel: "Search memory",
      clearSearch: "Clear search",
      footIdle: "Editable here",
      footReadOnly: "Read-only bridge · writing is unavailable",
      emptyTitle: "No memory files yet",
      emptySub: "Create one here; notes AIPA keeps about you and your projects live here.",
      noMatches: "No matching files",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      scopeGlobal: "GLOBAL",
      scopeProject: "PROJECT",
      reading: "Reading…",
      emptyFile: "This memory file is empty.",
      errorNotFound: "This file no longer exists.",
      errorOutside: "AIPA will not read outside its memory folders.",
      errorTooLarge: "This file is too large to preview.",
      errorRead: "Could not read this memory file.",
      sizeUnknown: "size unknown",
      noDescription: "No description.",
      pathLabel: "PATH",
      newMemory: "New memory",
      createTitle: "NEW MEMORY",
      editTitle: "EDIT MEMORY",
      edit: "Edit",
      delete: "Delete",
      save: "Save",
      create: "Create",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "Save failed",
      invalidDocument: "The request was refused.",
      writeFailed: "Could not write the file.",
      createFailed: "Could not create the file.",
      deleteFailed: "Could not delete the file.",
      invalidName: "A name is required, without line breaks.",
      tooLarge: "The file is larger than the 256 KB limit.",
      byteCount: "{n} / {max} B",
      nameLabel: "Name",
      namePlaceholder: "Memory name",
      descLabel: "Description",
      descPlaceholder: "One line describing this memory",
      typeLabel: "Type",
      typeUser: "User",
      typeFeedback: "Feedback",
      typeProject: "Project",
      typeReference: "Reference",
      scopeLabel: "Scope",
      projectLabel: "Project",
      noProjects: "No project has a memory folder yet, so a project memory cannot be created here.",
      bodyLabel: "Content",
      bodyPlaceholder: "What should AIPA remember?",
      frontmatterNote: "Frontmatter (description, type and unknown keys) is preserved.",
      targetLabel: "WILL BE WRITTEN TO",
      targetGlobal: "~/.claude/memory/",
      targetProject: "~/.claude/projects/{hash}/memory/",
      cancel: "Cancel",
      confirm: "Confirm",
      deleteTitle: "Delete this memory file?",
      deleteBody: "“{name}” at {path} will be deleted permanently. This cannot be undone.",
      deleteConfirm: "Delete file",
      collisionTitle: "That name is already taken",
      collisionBody: "“{name}” already exists. Open it instead of overwriting it.",
      openExisting: "Open existing",
      keepEditing: "Keep editing",
      discardTitle: "Discard changes?",
      discardBody: "Your edits to this memory file will be lost.",
      discard: "Discard",
      conflictTitle: "The file changed on disk",
      conflictBody: "Nothing was written. Reload the file from disk, or overwrite it with your draft.",
      conflictBodyGone: "The file disappeared. Reloading will leave the editor empty.",
      reload: "Reload",
      overwrite: "Overwrite",
      readFirst: "Open the file before editing it.",
      savedStatus: "Saved",
      createCreated: "Memory created",
      editSaved: "Memory saved",
      deleteDeleted: "Memory deleted",
      reloaded: "Reloaded from disk",
      projectRequired: "Choose a project with a memory folder.",
      noProjectFolder: "No project folder",
      nameFromFile: "name: {name}",
    },
    zh: {
      eyebrow: "记忆",
      scope: "文件",
      searchPlaceholder: "搜索记忆",
      searchLabel: "搜索记忆",
      clearSearch: "清除搜索",
      footIdle: "可在此编辑",
      footReadOnly: "只读桥接 · 无法写入",
      emptyTitle: "还没有记忆文件",
      emptySub: "可以在这里创建；AIPA 关于你和项目的笔记都会放在这里。",
      noMatches: "没有匹配的文件",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      scopeGlobal: "全局",
      scopeProject: "项目",
      reading: "读取中…",
      emptyFile: "这个记忆文件是空的。",
      errorNotFound: "这个文件已经不在了。",
      errorOutside: "AIPA 不会读取记忆文件夹以外的文件。",
      errorTooLarge: "这个文件太大，无法预览。",
      errorRead: "无法读取这个记忆文件。",
      sizeUnknown: "大小未知",
      noDescription: "没有说明。",
      pathLabel: "路径",
      newMemory: "新建记忆",
      createTitle: "新建记忆",
      editTitle: "编辑记忆",
      edit: "编辑",
      delete: "删除",
      save: "保存",
      create: "创建",
      saving: "正在保存…",
      saved: "已保存",
      saveFailed: "保存失败",
      invalidDocument: "请求被拒绝。",
      writeFailed: "无法写入文件。",
      createFailed: "无法创建文件。",
      deleteFailed: "无法删除文件。",
      invalidName: "名称不能为空，也不能包含换行。",
      tooLarge: "文件超过 256 KB 上限。",
      byteCount: "{n} / {max} B",
      nameLabel: "名称",
      namePlaceholder: "记忆名称",
      descLabel: "说明",
      descPlaceholder: "用一行说明这条记忆",
      typeLabel: "类型",
      typeUser: "用户",
      typeFeedback: "反馈",
      typeProject: "项目",
      typeReference: "参考",
      scopeLabel: "范围",
      projectLabel: "项目",
      noProjects: "还没有项目拥有记忆文件夹，因此无法在这里创建项目记忆。",
      bodyLabel: "内容",
      bodyPlaceholder: "你希望 AIPA 记住什么？",
      frontmatterNote: "前置信息（说明、类型和未知字段）会原样保留。",
      targetLabel: "将写入",
      targetGlobal: "~/.claude/memory/",
      targetProject: "~/.claude/projects/{hash}/memory/",
      cancel: "取消",
      confirm: "确认",
      deleteTitle: "删除这个记忆文件？",
      deleteBody: "“{name}”（{path}）将被永久删除，无法恢复。",
      deleteConfirm: "删除文件",
      collisionTitle: "这个名称已被占用",
      collisionBody: "“{name}”已经存在。请打开它，而不是覆盖。",
      openExisting: "打开现有文件",
      keepEditing: "继续编辑",
      discardTitle: "放弃更改？",
      discardBody: "对这个记忆文件的编辑将丢失。",
      discard: "放弃",
      conflictTitle: "文件已在磁盘上更改",
      conflictBody: "没有写入任何内容。请重新从磁盘读取，或用你的草稿覆盖。",
      conflictBodyGone: "文件已消失。重新读取后编辑器会为空。",
      reload: "重新读取",
      overwrite: "覆盖",
      readFirst: "请先打开文件再编辑。",
      savedStatus: "已保存",
      createCreated: "记忆已创建",
      editSaved: "记忆已保存",
      deleteDeleted: "记忆已删除",
      reloaded: "已从磁盘重新读取",
      projectRequired: "请选择一个拥有记忆文件夹的项目。",
      noProjectFolder: "没有项目文件夹",
      nameFromFile: "名称：{name}",
    },
    ko: {
      eyebrow: "기억",
      scope: "파일",
      searchPlaceholder: "기억 검색",
      searchLabel: "기억 검색",
      clearSearch: "검색 지우기",
      footIdle: "여기서 편집 가능",
      footReadOnly: "읽기 전용 브리지 · 쓰기 불가",
      emptyTitle: "아직 기억 파일이 없습니다",
      emptySub: "여기서 만드세요. AIPA가 사용자와 프로젝트에 대해 남긴 노트가 이곳에 있습니다.",
      noMatches: "일치하는 파일이 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      scopeGlobal: "전역",
      scopeProject: "프로젝트",
      reading: "읽는 중…",
      emptyFile: "이 기억 파일은 비어 있습니다.",
      errorNotFound: "이 파일은 더 이상 존재하지 않습니다.",
      errorOutside: "AIPA는 기억 폴더 밖의 파일을 읽지 않습니다.",
      errorTooLarge: "이 파일은 너무 커서 미리 볼 수 없습니다.",
      errorRead: "기억 파일을 읽지 못했습니다.",
      sizeUnknown: "크기 알 수 없음",
      noDescription: "설명이 없습니다.",
      pathLabel: "경로",
      newMemory: "새 기억",
      createTitle: "새 기억",
      editTitle: "기억 편집",
      edit: "편집",
      delete: "삭제",
      save: "저장",
      create: "만들기",
      saving: "저장 중…",
      saved: "저장됨",
      saveFailed: "저장 실패",
      invalidDocument: "요청이 거부되었습니다.",
      writeFailed: "파일을 쓸 수 없습니다.",
      createFailed: "파일을 만들 수 없습니다.",
      deleteFailed: "파일을 삭제할 수 없습니다.",
      invalidName: "이름이 필요하며 줄바꿈을 포함할 수 없습니다.",
      tooLarge: "파일이 256 KB 제한을 넘습니다.",
      byteCount: "{n} / {max} B",
      nameLabel: "이름",
      namePlaceholder: "기억 이름",
      descLabel: "설명",
      descPlaceholder: "이 기억을 설명하는 한 줄",
      typeLabel: "유형",
      typeUser: "사용자",
      typeFeedback: "피드백",
      typeProject: "프로젝트",
      typeReference: "참고",
      scopeLabel: "범위",
      projectLabel: "프로젝트",
      noProjects: "아직 기억 폴더가 있는 프로젝트가 없어 여기서 프로젝트 기억을 만들 수 없습니다.",
      bodyLabel: "내용",
      bodyPlaceholder: "AIPA가 무엇을 기억해야 하나요?",
      frontmatterNote: "프런트매터(설명, 유형, 알 수 없는 키)는 그대로 유지됩니다.",
      targetLabel: "기록 위치",
      targetGlobal: "~/.claude/memory/",
      targetProject: "~/.claude/projects/{hash}/memory/",
      cancel: "취소",
      confirm: "확인",
      deleteTitle: "이 기억 파일을 삭제할까요?",
      deleteBody: "“{name}”({path})이(가) 영구 삭제됩니다. 되돌릴 수 없습니다.",
      deleteConfirm: "파일 삭제",
      collisionTitle: "이미 사용 중인 이름",
      collisionBody: "“{name}”이(가) 이미 있습니다. 덮어쓰지 말고 여세요.",
      openExisting: "기존 파일 열기",
      keepEditing: "계속 편집",
      discardTitle: "변경 사항을 버릴까요?",
      discardBody: "이 기억 파일에 대한 편집 내용이 사라집니다.",
      discard: "버리기",
      conflictTitle: "파일이 디스크에서 변경되었습니다",
      conflictBody: "아무것도 쓰지 않았습니다. 디스크에서 다시 읽거나 초안으로 덮어쓰세요.",
      conflictBodyGone: "파일이 사라졌습니다. 다시 읽으면 편집기가 비어 있습니다.",
      reload: "다시 읽기",
      overwrite: "덮어쓰기",
      readFirst: "편집하기 전에 파일을 여세요.",
      savedStatus: "저장됨",
      createCreated: "기억이 생성되었습니다",
      editSaved: "기억이 저장되었습니다",
      deleteDeleted: "기억이 삭제되었습니다",
      reloaded: "디스크에서 다시 읽었습니다",
      projectRequired: "기억 폴더가 있는 프로젝트를 선택하세요.",
      noProjectFolder: "프로젝트 폴더 없음",
      nameFromFile: "이름: {name}",
    },
  };

  var MAX_BYTES = 256 * 1024;
  var MEMORY_TYPES = ["user", "feedback", "project", "reference"];

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-memory-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.memoryPanelAPI || null;
    var editable = !!(api && typeof api.create === "function" &&
      typeof api.write === "function" && typeof api.remove === "function");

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
    var editorEl = sh.getElementById("editor");
    var footNoteEl = sh.getElementById("footNote");
    var newBtn = sh.getElementById("newBtn");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      files: [],
      query: "",
      view: "list",
      selectedPath: "",
      reading: false,
      readSeq: 0,
      readRaw: "",
      readSha: "",
      readSize: 0,
      readMtime: 0,
      readError: "",
      readCode: "",
      draft: null,
      dialog: null,
      save: {
        inflight: false,
        status: "idle",
        error: "",
        savedTimer: null,
        saving: false,
      },
      notice: null,
      loadToken: 0,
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

    // ── Normalization ────────────────────────────────────────────────────────
    function utf8Bytes(text) {
      var value = typeof text === "string" ? text : "";
      if (typeof TextEncoder === "function") {
        try { return new TextEncoder().encode(value).length; } catch (err) { /* fall through */ }
      }
      return value.length;
    }
    function normalizeFile(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.filePath !== "string" || !raw.filePath) return null;
      var name = typeof raw.name === "string" && raw.name
        ? raw.name
        : raw.filePath.split(/[\\/]/).pop();
      return {
        filePath: raw.filePath,
        name: name || raw.filePath,
        description: typeof raw.description === "string" ? raw.description : "",
        type: typeof raw.type === "string" ? raw.type : "",
        scope: raw.scope === "project" ? "project" : "global",
        projectHash: typeof raw.projectHash === "string" ? raw.projectHash : "",
        mtime: typeof raw.mtime === "number" && isFinite(raw.mtime) ? raw.mtime : 0,
        size: utf8Bytes(raw.content),
      };
    }
    function adopt(files) {
      state.files = asArray(files).map(normalizeFile).filter(function (file) { return file !== null; })
        .sort(function (a, b) {
          if (a.scope !== b.scope) return a.scope === "global" ? -1 : 1;
          if (a.mtime !== b.mtime) return b.mtime - a.mtime;
          return a.name.localeCompare(b.name);
        });
    }
    function fileByPath(filePath) {
      for (var i = 0; i < state.files.length; i++) {
        if (state.files[i].filePath === filePath) return state.files[i];
      }
      return null;
    }
    function projectHashes() {
      var out = [];
      for (var i = 0; i < state.files.length; i++) {
        var hash = state.files[i].projectHash;
        if (state.files[i].scope === "project" && hash && out.indexOf(hash) === -1) out.push(hash);
      }
      return out.sort();
    }

    // ── Formatting ───────────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function formatWhen(ms) {
      if (!ms) return "—";
      var date = new Date(ms);
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) +
        " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }
    function formatBytes(size) {
      var n = typeof size === "number" && isFinite(size) && size >= 0 ? size : 0;
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
      return (n / (1024 * 1024)).toFixed(1) + " MB";
    }
    function scopeText(scope) {
      return scope === "project" ? t().scopeProject : t().scopeGlobal;
    }
    function typeText(type) {
      if (type === "user") return t().typeUser;
      if (type === "feedback") return t().typeFeedback;
      if (type === "project") return t().typeProject;
      if (type === "reference") return t().typeReference;
      return "";
    }
    function readErrorText(code) {
      if (code === "not_found") return t().errorNotFound;
      if (code === "outside_roots") return t().errorOutside;
      if (code === "too_large") return t().errorTooLarge;
      return t().errorRead;
    }
    function errorText(code) {
      if (code === "invalid_document" || code === "invalid_request" || code === "invalid_name" ||
          code === "invalid_content" || code === "invalid_type" || code === "invalid_scope" ||
          code === "invalid_description" || code === "invalid_sha") return t().invalidDocument;
      if (code === "too_large") return t().tooLarge;
      if (code === "write_failed") return t().writeFailed;
      return t().saveFailed;
    }

    // ── Frontmatter ──────────────────────────────────────────────────────────
    // Main parses line-shaped frontmatter (`name:`, `description:`, `type:`).
    // The editor rewrites exactly the `name:` line and keeps every other line,
    // so a key this build does not understand survives a rename or a body edit.
    function splitMemory(raw) {
      var value = typeof raw === "string" ? raw : "";
      var match = value.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
      if (!match) return { frontmatter: null, body: value };
      return { frontmatter: match[1].replace(/\r\n/g, "\n"), body: match[2] };
    }
    function frontValue(frontmatter, key) {
      if (frontmatter === null) return "";
      var lines = frontmatter.split("\n");
      for (var i = 0; i < lines.length; i++) {
        var match = lines[i].match(new RegExp("^" + key + ":\\s*(.*)$"));
        if (match) return match[1].trim();
      }
      return "";
    }
    function setFrontValue(frontmatter, key, value) {
      var lines = frontmatter === null ? [] : frontmatter.split("\n");
      var found = false;
      for (var i = 0; i < lines.length; i++) {
        if (new RegExp("^" + key + ":").test(lines[i])) {
          lines[i] = key + ": " + value;
          found = true;
          break;
        }
      }
      if (!found) lines.push(key + ": " + value);
      return lines.join("\n");
    }
    function fileNameOf(filePath) {
      var name = asText(filePath).split(/[\\/]/).pop() || filePath;
      return name.replace(/\.md$/i, "");
    }
    function buildMemoryRaw(draft) {
      var name = asText(draft.name).trim();
      if (!name || /[\u0000\r\n]/.test(name)) return { ok: false, error: t().invalidName };
      var body = asText(draft.body);
      var parsed = splitMemory(draft.baseRaw);
      var derived = fileNameOf(draft.filePath);
      var frontmatter = parsed.frontmatter;
      var nameChanged = name !== (frontValue(frontmatter, "name") || derived);
      if (frontmatter === null) {
        if (!nameChanged) return { ok: true, raw: body };
        // A file without frontmatter gains only the name it was given; the
        // type is the parser's default and no description is invented.
        return { ok: true, raw: "---\nname: " + name + "\ntype: reference\n---\n" + body };
      }
      if (nameChanged) frontmatter = setFrontValue(frontmatter, "name", name);
      return { ok: true, raw: "---\n" + frontmatter + "\n---\n" + body };
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function fileMatches(file, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (file.name.toLowerCase().indexOf(q) !== -1) return true;
      if (file.description.toLowerCase().indexOf(q) !== -1) return true;
      if (file.type.toLowerCase().indexOf(q) !== -1) return true;
      if (scopeText(file.scope).toLowerCase().indexOf(q) !== -1) return true;
      if (file.projectHash.toLowerCase().indexOf(q) !== -1) return true;
      return false;
    }
    function visibleFiles() {
      return state.files.filter(function (file) { return fileMatches(file, state.query); });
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
        if (state.save.status === "saved" && !state.save.inflight) {
          state.save.status = "idle";
          paintStatus();
        }
      }, 3200);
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
      var text;
      var isError = false;
      var isOk = false;
      if (state.save.status === "failed" && !state.save.inflight) {
        text = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        isError = true;
      } else if (state.notice) {
        text = state.notice.text;
        isError = state.notice.error;
      } else if (state.save.inflight || state.save.saving) {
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

      var editorStatus = sh.getElementById("editorStatus");
      if (editorStatus) {
        var message = state.draft && state.draft.error ? state.draft.error : "";
        if (!message) {
          if (state.save.inflight || state.save.saving) message = copy.saving;
          else if (state.save.status === "saved") message = copy.saved;
          else if (state.save.status === "failed") {
            message = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
          }
        }
        editorStatus.textContent = message;
        editorStatus.classList.toggle("is-error", !!(state.draft && state.draft.error) || state.save.status === "failed");
        editorStatus.classList.toggle("is-ok", !(state.draft && state.draft.error) && state.save.status === "saved");
      }
    }

    // ── Chrome ───────────────────────────────────────────────────────────────
    function paintChrome(files) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(files.length);
      countEl.setAttribute("data-zero", files.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      toolsEl.hidden = state.view === "editor";
      // The surface's preload can write, so New is the real action there. An
      // older menu bridge only reads; the same button becomes the one honest
      // hand-off, and only in that host.
      if (editable) {
        newBtn.textContent = copy.newMemory;
        newBtn.hidden = state.view === "editor";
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
    function makeScopeBadge(scope) {
      var badge = span("scope-badge", scopeText(scope));
      badge.dataset.scope = scope;
      return badge;
    }
    function makeRow(file) {
      var btn = button("row", "", function () { selectFile(file.filePath, true); });
      btn.dataset.path = file.filePath;
      btn.setAttribute("aria-label", file.name);
      if (file.description) btn.title = file.description;

      var body = div("row-body");
      body.appendChild(span("title", file.name));

      var meta = div("meta");
      meta.appendChild(makeScopeBadge(file.scope));
      appendSep(meta);
      meta.appendChild(span("", formatBytes(file.size)));
      appendSep(meta);
      meta.appendChild(span("", formatWhen(file.mtime)));
      body.appendChild(meta);
      btn.appendChild(body);
      return btn;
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

    function paintList() {
      hideAllViews();
      listEl.hidden = false;
      paintChrome(visibleFiles());
      var files = visibleFiles();
      if (!files.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : "empty"));
        reportHeight();
        return;
      }
      for (var i = 0; i < files.length; i++) listEl.appendChild(makeRow(files[i]));
      reportHeight();
    }

    function readBody() {
      var copy = t();
      if (state.reading) {
        var reading = document.createElement("p");
        reading.className = "read-note";
        reading.textContent = copy.reading;
        return reading;
      }
      if (state.readError) {
        var failed = document.createElement("p");
        failed.className = "read-note is-error";
        failed.textContent = state.readError;
        return failed;
      }
      var parsed = splitMemory(state.readRaw);
      if (!parsed.body) {
        var empty = document.createElement("p");
        empty.className = "read-note";
        empty.textContent = copy.emptyFile;
        return empty;
      }
      var pre = document.createElement("pre");
      pre.className = "memory-text";
      pre.textContent = parsed.body;
      return pre;
    }

    function paintDetail() {
      var copy = t();
      var file = fileByPath(state.selectedPath);
      if (!file) {
        state.view = "list";
        state.selectedPath = "";
        paintList();
        return;
      }
      hideAllViews();
      detailEl.hidden = false;
      paintChrome(visibleFiles());

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.back, function () { backToList(); });
      back.id = "backBtn";
      head.appendChild(back);
      head.appendChild(makeScopeBadge(file.scope));
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = file.name;
      detailEl.appendChild(title);

      var pathBlock = div("detail-path");
      pathBlock.appendChild(span("detail-path-label", copy.pathLabel));
      var pathValue = document.createElement("code");
      pathValue.className = "detail-path-value";
      pathValue.textContent = file.filePath;
      pathBlock.appendChild(pathValue);
      detailEl.appendChild(pathBlock);

      var meta = div("detail-meta");
      meta.appendChild(span("", state.reading ? copy.reading : formatBytes(state.readSize || file.size)));
      appendSep(meta);
      meta.appendChild(span("", formatWhen(state.readMtime || file.mtime)));
      if (file.projectHash) {
        appendSep(meta);
        meta.appendChild(span("", file.projectHash));
      }
      if (file.type) {
        appendSep(meta);
        meta.appendChild(span("", typeText(file.type) || file.type));
      }
      detailEl.appendChild(meta);

      if (editable) {
        var actions = div("detail-actions");
        var edit = button("act is-primary", copy.edit, function () { openEditor(state.selectedPath); });
        edit.disabled = state.reading || !!state.readError;
        actions.appendChild(edit);
        actions.appendChild(button("act is-danger", copy.delete, function () { confirmDelete(file); }));
        detailEl.appendChild(actions);
      }

      var section = document.createElement("section");
      section.className = "section";
      section.appendChild(span("section-title", file.type || copy.eyebrow));
      if (file.description) section.appendChild(span("description", file.description));
      section.appendChild(readBody());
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
    function makeTextarea(value, placeholder, rows) {
      var area = document.createElement("textarea");
      area.className = "field-textarea";
      area.value = value || "";
      area.placeholder = placeholder || "";
      area.rows = rows || 8;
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
          commitEdit();
        }
      });
    }
    function ctrlEnterSaves(area) {
      area.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commitEdit();
        }
      });
    }
    function markDraftDirty() {
      if (!state.draft) return;
      state.draft.dirty = true;
      state.draft.rev = (state.draft.rev || 0) + 1;
      state.draft.error = "";
      state.draft.conflict = null;
      clearSavedTimer();
      if (state.save.status === "saved") state.save.status = "idle";
      paintStatus();
    }

    function paintEditor() {
      var copy = t();
      var draft = state.draft;
      if (!draft) {
        state.view = state.selectedPath ? "detail" : "list";
        render();
        return;
      }
      hideAllViews();
      editorEl.hidden = false;
      paintChrome(visibleFiles());

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.cancel, function () { cancelEditor(); });
      back.id = "editorBack";
      head.appendChild(back);
      head.appendChild(span("detail-badge", draft.mode === "create" ? copy.createTitle : copy.editTitle));
      editorEl.appendChild(head);

      var h = document.createElement("h2");
      h.className = "detail-title editor-title";
      h.textContent = draft.mode === "create" ? copy.createTitle : copy.editTitle;
      editorEl.appendChild(h);

      if (draft.mode === "create") {
        var scopeRow = div("scope-row");
        scopeRow.appendChild(span("field-label", copy.scopeLabel));
        var choices = div("scope-choices");
        var hasProject = projectHashes().length > 0;
        var globalChoice = button("choice" + (draft.scope === "global" ? " is-active" : ""), copy.scopeGlobal, function () {
          draft.scope = "global";
          draft.error = "";
          render();
          state.focusRequest = { selector: ".scope-choices .choice.is-active" };
          applyFocus();
        });
        globalChoice.dataset.scope = "global";
        globalChoice.setAttribute("aria-pressed", draft.scope === "global" ? "true" : "false");
        var projectChoice = button("choice" + (draft.scope === "project" ? " is-active" : ""), copy.scopeProject, function () {
          if (!hasProject) return;
          draft.scope = "project";
          draft.projectHash = draft.projectHash || projectHashes()[0] || "";
          draft.error = "";
          render();
          state.focusRequest = { selector: ".scope-choices .choice.is-active" };
          applyFocus();
        });
        projectChoice.disabled = !hasProject;
        projectChoice.dataset.scope = "project";
        projectChoice.setAttribute("aria-pressed", draft.scope === "project" ? "true" : "false");
        choices.appendChild(globalChoice);
        choices.appendChild(projectChoice);
        scopeRow.appendChild(choices);
        editorEl.appendChild(scopeRow);
        if (!hasProject) editorEl.appendChild(span("field-note", copy.noProjects));

        if (draft.scope === "project") {
          var projectField = div("field");
          projectField.appendChild(span("field-label", copy.projectLabel));
          var select = document.createElement("select");
          select.className = "field-select";
          select.id = "projectSelect";
          var hashes = projectHashes();
          for (var p = 0; p < hashes.length; p++) {
            var option = document.createElement("option");
            option.value = hashes[p];
            option.textContent = hashes[p];
            select.appendChild(option);
          }
          select.value = draft.projectHash || (hashes[0] || "");
          select.addEventListener("change", function () {
            draft.projectHash = select.value;
            draft.error = "";
            paintTarget();
          });
          projectField.appendChild(select);
          editorEl.appendChild(projectField);
        }

        var target = div("target");
        target.id = "createTarget";
        editorEl.appendChild(target);
        paintCreateTarget(target, draft);

        var nameInput = makeInput(draft.name, copy.namePlaceholder, 80);
        nameInput.id = "memoryNameInput";
        nameInput.addEventListener("input", function () {
          draft.name = nameInput.value;
          markDraftDirty();
        });
        enterSaves(nameInput);
        editorEl.appendChild(field(copy.nameLabel, nameInput));

        var descInput = makeInput(draft.description, copy.descPlaceholder, 500);
        descInput.id = "memoryDescInput";
        descInput.addEventListener("input", function () {
          draft.description = descInput.value;
          markDraftDirty();
        });
        enterSaves(descInput);
        editorEl.appendChild(field(copy.descLabel, descInput));

        var typeRow = div("field");
        typeRow.appendChild(span("field-label", copy.typeLabel));
        var typeSelect = document.createElement("select");
        typeSelect.className = "field-select";
        typeSelect.id = "memoryTypeSelect";
        var typeKeys = ["user", "feedback", "project", "reference"];
        for (var k = 0; k < typeKeys.length; k++) {
          var typeOption = document.createElement("option");
          typeOption.value = typeKeys[k];
          typeOption.textContent = typeText(typeKeys[k]);
          typeSelect.appendChild(typeOption);
        }
        typeSelect.value = draft.type || "reference";
        typeSelect.addEventListener("change", function () {
          draft.type = typeSelect.value;
          markDraftDirty();
        });
        typeRow.appendChild(typeSelect);
        editorEl.appendChild(typeRow);

        var bodyArea = makeTextarea(draft.body, copy.bodyPlaceholder, 8);
        bodyArea.id = "memoryBodyInput";
        bodyArea.addEventListener("input", function () {
          draft.body = bodyArea.value;
          markDraftDirty();
          paintByteCount();
        });
        ctrlEnterSaves(bodyArea);
        editorEl.appendChild(field(copy.bodyLabel, bodyArea));
        var count = span("field-note", "");
        count.id = "memoryByteCount";
        editorEl.appendChild(count);
        editorEl.appendChild(span("field-note", copy.frontmatterNote));
        paintByteCount();
      } else {
        // Edit: the path and scope are fixed. Only the display name (the
        // frontmatter `name:` line) and the body are rewritten.
        editorEl.appendChild(span("field-note", copy.nameFromFile.replace("{name}", fileNameOf(draft.filePath))));
        var editPath = div("target");
        editPath.id = "editTarget";
        editPath.appendChild(span("target-label", copy.targetLabel));
        editPath.appendChild(span("target-value", draft.filePath));
        editorEl.appendChild(editPath);

        var editName = makeInput(draft.name, copy.namePlaceholder, 80);
        editName.id = "memoryNameInput";
        editName.addEventListener("input", function () {
          draft.name = editName.value;
          markDraftDirty();
        });
        enterSaves(editName);
        editorEl.appendChild(field(copy.nameLabel, editName));

        var editBody = makeTextarea(draft.body, copy.bodyPlaceholder, 10);
        editBody.id = "memoryBodyInput";
        editBody.addEventListener("input", function () {
          draft.body = editBody.value;
          markDraftDirty();
          paintByteCount();
        });
        ctrlEnterSaves(editBody);
        editorEl.appendChild(field(copy.bodyLabel, editBody));
        var editCount = span("field-note", "");
        editCount.id = "memoryByteCount";
        editorEl.appendChild(editCount);
        editorEl.appendChild(span("field-note", copy.frontmatterNote));
        paintByteCount();
      }

      if (draft.collision) {
        var collision = div("collision");
        collision.appendChild(span("conflict-title", copy.collisionTitle));
        collision.appendChild(span("conflict-body", fmt(copy.collisionBody, { name: draft.collision.name })));
        var collisionActions = div("conflict-actions");
        collisionActions.appendChild(button("act", copy.openExisting, function () {
          var filePath = draft.collision.filePath;
          state.draft = null;
          state.save.status = "idle";
          state.view = "detail";
          state.selectedPath = filePath;
          reload(function () { selectFile(filePath, true); });
        }));
        collisionActions.appendChild(button("act", copy.keepEditing, function () {
          if (state.draft) state.draft.collision = null;
          paintEditor();
          state.focusRequest = { selector: "#memoryNameInput" };
          applyFocus();
        }));
        collision.appendChild(collisionActions);
        editorEl.appendChild(collision);
      }

      if (draft.conflict) {
        var conflict = div("conflict");
        conflict.appendChild(span("conflict-title", copy.conflictTitle));
        conflict.appendChild(span("conflict-body", draft.conflict.gone ? copy.conflictBodyGone : copy.conflictBody));
        var conflictActions = div("conflict-actions");
        conflictActions.appendChild(button("act", copy.reload, function () { reloadFromDisk(); }));
        conflictActions.appendChild(button("act is-danger", copy.overwrite, function () { commitEdit(true); }));
        conflict.appendChild(conflictActions);
        editorEl.appendChild(conflict);
      }

      var actions = div("editor-actions");
      actions.appendChild(button("act", copy.cancel, function () { cancelEditor(); }));
      var commit = button("act is-primary", draft.mode === "create" ? copy.create : copy.save, function () {
        commitEdit();
      });
      commit.disabled = state.save.inflight;
      actions.appendChild(commit);
      editorEl.appendChild(actions);
      var status = span("save-status", "");
      status.id = "editorStatus";
      editorEl.appendChild(status);
      paintStatus();
      reportHeight();
    }

    function paintCreateTarget(target, draft) {
      var copy = t();
      target.textContent = "";
      target.appendChild(span("target-label", copy.targetLabel));
      target.appendChild(span("target-value", draft.scope === "project"
        ? fmt(copy.targetProject, { hash: draft.projectHash || "…" })
        : copy.targetGlobal));
    }
    function paintTarget() {
      var target = sh.getElementById("createTarget");
      if (target && state.draft) paintCreateTarget(target, state.draft);
    }
    function paintByteCount() {
      var count = sh.getElementById("memoryByteCount");
      var area = sh.getElementById("memoryBodyInput");
      if (!count || !area) return;
      count.textContent = fmt(t().byteCount, { n: utf8Bytes(area.value), max: MAX_BYTES });
      count.classList.toggle("is-error", utf8Bytes(area.value) > MAX_BYTES);
    }

    function openEditor(filePath) {
      if (!editable || !filePath) return;
      var file = fileByPath(filePath);
      if (!file || state.reading || state.readError) return;
      var parsed = splitMemory(state.readRaw);
      state.view = "editor";
      state.selectedPath = filePath;
      state.draft = {
        mode: "edit",
        filePath: filePath,
        scope: file.scope,
        name: frontValue(parsed.frontmatter, "name") || fileNameOf(filePath),
        description: file.description,
        type: file.type || "reference",
        body: parsed.body,
        baseRaw: state.readRaw,
        baseSha: state.readSha,
        dirty: false,
        rev: 0,
        error: "",
        conflict: null,
      };
      state.save.status = "idle";
      state.save.error = "";
      clearSavedTimer();
      render();
      state.focusRequest = { selector: "#memoryNameInput" };
      applyFocus();
    }
    function openCreate() {
      if (!editable) return;
      var hashes = projectHashes();
      state.view = "editor";
      state.selectedPath = "";
      state.draft = {
        mode: "create",
        filePath: "",
        scope: "global",
        projectHash: hashes[0] || "",
        name: "",
        description: "",
        type: "reference",
        body: "",
        baseRaw: "",
        baseSha: "",
        dirty: false,
        rev: 0,
        error: "",
        conflict: null,
      };
      state.save.status = "idle";
      state.save.error = "";
      clearSavedTimer();
      render();
      state.focusRequest = { selector: "#memoryNameInput" };
      applyFocus();
    }

    // ── Saves ────────────────────────────────────────────────────────────────
    function commitEdit(forceOverwrite) {
      var draft = state.draft;
      if (!draft || !editable || state.save.inflight) return;
      if (draft.conflict && forceOverwrite !== true) return;

      if (draft.mode === "create") {
        var name = asText(draft.name).trim();
        if (!name || /[\u0000\r\n]/.test(name)) {
          draft.error = t().invalidName;
          paintStatus();
          focusField("#memoryNameInput");
          return;
        }
        if (draft.scope === "project" && !draft.projectHash) {
          draft.error = t().projectRequired;
          paintStatus();
          return;
        }
        if (utf8Bytes(draft.body) > MAX_BYTES) {
          draft.error = t().tooLarge;
          paintStatus();
          return;
        }
        draft.error = "";
        state.save.inflight = true;
        state.save.status = "saving";
        state.save.error = "";
        paintStatus();
        Promise.resolve(api.create({
          name: name,
          description: asText(draft.description),
          type: draft.type,
          body: asText(draft.body),
          scope: draft.scope,
          projectHash: draft.scope === "project" ? draft.projectHash : undefined,
        })).then(function (result) {
          state.save.inflight = false;
          if (state.closing) return;
          if (result && result.ok === true && typeof result.filePath === "string") {
            state.save.status = "saved";
            scheduleSavedClear();
            setNotice(t().createCreated, false);
            state.draft = null;
            state.view = "detail";
            state.selectedPath = result.filePath;
            reload(function () {
              if (!fileByPath(result.filePath)) {
                state.view = "list";
                state.selectedPath = "";
                render();
                return;
              }
              selectFile(result.filePath, true);
            });
            return;
          }
          if (result && result.code === "memory_exists" && typeof result.filePath === "string") {
            state.save.status = "idle";
            state.draft.collision = {
              filePath: result.filePath,
              name: typeof result.name === "string" && result.name ? result.name : result.filePath,
            };
            paintEditor();
            state.focusRequest = { selector: ".collision .act" };
            applyFocus();
            return;
          }
          state.save.status = "failed";
          state.save.error = result && result.code ? result.code : "write_failed";
          if (state.draft) state.draft.error = errorText(state.save.error);
          paintStatus();
        }).catch(function () {
          state.save.inflight = false;
          state.save.status = "failed";
          state.save.error = "write_failed";
          if (state.draft) state.draft.error = t().createFailed;
          paintStatus();
        });
        return;
      }

      var built = buildMemoryRaw(draft);
      if (!built.ok) {
        draft.error = built.error;
        paintStatus();
        return;
      }
      if (utf8Bytes(built.raw) > MAX_BYTES) {
        draft.error = t().tooLarge;
        paintStatus();
        return;
      }
      draft.error = "";
      var rev = draft.rev || 0;
      var sha = forceOverwrite === true ? undefined : draft.baseSha;
      state.save.inflight = true;
      state.save.status = "saving";
      state.save.error = "";
      paintStatus();
      Promise.resolve(api.write(draft.filePath, built.raw, sha)).then(function (result) {
        state.save.inflight = false;
        if (state.closing) return;
        if (result && result.ok === true) {
          state.readRaw = built.raw;
          state.readSha = typeof result.sha256 === "string" ? result.sha256 : "";
          state.readSize = typeof result.size === "number" ? result.size : utf8Bytes(built.raw);
          state.readMtime = typeof result.mtime === "number" ? result.mtime : Date.now();
          state.readError = "";
          state.readCode = "";
          if (state.draft) {
            state.draft.baseRaw = built.raw;
            state.draft.baseSha = state.readSha;
            state.draft.conflict = null;
            if (state.draft.rev === rev) {
              state.draft.dirty = false;
              state.save.status = "saved";
              scheduleSavedClear();
              setNotice(t().editSaved, false);
              state.draft = null;
              state.view = "detail";
              reload();
            } else {
              // Newer local keystrokes exist; the draft stays open and the
              // saved hash becomes the next CAS baseline.
              state.save.status = "idle";
              paintEditor();
            }
          }
          return;
        }
        if (result && result.code === "changed_on_disk") {
          if (state.draft) {
            state.draft.conflict = {
              gone: !result.sha256,
              sha256: typeof result.sha256 === "string" ? result.sha256 : "",
            };
          }
          state.save.status = "idle";
          paintEditor();
          state.focusRequest = { selector: ".conflict .act" };
          applyFocus();
          return;
        }
        state.save.status = "failed";
        state.save.error = result && result.code ? result.code : "write_failed";
        if (state.draft) state.draft.error = errorText(state.save.error);
        paintStatus();
      }).catch(function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        if (state.draft) state.draft.error = t().writeFailed;
        paintStatus();
      });
    }

    function reloadFromDisk() {
      var draft = state.draft;
      if (!draft || draft.mode !== "edit") return;
      var filePath = draft.filePath;
      state.save.inflight = true;
      state.save.status = "saving";
      paintStatus();
      Promise.resolve(api.read(filePath)).then(function (result) {
        state.save.inflight = false;
        if (state.closing || !state.draft || state.draft.filePath !== filePath) return;
        if (result && result.ok === true) {
          state.readRaw = typeof result.content === "string" ? result.content : "";
          state.readSha = typeof result.sha256 === "string" ? result.sha256 : "";
          state.readSize = typeof result.size === "number" ? result.size : utf8Bytes(state.readRaw);
          state.readMtime = typeof result.mtime === "number" ? result.mtime : 0;
          state.readError = "";
          state.readCode = "";
          var parsed = splitMemory(state.readRaw);
          state.draft.baseRaw = state.readRaw;
          state.draft.baseSha = state.readSha;
          state.draft.name = frontValue(parsed.frontmatter, "name") || fileNameOf(filePath);
          state.draft.body = parsed.body;
          state.draft.dirty = false;
          state.draft.conflict = null;
          state.draft.error = "";
          state.save.status = "idle";
          setNotice(t().reloaded, false);
          paintEditor();
          state.focusRequest = { selector: "#memoryBodyInput" };
          applyFocus();
          return;
        }
        state.save.status = "idle";
        if (state.draft) {
          state.draft.conflict = { gone: !(result && result.code !== "not_found") };
          state.draft.error = readErrorText(result && result.code);
        }
        paintEditor();
      }).catch(function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "read_failed";
        paintStatus();
      });
    }

    function cancelEditor() {
      var draft = state.draft;
      if (!draft) { backToList(); return; }
      if (draft.dirty) {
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
    function closeEditorNow() {
      var wasEdit = state.draft && state.draft.mode === "edit";
      var filePath = state.draft && state.draft.filePath;
      state.draft = null;
      state.save.status = "idle";
      state.save.error = "";
      clearSavedTimer();
      if (wasEdit && filePath && fileByPath(filePath)) {
        state.view = "detail";
        state.selectedPath = filePath;
        state.focusRequest = { selector: "#backBtn" };
      } else {
        state.view = "list";
        state.selectedPath = "";
        state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      }
      render();
    }

    // ── Detail actions ───────────────────────────────────────────────────────
    function backToList() {
      var keep = state.selectedPath;
      state.view = "list";
      state.selectedPath = "";
      state.readSeq += 1;
      state.reading = false;
      state.readError = "";
      state.readCode = "";
      state.readRaw = "";
      state.readSha = "";
      render();
      var row = keep && listEl.querySelector ? listEl.querySelector('.row[data-path="' + cssEscape(keep) + '"]') : null;
      if (row) tryFocus(row);
      else focusPanel();
    }
    function selectFile(filePath, focusBack) {
      if (!filePath) return;
      var file = fileByPath(filePath);
      if (!file) return;
      state.view = "detail";
      state.selectedPath = filePath;
      state.readRaw = "";
      state.readSha = "";
      state.readSize = 0;
      state.readMtime = 0;
      state.readError = "";
      state.readCode = "";
      var seq = ++state.readSeq;
      if (!api || typeof api.read !== "function") {
        state.readError = t().errorRead;
        state.readCode = "read_failed";
        render();
        if (focusBack) focusBackButton();
        return;
      }
      state.reading = true;
      render();
      if (focusBack) focusBackButton();
      Promise.resolve(api.read(filePath)).then(function (result) {
        if (state.closing || seq !== state.readSeq) return;
        state.reading = false;
        if (result && result.ok === true) {
          state.readRaw = typeof result.content === "string" ? result.content : "";
          state.readSha = typeof result.sha256 === "string" ? result.sha256 : "";
          state.readSize = typeof result.size === "number" && isFinite(result.size) ? result.size : 0;
          state.readMtime = typeof result.mtime === "number" && isFinite(result.mtime) ? result.mtime : 0;
          state.readError = "";
          state.readCode = "";
        } else {
          state.readRaw = "";
          state.readSha = "";
          state.readError = readErrorText(result && result.code);
          state.readCode = result && result.code ? result.code : "read_failed";
        }
        if (state.selectedPath === filePath && state.view === "detail") render();
      }).catch(function () {
        if (state.closing || seq !== state.readSeq) return;
        state.reading = false;
        state.readRaw = "";
        state.readSha = "";
        state.readError = t().errorRead;
        state.readCode = "read_failed";
        if (state.selectedPath === filePath && state.view === "detail") render();
      });
    }
    function focusBackButton() {
      var back = detailEl.querySelector("#backBtn");
      if (back) tryFocus(back);
    }
    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    function confirmDelete(file) {
      openDialog({
        title: t().deleteTitle,
        body: fmt(t().deleteBody, { name: file.name, path: file.filePath }),
        confirm: t().deleteConfirm,
        cancel: t().cancel,
        danger: true,
        onConfirm: function () { deleteFile(file.filePath); },
      });
    }
    function deleteFile(filePath) {
      if (!editable) return;
      state.save.inflight = true;
      state.save.status = "saving";
      paintStatus();
      Promise.resolve(api.remove(filePath)).then(function (result) {
        state.save.inflight = false;
        if (state.closing) return;
        if (result && result.success === true) {
          state.files = state.files.filter(function (file) { return file.filePath !== filePath; });
          state.selectedPath = "";
          state.view = "list";
          state.save.status = "saved";
          scheduleSavedClear();
          setNotice(t().deleteDeleted, false);
          state.focusRequest = { selector: ".row", fallback: "#newBtn" };
          render();
          reload();
          return;
        }
        state.save.status = "failed";
        state.save.error = result && result.code ? result.code : "write_failed";
        setNotice(t().deleteFailed, true);
        render();
      }).catch(function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        setNotice(t().deleteFailed, true);
        render();
      });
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
    function focusField(selector) {
      var el = sh.querySelector(selector);
      if (el) tryFocus(el);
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
    function reload(callback) {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt([]);
        render();
        if (typeof callback === "function") callback();
        return;
      }
      var token = ++state.loadToken;
      Promise.resolve(api.load()).then(function (files) {
        if (state.closing || token !== state.loadToken) return;
        adopt(files);
        render();
        if (typeof callback === "function") callback();
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        adopt([]);
        render();
        if (typeof callback === "function") callback();
      });
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function render() {
      if (state.view === "editor" && !state.draft) state.view = state.selectedPath ? "detail" : "list";
      if (state.view === "detail" && !fileByPath(state.selectedPath)) {
        state.view = "list";
        state.selectedPath = "";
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
        state.selectedPath = "";
        state.readSeq += 1;
        state.reading = false;
        state.readError = "";
        state.readCode = "";
        state.draft = null;
      }
      render();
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
          : (!detailEl.hidden ? detailEl
            : (!editorEl.hidden ? editorEl : null));
        var hiddenByScroll = scroller
          ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          : 0;
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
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
      openCreate();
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
          selectFile(active.dataset.path, true);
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
      state.readSeq += 1;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
      clearSavedTimer();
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

  window.PetMemoryPanel = {
    available: true,
    mount: mount,
  };
})();
