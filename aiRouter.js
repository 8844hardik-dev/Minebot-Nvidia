"use strict";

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
    "- Never propose combat, attacking, weapons, or shields.",
    "- Keep reply concise (<=15 words).",
    "- Saved locations: " + locList,
    "- Recent facts: " + facts,
  ].join("\n");
}

function createAiRouter(options) {
  const logger = options.logger;
  const timeoutMs = Number(options.timeoutMs) || 15000;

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
      max_tokens: 180,
    };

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
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : "";
      const parsed = extractJsonObject(content);
      const sanitized = sanitizeResponse(parsed);
      if (!sanitized) {
        throw new Error(provider.name + " returned invalid JSON");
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
      error: lastErr || "All AI providers failed",
    };
  }

  return {
    interpret,
    getConfiguredProviders: () => providers.filter((p) => p.apiKey.length > 0).map((p) => ({
      name: p.name,
      model: p.model,
    })),
    ALLOWED_ACTIONS,
    ALLOWED_BLOCKS,
    ALLOWED_TOOLS,
  };
}

module.exports = { createAiRouter, ALLOWED_ACTIONS, ALLOWED_BLOCKS, ALLOWED_TOOLS };
