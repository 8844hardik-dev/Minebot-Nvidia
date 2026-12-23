"use strict";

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
