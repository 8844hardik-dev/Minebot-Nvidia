"use strict";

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
