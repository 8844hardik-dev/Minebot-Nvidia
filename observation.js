"use strict";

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
