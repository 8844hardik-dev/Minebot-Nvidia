"use strict";

// Minecraft AI Buddy — Single-file bundled index.js (no ./lib/ folder required)

const { createLogger } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
function buildSecretList() {
  const keys = [
    "NVIDIA_API_KEY",
    "GROQ_API_KEY",
    "GH_TOKEN",
    "DASHBOARD_PASSWORD",
    "SESSION_SECRET",
  ];
  const secrets = [];
  for (let i = 0; i < keys.length; i++) {
    const val = process.env[keys[i]];
    if (val && String(val).length >= 4) {
      secrets.push(String(val));
    }
  }
  return secrets;
}

function redact(input) {
  let text = String(input == null ? "" : input);
  const secrets = buildSecretList();
  for (let i = 0; i < secrets.length; i++) {
    const s = secrets[i];
    if (text.indexOf(s) !== -1) {
      text = text.split(s).join("[REDACTED]");
    }
  }
  // Redact common bearer/token patterns defensively
  text = text.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]");
  text = text.replace(/nvapi-[A-Za-z0-9._\-]+/gi, "nvapi-[REDACTED]");
  text = text.replace(/ghp_[A-Za-z0-9]+/gi, "ghp_[REDACTED]");
  text = text.replace(/github_pat_[A-Za-z0-9_]+/gi, "github_pat_[REDACTED]");
  text = text.replace(/gsk_[A-Za-z0-9]+/gi, "gsk_[REDACTED]");
  return text;
}

function createLogger(maxEntries) {
  const limit = Number(maxEntries) || 200;
  let nextId = 1;
  const entries = [];

  function push(level, source, message) {
    const item = {
      id: nextId++,
      time: new Date().toISOString(),
      level: String(level || "info"),
      source: String(source || "app"),
      message: redact(message),
    };
    entries.push(item);
    if (entries.length > limit) {
      entries.splice(0, entries.length - limit);
    }
    const line = "[" + item.time + "] [" + item.level.toUpperCase() + "] [" + item.source + "] " + item.message;
    if (item.level === "error") {
      console.error(line);
    } else if (item.level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
    return item;
  }

  return {
    info: (source, message) => push("info", source, message),
    warn: (source, message) => push("warn", source, message),
    error: (source, message) => push("error", source, message),
    chat: (source, message) => push("chat", source, message),
    redact,
    getRecent(count) {
      const n = Math.min(Math.max(Number(count) || 50, 1), limit);
      return entries.slice(-n);
    },
  };
}

module.exports = { createLogger, redact };
  return module.exports;
})();

const { createAuth, createRateLimiter } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
const crypto = require("crypto");

const COOKIE_NAME = "buddy_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  const parts = String(cookieHeader).split(";");
  for (let i = 0; i < parts.length; i++) {
    const idx = parts[i].indexOf("=");
    if (idx === -1) continue;
    const key = parts[i].slice(0, idx).trim();
    const val = parts[i].slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch (_err) {
        out[key] = val;
      }
    }
  }
  return out;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function signToken(payloadB64, secret) {
  return crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

function createAuth(options) {
  const password = String(options.password || "");
  const secret = String(options.secret || crypto.randomBytes(32).toString("hex"));
  const isConfigured = password.length > 0;
  const secureCookie = Boolean(options.secureCookie);

  function createSessionToken() {
    const payload = {
      iat: Date.now(),
      exp: Date.now() + SESSION_TTL_MS,
      nonce: crypto.randomBytes(8).toString("hex"),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = signToken(payloadB64, secret);
    return payloadB64 + "." + sig;
  }

  function verifySessionToken(token) {
    if (!token || typeof token !== "string") return false;
    const dot = token.indexOf(".");
    if (dot === -1) return false;
    const payloadB64 = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = signToken(payloadB64, secret);
    if (!safeEqual(sig, expected)) return false;
    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      if (!parsed || typeof parsed.exp !== "number") return false;
      return Date.now() < parsed.exp;
    } catch (_err) {
      return false;
    }
  }

  function verifyPassword(candidate) {
    if (!isConfigured) return false;
    return safeEqual(candidate, password);
  }

  function isAuthenticated(req) {
    if (!isConfigured) return false;
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME] && verifySessionToken(cookies[COOKIE_NAME])) {
      return true;
    }
    const authHeader = req.headers.authorization || "";
    if (authHeader.indexOf("Bearer ") === 0) {
      const token = authHeader.slice(7).trim();
      if (verifyPassword(token) || verifySessionToken(token)) return true;
    }
    return false;
  }

  function setSessionCookie(res, token) {
    const parts = [
      COOKIE_NAME + "=" + encodeURIComponent(token),
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=" + Math.floor(SESSION_TTL_MS / 1000),
    ];
    if (secureCookie) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  function clearSessionCookie(res) {
    const parts = [COOKIE_NAME + "=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
    if (secureCookie) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  function requireAuth(req, res, next) {
    if (!isConfigured) {
      return res.status(503).json({
        error: "DASHBOARD_PASSWORD is not configured on the server.",
      });
    }
    if (!isAuthenticated(req)) {
      return res.status(401).json({ error: "Authentication required." });
    }
    return next();
  }

  return {
    isConfigured,
    isAuthenticated,
    verifyPassword,
    createSessionToken,
    setSessionCookie,
    clearSessionCookie,
    requireAuth,
  };
}

function createRateLimiter(options) {
  const windowMs = Number(options.windowMs) || 60000;
  const maxRequests = Number(options.maxRequests) || 60;
  const buckets = new Map();

  function cleanup(now) {
    if (buckets.size < 500) return;
    for (const [key, entry] of buckets.entries()) {
      if (now >= entry.resetAt) buckets.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const now = Date.now();
    cleanup(now);
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
      .toString()
      .split(",")[0]
      .trim();
    let entry = buckets.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > maxRequests) {
      return res.status(429).json({ error: "Too many requests. Please slow down." });
    }
    return next();
  };
}

module.exports = { createAuth, createRateLimiter, parseCookies };
  return module.exports;
})();

const { createMemoryManager } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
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
  return module.exports;
})();

const { createAiRouter } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
const ALLOWED_ACTIONS = [
  "NONE",
  "FOLLOW",
  "STOP",
  "STATUS",
  "SAVE_LOCATION",
  "GOTO_LOCATION",
  "GATHER_BLOCKS",
  "STORE_ITEMS",
  "CRAFT_BASIC_TOOLS",
  "REMEMBER_FACT",
  "ATTACK_MOB",
  "HUNT_FOOD",
  "CANCEL_TASK",
];

const ALLOWED_BLOCKS = [
  "oak_log",
  "birch_log",
  "spruce_log",
  "jungle_log",
  "acacia_log",
  "dark_oak_log",
  "cobblestone",
  "stone",
  "dirt",
  "sand",
  "coal_ore",
  "iron_ore",
];

const ALLOWED_TOOLS = [
  "wooden_pickaxe",
  "stone_pickaxe",
  "wooden_axe",
  "stone_axe",
  "wooden_shovel",
  "stone_shovel",
  "crafting_table",
  "stick",
  "oak_planks",
];

function extractJsonObject(raw) {
  if (!raw || typeof raw !== "string") return null;
  let text = raw.trim();
  // Strip optional markdown code fences
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(text);
  } catch (_err) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch (_err2) {
        return null;
      }
    }
    return null;
  }
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeResponse(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  let reply = String(parsed.reply || "Samajh gaya!").trim();
  if (reply.length > 140) reply = reply.slice(0, 140);

  const actionObj = parsed.action && typeof parsed.action === "object" ? parsed.action : {};
  const type = String(actionObj.type || "NONE").toUpperCase().trim();
  if (ALLOWED_ACTIONS.indexOf(type) === -1) {
    return {
      reply: "Yeh action allowed nahi hai.",
      action: { type: "NONE", args: {} },
    };
  }

  const rawArgs = actionObj.args && typeof actionObj.args === "object" ? actionObj.args : {};
  const args = {};

  if (type === "SAVE_LOCATION" || type === "GOTO_LOCATION") {
    const name = String(rawArgs.name || "home")
      .toLowerCase()
      .replace(/[^a-z0-9_\- ]/g, "")
      .trim()
      .slice(0, 32);
    args.name = name || "home";
  } else if (type === "GATHER_BLOCKS") {
    const block = String(rawArgs.block || "oak_log").toLowerCase().trim();
    args.block = ALLOWED_BLOCKS.indexOf(block) !== -1 ? block : "oak_log";
    args.count = clampInt(rawArgs.count, 1, 32, 8);
  } else if (type === "CRAFT_BASIC_TOOLS") {
    const item = String(rawArgs.item || "wooden_pickaxe").toLowerCase().trim();
    args.item = ALLOWED_TOOLS.indexOf(item) !== -1 ? item : "wooden_pickaxe";
    args.count = clampInt(rawArgs.count, 1, 4, 1);
  } else if (type === "REMEMBER_FACT") {
    args.text = String(rawArgs.text || "").trim().slice(0, 180);
  } else if (type === "ATTACK_MOB" || type === "HUNT_FOOD") {
    const allowedTargets = ["hostile", "zombie", "skeleton", "spider", "husk", "drowned", "stray", "sheep", "cow", "pig", "chicken", "any"];
    const t = String(rawArgs.target || rawArgs.animal || (type === "HUNT_FOOD" ? "any" : "hostile")).toLowerCase().trim();
    args.target = allowedTargets.indexOf(t) !== -1 ? t : (type === "HUNT_FOOD" ? "any" : "hostile");
    args.count = clampInt(rawArgs.count, 1, 5, 1);
  } else if (type === "STORE_ITEMS") {
    const loc = String(rawArgs.location || "chest")
      .toLowerCase()
      .replace(/[^a-z0-9_\- ]/g, "")
      .trim()
      .slice(0, 32);
    args.location = loc || "chest";
  }

  return {
    reply,
    action: { type, args },
  };
}

function buildSystemPrompt(context) {
  const locList = (context.savedLocations && context.savedLocations.length)
    ? context.savedLocations.join(", ")
    : "none";
  const facts = (context.facts && context.facts.length)
    ? context.facts.join(" | ")
    : "none";

  return [
    "You are AI_Buddy, a friendly Hinglish/English Minecraft survival companion (non-combat MVP).",
    "Reply ONLY with valid JSON matching this exact shape (no markdown, no extra text):",
    '{"reply":"<=15 words friendly Hinglish/English reply","action":{"type":"ACTION_NAME","args":{}}}',
    "Allowed action types:",
    "- NONE (casual chat or questions)",
    "- FOLLOW",
    "- STOP",
    "- STATUS",
    '- SAVE_LOCATION args:{"name":"home|base|chest|mine|custom"}',
    '- GOTO_LOCATION args:{"name":"saved_location_name"}',
    '- GATHER_BLOCKS args:{"block":"' + ALLOWED_BLOCKS.join("|") + '","count":1-32}',
    '- STORE_ITEMS args:{"location":"chest"}',
    '- CRAFT_BASIC_TOOLS args:{"item":"' + ALLOWED_TOOLS.join("|") + '","count":1-4}',
    '- REMEMBER_FACT args:{"text":"short durable minecraft fact"}',
    "- CANCEL_TASK",
    "Rules:",
    '- ATTACK_MOB args:{"target":"hostile|zombie|skeleton|spider|husk|drowned|stray","count":1-5}',
    '- HUNT_FOOD args:{"target":"any|sheep|cow|pig|chicken","count":1-5}',
    "- Never attack players, villagers, pets, or iron golems. Avoid creepers.",
    "- Keep reply concise (<=15 words).",
    "- Saved locations: " + locList,
    "- Recent facts: " + facts,
  ].join("\n");
}

function createAiRouter(options) {
  const logger = options.logger;
  const timeoutMs = Number(options.timeoutMs) || 15000;
  let lastAiError = null;
  let lastAiProvider = null;

  const providers = [
    {
      name: "nvidia",
      apiKey: String(options.nvidiaApiKey || "").trim(),
      baseUrl: String(options.nvidiaBaseUrl || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, ""),
      model: String(options.nvidiaModel || "nvidia/nemotron-3.5-lightning-30b-a3b").trim(),
    },
    {
      name: "groq",
      apiKey: String(options.groqApiKey || "").trim(),
      baseUrl: String(options.groqBaseUrl || "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
      model: String(options.groqModel || "llama-3.3-70b-versatile").trim(),
    },
  ];

  async function callProvider(provider, systemPrompt, userText, playerName, stateHint) {
    const url = provider.baseUrl + "/chat/completions";
    const userMsg = "Player (" + (playerName || "user") + "): " + userText + "\nCurrent bot state: " + stateHint;
    const payload = {
      model: provider.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMsg },
      ],
      temperature: 0.2,
      max_tokens: 1024,
    };
    if (provider.name === "nvidia") {
      payload.chat_template_kwargs = { enable_thinking: false };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + provider.apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        const err = new Error(provider.name + " HTTP " + res.status + ": " + bodyText.slice(0, 120));
        err.status = res.status;
        throw err;
      }

      const data = await res.json();
      const msgObj = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message
        : null;
      const content = msgObj && typeof msgObj.content === "string" ? msgObj.content : "";
      const parsed = extractJsonObject(content);
      let sanitized = sanitizeResponse(parsed);
      if (!sanitized) {
        const cleaned = content
          .replace(/<think>[\s\S]*?<\/think>/gi, "")
          .replace(/```[\s\S]*?```/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (cleaned && cleaned.indexOf("{") === -1) {
          logger.warn("ai", provider.name + " returned plain text instead of JSON; treating as NONE action.");
          sanitized = { reply: cleaned.slice(0, 140), action: { type: "NONE", args: {} } };
        } else {
          logger.warn("ai", provider.name + " bad JSON raw: " + content.slice(0, 160));
          throw new Error(provider.name + " returned invalid JSON");
        }
      }
      return {
        provider: provider.name,
        model: provider.model,
        reply: sanitized.reply,
        action: sanitized.action,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function interpret(userText, context, playerName, stateHint) {
    const configured = providers.filter((p) => p.apiKey.length > 0);
    if (configured.length === 0) {
      return {
        ok: false,
        reply: "AI abhi configure nahi hai. Follow, Stop, Status buttons use karo.",
        action: { type: "NONE", args: {} },
        error: "No AI provider key configured",
      };
    }

    const systemPrompt = buildSystemPrompt(context || {});
    let lastErr = null;

    for (let i = 0; i < configured.length; i++) {
      const provider = configured[i];
      try {
        const res = await callProvider(provider, systemPrompt, userText, playerName, stateHint);
        lastAiError = null;
        lastAiProvider = res.provider + ":" + res.model;
        return Object.assign({ ok: true }, res);
      } catch (err) {
        lastErr = logger.redact(err.message);
        logger.warn("ai", "Provider " + provider.name + " failed: " + lastErr);
      }
    }

    return {
      ok: false,
      reply: "AI abhi temporarily unavailable hai. Follow/Stop/Status kaam karenge.",
      action: { type: "NONE", args: {} },
      error: (lastAiError = lastErr || "All AI providers failed"),
    };
  }

  return {
    interpret,
    getConfiguredProviders: () => providers.filter((p) => p.apiKey.length > 0).map((p) => ({
      name: p.name,
      model: p.model,
    })),
    getDiagnostics: () => ({ lastError: lastAiError, lastProvider: lastAiProvider }),
    ALLOWED_ACTIONS,
    ALLOWED_BLOCKS,
    ALLOWED_TOOLS,
  };
}

module.exports = { createAiRouter, ALLOWED_ACTIONS, ALLOWED_BLOCKS, ALLOWED_TOOLS };
  return module.exports;
})();

const { buildObservationSnapshot } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
function round1(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function getInventorySummary(bot) {
  try {
    const items = bot.inventory && typeof bot.inventory.items === "function"
      ? bot.inventory.items()
      : [];
    const counts = {};
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !item.name) continue;
      counts[item.name] = (counts[item.name] || 0) + (item.count || 0);
    }
    return Object.keys(counts)
      .slice(0, 18)
      .map((name) => ({ name, count: counts[name] }));
  } catch (_err) {
    return [];
  }
}

function getNearbyBlocks(bot) {
  try {
    if (!bot.entity || typeof bot.findBlocks !== "function") return [];
    const interesting = [
      "oak_log",
      "birch_log",
      "spruce_log",
      "chest",
      "crafting_table",
      "furnace",
      "coal_ore",
      "iron_ore",
      "water",
      "lava",
    ];
    const ids = [];
    const blocksByName = bot.registry && bot.registry.blocksByName;
    if (!blocksByName) return [];
    for (let i = 0; i < interesting.length; i++) {
      const b = blocksByName[interesting[i]];
      if (b && typeof b.id === "number") ids.push(b.id);
    }
    if (!ids.length) return [];

    const positions = bot.findBlocks({
      matching: ids,
      maxDistance: 12,
      count: 10,
    });
    const out = [];
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const block = bot.blockAt(p);
      if (!block) continue;
      out.push({
        name: block.name,
        distance: round1(bot.entity.position.distanceTo(p)),
      });
    }
    out.sort((a, b) => (a.distance || 99) - (b.distance || 99));
    return out.slice(0, 8);
  } catch (_err) {
    return [];
  }
}

function getNearbyEntities(bot) {
  try {
    if (!bot.entity || !bot.entities) return [];
    const pos = bot.entity.position;
    const out = [];
    const keys = Object.keys(bot.entities);
    for (let i = 0; i < keys.length; i++) {
      const e = bot.entities[keys[i]];
      if (!e || !e.position || e === bot.entity) continue;
      const dist = pos.distanceTo(e.position);
      if (dist > 16) continue;
      out.push({
        type: e.name || e.type || "entity",
        label: e.username || e.displayName || e.name || "entity",
        distance: round1(dist),
      });
    }
    out.sort((a, b) => (a.distance || 99) - (b.distance || 99));
    return out.slice(0, 8);
  } catch (_err) {
    return [];
  }
}

function buildObservationSnapshot(bot, taskStatus) {
  const base = {
    source: "mineflayer_structured",
    isVideo: false,
    timestamp: new Date().toISOString(),
    connected: Boolean(bot && bot.entity),
    task: taskStatus || { state: "idle", type: null },
  };

  if (!bot || !bot.entity) {
    return base;
  }

  const pos = bot.entity.position;
  let biomeName = null;
  try {
    const block = bot.blockAt(pos);
    if (block && block.biome && block.biome.name) {
      biomeName = block.biome.name;
    }
  } catch (_err) {
    biomeName = null;
  }

  return Object.assign(base, {
    position: {
      x: round1(pos.x),
      y: round1(pos.y),
      z: round1(pos.z),
    },
    yaw: round1(bot.entity.yaw),
    pitch: round1(bot.entity.pitch),
    dimension: (bot.game && bot.game.dimension) ? String(bot.game.dimension) : "overworld",
    biome: biomeName,
    health: typeof bot.health === "number" ? round1(bot.health) : null,
    food: typeof bot.food === "number" ? round1(bot.food) : null,
    oxygen: typeof bot.oxygenLevel === "number" ? round1(bot.oxygenLevel) : null,
    inWater: Boolean(bot.entity.isInWater),
    onGround: Boolean(bot.entity.onGround),
    heldItem: bot.heldItem ? bot.heldItem.name : "empty",
    inventory: getInventorySummary(bot),
    nearbyBlocks: getNearbyBlocks(bot),
    nearbyEntities: getNearbyEntities(bot),
  });
}

module.exports = { buildObservationSnapshot };
  return module.exports;
})();

const { createTaskManager } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
const pathfinderMod = require("mineflayer-pathfinder");
const { Movements, goals } = pathfinderMod;

const ESSENTIAL_ITEMS = [
  "wooden_pickaxe",
  "stone_pickaxe",
  "iron_pickaxe",
  "wooden_axe",
  "stone_axe",
  "wooden_shovel",
  "stone_shovel",
  "torch",
  "bread",
  "cooked_beef",
  "cooked_porkchop",
  "cooked_chicken",
  "apple",
  "crafting_table",
];

function createTaskManager(options) {
  const getBot = options.getBot;
  const logger = options.logger;
  const memory = options.memory;
  const onAlert = options.onAlert || (() => {});
  const onChatReply = options.onChatReply || (() => {});

  let current = {
    id: 0,
    state: "idle", // idle | running | cancelling | completed | failed
    type: null,
    target: null,
    progress: "",
    startedAt: null,
    deadlineAt: null,
    cancelFlag: false,
    lastError: null,
  };

  let activeTimer = null;

  const unreachableBlocks = new Set();

  function posKey(p) {
    return Math.floor(p.x) + "," + Math.floor(p.y) + "," + Math.floor(p.z);
  }

  function configureMovements(bot, allowSoftDig) {
    if (!bot || !bot.pathfinder) return;
    const movements = new Movements(bot);
    movements.canDig = Boolean(allowSoftDig);
    movements.canOpenDoors = true;
    movements.allow1by1towers = false;
    movements.allowParkour = true;
    movements.allowSprinting = (typeof bot.food === "number" ? bot.food > 6 : true);
    movements.maxDropDown = 3;
    movements.scafoldingBlocks = [];
    if (allowSoftDig && bot.registry && bot.registry.blocksByName) {
      // Never break valuable/dangerous blocks; only leaves/foliage/grass get cleared automatically
      const keep = ["chest", "crafting_table", "furnace", "bed", "obsidian", "spawner"];
      for (let i = 0; i < keep.length; i++) {
        if (bot.registry.blocksByName[keep[i]]) {
          movements.blocksCantBreak.add(bot.registry.blocksByName[keep[i]].id);
        }
      }
    }
    bot.pathfinder.setMovements(movements);
  }

  async function gotoWithFallback(bot, targetPos, range, taskId) {
    // Tier 1: Clean path with doors + parkour (no digging), generous reach
    try {
      configureMovements(bot, false);
      await bot.pathfinder.goto(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, Math.max(range || 3, 3)));
      return true;
    } catch (_err1) {
      if (isCancelled(taskId)) return false;
    }
    // Tier 2: Ground-plane GoalXZ with wider reach
    try {
      configureMovements(bot, false);
      await bot.pathfinder.goto(new goals.GoalXZ(Math.floor(targetPos.x), Math.floor(targetPos.z)));
      if (bot.entity && bot.entity.position.distanceTo(targetPos) <= 5.5) return true;
    } catch (_err2) {
      if (isCancelled(taskId)) return false;
    }
    // Tier 3: Allow clearing blocking leaves/foliage (safe bounded dig)
    try {
      configureMovements(bot, true);
      await bot.pathfinder.goto(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 3));
      return true;
    } catch (_err3) {
      unreachableBlocks.add(posKey(targetPos));
      if (unreachableBlocks.size > 120) unreachableBlocks.clear();
      return false;
    }
  }

  async function equipBestToolForBlock(bot, blockName) {
    if (!bot || !bot.inventory || typeof bot.equip !== "function") return;
    let pref = [];
    if (/_log$/.test(blockName)) {
      pref = ["iron_axe", "stone_axe", "wooden_axe"];
    } else if (/ore$|stone$|cobblestone$/.test(blockName)) {
      pref = ["iron_pickaxe", "stone_pickaxe", "wooden_pickaxe"];
    } else if (/dirt$|sand$|gravel$/.test(blockName)) {
      pref = ["iron_shovel", "stone_shovel", "wooden_shovel"];
    }
    if (!pref.length) return;
    const items = bot.inventory.items();
    for (let i = 0; i < pref.length; i++) {
      for (let j = 0; j < items.length; j++) {
        if (items[j] && items[j].name === pref[i]) {
          try {
            await bot.equip(items[j], "hand");
          } catch (_e) {}
          return;
        }
      }
    }
  }

  async function quickGatherAnyLogs(bot, targetCount, taskId) {
    const logNames = ["oak_log", "birch_log", "spruce_log", "jungle_log", "acacia_log", "dark_oak_log"];
    const ids = [];
    const blocksByName = bot.registry && bot.registry.blocksByName;
    if (!blocksByName) return 0;
    for (let i = 0; i < logNames.length; i++) {
      if (blocksByName[logNames[i]]) ids.push(blocksByName[logNames[i]].id);
    }
    if (!ids.length) return 0;

    let got = 0;
    let attempts = 0;
    while (got < targetCount && attempts < 12 && !isCancelled(taskId)) {
      attempts += 1;
      const positions = bot.findBlocks({ matching: ids, maxDistance: 28, count: 16 });
      const candidates = positions.filter((p) => !unreachableBlocks.has(posKey(p)));
      if (!candidates.length) break;
      candidates.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));
      const targetPos = candidates[0];
      const ok = await gotoWithFallback(bot, targetPos, 3, taskId);
      if (isCancelled(taskId)) break;
      if (!ok) continue;
      const live = bot.blockAt(targetPos);
      if (!live) continue;
      await equipBestToolForBlock(bot, live.name);
      if (!bot.canDigBlock(live)) continue;
      await bot.dig(live);
      got += 1;
    }
    return got;
  }

  function clearActiveTimer() {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
  }

  function stopBotControls(bot) {
    if (!bot) return;
    try {
      if (bot.pathfinder && typeof bot.pathfinder.setGoal === "function") {
        bot.pathfinder.setGoal(null);
      }
    } catch (_err) {
      // ignore
    }
    try {
      if (typeof bot.clearControlStates === "function") {
        bot.clearControlStates();
      }
    } catch (_err) {
      // ignore
    }
  }

  function cancelTask(reason) {
    clearActiveTimer();
    const bot = getBot();
    stopBotControls(bot);

    if (current.state === "running" || current.state === "cancelling") {
      current.cancelFlag = true;
      current.state = "idle";
      current.progress = "Cancelled (" + String(reason || "user_requested") + ")";
      current.lastError = null;
      current.type = null;
      current.target = null;
      logger.info("task", "Task cancelled: " + (reason || "user_requested"));
      return true;
    }
    return false;
  }

  function startTask(type, target, durationMs) {
    cancelTask("replaced");
    const now = Date.now();
    current = {
      id: current.id + 1,
      state: "running",
      type,
      target: target || null,
      progress: "Starting " + type,
      startedAt: now,
      deadlineAt: now + (durationMs || 90000),
      cancelFlag: false,
      lastError: null,
    };
    const taskId = current.id;
    activeTimer = setTimeout(() => {
      if (current.id === taskId && current.state === "running") {
        const bot = getBot();
        stopBotControls(bot);
        current.state = "failed";
        current.progress = "Timed out";
        current.lastError = "Task deadline reached";
        onAlert("task", "Task " + type + " timed out.");
      }
    }, durationMs || 90000);
    return taskId;
  }

  function finishTask(taskId, ok, message) {
    if (current.id !== taskId) return;
    clearActiveTimer();
    const bot = getBot();
    stopBotControls(bot);
    current.state = ok ? "completed" : "failed";
    current.progress = message;
    current.lastError = ok ? null : message;
    if (!ok) {
      onAlert("task", message);
    }
  }

  function isCancelled(taskId) {
    return current.id !== taskId || current.cancelFlag || current.state !== "running";
  }

  function findPlayerEntity(bot, playerName) {
    if (!bot || !bot.players) return null;
    if (playerName && bot.players[playerName] && bot.players[playerName].entity) {
      return bot.players[playerName].entity;
    }
    const keys = Object.keys(bot.players);
    for (let i = 0; i < keys.length; i++) {
      const name = keys[i];
      if (bot.username && name === bot.username) continue;
      const p = bot.players[name];
      if (p && p.entity) return p.entity;
    }
    return null;
  }

  function startFollow(playerName) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const targetEntity = findPlayerEntity(bot, playerName);
    if (!targetEntity) {
      return { ok: false, reply: "Aap abhi mere paas ya loaded range mein nahi ho." };
    }
    configureMovements(bot);
    startTask("FOLLOW", targetEntity.username || playerName || "player", 5 * 60 * 1000);
    current.progress = "Following " + (targetEntity.username || "player");
    try {
      const goal = new goals.GoalFollow(targetEntity, 2);
      bot.pathfinder.setGoal(goal, true);
      logger.info("task", "Following " + (targetEntity.username || "player"));
      return { ok: true, reply: "Aa raha hoon, follow kar raha hoon!" };
    } catch (err) {
      finishTask(current.id, false, "Follow failed: " + err.message);
      return { ok: false, reply: "Follow karne mein error aaya." };
    }
  }

  function startGotoLocation(locName) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const loc = memory.getLocation(locName);
    if (!loc) {
      return { ok: false, reply: "'" + locName + "' location saved nahi hai." };
    }
    const botDim = (bot.game && bot.game.dimension) ? String(bot.game.dimension) : "overworld";
    if (loc.dimension && loc.dimension !== botDim) {
      return { ok: false, reply: "Yeh location alag dimension (" + loc.dimension + ") mein hai." };
    }

    configureMovements(bot);
    const taskId = startTask("GOTO_LOCATION", loc.name, 120000);
    current.progress = "Going to " + loc.name + " (" + loc.x + ", " + loc.y + ", " + loc.z + ")";
    try {
      const goal = new goals.GoalNear(loc.x, loc.y, loc.z, 2);
      bot.pathfinder.setGoal(goal, false);
      const checkInterval = setInterval(() => {
        if (isCancelled(taskId)) {
          clearInterval(checkInterval);
          return;
        }
        const b = getBot();
        if (!b || !b.entity) {
          clearInterval(checkInterval);
          finishTask(taskId, false, "Disconnected while navigating");
          return;
        }
        const dist = b.entity.position.distanceTo({ x: loc.x, y: loc.y, z: loc.z });
        current.progress = "Distance to " + loc.name + ": " + Math.round(dist) + " blocks";
        if (dist <= 3) {
          clearInterval(checkInterval);
          finishTask(taskId, true, "Reached " + loc.name);
          onChatReply(loc.name + " pahunch gaya!");
        }
      }, 1500);
      return { ok: true, reply: loc.name + " ki taraf jaa raha hoon." };
    } catch (err) {
      finishTask(taskId, false, "Navigation failed: " + err.message);
      return { ok: false, reply: "Wahan jaane ka path nahi mila." };
    }
  }

  function startGather(blockName, count) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const blockDef = bot.registry && bot.registry.blocksByName
      ? bot.registry.blocksByName[blockName]
      : null;
    if (!blockDef) {
      return { ok: false, reply: "Unknown block: " + blockName };
    }
    const targetCount = Math.max(1, Math.min(32, Number(count) || 8));
    const taskId = startTask("GATHER_BLOCKS", blockName + " x" + targetCount, 120000);
    current.progress = "Searching " + blockName + " (0/" + targetCount + ")";

    (async () => {
      let gathered = 0;
      try {
        while (gathered < targetCount && !isCancelled(taskId)) {
          const b = getBot();
          if (!b || !b.entity) {
            finishTask(taskId, false, "Disconnected while gathering");
            return;
          }
          if (b.inventory && b.inventory.emptySlotCount() <= 1) {
            onAlert("inventory", "Inventory full while gathering " + blockName);
            finishTask(taskId, false, "Inventory full after " + gathered + "/" + targetCount);
            onChatReply("Inventory bhar gayi! " + gathered + " gather kiye.");
            return;
          }
          const positions = b.findBlocks({
            matching: blockDef.id,
            maxDistance: 28,
            count: 20,
          });
          const candidates = positions.filter((p) => !unreachableBlocks.has(posKey(p)));
          if (!candidates.length) {
            finishTask(taskId, gathered > 0, gathered > 0
              ? ("Gathered " + gathered + "/" + targetCount + "; no reachable ones left")
              : ("No reachable " + blockName + " found nearby"));
            onChatReply(gathered > 0
              ? (gathered + " " + blockName + " mil gaye, baaki reachable nahi hain.")
              : ("Paas mein reachable " + blockName + " nahi mila."));
            return;
          }
          candidates.sort((x, y) => b.entity.position.distanceTo(x) - b.entity.position.distanceTo(y));
          const targetPos = candidates[0];
          const reached = await gotoWithFallback(b, targetPos, 3, taskId);
          if (isCancelled(taskId)) return;
          if (!reached) {
            current.progress = "Skipped unreachable " + blockName + ", trying next...";
            continue;
          }

          const liveBlock = b.blockAt(targetPos);
          if (!liveBlock || liveBlock.id !== blockDef.id) continue;
          await equipBestToolForBlock(b, liveBlock.name);
          if (!b.canDigBlock(liveBlock)) {
            finishTask(taskId, false, "Cannot safely dig " + blockName + " (check tool)");
            onChatReply(blockName + " todne ke liye sahi tool nahi hai.");
            return;
          }
          await b.dig(liveBlock);
          gathered += 1;
          current.progress = "Gathered " + blockName + " (" + gathered + "/" + targetCount + ")";
        }

        if (!isCancelled(taskId)) {
          finishTask(taskId, true, "Gathered " + gathered + " " + blockName);
          memory.updateSummary("Gathered " + gathered + " " + blockName + ".");
          onChatReply("Done! " + gathered + " " + blockName + " gather kar liye.");
        }
      } catch (err) {
        if (!isCancelled(taskId)) {
          finishTask(taskId, false, "Gather failed: " + err.message);
          onChatReply("Gather karte waqt ruk gaya: " + err.message);
        }
      }
    })();

    return { ok: true, reply: targetCount + " " + blockName + " dhoondh raha hoon." };
  }

  function startStoreItems(locName) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const loc = memory.getLocation(locName || "chest") || memory.getLocation("home");
    if (!loc) {
      onAlert("chest", "No saved chest/home location for storing items.");
      return { ok: false, reply: "Pehle 'save chest' karke chest location save karo." };
    }

    const taskId = startTask("STORE_ITEMS", loc.name, 90000);
    current.progress = "Heading to chest near " + loc.name;

    (async () => {
      try {
        const b = getBot();
        configureMovements(b);
        await b.pathfinder.goto(new goals.GoalNear(loc.x, loc.y, loc.z, 3));
        if (isCancelled(taskId)) return;

        const chestDef = b.registry && b.registry.blocksByName ? b.registry.blocksByName.chest : null;
        const chestBlock = chestDef
          ? b.findBlock({ matching: chestDef.id, maxDistance: 6 })
          : null;
        if (!chestBlock) {
          onAlert("chest", "No chest block found near " + loc.name);
          finishTask(taskId, false, "Missing chest near " + loc.name);
          onChatReply("Wahan koi chest nahi mili.");
          return;
        }

        const chest = await b.openContainer(chestBlock);
        let deposited = 0;
        const items = b.inventory.items();
        for (let i = 0; i < items.length; i++) {
          if (isCancelled(taskId)) break;
          const item = items[i];
          if (!item || ESSENTIAL_ITEMS.indexOf(item.name) !== -1) continue;
          try {
            await chest.deposit(item.type, null, item.count);
            deposited += item.count;
          } catch (_err) {
            onAlert("chest", "Chest might be full while storing " + item.name);
            break;
          }
        }
        chest.close();
        if (!isCancelled(taskId)) {
          finishTask(taskId, true, "Stored " + deposited + " items in chest");
          onChatReply(deposited > 0
            ? (deposited + " items chest mein rakh diye!")
            : "Rakhne ke liye extra items nahi the.");
        }
      } catch (err) {
        if (!isCancelled(taskId)) {
          finishTask(taskId, false, "Store failed: " + err.message);
          onChatReply("Chest mein store nahi kar paya.");
        }
      }
    })();

    return { ok: true, reply: "Chest ke paas jaake items rakh raha hoon." };
  }

  function countItem(bot, names) {
    const items = bot.inventory && typeof bot.inventory.items === "function" ? bot.inventory.items() : [];
    const set = Array.isArray(names) ? names : [names];
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      if (items[i] && set.indexOf(items[i].name) !== -1) total += items[i].count || 0;
    }
    return total;
  }

  function findFirstInventoryItem(bot, predicate) {
    const items = bot.inventory && typeof bot.inventory.items === "function" ? bot.inventory.items() : [];
    for (let i = 0; i < items.length; i++) {
      if (items[i] && predicate(items[i])) return items[i];
    }
    return null;
  }

  async function craftPlanksIfNeeded(bot, minPlanks) {
    const plankNames = ["oak_planks", "birch_planks", "spruce_planks", "jungle_planks", "acacia_planks", "dark_oak_planks"];
    let have = countItem(bot, plankNames);
    while (have < minPlanks) {
      const logItem = findFirstInventoryItem(bot, (it) => /_log$/.test(it.name));
      if (!logItem) break;
      const plankName = logItem.name.replace(/_log$/, "_planks");
      const plankDef = bot.registry && bot.registry.itemsByName ? bot.registry.itemsByName[plankName] : null;
      if (!plankDef) break;
      const recipes = bot.recipesFor(plankDef.id, null, 1, null);
      if (!recipes || !recipes.length) break;
      await bot.craft(recipes[0], 1, null);
      have = countItem(bot, plankNames);
    }
    return have;
  }

  async function craftSticksIfNeeded(bot, minSticks) {
    const stickDef = bot.registry && bot.registry.itemsByName ? bot.registry.itemsByName.stick : null;
    if (!stickDef) return 0;
    let have = countItem(bot, "stick");
    while (have < minSticks) {
      const planks = await craftPlanksIfNeeded(bot, 2);
      if (planks < 2) break;
      const recipes = bot.recipesFor(stickDef.id, null, 1, null);
      if (!recipes || !recipes.length) break;
      await bot.craft(recipes[0], 1, null);
      have = countItem(bot, "stick");
    }
    return have;
  }

  async function ensureCraftingTable(bot, taskId) {
    const tableBlockDef = bot.registry && bot.registry.blocksByName ? bot.registry.blocksByName.crafting_table : null;
    const tableItemDef = bot.registry && bot.registry.itemsByName ? bot.registry.itemsByName.crafting_table : null;
    if (!tableBlockDef || !tableItemDef) return null;

    let tableBlock = bot.findBlock({ matching: tableBlockDef.id, maxDistance: 24 });
    if (tableBlock) {
      const dist = bot.entity.position.distanceTo(tableBlock.position);
      if (dist > 4) {
        configureMovements(bot);
        await bot.pathfinder.goto(new goals.GoalNear(tableBlock.position.x, tableBlock.position.y, tableBlock.position.z, 2));
        if (isCancelled(taskId)) return null;
      }
      return bot.blockAt(tableBlock.position);
    }

    if (countItem(bot, "crafting_table") < 1) {
      const planks = await craftPlanksIfNeeded(bot, 4);
      if (planks < 4) return null;
      const tableRecipes = bot.recipesFor(tableItemDef.id, null, 1, null);
      if (!tableRecipes || !tableRecipes.length) return null;
      await bot.craft(tableRecipes[0], 1, null);
    }

    const tableItem = findFirstInventoryItem(bot, (it) => it.name === "crafting_table");
    if (!tableItem) return null;

    const basePos = bot.entity.position.floored();
    const offsets = [
      [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
      [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1],
    ];
    for (let i = 0; i < offsets.length; i++) {
      const spot = basePos.offset(offsets[i][0], offsets[i][1], offsets[i][2]);
      const below = bot.blockAt(spot.offset(0, -1, 0));
      const atSpot = bot.blockAt(spot);
      if (below && below.boundingBox === "block" && atSpot && atSpot.name === "air") {
        await bot.equip(tableItem, "hand");
        await bot.placeBlock(below, { x: 0, y: 1, z: 0 });
        return bot.blockAt(spot);
      }
    }
    return null;
  }

  function startCraftBasic(itemName, count) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const itemDef = bot.registry && bot.registry.itemsByName
      ? bot.registry.itemsByName[itemName]
      : null;
    if (!itemDef) {
      return { ok: false, reply: "Unknown item: " + itemName };
    }
    const qty = Math.max(1, Math.min(4, Number(count) || 1));
    const needsTable = /^(wooden|stone)_(pickaxe|axe|shovel)$/.test(itemName);
    const needsSticks = needsTable;
    const isWoodenTool = /^wooden_(pickaxe|axe|shovel)$/.test(itemName);
    const isStoneTool = /^stone_(pickaxe|axe|shovel)$/.test(itemName);

    const taskId = startTask("CRAFT_BASIC_TOOLS", itemName + " x" + qty, 90000);
    current.progress = "Preparing materials for " + itemName;

    (async () => {
      try {
        const b = getBot();
        if (!b || !b.entity || isCancelled(taskId)) return;

        if (isWoodenTool || itemName === "crafting_table" || itemName === "stick" || itemName === "oak_planks") {
          const needPlanks = isWoodenTool ? 6 : 4;
          current.progress = "Checking wood/planks...";
          let havePlanks = await craftPlanksIfNeeded(b, needPlanks);
          if (havePlanks < needPlanks && !isCancelled(taskId)) {
            current.progress = "No enough logs — gathering nearby wood automatically...";
            const needLogs = Math.min(4, Math.ceil((needPlanks - havePlanks) / 4));
            await quickGatherAnyLogs(b, needLogs, taskId);
            if (isCancelled(taskId)) return;
            await craftPlanksIfNeeded(b, needPlanks);
          }
          if (isCancelled(taskId)) return;
        }

        if (needsSticks) {
          current.progress = "Crafting sticks...";
          const sticks = await craftSticksIfNeeded(b, 2 * qty);
          if (sticks < 2) {
            finishTask(taskId, false, "Not enough wood/logs to craft sticks");
            onChatReply("Wood/logs kam hain — pehle thoda wood gather karo!");
            return;
          }
          if (isCancelled(taskId)) return;
        }

        if (isStoneTool && countItem(b, "cobblestone") < 3) {
          finishTask(taskId, false, "Not enough cobblestone for " + itemName);
          onChatReply(itemName + " ke liye kam se kam 3 cobblestone chahiye!");
          return;
        }

        let craftingTable = null;
        if (needsTable) {
          current.progress = "Finding or placing crafting table...";
          craftingTable = await ensureCraftingTable(b, taskId);
          if (isCancelled(taskId)) return;
          if (!craftingTable) {
            finishTask(taskId, false, "No crafting table available and not enough planks to make one");
            onChatReply("Crafting table nahi hai aur planks bhi kam hain — pehle wood do!");
            return;
          }
        }

        current.progress = "Crafting " + itemName + "...";
        const recipes = b.recipesFor(itemDef.id, null, qty, craftingTable || null);
        if (!recipes || !recipes.length) {
          finishTask(taskId, false, "Missing materials for " + itemName);
          onChatReply(itemName + " ke liye materials abhi bhi kam hain.");
          return;
        }

        await b.craft(recipes[0], qty, craftingTable || null);
        if (!isCancelled(taskId)) {
          finishTask(taskId, true, "Crafted " + qty + " " + itemName);
          memory.updateSummary("Crafted " + qty + " " + itemName + ".");
          onChatReply("Ban gaya! " + qty + " " + itemName + " ready hai.");
        }
      } catch (err) {
        if (!isCancelled(taskId)) {
          finishTask(taskId, false, "Craft failed: " + err.message);
          onChatReply("Craft nahi ho paya: " + err.message);
        }
      }
    })();

    return { ok: true, reply: itemName + " banane ke liye materials check kar raha hoon..." };
  }

  const HOSTILE_MOBS = ["zombie", "skeleton", "spider", "husk", "drowned", "stray", "cave_spider", "phantom", "witch"];
  const FOOD_ANIMALS = ["sheep", "cow", "pig", "chicken", "rabbit"];

  async function equipBestWeapon(bot) {
    if (!bot || !bot.inventory || typeof bot.equip !== "function") return;
    const pref = [
      "diamond_sword", "iron_sword", "stone_sword", "wooden_sword",
      "diamond_axe", "iron_axe", "stone_axe", "wooden_axe",
    ];
    const items = bot.inventory.items();
    for (let i = 0; i < pref.length; i++) {
      for (let j = 0; j < items.length; j++) {
        if (items[j] && items[j].name === pref[i]) {
          try { await bot.equip(items[j], "hand"); } catch (_e) {}
          return;
        }
      }
    }
  }

  function findCombatTarget(bot, targetFilter, maxDist, mode) {
    if (!bot || !bot.entity || !bot.entities) return null;
    const myPos = bot.entity.position;
    let best = null;
    let bestDist = maxDist || 20;
    const keys = Object.keys(bot.entities);
    for (let i = 0; i < keys.length; i++) {
      const e = bot.entities[keys[i]];
      if (!e || !e.position || e === bot.entity) continue;
      if (e.type === "player") continue; // NEVER attack players
      const name = String(e.name || "").toLowerCase();
      if (!name || name === "villager" || name === "iron_golem" || name === "wolf" || name === "cat" || name === "horse") continue;
      if (name === "creeper") continue; // Never charge into a creeper!

      let matches = false;
      if (mode === "food") {
        matches = targetFilter === "any" ? FOOD_ANIMALS.indexOf(name) !== -1 : name === targetFilter;
      } else {
        matches = targetFilter === "hostile" ? HOSTILE_MOBS.indexOf(name) !== -1 : name === targetFilter;
      }
      if (!matches) continue;
      const d = myPos.distanceTo(e.position);
      if (d < bestDist) {
        best = e;
        bestDist = d;
      }
    }
    return best;
  }

  function startCombatTask(targetFilter, count, mode) {
    const bot = getBot();
    if (!bot || !bot.entity) {
      return { ok: false, reply: "Main abhi server se connected nahi hoon." };
    }
    const maxKills = Math.max(1, Math.min(5, Number(count) || 1));
    const taskType = mode === "food" ? "HUNT_FOOD" : "ATTACK_MOB";
    const taskId = startTask(taskType, targetFilter + " x" + maxKills, 90000);
    current.progress = (mode === "food" ? "Hunting " : "Fighting ") + targetFilter;

    (async () => {
      let defeated = 0;
      try {
        while (defeated < maxKills && !isCancelled(taskId)) {
          const b = getBot();
          if (!b || !b.entity) break;
          const target = findCombatTarget(b, targetFilter, 22, mode);
          if (!target) {
            finishTask(taskId, defeated > 0, defeated > 0 ? ("Defeated " + defeated + " " + targetFilter) : ("No " + targetFilter + " nearby"));
            onChatReply(defeated > 0 ? (defeated + " " + targetFilter + " ho gaye!") : ("Paas mein koi " + targetFilter + " nahi mila."));
            return;
          }
          await equipBestWeapon(b);
          const targetId = target.id;
          const deadline = Date.now() + 25000;
          while (!isCancelled(taskId) && Date.now() < deadline) {
            const live = b.entities && b.entities[targetId];
            if (!live || !live.isValid) {
              defeated += 1;
              current.progress = (mode === "food" ? "Hunted " : "Defeated ") + defeated + "/" + maxKills;
              break;
            }
            const dist = b.entity.position.distanceTo(live.position);
            if (dist > 3.2) {
              configureMovements(b, false);
              b.pathfinder.setGoal(new goals.GoalFollow(live, 2), true);
              await new Promise((r) => setTimeout(r, 350));
            } else {
              b.pathfinder.setGoal(null);
              try {
                await b.lookAt(live.position.offset(0, live.height ? live.height * 0.8 : 1.0, 0), true);
                b.attack(live);
              } catch (_e) {}
              await new Promise((r) => setTimeout(r, 620));
            }
          }
        }
        if (!isCancelled(taskId)) {
          finishTask(taskId, true, (mode === "food" ? "Hunted " : "Defeated ") + defeated + " " + targetFilter);
          onChatReply("Done! " + defeated + " " + targetFilter + (mode === "food" ? " hunt ho gaye!" : " ko hara diya!"));
        }
      } catch (err) {
        if (!isCancelled(taskId)) {
          finishTask(taskId, false, "Combat failed: " + err.message);
          onChatReply("Fight ruk gayi: " + err.message);
        }
      }
    })();

    return { ok: true, reply: (mode === "food" ? "Food ke liye " : "Safety ke liye ") + targetFilter + " dhoondh raha hoon!" };
  }

  function getStatus() {
    return {
      id: current.id,
      state: current.state,
      type: current.type,
      target: current.target,
      progress: current.progress,
      startedAt: current.startedAt ? new Date(current.startedAt).toISOString() : null,
      lastError: current.lastError,
    };
  }

  return {
    configureMovements,
    startFollow,
    startGotoLocation,
    startGather,
    startStoreItems,
    startCraftBasic,
    startCombatTask,
    findCombatTarget,
    equipBestWeapon,
    cancelTask,
    getStatus,
    isRunning: () => current.state === "running",
  };
}

module.exports = { createTaskManager };
  return module.exports;
})();

const { createSurvivalMonitor } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
function createSurvivalMonitor(options) {
  const getBot = options.getBot;
  const taskManager = options.taskManager;
  const logger = options.logger;

  const alerts = [];
  const lastAlertAt = {};
  let lastPos = null;
  let stuckSince = null;
  let timer = null;

  function addAlert(category, message, cooldownMs) {
    const key = category + ":" + message;
    const now = Date.now();
    const cd = cooldownMs || 30000;
    if (lastAlertAt[key] && now - lastAlertAt[key] < cd) return;
    lastAlertAt[key] = now;

    const entry = {
      id: now + "-" + Math.floor(Math.random() * 1000),
      time: new Date(now).toISOString(),
      category: String(category || "info"),
      message: String(message),
    };
    alerts.push(entry);
    if (alerts.length > 25) {
      alerts.splice(0, alerts.length - 25);
    }
    logger.warn("alert", "[" + entry.category + "] " + entry.message);
  }

  function check() {
    const bot = getBot();
    if (!bot || !bot.entity) return;

    const health = typeof bot.health === "number" ? bot.health : 20;
    const food = typeof bot.food === "number" ? bot.food : 20;
    const oxygen = typeof bot.oxygenLevel === "number" ? bot.oxygenLevel : 20;
    const inWater = Boolean(bot.entity.isInWater);

    if (health <= 6) {
      addAlert("health", "Low health: " + Math.round(health) + "/20", 20000);
      if (taskManager.isRunning()) {
        taskManager.cancelTask("low_health_interrupt");
      }
    }
    if (food <= 14 && bot.inventory && typeof bot.consume === "function" && !bot._aiEating) {
      const edibleNames = ["cooked_beef", "cooked_porkchop", "cooked_chicken", "bread", "baked_potato", "apple", "carrot"];
      const items = bot.inventory.items();
      let foodItem = null;
      for (let i = 0; i < edibleNames.length && !foodItem; i++) {
        for (let j = 0; j < items.length; j++) {
          if (items[j] && items[j].name === edibleNames[i]) { foodItem = items[j]; break; }
        }
      }
      if (foodItem) {
        bot._aiEating = true;
        bot.equip(foodItem, "hand")
          .then(() => bot.consume())
          .then(() => { logger.info("survival", "Auto-ate " + foodItem.name); })
          .catch(() => {})
          .finally(() => { bot._aiEating = false; });
      }
    }
    if (food <= 6) {
      addAlert("food", "Low food: " + Math.round(food) + "/20", 30000);
    }
    if (inWater && oxygen <= 12) {
      addAlert("oxygen", "Low oxygen in water: " + Math.round(oxygen) + "/20", 10000);
      try {
        bot.setControlState("jump", true);
        setTimeout(() => {
          const b = getBot();
          if (b) b.setControlState("jump", false);
        }, 1200);
      } catch (_err) {
        // ignore
      }
      if (taskManager.isRunning()) {
        taskManager.cancelTask("low_oxygen_interrupt");
      }
    }

    // Self-defense against nearby hostile mobs (skip creepers, players, villagers, pets)
    if (!taskManager.isRunning() && typeof taskManager.findCombatTarget === "function") {
      const threat = taskManager.findCombatTarget(bot, "hostile", 5.5, "hostile");
      if (threat) {
        addAlert("combat", "Self-defense engaged against " + (threat.name || "mob"), 15000);
        taskManager.startCombatTask(threat.name || "hostile", 1, "hostile");
      }
    }
    // Creeper proximity alert (keep distance instead of charging)
    if (bot.entities) {
      const eKeys = Object.keys(bot.entities);
      for (let ci = 0; ci < eKeys.length; ci++) {
        const ce = bot.entities[eKeys[ci]];
        if (ce && ce.name === "creeper" && ce.position && bot.entity.position.distanceTo(ce.position) < 6) {
          addAlert("creeper", "Creeper nearby! Keeping safe distance.", 15000);
          break;
        }
      }
    }

    // Stuck detection during active movement tasks
    const task = taskManager.getStatus();
    if (task.state === "running" && (task.type === "GOTO_LOCATION" || task.type === "GATHER_BLOCKS")) {
      const pos = bot.entity.position;
      if (lastPos) {
        const moved = Math.hypot(pos.x - lastPos.x, pos.y - lastPos.y, pos.z - lastPos.z);
        if (moved < 0.25) {
          if (!stuckSince) stuckSince = Date.now();
          if (Date.now() - stuckSince > 20000) {
            addAlert("stuck", "Bot appears stuck during " + task.type + "; cancelling safely.", 30000);
            taskManager.cancelTask("stuck_detected");
            stuckSince = null;
          }
        } else {
          stuckSince = null;
        }
      }
      lastPos = { x: pos.x, y: pos.y, z: pos.z };
    } else {
      lastPos = null;
      stuckSince = null;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(check, 2500);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    addAlert,
    getAlerts: (count) => alerts.slice(-(Number(count) || 10)).reverse(),
  };
}

module.exports = { createSurvivalMonitor };
  return module.exports;
})();

const { createCommandGateway } = (function() {
  const module = { exports: {} };
  const exports = module.exports;
function parseDeterministic(text) {
  const lower = String(text || "").trim().toLowerCase();
  if (!lower) return null;

  if (lower === "stop" || lower === "ruk" || lower === "ruko" || lower === "cancel") {
    return { action: { type: "STOP", args: {} }, reply: "Theek hai, ruk gaya!" };
  }
  if (lower === "follow" || lower === "follow me" || lower === "aa jao" || lower === "peeche aa") {
    return { action: { type: "FOLLOW", args: {} }, reply: "Aa raha hoon!" };
  }
  if (lower === "status" || lower === "kya haal hai" || lower === "state") {
    return { action: { type: "STATUS", args: {} }, reply: null };
  }
  if (lower === "save home" || lower === "home save karo" || lower === "save base") {
    const name = lower.indexOf("base") !== -1 ? "base" : "home";
    return { action: { type: "SAVE_LOCATION", args: { name } }, reply: null };
  }
  if (lower === "save chest" || lower === "chest save karo") {
    return { action: { type: "SAVE_LOCATION", args: { name: "chest" } }, reply: null };
  }
  if (lower === "store items" || lower === "store" || lower === "items rakh do") {
    return { action: { type: "STORE_ITEMS", args: { location: "chest" } }, reply: null };
  }
  if (lower === "gather wood" || lower === "wood lao" || lower === "lakdi lao") {
    return { action: { type: "GATHER_BLOCKS", args: { block: "oak_log", count: 8 } }, reply: null };
  }
  const toolMatch = lower.match(/(wooden|stone)\s+(pickaxe|axe|shovel)/);
  if (toolMatch) {
    return { action: { type: "CRAFT_BASIC_TOOLS", args: { item: toolMatch[1] + "_" + toolMatch[2], count: 1 } }, reply: null };
  }
  if (lower.indexOf("crafting table") !== -1 && (lower.indexOf("banao") !== -1 || lower.indexOf("make") !== -1 || lower.indexOf("craft") !== -1)) {
    return { action: { type: "CRAFT_BASIC_TOOLS", args: { item: "crafting_table", count: 1 } }, reply: null };
  }
  const mobMatch = lower.match(/(zombie|skeleton|spider|husk|drowned|stray)/);
  if (mobMatch && (lower.indexOf("maar") !== -1 || lower.indexOf("kill") !== -1 || lower.indexOf("attack") !== -1 || lower.indexOf("fight") !== -1)) {
    return { action: { type: "ATTACK_MOB", args: { target: mobMatch[1], count: 1 } }, reply: null };
  }
  const animalMatch = lower.match(/(sheep|cow|pig|chicken)/);
  if (animalMatch && (lower.indexOf("maar") !== -1 || lower.indexOf("kill") !== -1 || lower.indexOf("hunt") !== -1 || lower.indexOf("food") !== -1 || lower.indexOf("khana") !== -1)) {
    return { action: { type: "HUNT_FOOD", args: { target: animalMatch[1], count: 2 } }, reply: null };
  }
  return null;
}

function createCommandGateway(options) {
  const getBot = options.getBot;
  const aiRouter = options.aiRouter;
  const taskManager = options.taskManager;
  const memory = options.memory;
  const logger = options.logger;

  function buildStatusReply() {
    const bot = getBot();
    if (!bot || !bot.entity) return "Abhi Minecraft server se disconnected hoon.";
    const p = bot.entity.position;
    const h = typeof bot.health === "number" ? Math.round(bot.health) : "?";
    const f = typeof bot.food === "number" ? Math.round(bot.food) : "?";
    const t = taskManager.getStatus();
    const taskPart = t.state === "running" ? t.type : "idle";
    let invText = "empty";
    try {
      const items = bot.inventory && bot.inventory.items ? bot.inventory.items() : [];
      const counts = {};
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it && it.name) counts[it.name] = (counts[it.name] || 0) + (it.count || 0);
      }
      const list = Object.keys(counts).slice(0, 10).map((k) => k + "x" + counts[k]);
      if (list.length) invText = list.join(", ");
    } catch (_e) {}
    return "HP " + h + "/20, Food " + f + "/20, Pos " + Math.round(p.x) + "," + Math.round(p.y) + "," + Math.round(p.z) + ", Task " + taskPart + ", Inv: " + invText;
  }

  async function executeAction(action, playerName, aiReply) {
    const type = action.type;
    const args = action.args || {};

    if (type === "NONE") {
      return { accepted: true, reply: aiReply || "Haan bolo!" };
    }
    if (type === "STOP" || type === "CANCEL_TASK") {
      taskManager.cancelTask("user_requested");
      return { accepted: true, reply: aiReply || "Theek hai, ruk gaya!" };
    }
    if (type === "STATUS") {
      return { accepted: true, reply: buildStatusReply() };
    }
    if (type === "FOLLOW") {
      const res = taskManager.startFollow(playerName);
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "SAVE_LOCATION") {
      const bot = getBot();
      if (!bot || !bot.entity) {
        return { accepted: false, reply: "Abhi connected nahi hoon, location save nahi hui." };
      }
      const pos = bot.entity.position;
      const dim = (bot.game && bot.game.dimension) ? String(bot.game.dimension) : "overworld";
      const res = await memory.saveLocation(args.name || "home", {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        dimension: dim,
        note: "Saved by " + (playerName || "dashboard"),
      }, true);
      if (res.committed) {
        return {
          accepted: true,
          reply: "'" + res.saved.name + "' (" + res.saved.x + "," + res.saved.y + "," + res.saved.z + ") permanently save ho gaya!",
        };
      }
      return {
        accepted: true,
        reply: "'" + res.saved.name + "' locally save hua, GitHub sync pending hai (retrying).",
      };
    }
    if (type === "GOTO_LOCATION") {
      const res = taskManager.startGotoLocation(args.name || "home");
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "GATHER_BLOCKS") {
      const res = taskManager.startGather(args.block || "oak_log", args.count || 8);
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "STORE_ITEMS") {
      const res = taskManager.startStoreItems(args.location || "chest");
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "CRAFT_BASIC_TOOLS") {
      const res = taskManager.startCraftBasic(args.item || "wooden_pickaxe", args.count || 1);
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "ATTACK_MOB") {
      const res = taskManager.startCombatTask(args.target || "hostile", args.count || 1, "hostile");
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "HUNT_FOOD") {
      const res = taskManager.startCombatTask(args.target || "any", args.count || 2, "food");
      return { accepted: res.ok, reply: res.ok ? (aiReply || res.reply) : res.reply };
    }
    if (type === "REMEMBER_FACT") {
      if (!args.text) {
        return { accepted: false, reply: "Kya yaad rakhna hai woh clear nahi tha." };
      }
      const res = await memory.rememberFact(args.text, true);
      if (res.committed) {
        return { accepted: true, reply: "Yaad rakh liya — GitHub par save ho gaya!" };
      }
      return { accepted: true, reply: "Memory mein rakha hai, GitHub sync pending hai." };
    }

    return { accepted: false, reply: "Yeh action supported nahi hai." };
  }

  async function handleCommand(input) {
    const text = String((input && input.text) || "").trim().slice(0, 300);
    const source = String((input && input.source) || "dashboard_text");
    const playerName = input && input.playerName ? String(input.playerName) : null;

    if (!text) {
      return { accepted: false, reply: "Empty command.", task: taskManager.getStatus() };
    }

    logger.chat(source, (playerName ? playerName + ": " : "") + text);

    // 1. Deterministic fast path (0 LLM calls)
    const det = parseDeterministic(text);
    if (det) {
      const result = await executeAction(det.action, playerName, det.reply);
      return {
        accepted: result.accepted,
        reply: result.reply,
        source,
        route: "deterministic",
        task: taskManager.getStatus(),
      };
    }

    // 2. Single AI intent request (NVIDIA NIM -> Groq fallback)
    const stateHint = buildStatusReply();
    const aiRes = await aiRouter.interpret(text, memory.getPromptContext(), playerName, stateHint);
    const result = await executeAction(aiRes.action, playerName, aiRes.reply);
    return {
      accepted: result.accepted,
      reply: result.reply,
      source,
      route: aiRes.ok ? ("ai:" + aiRes.provider) : "ai_fallback",
      task: taskManager.getStatus(),
    };
  }

  return { handleCommand };
}

module.exports = { createCommandGateway };
  return module.exports;
})();

const path = require("path");
const express = require("express");
const mineflayer = require("mineflayer");
const { pathfinder } = require("mineflayer-pathfinder");


/* ---------- config ---------- */
const PORT = Number(process.env.PORT) || 3000;
const MC_HOST = String(process.env.MC_HOST || "").trim();
const MC_PORT = Number(process.env.MC_PORT) || 25565;
const MC_VERSION = String(process.env.MC_VERSION || "1.20.4").trim();
const BOT_NAME = String(process.env.BOT_NAME || "AI_Buddy").trim().slice(0, 16);
const ALLOWED_PLAYERS = String(process.env.ALLOWED_PLAYERS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const ENABLE_KEEP_ALIVE = String(process.env.ENABLE_KEEP_ALIVE || "false").toLowerCase() === "true";
const SELF_PING_URL = String(process.env.SELF_PING_URL || "").trim();
const MEMORY_SYNC_INTERVAL_MS = Number(process.env.MEMORY_SYNC_INTERVAL_MS) || 600000;
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 15000;

/* ---------- core services ---------- */
const logger = createLogger(200);
const auth = createAuth({
  password: process.env.DASHBOARD_PASSWORD || "",
  secret: process.env.SESSION_SECRET || "",
  secureCookie: process.env.NODE_ENV === "production",
});

const memory = createMemoryManager({
  rootDir: __dirname,
  logger,
  syncIntervalMs: MEMORY_SYNC_INTERVAL_MS,
  ghToken: process.env.GH_TOKEN || "",
  ghRepo: process.env.GH_REPO || "",
  ghBranch: process.env.GH_BRANCH || "main",
});

const aiRouter = createAiRouter({
  logger,
  timeoutMs: AI_TIMEOUT_MS,
  nvidiaApiKey: process.env.NVIDIA_API_KEY || "",
  nvidiaBaseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
  nvidiaModel: process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b",
  groqApiKey: process.env.GROQ_API_KEY || "",
  groqBaseUrl: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
  groqModel: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
});

const mcConfig = {
  serverName: String(process.env.MC_SERVER_NAME || "Aternos Server").trim().slice(0, 40),
  host: MC_HOST,
  port: MC_PORT,
  version: MC_VERSION,
  botName: BOT_NAME,
};
let manualDisconnect = false;
let bot = null;
let mcState = mcConfig.host ? "CONNECTING" : "UNCONFIGURED";
let mcRetries = 0;
let reconnectTimer = null;
let shuttingDown = false;
const chatHistory = [];

function addChatMessage(sender, text, source) {
  chatHistory.push({
    id: Date.now() + "-" + Math.floor(Math.random() * 1000),
    time: new Date().toISOString(),
    sender: String(sender || "bot"),
    text: String(text || ""),
    source: String(source || "system"),
  });
  if (chatHistory.length > 60) {
    chatHistory.splice(0, chatHistory.length - 60);
  }
}

function sendGameChat(msg) {
  if (!bot || !msg) return;
  try {
    const clean = String(msg).replace(/[\r\n]+/g, " ").slice(0, 220);
    bot.chat(clean);
  } catch (err) {
    logger.warn("net", "Failed sending in-game chat: " + err.message);
  }
}

let survivalMonitor;

const taskManager = createTaskManager({
  getBot: () => bot,
  logger,
  memory,
  onAlert: (cat, msg) => {
    if (survivalMonitor) survivalMonitor.addAlert(cat, msg);
  },
  onChatReply: (msg) => {
    addChatMessage(BOT_NAME, msg, "bot_task");
    sendGameChat(msg);
  },
});

survivalMonitor = createSurvivalMonitor({
  getBot: () => bot,
  taskManager,
  logger,
});

const commandGateway = createCommandGateway({
  getBot: () => bot,
  aiRouter,
  taskManager,
  memory,
  logger,
});

/* ---------- mineflayer adapter ---------- */
function scheduleReconnect() {
  if (shuttingDown || manualDisconnect || !mcConfig.host) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  mcRetries += 1;
  const delayMs = Math.min(Math.pow(2, mcRetries), 64) * 1000;
  mcState = "RECONNECTING";
  logger.warn("net", "Reconnect #" + mcRetries + " in " + Math.round(delayMs / 1000) + "s");
  reconnectTimer = setTimeout(connectBot, delayMs);
}

function connectBot() {
  if (shuttingDown || manualDisconnect) return;
  if (!mcConfig.host) {
    mcState = "UNCONFIGURED";
    logger.warn("net", "MC_HOST not set. Use dashboard Server panel or Render env.");
    return;
  }

  mcState = "CONNECTING";
  logger.info("net", "Connecting to " + mcConfig.host + ":" + mcConfig.port + " as " + mcConfig.botName + " (v" + mcConfig.version + ")");

  let thisBot = null;
  try {
    thisBot = mineflayer.createBot({
      host: mcConfig.host,
      port: mcConfig.port,
      username: mcConfig.botName,
      version: mcConfig.version || false,
      auth: "offline",
    });
    bot = thisBot;
    thisBot.loadPlugin(pathfinder);
  } catch (err) {
    logger.error("net", "createBot failed: " + err.message);
    if (bot === thisBot) bot = null;
    scheduleReconnect();
    return;
  }

  thisBot.once("spawn", () => {
    if (bot !== thisBot) return;
    mcState = "CONNECTED";
    mcRetries = 0;
    taskManager.configureMovements(thisBot);
    survivalMonitor.start();
    const target = mcConfig.host + ":" + mcConfig.port;
    logger.info("game", mcConfig.botName + " spawned at " + target);
    addChatMessage("system", mcConfig.botName + " spawned at " + target, "system");
  });

  thisBot.on("chat", async (username, message) => {
    if (bot !== thisBot || username === thisBot.username) return;
    if (ALLOWED_PLAYERS.length && ALLOWED_PLAYERS.indexOf(username.toLowerCase()) === -1) {
      return;
    }
    addChatMessage(username, message, "minecraft_chat");
    try {
      const res = await commandGateway.handleCommand({
        text: message,
        source: "minecraft_chat",
        playerName: username,
      });
      if (res && res.reply) {
        addChatMessage(mcConfig.botName, res.reply, "bot_reply");
        sendGameChat(res.reply);
      }
    } catch (err) {
      logger.error("gateway", "Chat command error: " + err.message);
    }
  });

  thisBot.on("death", () => {
    if (bot !== thisBot) return;
    survivalMonitor.addAlert("death", mcConfig.botName + " died.", 5000);
    taskManager.cancelTask("bot_died");
  });

  thisBot.on("kicked", (reason) => {
    if (bot !== thisBot) return;
    const text = typeof reason === "string" ? reason : JSON.stringify(reason);
    survivalMonitor.addAlert("disconnect", "Kicked: " + text.slice(0, 120), 10000);
    logger.warn("net", "Kicked: " + text);
  });

  thisBot.on("error", (err) => {
    if (bot !== thisBot) return;
    logger.error("net", "Bot error: " + err.message);
  });

  thisBot.on("end", () => {
    if (bot !== thisBot) return;
    survivalMonitor.stop();
    taskManager.cancelTask("disconnected");
    bot = null;
    if (mcState === "CONNECTED") {
      survivalMonitor.addAlert("disconnect", "Disconnected from Minecraft server.", 10000);
    }
    mcState = "DISCONNECTED";
    scheduleReconnect();
  });
}

/* ---------- optional keep-alive (OFF by default) ---------- */
if (ENABLE_KEEP_ALIVE && SELF_PING_URL) {
  setInterval(async () => {
    try {
      await fetch(SELF_PING_URL);
    } catch (_err) {
      // non-fatal
    }
  }, 4 * 60 * 1000);
}

/* ---------- Express server ---------- */
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));

const apiLimiter = createRateLimiter({ windowMs: 60000, maxRequests: 60 });
const loginLimiter = createRateLimiter({ windowMs: 60000, maxRequests: 10 });

// Security headers
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

// Static dashboard files
const fs = require("fs");
const STATIC_DIR = fs.existsSync(path.join(__dirname, "public", "index.html")) ? path.join(__dirname, "public") : __dirname;
app.use(express.static(STATIC_DIR, { maxAge: 0, etag: false, setHeaders: (res) => { res.setHeader("Cache-Control", "no-store, must-revalidate"); } }));

// Minimal public health endpoint
app.get("/healthz", (_req, res) => {
  res.json({ ok: true });
});

// Auth endpoints
app.get("/auth/check", (req, res) => {
  res.json({
    configured: auth.isConfigured,
    authenticated: auth.isAuthenticated(req),
  });
});

app.post("/auth/login", loginLimiter, (req, res) => {
  if (!auth.isConfigured) {
    return res.status(503).json({ error: "DASHBOARD_PASSWORD is not configured on Render." });
  }
  const password = String((req.body && req.body.password) || "");
  if (!auth.verifyPassword(password)) {
    return res.status(401).json({ error: "Galat password." });
  }
  const token = auth.createSessionToken();
  auth.setSessionCookie(res, token);
  return res.json({ ok: true });
});

app.post("/auth/logout", (_req, res) => {
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

// Protected status snapshot
app.get("/status", auth.requireAuth, apiLimiter, (_req, res) => {
  const mem = process.memoryUsage();
  const taskStatus = taskManager.getStatus();
  const obs = buildObservationSnapshot(bot, taskStatus);
  res.json({
    service: {
      ok: true,
      uptimeSec: Math.floor(process.uptime()),
      rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      lastUpdate: new Date().toISOString(),
    },
    minecraft: {
      state: mcState,
      serverName: mcConfig.serverName,
      host: mcConfig.host || "",
      port: mcConfig.port,
      botName: mcConfig.botName,
      hostConfigured: Boolean(mcConfig.host),
      version: mcConfig.version,
      retries: mcRetries,
    },
    ai: {
      providers: aiRouter.getConfiguredProviders(),
      diagnostics: aiRouter.getDiagnostics(),
    },
    observation: obs,
    task: taskStatus,
    memory: memory.getStatus(),
    locations: memory.listLocations(),
    alerts: survivalMonitor.getAlerts(10),
    chat: chatHistory.slice(-25),
    logs: logger.getRecent(20),
  });
});

// Protected unified command endpoint
app.post("/command", auth.requireAuth, apiLimiter, async (req, res) => {
  const allowedSources = ["dashboard_text", "dashboard_voice", "quick_action"];
  const rawSource = String((req.body && req.body.source) || "dashboard_text");
  const source = allowedSources.indexOf(rawSource) !== -1 ? rawSource : "dashboard_text";
  const text = String((req.body && req.body.text) || "").trim();

  if (!text) {
    return res.status(400).json({ accepted: false, error: "Message required." });
  }

  addChatMessage("You", text, source);
  try {
    const result = await commandGateway.handleCommand({ text, source, playerName: null });
    if (result && result.reply) {
      addChatMessage(BOT_NAME, result.reply, "bot_reply");
      if (bot && mcState === "CONNECTED") {
        sendGameChat(result.reply);
      }
    }
    return res.json({
      accepted: result.accepted,
      reply: result.reply,
      route: result.route,
      task: result.task,
    });
  } catch (err) {
    logger.error("api", "Command error: " + err.message);
    return res.status(500).json({ accepted: false, error: "Command failed." });
  }
});

// Protected task cancellation
app.post("/task/cancel", auth.requireAuth, apiLimiter, (req, res) => {
  const reason = String((req.body && req.body.reason) || "user_requested").slice(0, 64);
  const cancelled = taskManager.cancelTask(reason);
  res.json({
    ok: true,
    cancelled,
    task: taskManager.getStatus(),
  });
});

// Manual memory flush
app.post("/memory/sync", auth.requireAuth, apiLimiter, async (_req, res) => {
  const result = await memory.flushNow();
  res.json({
    ok: Boolean(result && result.ok),
    memory: memory.getStatus(),
    error: result && result.error ? result.error : null,
  });
});

// Protected live server config & reconnect
app.post("/server/connect", auth.requireAuth, apiLimiter, (req, res) => {
  const body = req.body || {};
  const host = String(body.host || "").trim();
  const port = Number(body.port) || 25565;
  const serverName = String(body.serverName || mcConfig.serverName || "Minecraft Server").trim().slice(0, 40);
  const version = String(body.version || mcConfig.version || "1.20.4").trim().slice(0, 20);
  const botName = String(body.botName || mcConfig.botName || "AI_Buddy").trim().slice(0, 16);

  if (!host) {
    return res.status(400).json({ ok: false, error: "Server IP / Host required." });
  }
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    return res.status(400).json({ ok: false, error: "Valid port (1-65535) required." });
  }

  mcConfig.serverName = serverName;
  mcConfig.host = host;
  mcConfig.port = port;
  mcConfig.version = version;
  mcConfig.botName = botName || "AI_Buddy";
  manualDisconnect = false;
  mcRetries = 0;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  survivalMonitor.stop();
  taskManager.cancelTask("server_switch");
  if (bot) {
    const oldBot = bot;
    bot = null;
    try { oldBot.quit("switching server"); } catch (_err) {}
  }

  connectBot();
  return res.json({
    ok: true,
    minecraft: {
      state: mcState,
      serverName: mcConfig.serverName,
      host: mcConfig.host,
      port: mcConfig.port,
      version: mcConfig.version,
      botName: mcConfig.botName,
    },
  });
});

app.post("/server/disconnect", auth.requireAuth, apiLimiter, (_req, res) => {
  manualDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  survivalMonitor.stop();
  taskManager.cancelTask("manual_disconnect");
  if (bot) {
    const oldBot = bot;
    bot = null;
    try { oldBot.quit("dashboard disconnect"); } catch (_err) {}
  }
  mcState = "DISCONNECTED";
  logger.info("net", "Disconnected by dashboard operator.");
  return res.json({ ok: true, state: mcState });
});

// SPA fallback
app.get("*", (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, "index.html"));
});

/* ---------- crash guards & shutdown ---------- */
process.on("uncaughtException", (err) => {
  logger.error("process", "uncaughtException: " + err.message);
});

process.on("unhandledRejection", (reason) => {
  logger.error("process", "unhandledRejection: " + String(reason));
});

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("process", "Received " + signal + ", shutting down cleanly...");
  if (reconnectTimer) clearTimeout(reconnectTimer);
  survivalMonitor.stop();
  taskManager.cancelTask("shutdown");
  if (bot) {
    try {
      bot.quit("service shutdown");
    } catch (_err) {
      // ignore
    }
  }
  await memory.flushOnShutdown();
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

app.listen(PORT, "0.0.0.0", () => {
  logger.info("server", "Minecraft AI Buddy listening on 0.0.0.0:" + PORT);
  connectBot();
});