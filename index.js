"use strict";

const path = require("path");
const express = require("express");
const mineflayer = require("mineflayer");
const { pathfinder } = require("mineflayer-pathfinder");

const { createLogger } = require("./lib/logger");
const { createAuth, createRateLimiter } = require("./lib/auth");
const { createMemoryManager } = require("./lib/memoryManager");
const { createAiRouter } = require("./lib/aiRouter");
const { buildObservationSnapshot } = require("./lib/observation");
const { createTaskManager } = require("./lib/taskManager");
const { createSurvivalMonitor } = require("./lib/survivalMonitor");
const { createCommandGateway } = require("./lib/commandGateway");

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

let bot = null;
let mcState = MC_HOST ? "CONNECTING" : "UNCONFIGURED";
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
  if (shuttingDown || !MC_HOST) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  mcRetries += 1;
  const delayMs = Math.min(Math.pow(2, mcRetries), 64) * 1000;
  mcState = "RECONNECTING";
  logger.warn("net", "Reconnect #" + mcRetries + " in " + Math.round(delayMs / 1000) + "s");
  reconnectTimer = setTimeout(connectBot, delayMs);
}

function connectBot() {
  if (shuttingDown) return;
  if (!MC_HOST) {
    mcState = "UNCONFIGURED";
    logger.warn("net", "MC_HOST not set. Running dashboard/API only.");
    return;
  }

  mcState = "CONNECTING";
  logger.info("net", "Connecting to " + MC_HOST + ":" + MC_PORT + " as " + BOT_NAME + " (v" + MC_VERSION + ")");

  try {
    bot = mineflayer.createBot({
      host: MC_HOST,
      port: MC_PORT,
      username: BOT_NAME,
      version: MC_VERSION || false,
      auth: "offline",
    });
    bot.loadPlugin(pathfinder);
  } catch (err) {
    logger.error("net", "createBot failed: " + err.message);
    bot = null;
    scheduleReconnect();
    return;
  }

  bot.once("spawn", () => {
    mcState = "CONNECTED";
    mcRetries = 0;
    taskManager.configureMovements(bot);
    survivalMonitor.start();
    logger.info("game", BOT_NAME + " spawned in world.");
    addChatMessage("system", BOT_NAME + " joined the server.", "system");
  });

  bot.on("chat", async (username, message) => {
    if (!bot || username === bot.username) return;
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
        addChatMessage(BOT_NAME, res.reply, "bot_reply");
        sendGameChat(res.reply);
      }
    } catch (err) {
      logger.error("gateway", "Chat command error: " + err.message);
    }
  });

  bot.on("death", () => {
    survivalMonitor.addAlert("death", BOT_NAME + " died.", 5000);
    taskManager.cancelTask("bot_died");
  });

  bot.on("kicked", (reason) => {
    const text = typeof reason === "string" ? reason : JSON.stringify(reason);
    survivalMonitor.addAlert("disconnect", "Kicked: " + text.slice(0, 120), 10000);
    logger.warn("net", "Kicked: " + text);
  });

  bot.on("error", (err) => {
    logger.error("net", "Bot error: " + err.message);
  });

  bot.on("end", () => {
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
app.use(express.static(path.join(__dirname, "public"), { maxAge: "1h" }));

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
      botName: BOT_NAME,
      hostConfigured: Boolean(MC_HOST),
      version: MC_VERSION,
      retries: mcRetries,
    },
    ai: {
      providers: aiRouter.getConfiguredProviders(),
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

// SPA fallback
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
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
