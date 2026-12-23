"use strict";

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
    if (food <= 6) {
      addAlert("food", "Low food: " + Math.round(food) + "/20", 30000);
    }
    if (inWater && oxygen <= 6) {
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
