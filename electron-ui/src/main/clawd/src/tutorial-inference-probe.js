"use strict";

// The first-run "Test the assistant" probe.
//
// One bounded, tool-free internal turn that proves the configured credential,
// model and relay actually answer — not merely that a key string exists. The
// probe owns the parts the wizard needs to be trustworthy:
//
//   - exactly one probe in flight; a second call returns `busy` instead of
//     spending the user's quota twice;
//   - an outer timeout, so a stub/engine that never settles still ends in a
//     plain-language `timeout` instead of a spinner that never stops;
//   - cancellation (the tutorial window closing aborts the turn);
//   - error classification into `auth | model | relay | timeout | unknown`.
//     The raw engine text is never returned: it can contain the relay host or
//     fragments of the key, and the wizard only needs a category.
//
// `runTurn` is injected by the host (`tutorial.js` → main.js → runInternalTurn)
// so this module has no Electron or engine dependency and can be exercised by
// a plain Node harness.

const DEFAULT_TIMEOUT_MS = 20_000;
const PROBE_PROMPT = "Reply with exactly: OK";

function errorText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const parts = [];
    const record = value;
    for (const key of ["message", "error", "code", "name"]) {
      const part = record[key];
      if (typeof part === "string" && part) parts.push(part);
    }
    if (parts.length) return parts.join(" ");
  }
  try {
    return String(value);
  } catch {
    return "";
  }
}

/**
 * Map an engine error onto the categories the wizard has copy for.
 *
 * Order matters: the probe's own "Internal turn timed out after …" must win
 * over a socket `ETIMEDOUT`, and an auth refusal must win over a relay mention
 * in the same message. Only the category leaves this function.
 */
function classifyInferenceError(value) {
  const text = errorText(value).toLowerCase();
  if (!text) return "unknown";
  if (/timed? out|timeout/.test(text)) return "timeout";
  if (/unauthori|forbidden|authentication|not signed in|no authenticated engine|no_authenticated_engine|invalid.{0,16}(api.?key|token)|incorrect api key|missing.{0,16}(api.?key|bearer)|no.{0,8}api.?key|\b401\b|\b403\b/.test(text)) {
    return "auth";
  }
  if (/unknown model|invalid model|unsupported model|model[_ -]?(not[_ -]?found|unavailable|invalid|unsupported)|model\b[^.\n]{0,80}(does not exist|not found|not available|no access)|\b404\b/.test(text)) {
    return "model";
  }
  if (/enotfound|econnrefused|econnreset|econnaborted|etimedout|eai_again|getaddrinfo|fetch failed|failed to connect|connection refused|no such host|network|socket hang up|certificate|tls|relay|base[_ -]?url|gateway|upstream|\b50[234]\b/.test(text)) {
    return "relay";
  }
  return "unknown";
}

function createInferenceProbe(options = {}) {
  const runTurn = options.runTurn;
  if (typeof runTurn !== "function") {
    throw new TypeError("createInferenceProbe requires a runTurn function");
  }
  const getModel = typeof options.getModel === "function" ? options.getModel : () => "default";
  const onVerified = typeof options.onVerified === "function" ? options.onVerified : null;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const requestedTimeout = Number(options.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.max(1_000, Math.round(requestedTimeout))
    : DEFAULT_TIMEOUT_MS;

  // The single in-flight probe. Its controller is the cancellation handle the
  // tutorial window uses on close.
  let inFlight = null;

  function modelName() {
    try {
      const value = getModel();
      return typeof value === "string" && value.trim() ? value.trim() : "default";
    } catch {
      return "default";
    }
  }

  async function test() {
    if (inFlight) {
      return { ok: false, model: modelName(), latencyMs: 0, error: "busy" };
    }
    const controller = new AbortController();
    const probe = { controller };
    inFlight = probe;
    const started = now();
    const model = modelName();
    let timer = null;

    try {
      // `runTurn` is called through a resolved promise so a synchronous throw
      // is classified like an async rejection instead of escaping the try.
      const turn = Promise.resolve()
        .then(() => runTurn({
          prompt: PROBE_PROMPT,
          timeoutMs,
          // Tool-free: answerOnly strips the legacy CLI's tool list and makes
          // the Codex path deny every approval request.
          answerOnly: true,
          // Fail fast on a missing/bad credential instead of after a spawn.
          requireAuth: true,
          // Never persist the probe as a conversation.
          ephemeral: true,
          internalTag: "tutorial-inference",
        }, controller.signal))
        .then(
          (result) => ({ kind: "result", result }),
          (error) => ({ kind: "error", error }),
        );
      const timeout = new Promise((resolve) => {
        // Deliberately ref'd: this timer is the promise that a dead engine
        // cannot leave the wizard spinning forever.
        timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
      });
      const outcome = await Promise.race([turn, timeout]);
      const latencyMs = Math.max(0, Math.round(now() - started));

      // Cancellation wins over whatever the engine returned: a closed tutorial
      // must not report or persist a success the user never saw.
      if (controller.signal.aborted) {
        return { ok: false, model, latencyMs: 0, error: "cancelled" };
      }
      if (outcome.kind === "timeout") {
        try { controller.abort(); } catch { /* already aborted */ }
        return { ok: false, model, latencyMs: timeoutMs, error: "timeout" };
      }
      if (outcome.kind === "error") {
        return { ok: false, model, latencyMs, error: classifyInferenceError(outcome.error) };
      }
      const result = outcome.result;
      if (result && result.success === true) {
        try {
          if (onVerified) onVerified();
        } catch {
          // A failed timestamp write must not turn a working assistant into a
          // red error card. The probe itself answered.
        }
        // The answer proves the credential and endpoint, but if the engine
        // rejected the equipped model and ran its default, say so: the wizard
        // must not report the equipped model as verified when it never ran.
        const fallback = result && typeof result.modelFallback === "string" && result.modelFallback
          ? result.modelFallback
          : null;
        return { ok: true, model, latencyMs, error: null, ...(fallback ? { fallback } : {}) };
      }
      return { ok: false, model, latencyMs, error: classifyInferenceError(result && result.error) };
    } catch (err) {
      return {
        ok: false,
        model,
        latencyMs: Math.max(0, Math.round(now() - started)),
        error: classifyInferenceError(err),
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (inFlight === probe) inFlight = null;
    }
  }

  function cancel() {
    if (!inFlight) return;
    try { inFlight.controller.abort(); } catch { /* already aborted */ }
  }

  return {
    test,
    cancel,
    isBusy: () => inFlight !== null,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  PROBE_PROMPT,
  classifyInferenceError,
  createInferenceProbe,
};
