"use strict";

// Minecraft AI Buddy — Voyager-Style Lightweight Autonomous Agent (Single-File Edition)
// Features:
// - Multi-step Plan -> Act -> Observe -> Retry Agent Loop (up to 6 steps/command)
// - Unlocked PvP / Combat (on-command attacks ANY target; auto self-defense vs hostile mobs)
// - Auto-Mine -> Planks -> Sticks -> Table -> Craft -> Deliver/Toss
// - Infinite-distance player tracking (live entity -> /data get if OP -> lastKnownPlayers -> chatted coords)
// - Render Free (512 MB) safe: viewDistance: "tiny", bounded searches, thinkTimeout: 3000
// - Durable GitHub Memory (Priority A immediate + Priority B 10-min commit-relative batch)
// - Aesthetic Beige/Coffee + Frozen/Liquid Glass Dashboard (Cache-Control: no-store)

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");

/* ---------- 1. Logger with Secret Redaction ---------- */
function createLogger(maxEntries) {
  const limit = Number(maxEntries) || 200;
  let nextId = 1;
  const entries = [];
  const secretEnvKeys = ["NVIDIA_API_KEY", "GROQ_API_KEY", "GH_TOKEN", "DASHBOARD_PASSWORD", "SESSION_SECRET"];

  function redact(input) {
    let text = String(input == null ? "" : input);
    for (let i = 0; i < secretEnvKeys.length; i++) {
      const val = process.env[secretEnvKeys[i]];
      if (val && val.length >= 4) text = text.split(val).join("[REDACTED]");
    }
    text = text.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]");
    text = text.replace(/nvapi-[A-Za-z0-9._\-]+/gi, "nvapi-[REDACTED]");
    text = text.replace(/github_pat_[A-Za-z0-9_]+/gi, "github_pat_[REDACTED]");
    text = text.replace(/ghp_[A-Za-z0-9]+/gi, "ghp_[REDACTED]");
    text = text.replace(/gsk_[A-Za-z0-9]+/gi, "gsk_[REDACTED]");
    return text;
  }

  function push(level, source, message) {
    const item = {
      id: nextId++,
      time: new Date().toISOString(),
      level: String(level || "info"),
      source: String(source || "app"),
      message: redact(message),
    };
    entries.push(item);
    if (entries.length > limit) entries.splice(0, entries.length - limit);
    const line = "[" + item.time + "] [" + item.level.toUpperCase() + "] [" + item.source + "] " + item.message;
    if (item.level === "error") console.error(line);
    else if (item.level === "warn") console.warn(line);
    else console.log(line);
    return item;
  }

  return {
    info: (s, m) => push("info", s, m),
    warn: (s, m) => push("warn", s, m),
    error: (s, m) => push("error", s, m),
    chat: (s, m) => push("chat", s, m),
    redact,
    getRecent: (n) => entries.slice(-Math.min(Math.max(Number(n) || 50, 1), limit)),
  };
}

/* ---------- 2. Auth & Rate Limiter ---------- */
function createAuth(options) {
  const COOKIE = "buddy_session";
  const TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const password = String(options.password || "");
  const secret = String(options.secret || crypto.randomBytes(32).toString("hex"));
  const configured = password.length > 0;
  const secure = Boolean(options.secureCookie);

  function safeEq(a, b) {
    const ba = Buffer.from(String(a || ""), "utf8");
    const bb = Buffer.from(String(b || ""), "utf8");
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  }
  function sign(b64) {
    return crypto.createHmac("sha256", secret).update(b64).digest("base64url");
  }
  function parseCookies(h) {
    const out = {};
    if (!h) return out;
    String(h).split(";").forEach((part) => {
      const idx = part.indexOf("=");
      if (idx === -1) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try { out[k] = decodeURIComponent(v); } catch (_e) { out[k] = v; }
    });
    return out;
  }
  function createSessionToken() {
    const b64 = Buffer.from(JSON.stringify({ iat: Date.now(), exp: Date.now() + TTL_MS, n: crypto.randomBytes(6).toString("hex") })).toString("base64url");
    return b64 + "." + sign(b64);
  }
  function verifySessionToken(tok) {
    if (!tok || typeof tok !== "string") return false;
    const dot = tok.indexOf(".");
    if (dot === -1) return false;
    const b64 = tok.slice(0, dot);
    if (!safeEq(tok.slice(dot + 1), sign(b64))) return false;
    try {
      const obj = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
      return typeof obj.exp === "number" && Date.now() < obj.exp;
    } catch (_e) { return false; }
  }
  function isAuthenticated(req) {
    if (!configured) return false;
    const c = parseCookies(req.headers.cookie);
    if (c[COOKIE] && verifySessionToken(c[COOKIE])) return true;
    const authH = req.headers.authorization || "";
    if (authH.indexOf("Bearer ") === 0) {
      const t = authH.slice(7).trim();
      if (safeEq(t, password) || verifySessionToken(t)) return true;
    }
    return false;
  }
  function setCookie(res, val, maxAge) {
    const p = [COOKIE + "=" + encodeURIComponent(val), "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=" + maxAge];
    if (secure) p.push("Secure");
    res.setHeader("Set-Cookie", p.join("; "));
  }
  return {
    isConfigured: configured,
    isAuthenticated,
    verifyPassword: (cand) => configured && safeEq(cand, password),
    createSessionToken,
    setSessionCookie: (res, tok) => setCookie(res, tok, Math.floor(TTL_MS / 1000)),
    clearSessionCookie: (res) => setCookie(res, "", 0),
    requireAuth: (req, res, next) => {
      if (!configured) return res.status(503).json({ error: "DASHBOARD_PASSWORD is not configured." });
      if (!isAuthenticated(req)) return res.status(401).json({ error: "Authentication required." });
      return next();
    },
  };
}

function createRateLimiter(windowMs, maxRequests) {
  const buckets = new Map();
  return function (req, res, next) {
    const now = Date.now();
    if (buckets.size > 400) {
      for (const [k, v] of buckets.entries()) {
        if (now >= v.resetAt) buckets.delete(k);
      }
    }
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "x").toString().split(",")[0].trim();
    let b = buckets.get(ip);
    if (!b || now >= b.resetAt) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(ip, b);
    }
    b.count += 1;
    if (b.count > maxRequests) return res.status(429).json({ error: "Too many requests." });
    return next();
  };
}

/* ---------- 3. Durable GitHub Memory Manager ---------- */
function createMemoryManager(options) {
  const FILES = { locations: "memory/locations.json", facts: "memory/facts.json", summary: "memory/summary.txt" };
  const rootDir = options.rootDir || __dirname;
  const logger = options.logger;
  const intervalMs = Number(options.syncIntervalMs) || 600000;
  const ghToken = String(options.ghToken || "").trim();
  const ghRepo = String(options.ghRepo || "").trim();
  const ghBranch = String(options.ghBranch || "main").trim();
  const enabled = Boolean(ghToken && ghRepo && ghRepo.indexOf("/") !== -1);

  function readLocal(rel, fb) {
    try { return fs.readFileSync(path.join(rootDir, rel), "utf8"); } catch (_e) { return fb; }
  }
  function writeLocal(rel, txt) {
    try {
      const full = path.join(rootDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, txt, "utf8");
    } catch (_e) {}
  }
  function parseSafe(raw, fb) {
    try { const o = JSON.parse(raw); return o && typeof o === "object" ? o : fb; } catch (_e) { return fb; }
  }

  const cache = {
    locations: parseSafe(readLocal(FILES.locations, '{"locations":{}}'), { locations: {} }),
    facts: parseSafe(readLocal(FILES.facts, '{"facts":[]}'), { facts: [] }),
    summary: readLocal(FILES.summary, "Session initialized.\n").trim(),
  };
  if (!cache.locations.locations || typeof cache.locations.locations !== "object") cache.locations = { locations: {} };
  if (!Array.isArray(cache.facts.facts)) cache.facts = { facts: [] };

  const versions = { locations: 0, facts: 0, summary: 0 };
  const dirty = { locations: false, facts: false, summary: false };
  let lastOkAt = enabled ? Date.now() : null;
  let lastError = null;
  let syncing = false;
  let pendingHigh = false;
  let backoffFails = 0;
  let backoffUntil = 0;
  let timer = null;
  const waiters = [];

  function serialize(k) {
    if (k === "locations") return JSON.stringify(cache.locations, null, 2) + "\n";
    if (k === "facts") return JSON.stringify(cache.facts, null, 2) + "\n";
    return String(cache.summary || "").trim() + "\n";
  }
  function dirtyList() {
    return ["locations", "facts", "summary"].filter((k) => dirty[k]).map((k) => FILES[k]);
  }
  function markDirty(k) {
    versions[k] += 1;
    dirty[k] = true;
    writeLocal(FILES[k], serialize(k));
  }
  async function ghReq(method, apiPath, body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch("https://api.github.com/repos/" + ghRepo + apiPath, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + ghToken,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "minecraft-ai-buddy",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const txt = await res.text();
      let data = null;
      try { data = txt ? JSON.parse(txt) : null; } catch (_e) { data = { message: txt }; }
      if (!res.ok) {
        const err = new Error("GitHub " + res.status + ": " + ((data && data.message) || txt.slice(0, 80)));
        err.status = res.status;
        throw err;
      }
      return data;
    } finally { clearTimeout(t); }
  }
  async function commitFiles(files, message) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const ref = await ghReq("GET", "/git/ref/heads/" + encodeURIComponent(ghBranch));
        const parentSha = ref.object.sha;
        const parentCommit = await ghReq("GET", "/git/commits/" + parentSha);
        const tree = [];
        for (let i = 0; i < files.length; i++) {
          const blob = await ghReq("POST", "/git/blobs", { content: files[i].content, encoding: "utf-8" });
          tree.push({ path: files[i].path, mode: "100644", type: "blob", sha: blob.sha });
        }
        const newTree = await ghReq("POST", "/git/trees", { base_tree: parentCommit.tree.sha, tree });
        const newCommit = await ghReq("POST", "/git/commits", { message, tree: newTree.sha, parents: [parentSha] });
        await ghReq("PATCH", "/git/refs/heads/" + encodeURIComponent(ghBranch), { sha: newCommit.sha, force: false });
        return { ok: true, sha: newCommit.sha };
      } catch (err) {
        if ((err.status === 409 || err.status === 422) && attempt < 3) continue;
        throw err;
      }
    }
    throw new Error("GitHub commit conflict");
  }
  function resolveAll(res) {
    const list = waiters.splice(0, waiters.length);
    list.forEach((fn) => fn(res));
  }
  function schedule() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!enabled) return;
    const now = Date.now();
    let delay = intervalMs;
    if (backoffUntil > now) delay = backoffUntil - now;
    else if (lastOkAt !== null) delay = Math.max(1000, intervalMs - (now - lastOkAt));
    timer = setTimeout(() => {
      timer = null;
      if (dirtyList().length) flush("batch"); else schedule();
    }, Math.min(delay, intervalMs));
  }
  async function flush(reason) {
    if (!enabled) {
      const r = { ok: false, skipped: true, error: "GitHub not configured" };
      resolveAll(r); return r;
    }
    if (syncing) {
      if (reason === "high") pendingHigh = true;
      return new Promise((resolve) => waiters.push(resolve));
    }
    const keys = ["locations", "facts", "summary"].filter((k) => dirty[k]);
    if (!keys.length) {
      const r = { ok: true, noop: true };
      resolveAll(r); schedule(); return r;
    }
    syncing = true;
    const snapV = {};
    const files = keys.map((k) => { snapV[k] = versions[k]; return { key: k, path: FILES[k], content: serialize(k) }; });
    try {
      const res = await commitFiles(files, "chore(memory): " + reason + " (" + keys.join(", ") + ")");
      keys.forEach((k) => { if (versions[k] === snapV[k]) dirty[k] = false; });
      lastOkAt = Date.now(); lastError = null; backoffFails = 0; backoffUntil = 0;
      logger.info("memory", "Committed " + keys.join(", ") + " (" + res.sha.slice(0, 7) + ")");
      resolveAll({ ok: true, sha: res.sha });
      return { ok: true, sha: res.sha };
    } catch (err) {
      backoffFails += 1;
      const bo = Math.min(15000 * Math.pow(2, backoffFails - 1), 300000);
      backoffUntil = Date.now() + bo;
      lastError = logger.redact(err.message);
      logger.warn("memory", "Sync failed: " + lastError);
      resolveAll({ ok: false, error: lastError });
      return { ok: false, error: lastError };
    } finally {
      syncing = false;
      if (pendingHigh && dirtyList().length) {
        pendingHigh = false;
        setImmediate(() => flush("high"));
      } else { schedule(); }
    }
  }

  if (enabled) schedule();

  return {
    async saveLocation(name, data) {
      const k = String(name || "").trim().toLowerCase().replace(/[^a-z0-9_\- ]/g, "").slice(0, 32) || "home";
      const now = new Date().toISOString();
      const prev = cache.locations.locations[k];
      cache.locations.locations[k] = {
        name: k,
        x: Math.round(Number(data.x)),
        y: Math.round(Number(data.y)),
        z: Math.round(Number(data.z)),
        dimension: String(data.dimension || "overworld"),
        createdAt: (prev && prev.createdAt) || now,
        updatedAt: now,
      };
      markDirty("locations");
      const r = await flush("high");
      return { saved: cache.locations.locations[k], committed: Boolean(r && r.ok) };
    },
    getLocation: (name) => cache.locations.locations[String(name || "").trim().toLowerCase()] || null,
    listLocations: () => Object.assign({}, cache.locations.locations),
    async rememberFact(text) {
      const clean = String(text || "").trim().slice(0, 180);
      if (!clean) return { committed: false };
      cache.facts.facts.push({ text: clean, at: new Date().toISOString() });
      if (cache.facts.facts.length > 20) cache.facts.facts = cache.facts.facts.slice(-20);
      markDirty("facts");
      const r = await flush("high");
      return { fact: clean, committed: Boolean(r && r.ok) };
    },
    updateSummary(line) {
      const clean = String(line || "").trim().slice(0, 160);
      if (!clean) return;
      const lines = String(cache.summary || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      lines.push(clean);
      cache.summary = lines.slice(-5).join("\n");
      markDirty("summary");
      schedule();
    },
    getPromptContext: () => ({
      savedLocations: Object.keys(cache.locations.locations),
      facts: cache.facts.facts.slice(-6).map((f) => f.text),
    }),
    getStatus: () => ({
      githubEnabled: enabled,
      status: !enabled ? "local_only" : (syncing ? "syncing" : (lastError ? "error" : (dirtyList().length ? "pending" : "synced"))),
      lastSuccessfulCommitAt: lastOkAt ? new Date(lastOkAt).toISOString() : null,
      dirtyFiles: dirtyList(),
      lastError,
    }),
    flushNow: () => flush("high"),
    flushOnShutdown: async () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (enabled && dirtyList().length) {
        await Promise.race([flush("shutdown"), new Promise((r) => setTimeout(r, 5000))]);
      }
    },
  };
}

/* ---------- 4. AI Router (Voyager-Style Multi-Step Planner) ---------- */
function createAiRouter(options) {
  const logger = options.logger;
  const timeoutMs = Number(options.timeoutMs) || 15000;
  let lastError = null;
  let lastProvider = null;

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

  function extractJson(raw) {
    if (!raw || typeof raw !== "string") return null;
    let t = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try { return JSON.parse(t); } catch (_e) {
      const a = t.indexOf("{");
      const b = t.lastIndexOf("}");
      if (a !== -1 && b > a) {
        try { return JSON.parse(t.slice(a, b + 1)); } catch (_e2) { return null; }
      }
      return null;
    }
  }

  async function callOne(p, systemPrompt, userPrompt) {
    const payload = {
      model: p.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.2,
      max_tokens: 512,
    };
    if (p.name === "nvidia") {
      payload.chat_template_kwargs = { enable_thinking: false };
      payload.response_format = { type: "json_object" };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(p.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + p.apiKey },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(p.name + " HTTP " + res.status + ": " + body.slice(0, 100));
      }
      const data = await res.json();
      const content = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
      const parsed = extractJson(content);
      if (parsed && typeof parsed === "object") {
        return { ok: true, provider: p.name, model: p.model, data: parsed };
      }
      const clean = content.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/\s+/g, " ").trim();
      if (clean && clean.indexOf("{") === -1) {
        return { ok: true, provider: p.name, model: p.model, data: { reply: clean.slice(0, 140), skill: "DONE", args: {} } };
      }
      throw new Error(p.name + " invalid JSON");
    } finally { clearTimeout(timer); }
  }

  async function nextAgentStep(goalText, worldSummary, historySteps, savedLocs) {
    const active = providers.filter((p) => p.apiKey.length > 0);
    if (!active.length) {
      return { ok: false, error: "No AI key configured", data: { reply: "AI key set nahi hai.", skill: "DONE", args: {} } };
    }

    const sys = [
      "You are AI_Buddy, an autonomous Hinglish/English Minecraft agent using a multi-step Voyager-style loop.",
      "Reply ONLY with valid JSON:",
      '{"reply":"short Hinglish update (<=14 words)","skill":"SKILL_NAME","args":{}}',
      "Available skills:",
      '- GATHER {"block":"oak_log|birch_log|spruce_log|cobblestone|stone|coal_ore|iron_ore|dirt|sand","count":1-32,"deliver":true|false}',
      '- CRAFT_CHAIN {"item":"wooden_pickaxe|wooden_axe|wooden_shovel|wooden_sword|stone_pickaxe|stone_axe|stone_shovel|stone_sword|crafting_table|furnace|stick|oak_planks|torch","count":1-4} (auto-gathers logs, crafts planks->sticks->table->item!)',
      '- TOSS_ITEMS {"item":"oak_log|cobblestone|all","player":""}',
      '- ATTACK {"target":"player_or_mob_name_or_hostile|sheep|cow|pig|chicken","count":1-5} (PvP unlocked when asked)',
      '- GOTO_PLAYER {"player":"name_or_empty"} (tracks player even far away!)',
      '- GOTO_COORDS {"x":0,"y":64,"z":0}',
      '- FOLLOW {"player":""}',
      '- SAVE_LOCATION {"name":"home|base|chest|mine"}',
      '- GOTO_LOCATION {"name":"home|base|chest|mine"}',
      '- STORE_ITEMS {"location":"chest"}',
      '- SLEEP {}',
      '- EXPLORE {"distance":24}',
      '- STOP {}',
      '- REMEMBER_FACT {"text":"short fact"}',
      '- DONE {} (call when user goal is complete or just casual chat)',
      "Rules: Choose ONE skill to advance the goal RIGHT NOW. Do NOT just talk about doing it — emit the skill! Read step history to recover from failures. Saved locations: " + (savedLocs.length ? savedLocs.join(", ") : "none"),
    ].join("\n");

    const histText = historySteps.length
      ? historySteps.map((h, i) => "Step " + (i + 1) + ": " + h.skill + " " + JSON.stringify(h.args) + " -> " + h.result).join("\n")
      : "none yet";

    const usr = "Goal: " + goalText + "\nWorld State: " + worldSummary + "\nHistory:\n" + histText;

    let errMsg = null;
    for (let i = 0; i < active.length; i++) {
      try {
        const res = await callOne(active[i], sys, usr);
        lastError = null;
        lastProvider = res.provider + ":" + res.model;
        return res;
      } catch (err) {
        errMsg = logger.redact(err.message);
        logger.warn("ai", "Provider " + active[i].name + " failed: " + errMsg);
      }
    }
    lastError = errMsg || "All AI providers failed";
    return { ok: false, error: lastError, data: { reply: "AI abhi unavailable hai.", skill: "DONE", args: {} } };
  }

  return {
    nextAgentStep,
    getConfiguredProviders: () => providers.filter((p) => p.apiKey.length > 0).map((p) => ({ name: p.name, model: p.model })),
    getDiagnostics: () => ({ lastError, lastProvider }),
  };
}

/* ---------- 5. Config & Runtime State ---------- */
const PORT = Number(process.env.PORT) || 3000;
const mcConfig = {
  serverName: String(process.env.MC_SERVER_NAME || "Aternos Server").trim().slice(0, 40),
  host: String(process.env.MC_HOST || "").trim(),
  port: Number(process.env.MC_PORT) || 25565,
  version: String(process.env.MC_VERSION || "1.20.4").trim(),
  botName: String(process.env.BOT_NAME || "AI_Buddy").trim().slice(0, 16),
};
const ALLOWED_PLAYERS = String(process.env.ALLOWED_PLAYERS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

const logger = createLogger(200);
const auth = createAuth({
  password: process.env.DASHBOARD_PASSWORD || "",
  secret: process.env.SESSION_SECRET || "",
  secureCookie: process.env.NODE_ENV === "production",
});
const memory = createMemoryManager({
  rootDir: __dirname,
  logger,
  syncIntervalMs: process.env.MEMORY_SYNC_INTERVAL_MS || 600000,
  ghToken: process.env.GH_TOKEN || "",
  ghRepo: process.env.GH_REPO || "",
  ghBranch: process.env.GH_BRANCH || "main",
});
const aiRouter = createAiRouter({
  logger,
  timeoutMs: process.env.AI_TIMEOUT_MS || 15000,
  nvidiaApiKey: process.env.NVIDIA_API_KEY || "",
  nvidiaBaseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
  nvidiaModel: process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b",
  groqApiKey: process.env.GROQ_API_KEY || "",
  groqBaseUrl: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
  groqModel: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
});

let bot = null;
let mcState = mcConfig.host ? "CONNECTING" : "UNCONFIGURED";
let mcRetries = 0;
let reconnectTimer = null;
let manualDisconnect = false;
let shuttingDown = false;
let trackerTimer = null;
let survivalTimer = null;

// Infinite-distance player tracking store (in-RAM + OP /data get hook)
const lastKnownPlayers = {};
let pendingCoordResolvers = {};

const chatHistory = [];
const alerts = [];
const lastAlertAt = {};
const unreachableBlocks = new Set();

let activeTask = { id: 0, state: "idle", type: null, cancelFlag: false, progress: "Idle" };

function addChat(sender, text, source) {
  chatHistory.push({ id: Date.now() + "-" + Math.floor(Math.random() * 1000), time: new Date().toISOString(), sender: String(sender || "bot"), text: String(text || ""), source: String(source || "system") });
  if (chatHistory.length > 60) chatHistory.splice(0, chatHistory.length - 60);
}
function addAlert(category, message, cdMs) {
  const key = category + ":" + message;
  const now = Date.now();
  if (lastAlertAt[key] && now - lastAlertAt[key] < (cdMs || 25000)) return;
  lastAlertAt[key] = now;
  alerts.push({ id: now + "-" + Math.floor(Math.random() * 999), time: new Date(now).toISOString(), category, message });
  if (alerts.length > 25) alerts.splice(0, alerts.length - 25);
  logger.warn("alert", "[" + category + "] " + message);
}
function say(msg) {
  if (!msg) return;
  addChat(mcConfig.botName, msg, "bot_reply");
  if (bot && mcState === "CONNECTED") {
    try { bot.chat(String(msg).replace(/[\r\n]+/g, " ").slice(0, 220)); } catch (_e) {}
  }
}

/* ---------- 6. Skills Library (Real-Player Survival + Unlocked PvP) ---------- */
const HOSTILE_MOBS = ["zombie", "skeleton", "spider", "husk", "drowned", "stray", "cave_spider", "phantom", "witch", "pillager", "vindicator", "enderman", "slime"];
const FOOD_ANIMALS = ["sheep", "cow", "pig", "chicken", "rabbit"];

function posKey(p) {
  return Math.floor(p.x) + "," + Math.floor(p.y) + "," + Math.floor(p.z);
}
function stopControls() {
  if (!bot) return;
  try { if (bot.pathfinder) bot.pathfinder.setGoal(null); } catch (_e) {}
  try { bot.clearControlStates(); } catch (_e) {}
}
function cancelCurrentTask(reason) {
  stopControls();
  if (activeTask.state === "running") {
    activeTask.cancelFlag = true;
    activeTask.state = "idle";
    activeTask.type = null;
    activeTask.progress = "Cancelled (" + (reason || "user") + ")";
    return true;
  }
  return false;
}
function beginTask(type) {
  cancelCurrentTask("replaced");
  activeTask = { id: activeTask.id + 1, state: "running", type, cancelFlag: false, progress: "Running " + type };
  return activeTask.id;
}
function isCancelled(tid) {
  return activeTask.id !== tid || activeTask.cancelFlag || activeTask.state !== "running" || !bot || !bot.entity;
}

function configureMovements(allowSoftDig) {
  if (!bot || !bot.pathfinder) return;
  const m = new Movements(bot);
  m.canDig = Boolean(allowSoftDig);
  m.canOpenDoors = true;
  m.allow1by1towers = false;
  m.allowParkour = true;
  m.allowSprinting = (typeof bot.food === "number" ? bot.food > 6 : true);
  m.maxDropDown = 3;
  m.scafoldingBlocks = [];
  if (allowSoftDig && bot.registry && bot.registry.blocksByName) {
    ["chest", "crafting_table", "furnace", "obsidian", "spawner"].forEach((n) => {
      if (bot.registry.blocksByName[n]) m.blocksCantBreak.add(bot.registry.blocksByName[n].id);
    });
  }
  bot.pathfinder.setMovements(m);
}

async function gotoWithFallback(targetPos, range, tid) {
  if (isCancelled(tid)) return false;
  try {
    configureMovements(false);
    await bot.pathfinder.goto(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, Math.max(range || 3, 3)));
    return true;
  } catch (_e1) { if (isCancelled(tid)) return false; }
  try {
    configureMovements(false);
    await bot.pathfinder.goto(new goals.GoalXZ(Math.floor(targetPos.x), Math.floor(targetPos.z)));
    if (bot.entity && bot.entity.position.distanceTo(targetPos) <= 5.5) return true;
  } catch (_e2) { if (isCancelled(tid)) return false; }
  try {
    configureMovements(true);
    await bot.pathfinder.goto(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, Math.max(range || 3, 3)));
    return true;
  } catch (_e3) {
    unreachableBlocks.add(posKey(targetPos));
    if (unreachableBlocks.size > 120) unreachableBlocks.clear();
    return false;
  }
}

function countItems(names) {
  if (!bot || !bot.inventory) return 0;
  const set = Array.isArray(names) ? names : [names];
  return bot.inventory.items().reduce((acc, it) => acc + (it && set.indexOf(it.name) !== -1 ? (it.count || 0) : 0), 0);
}
function findInvItem(pred) {
  if (!bot || !bot.inventory) return null;
  return bot.inventory.items().find(pred) || null;
}
async function equipBestToolFor(blockName) {
  let pref = [];
  if (/_log$/.test(blockName)) pref = ["diamond_axe", "iron_axe", "stone_axe", "wooden_axe"];
  else if (/ore$|stone$|cobblestone$/.test(blockName)) pref = ["diamond_pickaxe", "iron_pickaxe", "stone_pickaxe", "wooden_pickaxe"];
  else if (/dirt$|sand$|gravel$/.test(blockName)) pref = ["diamond_shovel", "iron_shovel", "stone_shovel", "wooden_shovel"];
  for (let i = 0; i < pref.length; i++) {
    const it = findInvItem((x) => x.name === pref[i]);
    if (it) { try { await bot.equip(it, "hand"); } catch (_e) {} return; }
  }
}
async function equipBestWeapon() {
  const pref = ["netherite_sword", "diamond_sword", "iron_sword", "stone_sword", "wooden_sword", "diamond_axe", "iron_axe", "stone_axe", "wooden_axe"];
  for (let i = 0; i < pref.length; i++) {
    const it = findInvItem((x) => x.name === pref[i]);
    if (it) { try { await bot.equip(it, "hand"); } catch (_e) {} return; }
  }
}

function findPlayerEntity(preferredName) {
  if (!bot || !bot.players) return null;
  if (preferredName) {
    const exact = bot.players[preferredName];
    if (exact && exact.entity) return exact.entity;
    const low = preferredName.toLowerCase();
    const keys = Object.keys(bot.players);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === low && bot.players[keys[i]].entity) return bot.players[keys[i]].entity;
    }
  }
  const keys = Object.keys(bot.players);
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i];
    if (bot.username && name === bot.username) continue;
    if (bot.players[name] && bot.players[name].entity) return bot.players[name].entity;
  }
  return null;
}

// Infinite-distance player tracking lookup
async function resolvePlayerCoords(preferredName) {
  // 1. Live visible entity
  const live = findPlayerEntity(preferredName);
  if (live && live.position) {
    return { name: live.username || preferredName || "player", x: Math.round(live.position.x), y: Math.round(live.position.y), z: Math.round(live.position.z), source: "live" };
  }

  // Pick target name
  let targetName = preferredName || "";
  if (!targetName && bot && bot.players) {
    targetName = Object.keys(bot.players).find((n) => n !== bot.username) || "";
  }
  if (!targetName) {
    const known = Object.keys(lastKnownPlayers);
    if (known.length) targetName = known[0];
  }
  if (!targetName) return null;

  // 2. Try OP /data get entity <name> Pos (works at infinite distance if bot is OP)
  if (bot) {
    const viaCmd = await new Promise((resolve) => {
      const key = targetName.toLowerCase();
      const t = setTimeout(() => { delete pendingCoordResolvers[key]; resolve(null); }, 2000);
      pendingCoordResolvers[key] = (coords) => { clearTimeout(t); resolve(coords); };
      try { bot.chat("/data get entity " + targetName + " Pos"); } catch (_e) { clearTimeout(t); resolve(null); }
    });
    if (viaCmd) return Object.assign({ name: targetName, source: "server_data" }, viaCmd);
  }

  // 3. Fallback to last known tracked coordinates
  const last = lastKnownPlayers[targetName.toLowerCase()];
  if (last) return { name: last.name || targetName, x: last.x, y: last.y, z: last.z, source: "last_seen" };
  return null;
}

async function skillGather(blockName, count, deliver, playerName, tid) {
  const bName = String(blockName || "oak_log").toLowerCase();
  const qty = Math.max(1, Math.min(32, Number(count) || 4));
  const isLog = /_log$/.test(bName);
  const blocksByName = bot.registry && bot.registry.blocksByName;
  if (!blocksByName) return "Registry not ready.";

  let matchIds = [];
  if (isLog) {
    ["oak_log", "birch_log", "spruce_log", "jungle_log", "acacia_log", "dark_oak_log"].forEach((n) => {
      if (blocksByName[n]) matchIds.push(blocksByName[n].id);
    });
  } else if (blocksByName[bName]) {
    matchIds = [blocksByName[bName].id];
  } else {
    return "Unknown block: " + bName;
  }

  let gathered = 0;
  let attempts = 0;
  while (gathered < qty && attempts < qty + 8 && !isCancelled(tid)) {
    attempts += 1;
    const positions = bot.findBlocks({ matching: matchIds, maxDistance: 20, count: 10 });
    const cands = positions.filter((p) => !unreachableBlocks.has(posKey(p)));
    if (!cands.length) break;
    cands.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));
    const ok = await gotoWithFallback(cands[0], 3, tid);
    if (!ok || isCancelled(tid)) continue;
    const live = bot.blockAt(cands[0]);
    if (!live) continue;
    await equipBestToolFor(live.name);
    if (!bot.canDigBlock(live)) { unreachableBlocks.add(posKey(cands[0])); continue; }
    try {
      await bot.dig(live);
      gathered += 1;
      activeTask.progress = "Gathered " + gathered + "/" + qty + " " + live.name;
    } catch (_e) {
      unreachableBlocks.add(posKey(cands[0]));
    }
  }

  if (gathered === 0) return "No reachable " + bName + " found within 20 blocks.";

  if (deliver) {
    const names = isLog ? ["oak_log", "birch_log", "spruce_log", "jungle_log", "acacia_log", "dark_oak_log"] : [bName];
    const tossed = await skillToss(names, playerName, tid);
    return "Gathered " + gathered + " " + bName + " and tossed " + tossed + " to player.";
  }
  return "Gathered " + gathered + " " + bName + ".";
}

async function skillToss(matchNames, playerName, tid) {
  const coords = await resolvePlayerCoords(playerName);
  if (coords && bot.entity.position.distanceTo(coords) > 3.5) {
    await gotoWithFallback({ x: coords.x, y: coords.y, z: coords.z }, 2, tid);
  }
  if (isCancelled(tid)) return 0;
  const pe = findPlayerEntity(playerName);
  if (pe) { try { await bot.lookAt(pe.position.offset(0, 1.2, 0), true); } catch (_e) {} }

  const list = Array.isArray(matchNames) ? matchNames : [String(matchNames || "all")];
  const dropAll = list.indexOf("all") !== -1;
  let tossed = 0;
  const items = bot.inventory.items();
  for (let i = 0; i < items.length; i++) {
    if (isCancelled(tid)) break;
    const it = items[i];
    if (!it) continue;
    if (!dropAll && list.indexOf(it.name) === -1) continue;
    try {
      await bot.toss(it.type, null, it.count);
      tossed += it.count;
    } catch (_e) {}
  }
  return tossed;
}

async function craftPlanksIfNeeded(minPlanks) {
  const plankNames = ["oak_planks", "birch_planks", "spruce_planks", "jungle_planks", "acacia_planks", "dark_oak_planks"];
  let have = countItems(plankNames);
  while (have < minPlanks) {
    const logItem = findInvItem((it) => /_log$/.test(it.name));
    if (!logItem) break;
    const pDef = bot.registry.itemsByName[logItem.name.replace(/_log$/, "_planks")];
    if (!pDef) break;
    const rec = bot.recipesFor(pDef.id, null, 1, null);
    if (!rec || !rec.length) break;
    await bot.craft(rec[0], 1, null);
    have = countItems(plankNames);
  }
  return have;
}

async function ensureCraftingTable(tid) {
  const tbDef = bot.registry.blocksByName.crafting_table;
  const tiDef = bot.registry.itemsByName.crafting_table;
  if (!tbDef || !tiDef) return null;

  const existing = bot.findBlock({ matching: tbDef.id, maxDistance: 20 });
  if (existing) {
    if (bot.entity.position.distanceTo(existing.position) > 4) {
      await gotoWithFallback(existing.position, 2, tid);
    }
    return bot.blockAt(existing.position);
  }
  if (countItems("crafting_table") < 1) {
    const p = await craftPlanksIfNeeded(4);
    if (p < 4) {
      await skillGather("oak_log", 2, false, null, tid);
      await craftPlanksIfNeeded(4);
    }
    const r = bot.recipesFor(tiDef.id, null, 1, null);
    if (r && r.length) await bot.craft(r[0], 1, null);
  }
  const item = findInvItem((it) => it.name === "crafting_table");
  if (!item) return null;
  const base = bot.entity.position.floored();
  const offs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 0, 1], [-1, 0, -1]];
  for (let i = 0; i < offs.length; i++) {
    const spot = base.offset(offs[i][0], offs[i][1], offs[i][2]);
    const below = bot.blockAt(spot.offset(0, -1, 0));
    const at = bot.blockAt(spot);
    if (below && below.boundingBox === "block" && at && at.name === "air") {
      try {
        await bot.equip(item, "hand");
        await bot.placeBlock(below, { x: 0, y: 1, z: 0 });
        return bot.blockAt(spot);
      } catch (_e) {}
    }
  }
  return null;
}

async function skillCraftChain(itemName, count, tid) {
  const name = String(itemName || "wooden_pickaxe").toLowerCase();
  const qty = Math.max(1, Math.min(4, Number(count) || 1));
  const def = bot.registry.itemsByName[name];
  if (!def) return "Unknown item: " + name;

  const isTool = /^(wooden|stone)_(pickaxe|axe|shovel|sword)$/.test(name);
  const isWood = /^wooden_/.test(name);
  const isStone = /^stone_/.test(name);

  if (isWood || name === "crafting_table" || name === "stick" || name === "oak_planks") {
    let p = await craftPlanksIfNeeded(isWood ? 6 : 4);
    if (p < (isWood ? 6 : 4)) {
      await skillGather("oak_log", 3, false, null, tid);
      if (isCancelled(tid)) return "Cancelled";
      await craftPlanksIfNeeded(isWood ? 6 : 4);
    }
  }

  if (isTool) {
    let sticks = countItems("stick");
    const stickDef = bot.registry.itemsByName.stick;
    while (sticks < 2 && stickDef) {
      let p = await craftPlanksIfNeeded(2);
      if (p < 2) {
        await skillGather("oak_log", 2, false, null, tid);
        p = await craftPlanksIfNeeded(2);
      }
      if (p < 2) break;
      const sr = bot.recipesFor(stickDef.id, null, 1, null);
      if (!sr || !sr.length) break;
      await bot.craft(sr[0], 1, null);
      sticks = countItems("stick");
    }
  }

  if (isStone && countItems("cobblestone") < 3) {
    const pick = findInvItem((it) => /_pickaxe$/.test(it.name));
    if (!pick) {
      await skillCraftChain("wooden_pickaxe", 1, tid);
      if (isCancelled(tid)) return "Cancelled";
    }
    await skillGather("cobblestone", 3, false, null, tid);
    if (countItems("cobblestone") < 3) await skillGather("stone", 3, false, null, tid);
    if (countItems("cobblestone") < 3) return "Not enough cobblestone for " + name;
  }

  const table = (isTool || name === "furnace") ? await ensureCraftingTable(tid) : null;
  if ((isTool || name === "furnace") && !table) return "Could not find or place a crafting table.";

  const rec = bot.recipesFor(def.id, null, qty, table || null);
  if (!rec || !rec.length) return "Missing ingredients for " + name;
  await bot.craft(rec[0], qty, table || null);
  memory.updateSummary("Crafted " + qty + " " + name + ".");
  return "Crafted " + qty + " " + name + " successfully!";
}

// Unlocked PvP / Combat: allowCommand=true allows ANY entity including players when explicitly asked
function findTargetEntity(targetFilter, maxDist, allowPlayers) {
  if (!bot || !bot.entity || !bot.entities) return null;
  const f = String(targetFilter || "hostile").toLowerCase();
  const myPos = bot.entity.position;
  let best = null;
  let bestDist = maxDist || 24;

  const keys = Object.keys(bot.entities);
  for (let i = 0; i < keys.length; i++) {
    const e = bot.entities[keys[i]];
    if (!e || !e.position || e === bot.entity) continue;
    const isPlayer = e.type === "player";
    if (isPlayer && !allowPlayers) continue;
    const name = String(isPlayer ? (e.username || "") : (e.name || "")).toLowerCase();
    if (!name) continue;

    let match = false;
    if (f === "hostile") match = HOSTILE_MOBS.indexOf(name) !== -1;
    else if (f === "food" || f === "animal") match = FOOD_ANIMALS.indexOf(name) !== -1;
    else match = name === f || name.indexOf(f) !== -1;

    if (!match) continue;
    const d = myPos.distanceTo(e.position);
    if (d < bestDist) { best = e; bestDist = d; }
  }
  return best;
}

async function skillAttack(targetFilter, count, allowPlayers, tid) {
  const maxKills = Math.max(1, Math.min(5, Number(count) || 1));
  let hits = 0;
  let killed = 0;
  while (killed < maxKills && !isCancelled(tid)) {
    const target = findTargetEntity(targetFilter, 26, allowPlayers);
    if (!target) break;
    await equipBestWeapon();
    const id = target.id;
    const dl = Date.now() + 20000;
    while (!isCancelled(tid) && Date.now() < dl) {
      const live = bot.entities[id];
      if (!live || !live.isValid) { killed += 1; break; }
      const d = bot.entity.position.distanceTo(live.position);
      if (d > 3.2) {
        configureMovements(false);
        bot.pathfinder.setGoal(new goals.GoalFollow(live, 2), true);
        await new Promise((r) => setTimeout(r, 320));
      } else {
        bot.pathfinder.setGoal(null);
        try {
          await bot.lookAt(live.position.offset(0, live.height ? live.height * 0.8 : 1.0, 0), true);
          bot.attack(live);
          hits += 1;
        } catch (_e) {}
        await new Promise((r) => setTimeout(r, 580));
      }
    }
  }
  return killed > 0 ? ("Defeated " + killed + " " + targetFilter) : (hits > 0 ? ("Hit " + targetFilter + " " + hits + " times") : ("No " + targetFilter + " nearby."));
}

async function skillGotoPlayer(playerName, tid) {
  const coords = await resolvePlayerCoords(playerName);
  if (!coords) return "Could not find player coordinates (not visible and no saved position).";
  activeTask.progress = "Heading to " + coords.name + " (" + coords.x + "," + coords.y + "," + coords.z + " via " + coords.source + ")";
  const ok = await gotoWithFallback({ x: coords.x, y: coords.y, z: coords.z }, 2, tid);
  return ok
    ? ("Arrived near " + coords.name + " (" + coords.x + "," + coords.y + "," + coords.z + ")")
    : ("Moved partway toward " + coords.name + " (" + coords.x + "," + coords.y + "," + coords.z + "), path blocked.");
}

async function skillSleep() {
  const bed = bot.findBlock({ matching: (b) => b && /_bed$/.test(b.name), maxDistance: 14 });
  if (!bed) return "No bed found nearby.";
  try { await bot.sleep(bed); return "Sleeping in bed!"; } catch (e) { return "Can't sleep now: " + e.message; }
}

async function skillStore(locName, tid) {
  const loc = memory.getLocation(locName || "chest") || memory.getLocation("home");
  if (!loc) return "No saved chest/home location.";
  await gotoWithFallback({ x: loc.x, y: loc.y, z: loc.z }, 3, tid);
  if (isCancelled(tid)) return "Cancelled";
  const chestDef = bot.registry.blocksByName.chest;
  const cb = chestDef ? bot.findBlock({ matching: chestDef.id, maxDistance: 6 }) : null;
  if (!cb) return "No chest near " + loc.name;
  const chest = await bot.openContainer(cb);
  const keep = ["wooden_pickaxe", "stone_pickaxe", "iron_pickaxe", "wooden_axe", "stone_axe", "wooden_sword", "stone_sword", "iron_sword", "bread", "cooked_beef", "cooked_porkchop", "cooked_chicken", "apple", "crafting_table"];
  let dep = 0;
  for (const it of bot.inventory.items()) {
    if (!it || keep.indexOf(it.name) !== -1) continue;
    try { await chest.deposit(it.type, null, it.count); dep += it.count; } catch (_e) { break; }
  }
  chest.close();
  return "Stored " + dep + " items in chest.";
}

async function skillExplore(dist, tid) {
  const r = Math.max(10, Math.min(40, Number(dist) || 20));
  const ang = Math.random() * Math.PI * 2;
  const tx = bot.entity.position.x + Math.cos(ang) * r;
  const tz = bot.entity.position.z + Math.sin(ang) * r;
  const ok = await gotoWithFallback({ x: tx, y: bot.entity.position.y, z: tz }, 3, tid);
  return ok ? ("Explored to " + Math.round(tx) + "," + Math.round(tz)) : "Explore path blocked.";
}

/* ---------- 7. World Summary for Agent ---------- */
function buildWorldSummary() {
  if (!bot || !bot.entity) return "Not connected to Minecraft server.";
  const p = bot.entity.position;
  const invMap = {};
  bot.inventory.items().forEach((it) => { if (it && it.name) invMap[it.name] = (invMap[it.name] || 0) + (it.count || 0); });
  const inv = Object.keys(invMap).slice(0, 14).map((k) => k + "x" + invMap[k]).join(", ") || "empty";
  const nearEnt = Object.values(bot.entities)
    .filter((e) => e && e !== bot.entity && e.position && e.position.distanceTo(p) < 18)
    .slice(0, 8)
    .map((e) => (e.username || e.name) + "(" + Math.round(e.position.distanceTo(p)) + "m)")
    .join(", ") || "none";
  const tracked = Object.keys(lastKnownPlayers).slice(0, 5).map((k) => {
    const lp = lastKnownPlayers[k];
    return lp.name + "@(" + lp.x + "," + lp.y + "," + lp.z + ")";
  }).join(", ") || "none";
  return "HP:" + Math.round(bot.health || 0) + " Food:" + Math.round(bot.food || 0)
    + " Pos:(" + Math.round(p.x) + "," + Math.round(p.y) + "," + Math.round(p.z) + ")"
    + " Inv:[" + inv + "] Near:[" + nearEnt + "] TrackedPlayers:[" + tracked + "]";
}

/* ---------- 8. Fast Deterministic Parser + Voyager Agent Loop ---------- */
function parseFastCommand(text, playerName) {
  const l = String(text || "").trim().toLowerCase();
  if (!l) return null;

  // Player chatting exact coordinates: "120 64 -45"
  const coordMsg = l.match(/^(-?\d{1,6})[\s,]+(-?\d{1,3})[\s,]+(-?\d{1,6})$/);
  if (coordMsg) {
    return { skill: "GOTO_COORDS", args: { x: Number(coordMsg[1]), y: Number(coordMsg[2]), z: Number(coordMsg[3]) }, reply: "Coords mil gaye, aa raha hoon!" };
  }
  if (/^(stop|ruk|ruko|cancel|bas|stay)\b/.test(l)) {
    return { skill: "STOP", args: {}, reply: "Theek hai, ruk gaya!" };
  }
  if (/^(status|state)\b/.test(l) || l.indexOf("kya haal") !== -1) {
    return { skill: "STATUS", args: {}, reply: null };
  }
  if (/(come to me|aa ja|aa jao|idhar aa|mere paas aa)/.test(l)) {
    return { skill: "GOTO_PLAYER", args: { player: playerName || "" }, reply: "Tracking karke aa raha hoon!" };
  }
  if (/(follow|peeche aa|mere saath)/.test(l)) {
    return { skill: "FOLLOW", args: { player: playerName || "" }, reply: "Follow kar raha hoon!" };
  }
  const saveM = l.match(/(?:save|yaad rakh)\s+(home|base|chest|mine)\b/) || l.match(/\b(home|base|chest|mine)\s+save/);
  if (saveM) return { skill: "SAVE_LOCATION", args: { name: saveM[1] }, reply: null };

  const gotoM = l.match(/(?:goto|go to|chal|chalo|jao)\s+(home|base|chest|mine)\b/);
  if (gotoM) return { skill: "GOTO_LOCATION", args: { name: gotoM[1] }, reply: null };

  if (/(store items|^store$|chest mein|saaman rakh)/.test(l)) {
    return { skill: "STORE_ITEMS", args: { location: "chest" }, reply: null };
  }
  const toolM = l.match(/(wooden|stone)\s*(pickaxe|axe|shovel|sword)/);
  if (toolM) return { skill: "CRAFT_CHAIN", args: { item: toolM[1] + "_" + toolM[2], count: 1 }, reply: null };

  if (l.indexOf("crafting table") !== -1 && /(banao|bana|make|craft)/.test(l)) {
    return { skill: "CRAFT_CHAIN", args: { item: "crafting_table", count: 1 }, reply: null };
  }
  const numM = l.match(/\b([1-9]|[12][0-9]|3[0-2])\b/);
  const qty = numM ? Number(numM[1]) : 6;
  if (/(wood|lakdi|tree|ped|chop|\blog\b)/.test(l)) {
    return { skill: "GATHER", args: { block: "oak_log", count: qty, deliver: true }, reply: null };
  }
  if (/(sleep|so ja|bed)/.test(l)) return { skill: "SLEEP", args: {}, reply: null };

  // Direct PvP / mob / animal attack
  const atkM = l.match(/(?:attack|kill|fight|maar|mar)\s+([a-z0-9_]+)/);
  if (atkM) return { skill: "ATTACK", args: { target: atkM[1], count: 1 }, reply: null };

  return null;
}

async function executeSkill(skill, args, playerName, tid) {
  if (!bot || !bot.entity) return "Not connected to Minecraft server.";
  const s = String(skill || "DONE").toUpperCase();
  const a = args || {};
  if (s === "STOP") { cancelCurrentTask("user"); return "Stopped."; }
  if (s === "FOLLOW") {
    const pe = findPlayerEntity(a.player || playerName);
    if (!pe) { return await skillGotoPlayer(a.player || playerName, tid); }
    configureMovements(false);
    bot.pathfinder.setGoal(new goals.GoalFollow(pe, 2), true);
    return "Following " + (pe.username || "player");
  }
  if (s === "GOTO_PLAYER") return await skillGotoPlayer(a.player || playerName, tid);
  if (s === "GOTO_COORDS") {
    const ok = await gotoWithFallback({ x: Number(a.x) || 0, y: Number(a.y) || 64, z: Number(a.z) || 0 }, 2, tid);
    return ok ? "Reached coords." : "Path blocked toward coords.";
  }
  if (s === "GATHER") return await skillGather(a.block || "oak_log", a.count || 6, a.deliver !== false, playerName, tid);
  if (s === "CRAFT_CHAIN") return await skillCraftChain(a.item || "wooden_pickaxe", a.count || 1, tid);
  if (s === "TOSS_ITEMS") {
    const tossed = await skillToss(a.item === "all" ? ["all"] : [a.item || "oak_log"], a.player || playerName, tid);
    return "Tossed " + tossed + " items.";
  }
  if (s === "ATTACK") return await skillAttack(a.target || "hostile", a.count || 1, true, tid);
  if (s === "SAVE_LOCATION") {
    const p = bot.entity.position;
    const res = await memory.saveLocation(a.name || "home", { x: p.x, y: p.y, z: p.z, dimension: (bot.game && bot.game.dimension) || "overworld" });
    return res.committed ? ("Saved " + res.saved.name + " to GitHub!") : ("Saved " + res.saved.name + " locally (sync pending).");
  }
  if (s === "GOTO_LOCATION") {
    const loc = memory.getLocation(a.name || "home");
    if (!loc) return "Location '" + (a.name || "home") + "' not saved.";
    const ok = await gotoWithFallback({ x: loc.x, y: loc.y, z: loc.z }, 2, tid);
    return ok ? ("Reached " + loc.name) : ("Path blocked to " + loc.name);
  }
  if (s === "STORE_ITEMS") return await skillStore(a.location || "chest", tid);
  if (s === "SLEEP") return await skillSleep();
  if (s === "EXPLORE") return await skillExplore(a.distance || 20, tid);
  if (s === "REMEMBER_FACT") {
    const r = await memory.rememberFact(a.text || "");
    return r.committed ? "Fact saved to GitHub." : "Fact stored locally.";
  }
  return "Done.";
}

async function handleCommand(text, source, playerName) {
  const clean = String(text || "").trim().slice(0, 300);
  if (!clean) return { accepted: false, reply: "Empty command." };
  logger.chat(source, (playerName ? playerName + ": " : "") + clean);

  // Fast deterministic path for common commands
  const fast = parseFastCommand(clean, playerName);
  if (fast) {
    if (fast.skill === "STOP") {
      cancelCurrentTask("user");
      return { accepted: true, reply: fast.reply, route: "fast" };
    }
    if (fast.skill === "STATUS") {
      return { accepted: true, reply: buildWorldSummary(), route: "fast" };
    }
    const tid = beginTask(fast.skill);
    (async () => {
      try {
        const res = await executeSkill(fast.skill, fast.args, playerName, tid);
        if (!isCancelled(tid) && fast.skill !== "FOLLOW") {
          activeTask.state = "idle";
          activeTask.progress = res;
          say(res);
        }
      } catch (e) {
        if (!isCancelled(tid)) { activeTask.state = "idle"; say("Error: " + e.message); }
      }
    })();
    return { accepted: true, reply: fast.reply || ("Running " + fast.skill + "..."), route: "fast" };
  }

  // Voyager-style multi-step autonomous Agent Loop (up to 6 steps)
  const tid = beginTask("AGENT_LOOP");
  const historySteps = [];
  const firstStep = await aiRouter.nextAgentStep(clean, buildWorldSummary(), historySteps, memory.getPromptContext().savedLocations);
  const firstData = firstStep.data || {};
  const firstSkill = String(firstData.skill || "DONE").toUpperCase();

  if (firstSkill === "DONE" || !bot || !bot.entity) {
    activeTask.state = "idle";
    return { accepted: true, reply: firstData.reply || "Haan bolo!", route: "ai" };
  }

  (async () => {
    let stepData = firstData;
    for (let step = 0; step < 6; step++) {
      if (isCancelled(tid)) return;
      const skill = String(stepData.skill || "DONE").toUpperCase();
      if (skill === "DONE") {
        activeTask.state = "idle";
        activeTask.progress = stepData.reply || "Done";
        if (stepData.reply) say(stepData.reply);
        return;
      }
      activeTask.progress = "Step " + (step + 1) + "/6: " + skill;
      let result = "";
      try {
        result = await executeSkill(skill, stepData.args || {}, playerName, tid);
      } catch (e) {
        result = "Error: " + e.message;
      }
      historySteps.push({ skill, args: stepData.args || {}, result });
      if (isCancelled(tid)) return;
      if (skill === "FOLLOW" || skill === "STOP") { activeTask.state = "idle"; return; }

      const nxt = await aiRouter.nextAgentStep(clean, buildWorldSummary(), historySteps, memory.getPromptContext().savedLocations);
      stepData = nxt.data || { skill: "DONE", reply: result };
    }
    activeTask.state = "idle";
    say("Task complete!");
  })();

  return { accepted: true, reply: firstData.reply || ("Starting " + firstSkill + "..."), route: "agent_loop" };
}

/* ---------- 9. Mineflayer Connection + Background Tracker & Survival ---------- */
function startLoops() {
  if (trackerTimer) clearInterval(trackerTimer);
  trackerTimer = setInterval(() => {
    if (!bot || !bot.players) return;
    Object.keys(bot.players).forEach((name) => {
      if (name === bot.username) return;
      const e = bot.players[name] && bot.players[name].entity;
      if (e && e.position) {
        lastKnownPlayers[name.toLowerCase()] = {
          name,
          x: Math.round(e.position.x),
          y: Math.round(e.position.y),
          z: Math.round(e.position.z),
          at: Date.now(),
        };
      }
    });
  }, 3000);

  if (survivalTimer) clearInterval(survivalTimer);
  survivalTimer = setInterval(() => {
    if (!bot || !bot.entity) return;
    // Auto-eat when food <= 14
    if (typeof bot.food === "number" && bot.food <= 14 && !bot._aiEating) {
      const f = findInvItem((it) => ["cooked_beef", "cooked_porkchop", "cooked_chicken", "bread", "baked_potato", "apple", "carrot"].indexOf(it.name) !== -1);
      if (f) {
        bot._aiEating = true;
        bot.equip(f, "hand").then(() => bot.consume()).catch(() => {}).finally(() => { bot._aiEating = false; });
      }
    }
    // Water surface escape
    if (bot.entity.isInWater && typeof bot.oxygenLevel === "number" && bot.oxygenLevel <= 12) {
      try { bot.setControlState("jump", true); setTimeout(() => { if (bot) bot.setControlState("jump", false); }, 1000); } catch (_e) {}
    }
    // Auto self-defense vs hostile mobs ONLY (never randomly attack players)
    if (activeTask.state !== "running") {
      const threat = findTargetEntity("hostile", 5.5, false);
      if (threat && threat.name !== "creeper") {
        addAlert("combat", "Self-defense vs " + threat.name, 15000);
        const tid = beginTask("SELF_DEFENSE");
        skillAttack(threat.name, 1, false, tid).finally(() => { if (activeTask.id === tid) activeTask.state = "idle"; });
      }
    }
  }, 2500);
}

function stopLoops() {
  if (trackerTimer) { clearInterval(trackerTimer); trackerTimer = null; }
  if (survivalTimer) { clearInterval(survivalTimer); survivalTimer = null; }
}

function scheduleReconnect() {
  if (shuttingDown || manualDisconnect || !mcConfig.host) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  mcRetries += 1;
  const delay = Math.min(Math.pow(2, mcRetries), 64) * 1000;
  mcState = "RECONNECTING";
  logger.warn("net", "Reconnect #" + mcRetries + " in " + Math.round(delay / 1000) + "s");
  reconnectTimer = setTimeout(connectBot, delay);
}

function connectBot() {
  if (shuttingDown || manualDisconnect) return;
  if (!mcConfig.host) { mcState = "UNCONFIGURED"; return; }

  mcState = "CONNECTING";
  logger.info("net", "Connecting to " + mcConfig.host + ":" + mcConfig.port + " as " + mcConfig.botName);
  let thisBot = null;
  try {
    thisBot = mineflayer.createBot({
      host: mcConfig.host,
      port: mcConfig.port,
      username: mcConfig.botName,
      version: mcConfig.version || false,
      auth: "offline",
      viewDistance: "tiny",
    });
    bot = thisBot;
    thisBot.loadPlugin(pathfinder);
    if (thisBot.pathfinder) thisBot.pathfinder.thinkTimeout = 3000;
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
    configureMovements(false);
    startLoops();
    const target = mcConfig.host + ":" + mcConfig.port;
    logger.info("game", mcConfig.botName + " spawned at " + target);
    addChat("system", mcConfig.botName + " spawned at " + target, "system");
  });

  // Catch OP /data get entity Pos responses for infinite-distance tracking
  thisBot.on("messagestr", (msg) => {
    if (bot !== thisBot) return;
    const m = String(msg).match(/^([A-Za-z0-9_]+)\s+has the following entity data:\s*\[(-?\d+(?:\.\d+)?)d,\s*(-?\d+(?:\.\d+)?)d,\s*(-?\d+(?:\.\d+)?)d\]/i);
    if (m) {
      const name = m[1];
      const coords = { x: Math.round(Number(m[2])), y: Math.round(Number(m[3])), z: Math.round(Number(m[4])) };
      lastKnownPlayers[name.toLowerCase()] = Object.assign({ name, at: Date.now() }, coords);
      const cb = pendingCoordResolvers[name.toLowerCase()];
      if (cb) { delete pendingCoordResolvers[name.toLowerCase()]; cb(coords); }
    }
  });

  thisBot.on("chat", async (username, message) => {
    if (bot !== thisBot || username === thisBot.username) return;
    if (ALLOWED_PLAYERS.length && ALLOWED_PLAYERS.indexOf(username.toLowerCase()) === -1) return;
    addChat(username, message, "minecraft_chat");
    try {
      const res = await handleCommand(message, "minecraft_chat", username);
      if (res && res.reply) say(res.reply);
    } catch (err) {
      logger.error("gateway", err.message);
    }
  });

  thisBot.on("death", () => {
    if (bot !== thisBot) return;
    addAlert("death", mcConfig.botName + " died.", 5000);
    cancelCurrentTask("died");
  });
  thisBot.on("kicked", (reason) => {
    if (bot !== thisBot) return;
    const txt = typeof reason === "string" ? reason : JSON.stringify(reason);
    addAlert("disconnect", "Kicked: " + txt.slice(0, 120), 10000);
  });
  thisBot.on("error", (err) => {
    if (bot !== thisBot) return;
    logger.error("net", err.message);
  });
  thisBot.on("end", () => {
    if (bot !== thisBot) return;
    stopLoops();
    cancelCurrentTask("disconnected");
    bot = null;
    mcState = "DISCONNECTED";
    scheduleReconnect();
  });
}

/* ---------- 10. Express Server ---------- */
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));

const apiLimiter = createRateLimiter(60000, 60);
const loginLimiter = createRateLimiter(60000, 10);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

const STATIC_DIR = fs.existsSync(path.join(__dirname, "public", "index.html")) ? path.join(__dirname, "public") : __dirname;
app.use(express.static(STATIC_DIR, { maxAge: 0, etag: false, setHeaders: (res) => { res.setHeader("Cache-Control", "no-store, must-revalidate"); } }));

app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.get("/auth/check", (req, res) => res.json({ configured: auth.isConfigured, authenticated: auth.isAuthenticated(req) }));
app.post("/auth/login", loginLimiter, (req, res) => {
  if (!auth.isConfigured) return res.status(503).json({ error: "DASHBOARD_PASSWORD not set." });
  if (!auth.verifyPassword(String((req.body && req.body.password) || ""))) return res.status(401).json({ error: "Galat password." });
  auth.setSessionCookie(res, auth.createSessionToken());
  return res.json({ ok: true });
});
app.post("/auth/logout", (_req, res) => { auth.clearSessionCookie(res); res.json({ ok: true }); });

app.get("/status", auth.requireAuth, apiLimiter, (_req, res) => {
  const mem = process.memoryUsage();
  res.json({
    service: { ok: true, uptimeSec: Math.floor(process.uptime()), rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10, lastUpdate: new Date().toISOString() },
    minecraft: { state: mcState, serverName: mcConfig.serverName, host: mcConfig.host || "", port: mcConfig.port, botName: mcConfig.botName, version: mcConfig.version, retries: mcRetries },
    ai: { providers: aiRouter.getConfiguredProviders(), diagnostics: aiRouter.getDiagnostics() },
    task: { state: activeTask.state, type: activeTask.type, progress: activeTask.progress },
    memory: memory.getStatus(),
    locations: memory.listLocations(),
    alerts: alerts.slice(-10).reverse(),
    chat: chatHistory.slice(-25),
    logs: logger.getRecent(20),
  });
});

app.post("/command", auth.requireAuth, apiLimiter, async (req, res) => {
  const text = String((req.body && req.body.text) || "").trim();
  const src = String((req.body && req.body.source) || "dashboard_text");
  if (!text) return res.status(400).json({ accepted: false, error: "Message required." });
  addChat("You", text, src);
  try {
    const out = await handleCommand(text, src, null);
    if (out && out.reply) say(out.reply);
    return res.json(out);
  } catch (e) {
    logger.error("api", e.message);
    return res.status(500).json({ accepted: false, error: "Command failed." });
  }
});

app.post("/task/cancel", auth.requireAuth, apiLimiter, (req, res) => {
  const cancelled = cancelCurrentTask(String((req.body && req.body.reason) || "user"));
  res.json({ ok: true, cancelled });
});

app.post("/memory/sync", auth.requireAuth, apiLimiter, async (_req, res) => {
  const r = await memory.flushNow();
  res.json({ ok: Boolean(r && r.ok), memory: memory.getStatus(), error: (r && r.error) || null });
});

app.post("/server/connect", auth.requireAuth, apiLimiter, (req, res) => {
  const b = req.body || {};
  const host = String(b.host || "").trim();
  const port = Number(b.port) || 25565;
  if (!host) return res.status(400).json({ ok: false, error: "Server IP / Host required." });
  mcConfig.serverName = String(b.serverName || mcConfig.serverName || "Server").trim().slice(0, 40);
  mcConfig.host = host;
  mcConfig.port = port;
  mcConfig.botName = String(b.botName || mcConfig.botName || "AI_Buddy").trim().slice(0, 16);
  mcConfig.version = String(b.version || mcConfig.version || "1.20.4").trim().slice(0, 20);
  manualDisconnect = false;
  mcRetries = 0;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  stopLoops();
  cancelCurrentTask("server_switch");
  if (bot) { const old = bot; bot = null; try { old.quit("switching"); } catch (_e) {} }
  connectBot();
  res.json({ ok: true, minecraft: Object.assign({ state: mcState }, mcConfig) });
});

app.post("/server/disconnect", auth.requireAuth, apiLimiter, (_req, res) => {
  manualDisconnect = true;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  stopLoops();
  cancelCurrentTask("manual_disconnect");
  if (bot) { const old = bot; bot = null; try { old.quit("disconnect"); } catch (_e) {} }
  mcState = "DISCONNECTED";
  res.json({ ok: true, state: mcState });
});

app.get("*", (_req, res) => res.sendFile(path.join(STATIC_DIR, "index.html")));

process.on("uncaughtException", (e) => logger.error("process", e.message));
process.on("unhandledRejection", (r) => logger.error("process", String(r)));
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopLoops();
  cancelCurrentTask("shutdown");
  if (bot) { try { bot.quit("shutdown"); } catch (_e) {} }
  await memory.flushOnShutdown();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

app.listen(PORT, "0.0.0.0", () => {
  logger.info("server", "AI Buddy (Voyager Agent) listening on 0.0.0.0:" + PORT);
  connectBot();
});