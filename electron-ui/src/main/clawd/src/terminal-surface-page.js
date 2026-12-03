/**
 * terminal-surface-page.js — the plain page half of the terminal window.
 *
 * No React and no bundler: the page loads the installed xterm UMD builds by
 * the file paths the preload resolved, then owns exactly one Terminal. The
 * preload owns the PTY calls; this file owns the widget, the fit, the status
 * word and the one keyboard rule.
 *
 * Escape belongs to the shell while the terminal has focus. The xterm helper
 * textarea is inside `.xterm`, so the document handler below deliberately
 * steps aside there: vim, a pager and a running command all get the key, which
 * is the shell's chance to be left alone. With focus on the surface chrome the
 * same key closes the window, and the close button always closes it. Closing
 * is what destroys the shell.
 */
(function () {
  "use strict";

  var api = window.terminalSurfaceAPI || null;
  var surfaceRow = document.getElementById("surfaceRow");
  var nameEl = document.getElementById("surfaceName");
  var statusEl = document.getElementById("surfaceStatus");
  var closeBtn = document.getElementById("surfaceClose");
  var mountEl = document.getElementById("terminal");
  var welcomeEl = document.getElementById("welcome");

  var LABELS = {
    en: {
      name: "Terminal",
      starting: "starting…",
      running: "shell",
      exited: "exited",
      failed: "could not start",
      fallback: "basic mode",
      noApi: "Terminal window unavailable.",
      noAssets: "The terminal renderer could not be loaded.",
      exitedLine: "process exited",
    },
    zh: {
      name: "终端",
      starting: "正在启动…",
      running: "shell",
      exited: "已退出",
      failed: "无法启动",
      fallback: "基础模式",
      noApi: "终端窗口不可用。",
      noAssets: "无法载入终端渲染器。",
      exitedLine: "进程已退出",
    },
    ko: {
      name: "터미널",
      starting: "시작 중…",
      running: "shell",
      exited: "종료됨",
      failed: "시작할 수 없음",
      fallback: "기본 모드",
      noApi: "터미널 창을 사용할 수 없습니다.",
      noAssets: "터미널 렌더러를 불러오지 못했습니다.",
      exitedLine: "프로세스 종료",
    },
  };

  var lang = "en";
  var mode = "dark";
  var sessionId = "";
  var cwd = "";
  var shellLabel = "";
  var term = null;
  var fitAddon = null;
  var resizeObserver = null;
  var fitFrame = 0;
  var lastCols = 0;
  var lastRows = 0;
  var started = false;
  var exited = false;
  var offData = null;
  var offExit = null;

  // Harness / diagnostics reading surface. It exposes the widget the page is
  // actually using; no capability and no write path crosses it.
  var state = {
    sessionId: "",
    term: null,
    resizeCount: 0,
    exited: false,
    shell: "",
    cwd: "",
  };
  window.__aipaTerminal = state;

  function labels() {
    return LABELS[lang] || LABELS.en;
  }

  function ready() {
    if (api) api.ready();
  }

  function close() {
    if (api) api.close();
    else window.close();
  }

  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text || "";
    statusEl.dataset.state = kind || "";
  }

  function defaultAssets() {
    // dist/main/clawd/src/terminal-surface.html → electron-ui/node_modules.
    // Used only when the page is opened without the product preload.
    try {
      var base = new URL("../../../../node_modules/", window.location.href).href;
      return {
        js: base + "@xterm/xterm/lib/xterm.js",
        css: base + "@xterm/xterm/css/xterm.css",
        fit: base + "@xterm/addon-fit/lib/addon-fit.js",
      };
    } catch (err) {
      return { js: "", css: "", fit: "" };
    }
  }

  function loadStyle(href) {
    return new Promise(function (resolve) {
      if (!href) { resolve(false); return; }
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = function () { resolve(true); };
      link.onerror = function () { resolve(false); };
      document.head.appendChild(link);
    });
  }

  function loadScript(src) {
    return new Promise(function (resolve) {
      if (!src) { resolve(false); return; }
      var script = document.createElement("script");
      script.src = src;
      script.onload = function () { resolve(true); };
      script.onerror = function () { resolve(false); };
      document.head.appendChild(script);
    });
  }

  function themeFor(modeName) {
    if (modeName === "light") {
      return {
        background: "#ffffff",
        foreground: "#202a2f",
        cursor: "#8a5b00",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(243, 175, 18, 0.25)",
        black: "#202a2f",
        red: "#b91c1c",
        green: "#15803d",
        yellow: "#a16207",
        blue: "#1d4ed8",
        magenta: "#a21caf",
        cyan: "#0e7490",
        white: "#202a2f",
        brightBlack: "#66757b",
        brightRed: "#dc2626",
        brightGreen: "#16a34a",
        brightYellow: "#ca8a04",
        brightBlue: "#2563eb",
        brightMagenta: "#c026d3",
        brightCyan: "#0891b2",
        brightWhite: "#202a2f",
      };
    }
    return {
      background: "#0b1518",
      foreground: "#eaf6f4",
      cursor: "#f3af12",
      cursorAccent: "#0b1518",
      selectionBackground: "rgba(243, 175, 18, 0.24)",
      black: "#12262b",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#fbbf24",
      blue: "#58a6ff",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#eaf6f4",
      brightBlack: "#708684",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fde68a",
      brightBlue: "#93c5fd",
      brightMagenta: "#e879f9",
      brightCyan: "#67e8f9",
      brightWhite: "#ffffff",
    };
  }

  function fitNow() {
    if (!term || !fitAddon) return;
    try { fitAddon.fit(); } catch (err) { /* not laid out yet */ }
  }

  /** Send the current grid to the PTY, but only when it actually changed. */
  function resizeSession() {
    if (!term || !sessionId || exited) return;
    var cols = term.cols;
    var rows = term.rows;
    if (cols === lastCols && rows === lastRows) return;
    lastCols = cols;
    lastRows = rows;
    state.resizeCount += 1;
    if (api && typeof api.ptyResize === "function") {
      try { api.ptyResize({ sessionId: sessionId, cols: cols, rows: rows }); } catch (err) { /* gone */ }
    }
  }

  function scheduleFit() {
    if (fitFrame) return;
    fitFrame = requestAnimationFrame(function () {
      fitFrame = 0;
      fitNow();
      resizeSession();
    });
  }

  function showWelcome(text) {
    if (!welcomeEl) return;
    welcomeEl.textContent = text;
    welcomeEl.hidden = false;
  }

  function start(data) {
    if (started) return;
    started = true;

    lang = typeof data.lang === "string" && data.lang ? data.lang : "en";
    mode = data.mode === "light" ? "light" : "dark";
    sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
    cwd = typeof data.cwd === "string" ? data.cwd : "";
    shellLabel = typeof data.shell === "string" ? data.shell : "";

    document.documentElement.lang = lang;
    document.documentElement.dataset.mode = mode;
    document.documentElement.style.setProperty("--term-bg", mode === "light" ? "#ffffff" : "#0b1518");
    nameEl.textContent = labels().name;
    closeBtn.setAttribute("aria-label", labels().name);
    closeBtn.title = labels().name;
    setStatus(labels().starting, "");
    state.sessionId = sessionId;
    state.cwd = cwd;

    if (!api || typeof api.ptyCreate !== "function") {
      showWelcome(labels().noApi);
      setStatus(labels().failed, "exited");
      ready();
      return;
    }

    var assetsPromise = (typeof api.xtermAssets === "function")
      ? Promise.resolve(api.xtermAssets()).catch(function () { return null; })
      : Promise.resolve(null);

    assetsPromise.then(function (assets) {
      var resolved = assets && assets.js && assets.css && assets.fit
        ? assets
        : defaultAssets();

      return loadStyle(resolved.css).then(function () {
        return loadScript(resolved.js);
      }).then(function (ok) {
        if (!ok) return false;
        return loadScript(resolved.fit);
      });
    }).then(function (ok) {
      if (!ok) throw new Error(labels().noAssets);
      var TerminalCtor = window.Terminal;
      var FitCtor = window.FitAddon && window.FitAddon.FitAddon;
      if (typeof TerminalCtor !== "function" || typeof FitCtor !== "function") {
        throw new Error(labels().noAssets);
      }

      term = new TerminalCtor({
        scrollback: 5000,
        fontFamily: "'Cascadia Code', 'Fira Code', Consolas, monospace",
        fontSize: 13,
        cursorBlink: true,
        // PTY output already carries CRLF; converting again would double it.
        convertEol: false,
        theme: themeFor(mode),
      });
      fitAddon = new FitCtor();
      term.loadAddon(fitAddon);
      term.open(mountEl);
      state.term = term;

      offData = api.onPtyData(sessionId, function (chunk) {
        if (!term) return;
        term.write(typeof chunk === "string" ? chunk : String(chunk));
      });
      offExit = api.onPtyExit(sessionId, function (info) {
        exited = true;
        state.exited = true;
        var code = info && typeof info.exitCode === "number" ? info.exitCode : null;
        setStatus(labels().exited + (code == null ? "" : " " + code), "exited");
        if (term) {
          term.write("\r\n\x1b[90m[" + labels().exitedLine + (code == null ? "" : " " + code) + "]\x1b[0m\r\n");
        }
      });

      // Input goes to the shell only while it is alive; a keystroke after the
      // process exited must not be addressed to a session main already killed.
      term.onData(function (chunk) {
        if (exited || !sessionId) return;
        try { api.ptyWrite({ sessionId: sessionId, data: chunk }); } catch (err) { /* gone */ }
      });

      resizeObserver = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleFit)
        : null;
      if (resizeObserver) resizeObserver.observe(mountEl);
      window.addEventListener("resize", scheduleFit);

      // Wait one layout pass so create receives the size the user sees.
      requestAnimationFrame(function () {
        fitNow();
        lastCols = term.cols;
        lastRows = term.rows;

        Promise.resolve(api.ptyCreate({
          sessionId: sessionId,
          cwd: cwd,
          cols: term.cols || 80,
          rows: term.rows || 24,
          kind: "shell",
        })).then(function (result) {
          shellLabel = result && typeof result.shell === "string" ? result.shell : shellLabel;
          state.shell = shellLabel;
          setStatus(shellLabel || labels().running, "");
          if (result && result.fallback === true) {
            setStatus((shellLabel || labels().running) + " · " + labels().fallback, "");
          }
          // The first fit may have shifted while create was in flight.
          resizeSession();
          try { term.focus(); } catch (err) { /* not focusable yet */ }
          ready();
        }).catch(function (err) {
          var message = err instanceof Error ? err.message : String(err || "");
          setStatus(labels().failed, "exited");
          if (term) term.write("\r\n\x1b[31m" + message + "\x1b[0m\r\n");
          ready();
        });
      });
    }).catch(function (err) {
      var message = err instanceof Error ? err.message : String(err || "");
      showWelcome(message || labels().noAssets);
      setStatus(labels().failed, "exited");
      ready();
    });
  }

  // The close button is the explicit way out; it is also the only control in
  // the row, so it stays outside the drag region.
  closeBtn.addEventListener("click", function (event) {
    event.preventDefault();
    close();
  });

  // Escape is the shell's while the terminal has focus. Outside the widget it
  // closes the window, exactly like the pet's other surfaces.
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || event.repeat || event.isComposing || event.keyCode === 229) return;
    var active = document.activeElement;
    // A live shell owns Escape; a shell that already exited no longer has
    // anything to leave alone, so the same key closes the window.
    if (!exited && active && typeof active.closest === "function" && active.closest(".xterm")) return;
    event.preventDefault();
    close();
  }, true);

  // The manager destroys the PTY on window close; this is the belt for a page
  // reload, which would otherwise leave a shell with no window to hear it.
  window.addEventListener("beforeunload", function () {
    if (!api || !sessionId || exited) return;
    try { api.ptyDestroy(sessionId); } catch (err) { /* the window is going away */ }
  });

  // A harness that loads the page without the product preload still gets a
  // shell rather than a blank focused window.
  if (api && typeof api.onShow === "function") {
    var offShow = api.onShow(start);
    state.offShow = offShow;
    // A show push can be lost to a renderer restart; report ready anyway so a
    // window that never receives one is still a visible page, not an invisible
    // focused box. The manager's reveal timeout is the backstop.
    window.setTimeout(function () { if (!started) ready(); }, 1200);
  } else {
    showWelcome(labels().noApi);
    setStatus(labels().failed, "exited");
  }
})();
