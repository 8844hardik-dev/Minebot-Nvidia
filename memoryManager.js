"use strict";

const fs = require("fs");
const path = require("path");

const MEMORY_FILES = {
  locations: "memory/locations.json",
  facts: "memory/facts.json",
  summary: "memory/summary.txt",
};

const MAX_FACTS = 20;
const MAX_SUMMARY_LINES = 5;
const BASE_BACKOFF_MS = 15000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const MAX_CONFLICT_RETRIES = 3;

function safeReadLocal(rootDir, relPath, fallback) {
  try {
    return fs.readFileSync(path.join(rootDir, relPath), "utf8");
  } catch (_err) {
    return fallback;
  }
}

function safeWriteLocal(rootDir, relPath, content) {
  try {
    const full = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  } catch (_err) {
    // Ephemeral disk write failure is non-fatal
  }
}

function parseJsonSafe(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch (_err) {
    return fallback;
  }
}

function createMemoryManager(options) {
  const rootDir = options.rootDir || process.cwd();
  const logger = options.logger;
  const syncIntervalMs = Number(options.syncIntervalMs) || 600000; // 10 minutes
  const ghToken = String(options.ghToken || "").trim();
  const ghRepo = String(options.ghRepo || "").trim();
  const ghBranch = String(options.ghBranch || "main").trim();
  const githubEnabled = Boolean(ghToken && ghRepo && ghRepo.indexOf("/") !== -1);

  // In-memory cache
  const cache = {
    locations: parseJsonSafe(
      safeReadLocal(rootDir, MEMORY_FILES.locations, '{"locations":{}}'),
      { locations: {} }
    ),
    facts: parseJsonSafe(
      safeReadLocal(rootDir, MEMORY_FILES.facts, '{"facts":[]}'),
      { facts: [] }
    ),
    summary: safeReadLocal(
      rootDir,
      MEMORY_FILES.summary,
      "Session initialized. No durable events recorded yet.\n"
    ).trim(),
  };

  if (!cache.locations.locations || typeof cache.locations.locations !== "object") {
    cache.locations = { locations: {} };
  }
  if (!Array.isArray(cache.facts.facts)) {
    cache.facts = { facts: [] };
  }

  // Version & dirty tracking per file key
  const versions = { locations: 0, facts: 0, summary: 0 };
  const dirty = { locations: false, facts: false, summary: false };

  let lastSuccessfulCommitAt = null;
  let lastError = null;
  let isSyncing = false;
  let pendingHighPriority = false;
  let backoffFailures = 0;
  let backoffUntil = 0;
  let timer = null;
  let syncWaiters = [];

  function serializeFile(key) {
    if (key === "locations") return JSON.stringify(cache.locations, null, 2) + "\n";
    if (key === "facts") return JSON.stringify(cache.facts, null, 2) + "\n";
    return String(cache.summary || "").trim() + "\n";
  }

  function getDirtyList() {
    const out = [];
    if (dirty.locations) out.push(MEMORY_FILES.locations);
    if (dirty.facts) out.push(MEMORY_FILES.facts);
    if (dirty.summary) out.push(MEMORY_FILES.summary);
    return out;
  }

  function hasDirty() {
    return dirty.locations || dirty.facts || dirty.summary;
  }

  function markDirty(key) {
    versions[key] += 1;
    dirty[key] = true;
    safeWriteLocal(rootDir, MEMORY_FILES[key], serializeFile(key));
  }

  async function ghRequest(method, apiPath, body) {
    const url = "https://api.github.com/repos/" + ghRepo + apiPath;
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + ghToken,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "minecraft-ai-buddy",
    };
    const fetchOpts = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      fetchOpts.body = JSON.stringify(body);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    fetchOpts.signal = controller.signal;
    try {
      const res = await fetch(url, fetchOpts);
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (_err) {
        data = { message: text };
      }
      if (!res.ok) {
        const msg = (data && data.message) ? data.message : ("HTTP " + res.status);
        const err = new Error("GitHub API " + res.status + ": " + msg);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function commitToGitHub(snapshotFiles, commitMessage) {
    for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      try {
        // 1. Read branch ref
        const refData = await ghRequest("GET", "/git/ref/heads/" + encodeURIComponent(ghBranch));
        const parentSha = refData.object.sha;

        // 2. Read parent commit to get base tree SHA
        const parentCommit = await ghRequest("GET", "/git/commits/" + parentSha);
        const baseTreeSha = parentCommit.tree.sha;

        // 3. Create blobs for changed memory files only
        const treeEntries = [];
        for (let i = 0; i < snapshotFiles.length; i++) {
          const item = snapshotFiles[i];
          const blob = await ghRequest("POST", "/git/blobs", {
            content: item.content,
            encoding: "utf-8",
          });
          treeEntries.push({
            path: item.path,
            mode: "100644",
            type: "blob",
            sha: blob.sha,
          });
        }

        // 4. Create new tree based on latest base tree
        const newTree = await ghRequest("POST", "/git/trees", {
          base_tree: baseTreeSha,
          tree: treeEntries,
        });

        // 5. Create single logical commit
        const newCommit = await ghRequest("POST", "/git/commits", {
          message: commitMessage,
          tree: newTree.sha,
          parents: [parentSha],
        });

        // 6. Update branch reference
        await ghRequest("PATCH", "/git/refs/heads/" + encodeURIComponent(ghBranch), {
          sha: newCommit.sha,
          force: false,
        });

        return { ok: true, sha: newCommit.sha };
      } catch (err) {
        const isConflict = err.status === 409 || err.status === 422;
        if (isConflict && attempt < MAX_CONFLICT_RETRIES) {
          logger.warn("memory", "GitHub ref conflict, retrying (" + attempt + "/" + MAX_CONFLICT_RETRIES + ")");
          continue;
        }
        throw err;
      }
    }
    throw new Error("GitHub commit failed after retries");
  }

  function resolveWaiters(result) {
    const waiters = syncWaiters.splice(0, syncWaiters.length);
    for (let i = 0; i < waiters.length; i++) {
      waiters[i](result);
    }
  }

  function scheduleNextCheck() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!githubEnabled) return;

    const now = Date.now();
    let delay = syncIntervalMs;
    if (backoffUntil > now) {
      delay = backoffUntil - now;
    } else if (lastSuccessfulCommitAt !== null) {
      const elapsed = now - lastSuccessfulCommitAt;
      delay = Math.max(1000, syncIntervalMs - elapsed);
    }
    timer = setTimeout(() => {
      timer = null;
      if (hasDirty()) {
        processQueue("batch");
      } else {
        scheduleNextCheck();
      }
    }, Math.min(delay, syncIntervalMs));
  }

  async function processQueue(reason) {
    if (!githubEnabled) {
      const skipped = { ok: false, skipped: true, error: "GitHub sync not configured" };
      resolveWaiters(skipped);
      return skipped;
    }
    if (isSyncing) {
      if (reason === "high_priority") {
        pendingHighPriority = true;
      }
      return new Promise((resolve) => {
        syncWaiters.push(resolve);
      });
    }
    if (!hasDirty()) {
      const clean = { ok: true, noop: true };
      resolveWaiters(clean);
      scheduleNextCheck();
      return clean;
    }

    isSyncing = true;
    const keysToSend = ["locations", "facts", "summary"].filter((k) => dirty[k]);
    const snapshotVersions = {};
    const snapshotFiles = [];
    for (let i = 0; i < keysToSend.length; i++) {
      const key = keysToSend[i];
      snapshotVersions[key] = versions[key];
      snapshotFiles.push({
        key,
        path: MEMORY_FILES[key],
        content: serializeFile(key),
      });
    }

    const label = reason === "high_priority" ? "priority" : (reason === "shutdown" ? "shutdown" : "batch");
    const msg = "chore(memory): " + label + " sync (" + keysToSend.join(", ") + ")";

    try {
      const res = await commitToGitHub(snapshotFiles, msg);
      // Clear dirty flag ONLY if version hasn't changed during upload
      for (let i = 0; i < keysToSend.length; i++) {
        const key = keysToSend[i];
        if (versions[key] === snapshotVersions[key]) {
          dirty[key] = false;
        }
      }
      lastSuccessfulCommitAt = Date.now();
      lastError = null;
      backoffFailures = 0;
      backoffUntil = 0;
      logger.info("memory", "Committed " + keysToSend.join(", ") + " (" + res.sha.slice(0, 7) + ")");
      resolveWaiters({ ok: true, sha: res.sha });
      return { ok: true, sha: res.sha };
    } catch (err) {
      backoffFailures += 1;
      const backoff = Math.min(BASE_BACKOFF_MS * Math.pow(2, backoffFailures - 1), MAX_BACKOFF_MS);
      backoffUntil = Date.now() + backoff;
      lastError = logger.redact(err.message);
      logger.warn("memory", "Commit failed (retrying in " + Math.round(backoff / 1000) + "s): " + lastError);
      resolveWaiters({ ok: false, error: lastError });
      return { ok: false, error: lastError };
    } finally {
      isSyncing = false;
      if (pendingHighPriority && hasDirty()) {
        pendingHighPriority = false;
        setImmediate(() => {
          processQueue("high_priority");
        });
      } else {
        scheduleNextCheck();
      }
    }
  }

  async function saveLocation(name, data, priority) {
    const cleanName = String(name || "").trim().toLowerCase().replace(/[^a-z0-9_\- ]/g, "").slice(0, 32);
    if (!cleanName) throw new Error("Invalid location name");
    const nowIso = new Date().toISOString();
    const existing = cache.locations.locations[cleanName];
    cache.locations.locations[cleanName] = {
      name: cleanName,
      x: Math.round(Number(data.x)),
      y: Math.round(Number(data.y)),
      z: Math.round(Number(data.z)),
      dimension: String(data.dimension || "overworld"),
      note: data.note ? String(data.note).slice(0, 120) : "",
      createdAt: existing && existing.createdAt ? existing.createdAt : nowIso,
      updatedAt: nowIso,
    };
    markDirty("locations");
    if (priority !== false) {
      const result = await processQueue("high_priority");
      return {
        saved: cache.locations.locations[cleanName],
        committed: Boolean(result && result.ok),
        pending: !(result && result.ok),
        error: result && result.error ? result.error : null,
      };
    }
    scheduleNextCheck();
    return { saved: cache.locations.locations[cleanName], committed: false, pending: true, error: null };
  }

  function getLocation(name) {
    const cleanName = String(name || "").trim().toLowerCase().replace(/[^a-z0-9_\- ]/g, "");
    return cache.locations.locations[cleanName] || null;
  }

  function listLocations() {
    return Object.assign({}, cache.locations.locations);
  }

  async function rememberFact(text, highPriority) {
    const clean = String(text || "").trim().slice(0, 180);
    if (!clean) throw new Error("Fact text is empty");
    cache.facts.facts.push({
      text: clean,
      at: new Date().toISOString(),
    });
    if (cache.facts.facts.length > MAX_FACTS) {
      cache.facts.facts = cache.facts.facts.slice(-MAX_FACTS);
    }
    markDirty("facts");
    if (highPriority) {
      const result = await processQueue("high_priority");
      return {
        fact: clean,
        committed: Boolean(result && result.ok),
        pending: !(result && result.ok),
        error: result && result.error ? result.error : null,
      };
    }
    scheduleNextCheck();
    return { fact: clean, committed: false, pending: true, error: null };
  }

  function updateSummary(line) {
    const clean = String(line || "").trim().slice(0, 160);
    if (!clean) return;
    const lines = String(cache.summary || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    lines.push(clean);
    cache.summary = lines.slice(-MAX_SUMMARY_LINES).join("\n");
    markDirty("summary");
    scheduleNextCheck();
  }

  function getStatus() {
    const dirtyFiles = getDirtyList();
    return {
      githubEnabled,
      repo: githubEnabled ? ghRepo : null,
      branch: githubEnabled ? ghBranch : null,
      lastSuccessfulCommitAt: lastSuccessfulCommitAt ? new Date(lastSuccessfulCommitAt).toISOString() : null,
      syncing: isSyncing,
      dirtyFiles,
      status: !githubEnabled
        ? "local_only"
        : (isSyncing ? "syncing" : (lastError ? "error" : (dirtyFiles.length ? "pending" : "synced"))),
      lastError,
      intervalMs: syncIntervalMs,
      locationCount: Object.keys(cache.locations.locations).length,
      factCount: cache.facts.facts.length,
    };
  }

  function getPromptContext() {
    const locs = Object.keys(cache.locations.locations);
    const recentFacts = cache.facts.facts.slice(-6).map((f) => f.text);
    return {
      savedLocations: locs,
      facts: recentFacts,
      summary: cache.summary,
    };
  }

  async function flushOnShutdown() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!githubEnabled || !hasDirty()) return;
    await Promise.race([
      processQueue("shutdown"),
      new Promise((resolve) => setTimeout(resolve, 6000)),
    ]);
  }

  // Initialize commit-relative anchor at startup if remote is enabled
  if (githubEnabled) {
    lastSuccessfulCommitAt = Date.now();
    scheduleNextCheck();
  }

  return {
    saveLocation,
    getLocation,
    listLocations,
    rememberFact,
    updateSummary,
    getStatus,
    getPromptContext,
    flushNow: () => processQueue("high_priority"),
    flushOnShutdown,
  };
}

module.exports = { createMemoryManager, MEMORY_FILES };
