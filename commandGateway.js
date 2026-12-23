"use strict";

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
    return "HP " + h + "/20, Food " + f + "/20, Pos " + Math.round(p.x) + "," + Math.round(p.y) + "," + Math.round(p.z) + " (" + taskPart + ")";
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
