"use strict";

/**
 * clawd-quota-embedded.js — construct the Kimi and DeepSeek quota runtimes for
 * the embedded pet, against AIPA's own userData directory.
 *
 * The upstream runtimes take credential/client/binding stores and a *commit*
 * callback that writes the normalized quota into the account-wide store. That
 * store (`state.js` in the standalone build) is the reduced build here, so the
 * embedded host supplies the same tiny commit/clear contract backed by a
 * `state-account-quota` store. Everything else — request shaping, credential
 * encryption, the collection opt-in gates — is the upstream module unchanged.
 *
 * Failure discipline: no safeStorage means the credential store refuses to
 * read/write (the runtime reports `unconfigured`/`storage-unavailable`), which
 * is the same answer the standalone app gives on a machine without DPAPI. A
 * module that fails to construct leaves that runtime `null`; the Settings
 * bridge then reports `runtime-unavailable` instead of throwing at boot.
 */

const path = require("path");
const { listQuotaRingProviders } = require("./quota-ring-geometry");

function createEmbeddedQuotaRuntimes(options = {}) {
  const app = options.app;
  const safeStorage = options.safeStorage || null;
  const settingsController = options.settingsController;
  const logWarn = options.logWarn || ((...args) => console.warn(...args));
  const userDataDir = options.userDataDir
    || (app && typeof app.getPath === "function" ? app.getPath("userData") : null);

  const runtimes = {
    kimiQuotaRuntime: null,
    deepseekBalanceRuntime: null,
    dispose() {},
  };
  if (!userDataDir || !settingsController) return runtimes;

  // Account store: the quota ring reads this through `get-quota-source-count`
  // and `get-quota-ring-providers`. Persisting under userData keeps the last
  // known numbers across restarts, same as the standalone build.
  let accountQuota = null;
  try {
    const { createAccountQuotaStore } = require("./state-account-quota");
    accountQuota = createAccountQuotaStore({
      persistPath: options.accountQuotaPath || path.join(userDataDir, "clawd-account-quota.json"),
      logWarn,
      codexProfiles: [],
    });
  } catch (err) {
    logWarn("Clawd: account-quota store unavailable:", err && err.message);
    accountQuota = null;
  }

  function commitProvider(providerKey, quota) {
    if (!accountQuota) return { accepted: false, persisted: false };
    try {
      const result = accountQuota.updateDetailed(null, { [providerKey]: quota });
      if (!result.accepted) return { accepted: false, persisted: false };
      return { accepted: true, persisted: accountQuota.flush() === true };
    } catch (err) {
      logWarn(`Clawd: ${providerKey} commit failed:`, err && err.message);
      return { accepted: false, persisted: false };
    }
  }
  function clearProvider(providerKey) {
    if (!accountQuota) return { cleared: false, persisted: true };
    try {
      const cleared = accountQuota.clearProvider(providerKey, (sourceKey) => sourceKey === "");
      return { cleared: cleared > 0, persisted: cleared ? accountQuota.flush() === true : true };
    } catch (err) {
      logWarn(`Clawd: ${providerKey} clear failed:`, err && err.message);
      return { cleared: false, persisted: false };
    }
  }

  runtimes.deps = {
    getQuotaSourceCount: () => {
      if (!accountQuota) return 0;
      try { return accountQuota.snapshot({ mergeSources: false }).length; }
      catch { return 0; }
    },
    getQuotaRingProviders: () => {
      if (!accountQuota) return [];
      try {
        const snapshot = settingsController.getSnapshot() || {};
        return listQuotaRingProviders({
          accountQuota: accountQuota.snapshot({ mergeSources: true }),
        }, [], snapshot.quotaRingShownProviders || []);
      } catch { return []; }
    },
    getAccountQuotaSnapshot: () => {
      if (!accountQuota) return [];
      try { return accountQuota.snapshot({ mergeSources: false }); }
      catch { return []; }
    },
  };

  // Kimi
  try {
    const { createKimiQuotaRuntime, createBindingStore } = require("./kimi-quota-runtime");
    const { createKimiQuotaCredentialStore } = require("./kimi-quota-credential-store");
    const { createKimiQuotaClient } = require("./kimi-quota-client");
    runtimes.kimiQuotaRuntime = createKimiQuotaRuntime({
      credentialStore: createKimiQuotaCredentialStore({
        safeStorage,
        credentialPath: path.join(userDataDir, "clawd-kimi-quota-credential.json"),
      }),
      client: createKimiQuotaClient({ appVersion: app && app.getVersion ? app.getVersion() : "0.0.0" }),
      bindingStore: createBindingStore({ recordPath: path.join(userDataDir, "clawd-kimi-quota-runtime.json") }),
      getSettingsSnapshot: () => settingsController.getSnapshot(),
      setCollectionEnabled: (enabled) => settingsController.applyCommand(
        "setKimiQuotaCollectionEnabled", { enabled },
      ),
      commitLocalKimiQuota: (quota) => commitProvider("kimiQuota", quota),
      clearLocalKimiQuota: () => clearProvider("kimiQuota"),
    });
  } catch (err) {
    logWarn("Clawd: Kimi quota runtime unavailable:", err && err.message);
    runtimes.kimiQuotaRuntime = null;
  }

  // DeepSeek
  try {
    const { createDeepseekBalanceRuntime, createRuntimeStore } = require("./deepseek-balance-runtime");
    const { createDeepseekBalanceCredentialStore } = require("./deepseek-balance-credential-store");
    const { createDeepseekBalanceClient } = require("./deepseek-balance-client");
    runtimes.deepseekBalanceRuntime = createDeepseekBalanceRuntime({
      credentialStore: createDeepseekBalanceCredentialStore({
        safeStorage,
        credentialPath: path.join(userDataDir, "clawd-deepseek-balance-credential.json"),
      }),
      client: createDeepseekBalanceClient(),
      runtimeStore: createRuntimeStore({ recordPath: path.join(userDataDir, "clawd-deepseek-balance-runtime.json") }),
      getSettingsSnapshot: () => settingsController.getSnapshot(),
      setCollectionEnabled: (enabled) => settingsController.applyCommand(
        "setDeepseekBalanceCollectionEnabled", { enabled },
      ),
      commitLocalDeepseekQuota: (quota) => commitProvider("deepseekQuota", quota),
      clearLocalDeepseekQuota: () => clearProvider("deepseekQuota"),
    });
  } catch (err) {
    logWarn("Clawd: DeepSeek balance runtime unavailable:", err && err.message);
    runtimes.deepseekBalanceRuntime = null;
  }

  runtimes.dispose = () => {
    try { runtimes.kimiQuotaRuntime && runtimes.kimiQuotaRuntime.invalidateRequests(); } catch {}
    try { runtimes.deepseekBalanceRuntime && runtimes.deepseekBalanceRuntime.dispose(); } catch {}
  };
  return runtimes;
}

module.exports = { createEmbeddedQuotaRuntimes };