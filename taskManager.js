"use strict";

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

  function configureMovements(bot) {
    if (!bot || !bot.pathfinder) return;
    const movements = new Movements(bot);
    movements.canDig = false; // Never enable unrestricted terrain digging
    movements.allow1by1towers = false;
    movements.allowParkour = false;
    movements.maxDropDown = 3;
    movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(movements);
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
          const block = b.findBlock({
            matching: blockDef.id,
            maxDistance: 24,
          });
          if (!block) {
            finishTask(taskId, gathered > 0, gathered > 0
              ? ("Gathered " + gathered + "/" + targetCount + "; none nearby")
              : ("No " + blockName + " found nearby"));
            onChatReply(gathered > 0
              ? (gathered + " " + blockName + " mil gaye, aur paas mein nahi hain.")
              : ("Paas mein " + blockName + " nahi mila."));
            return;
          }

          configureMovements(b);
          await b.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
          if (isCancelled(taskId)) return;

          const liveBlock = b.blockAt(block.position);
          if (!liveBlock || liveBlock.id !== blockDef.id) continue;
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
    const tableDef = bot.registry && bot.registry.blocksByName
      ? bot.registry.blocksByName.crafting_table
      : null;
    const craftingTable = tableDef
      ? bot.findBlock({ matching: tableDef.id, maxDistance: 6 })
      : null;

    const recipes = bot.recipesFor(itemDef.id, null, qty, craftingTable || null);
    if (!recipes || !recipes.length) {
      return { ok: false, reply: itemName + " ke liye materials ya crafting table kam hain." };
    }

    const taskId = startTask("CRAFT_BASIC_TOOLS", itemName + " x" + qty, 30000);
    current.progress = "Crafting " + itemName;
    bot.craft(recipes[0], qty, craftingTable || null)
      .then(() => {
        if (!isCancelled(taskId)) {
          finishTask(taskId, true, "Crafted " + qty + " " + itemName);
          onChatReply(qty + " " + itemName + " craft ho gaya!");
        }
      })
      .catch((err) => {
        if (!isCancelled(taskId)) {
          finishTask(taskId, false, "Craft failed: " + err.message);
          onChatReply("Craft nahi ho paya: " + err.message);
        }
      });

    return { ok: true, reply: itemName + " craft kar raha hoon." };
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
    cancelTask,
    getStatus,
    isRunning: () => current.state === "running",
  };
}

module.exports = { createTaskManager };
