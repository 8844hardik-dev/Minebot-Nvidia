/* Minecraft AI Buddy — Classic ES5 Frontend (Old Browser Compatible) */
(function () {
  "use strict";

  var pollTimer = null;
  var recognition = null;
  var listening = false;
  var serverFormSeeded = false;
  var THEME_KEY = "ai_buddy_theme";

  function $(id) {
    return document.getElementById(id);
  }

  function addClass(el, cls) {
    if (!el) return;
    if (el.className.indexOf(cls) === -1) {
      el.className = (el.className + " " + cls).replace(/^\s+|\s+$/g, "");
    }
  }

  function removeClass(el, cls) {
    if (!el) return;
    el.className = el.className.replace(new RegExp("\\b" + cls + "\\b", "g"), "").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
  }

  function setText(id, val) {
    var el = $(id);
    if (el) el.innerHTML = escapeHtml(String(val == null ? "" : val));
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function xhrJson(method, url, body, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.setRequestHeader("Accept", "application/json");
    if (body !== null && body !== undefined) {
      xhr.setRequestHeader("Content-Type", "application/json");
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch (_e) {
        data = null;
      }
      cb(xhr.status, data);
    };
    xhr.send(body !== null && body !== undefined ? JSON.stringify(body) : null);
  }

  /* ---------- Theme (Beige Light / Coffee Dark) ---------- */
  function applyTheme(theme) {
    var body = document.body;
    var btn = $("theme-toggle");
    if (theme === "coffee") {
      body.className = "theme-coffee";
      if (btn) btn.innerHTML = "Beige Mode";
    } else {
      body.className = "theme-beige";
      if (btn) btn.innerHTML = "Coffee Mode";
    }
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch (_e) {
      // ignore storage errors on older browsers
    }
  }

  function initTheme() {
    var saved = "beige";
    try {
      saved = window.localStorage.getItem(THEME_KEY) || "beige";
    } catch (_e) {
      saved = "beige";
    }
    applyTheme(saved);
    var toggle = $("theme-toggle");
    if (toggle) {
      toggle.onclick = function () {
        var next = document.body.className.indexOf("theme-coffee") !== -1 ? "beige" : "coffee";
        applyTheme(next);
      };
    }
  }

  /* ---------- Auth & View Switching ---------- */
  function showLogin(errMsg) {
    stopPolling();
    addClass($("dashboard-view"), "hidden");
    addClass($("logout-btn"), "hidden");
    removeClass($("login-view"), "hidden");
    setText("conn-subtitle", "Locked");
    $("conn-dot").className = "brand-dot";
    var errEl = $("login-error");
    if (errMsg) {
      errEl.innerHTML = escapeHtml(errMsg);
      removeClass(errEl, "hidden");
    } else {
      addClass(errEl, "hidden");
    }
  }

  function showDashboard() {
    addClass($("login-view"), "hidden");
    removeClass($("dashboard-view"), "hidden");
    removeClass($("logout-btn"), "hidden");
    fetchStatus();
    startPolling();
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(fetchStatus, 2500);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /* ---------- Render Status ---------- */
  function formatTime(iso) {
    if (!iso) return "—";
    try {
      var d = new Date(iso);
      var hh = d.getHours();
      var mm = d.getMinutes();
      var ss = d.getSeconds();
      return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm + ":" + (ss < 10 ? "0" : "") + ss;
    } catch (_e) {
      return iso;
    }
  }

  function renderStatus(data) {
    if (!data) return;
    var mc = data.minecraft || {};
    var svc = data.service || {};
    var obs = data.observation || {};
    var task = data.task || {};
    var mem = data.memory || {};

    setText("st-mc-state", mc.state || "UNKNOWN");
    setText("st-bot-name", mc.botName || "—");
    setText("srv-current", mc.host ? ((mc.serverName || "Server") + " · " + mc.host + ":" + mc.port) : "Not set");
    if (!serverFormSeeded) {
      if ($("srv-name")) $("srv-name").value = mc.serverName || "";
      if ($("srv-host")) $("srv-host").value = mc.host || "";
      if ($("srv-port")) $("srv-port").value = mc.port || 25565;
      if ($("srv-bot")) $("srv-bot").value = mc.botName || "AI_Buddy";
      if ($("srv-ver")) $("srv-ver").value = mc.version || "1.20.4";
      serverFormSeeded = true;
    }

    var ai = data.ai || {};
    var diag = ai.diagnostics || {};
    var aiText = "AI: ";
    if (!ai.providers || !ai.providers.length) {
      aiText += "no API key set in Render env";
    } else if (diag.lastError) {
      aiText += "error — " + diag.lastError;
    } else if (diag.lastProvider) {
      aiText += "ok (" + diag.lastProvider + ")";
    } else {
      aiText += "ready (" + ai.providers[0].model + ")";
    }
    setText("ai-status", aiText);
    setText("st-rss", svc.rssMB != null ? svc.rssMB + " MB" : "—");
    setText("st-updated", formatTime(svc.lastUpdate));
    setText("conn-subtitle", mc.state === "CONNECTED" ? "Connected to server" : "Server: " + (mc.state || "offline"));

    var dot = $("conn-dot");
    if (mc.state === "CONNECTED") {
      dot.className = "brand-dot online";
    } else if (mc.state === "CONNECTING" || mc.state === "RECONNECTING") {
      dot.className = "brand-dot warn";
    } else {
      dot.className = "brand-dot";
    }

    // Task
    setText("task-badge", task.state || "idle");
    setText("task-type", task.type || "None");
    setText("task-target", task.target || "—");
    setText("task-progress", task.progress || "Idle");

    // Observation
    if (obs.connected && obs.position) {
      setText("obs-pos", obs.position.x + ", " + obs.position.y + ", " + obs.position.z);
      setText("obs-dim", (obs.dimension || "overworld") + (obs.biome ? " / " + obs.biome : ""));
      setText("obs-vitals", (obs.health != null ? obs.health : "?") + " HP / " + (obs.food != null ? obs.food : "?") + " Food");
      setText("obs-state", (obs.oxygen != null ? obs.oxygen : "?") + " O2" + (obs.inWater ? " (water)" : (obs.onGround ? " (ground)" : "")));
      setText("obs-held", obs.heldItem || "empty");
      setText("obs-inv", obs.inventory && obs.inventory.length
        ? obs.inventory.map(function (i) { return i.name + " x" + i.count; }).join(", ")
        : "empty");
      setText("obs-blocks", obs.nearbyBlocks && obs.nearbyBlocks.length
        ? obs.nearbyBlocks.map(function (b) { return b.name + " (" + b.distance + "m)"; }).join(", ")
        : "none nearby");
      setText("obs-entities", obs.nearbyEntities && obs.nearbyEntities.length
        ? obs.nearbyEntities.map(function (e) { return e.label + " (" + e.distance + "m)"; }).join(", ")
        : "none nearby");
    } else {
      setText("obs-pos", "Not connected");
      setText("obs-dim", "—");
      setText("obs-vitals", "—");
      setText("obs-state", "—");
      setText("obs-held", "—");
      setText("obs-inv", "—");
      setText("obs-blocks", "—");
      setText("obs-entities", "—");
    }

    // Chat
    var chatEl = $("chat-log");
    var msgs = data.chat || [];
    var html = "";
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i];
      var isUser = m.source === "dashboard_text" || m.source === "dashboard_voice" || m.source === "quick_action" || m.source === "minecraft_chat";
      html += '<div class="chat-msg ' + (isUser ? "chat-msg-user" : "chat-msg-bot") + '">'
        + '<div class="chat-meta">' + escapeHtml(m.sender || "") + " · " + escapeHtml(formatTime(m.time)) + "</div>"
        + "<div>" + escapeHtml(m.text || "") + "</div>"
        + "</div>";
    }
    var nearBottom = chatEl.scrollHeight - chatEl.scrollTop <= chatEl.clientHeight + 40;
    chatEl.innerHTML = html || '<div class="muted small">No messages yet. Say hi or tap a quick button.</div>';
    if (nearBottom) {
      chatEl.scrollTop = chatEl.scrollHeight;
    }

    // Alerts
    var alertsEl = $("alerts-list");
    var alerts = data.alerts || [];
    if (!alerts.length) {
      alertsEl.innerHTML = "No alerts.";
    } else {
      var aHtml = "";
      for (var j = 0; j < alerts.length; j++) {
        aHtml += '<div class="list-item"><strong>[' + escapeHtml(alerts[j].category || "info") + "]</strong> "
          + escapeHtml(alerts[j].message || "") + " (" + escapeHtml(formatTime(alerts[j].time)) + ")</div>";
      }
      alertsEl.innerHTML = aHtml;
    }

    // Memory
    setText("mem-status", mem.status || "—");
    setText("mem-last", formatTime(mem.lastSuccessfulCommitAt));
    setText("mem-dirty", mem.dirtyFiles && mem.dirtyFiles.length ? mem.dirtyFiles.join(", ") : "None");
    var locNames = data.locations ? Object.keys(data.locations) : [];
    setText("mem-locs", locNames.length ? locNames.join(", ") : "None");
    var memErr = $("mem-error");
    if (mem.lastError) {
      memErr.innerHTML = escapeHtml(mem.lastError);
      removeClass(memErr, "hidden");
    } else {
      addClass(memErr, "hidden");
    }
  }

  function fetchStatus() {
    xhrJson("GET", "/status", null, function (status, data) {
      if (status === 401 || status === 503) {
        showLogin(data && data.error ? data.error : null);
        return;
      }
      if (status === 200 && data) {
        renderStatus(data);
      }
    });
  }

  /* ---------- Actions ---------- */
  function sendCommand(text, source) {
    var clean = String(text || "").replace(/^\s+|\s+$/g, "");
    if (!clean) return;
    xhrJson("POST", "/command", { text: clean, source: source || "dashboard_text" }, function (status, data) {
      if (status === 401) {
        showLogin();
        return;
      }
      fetchStatus();
      if (data && !data.accepted && data.error) {
        var vs = $("voice-status");
        vs.innerHTML = escapeHtml(data.error);
        removeClass(vs, "hidden");
      }
    });
  }

  function initVoice() {
    var btn = $("voice-btn");
    var statusEl = $("voice-status");
    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      btn.disabled = true;
      btn.title = "Voice not supported in this browser";
      statusEl.innerHTML = "Voice input not supported in this browser; use text chat or quick buttons.";
      removeClass(statusEl, "hidden");
      return;
    }

    recognition = new SpeechRec();
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = function () {
      listening = true;
      btn.innerHTML = "Stop";
      statusEl.innerHTML = "Listening... tap Stop when done.";
      removeClass(statusEl, "hidden");
    };

    recognition.onend = function () {
      listening = false;
      btn.innerHTML = "Mic";
    };

    recognition.onerror = function () {
      listening = false;
      btn.innerHTML = "Mic";
      statusEl.innerHTML = "Voice capture failed; please type your command.";
      removeClass(statusEl, "hidden");
    };

    recognition.onresult = function (e) {
      var transcript = e.results && e.results[0] && e.results[0][0] ? e.results[0][0].transcript : "";
      if (transcript) {
        $("chat-input").value = transcript;
        statusEl.innerHTML = "Review transcript and tap Send.";
        removeClass(statusEl, "hidden");
      }
    };

    btn.onclick = function () {
      if (listening) {
        recognition.stop();
        return;
      }
      var langSel = $("voice-lang");
      recognition.lang = langSel ? langSel.value : "en-IN";
      try {
        recognition.start();
      } catch (_e) {
        // ignore double-start
      }
    };
  }

  function bindEvents() {
    $("login-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var pw = $("password-input").value;
      xhrJson("POST", "/auth/login", { password: pw }, function (status, data) {
        if (status === 200 && data && data.ok) {
          $("password-input").value = "";
          showDashboard();
        } else {
          showLogin(data && data.error ? data.error : "Login failed.");
        }
      });
      return false;
    };

    $("logout-btn").onclick = function () {
      xhrJson("POST", "/auth/logout", {}, function () {
        showLogin();
      });
    };

    $("chat-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var input = $("chat-input");
      var text = input.value;
      if (text) {
        input.value = "";
        sendCommand(text, "dashboard_text");
      }
      return false;
    };

    $("server-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var payload = {
        serverName: $("srv-name").value,
        host: $("srv-host").value,
        port: Number($("srv-port").value) || 25565,
        botName: $("srv-bot").value || "AI_Buddy",
        version: $("srv-ver").value || "1.20.4"
      };
      var msgEl = $("srv-msg");
      xhrJson("POST", "/server/connect", payload, function (status, data) {
        if (status === 200 && data && data.ok) {
          msgEl.innerHTML = "Connecting to " + escapeHtml(payload.host + ":" + payload.port) + "...";
          removeClass(msgEl, "hidden");
          fetchStatus();
        } else {
          msgEl.innerHTML = escapeHtml(data && data.error ? data.error : "Could not connect.");
          removeClass(msgEl, "hidden");
        }
      });
      return false;
    };

    $("srv-disconnect-btn").onclick = function () {
      xhrJson("POST", "/server/disconnect", {}, function () {
        var msgEl = $("srv-msg");
        msgEl.innerHTML = "Disconnected.";
        removeClass(msgEl, "hidden");
        fetchStatus();
      });
    };

    $("cancel-task-btn").onclick = function () {
      xhrJson("POST", "/task/cancel", { reason: "user_requested" }, function () {
        fetchStatus();
      });
    };

    $("sync-now-btn").onclick = function () {
      xhrJson("POST", "/memory/sync", {}, function () {
        fetchStatus();
      });
    };

    var btns = document.querySelectorAll("[data-cmd]");
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.onclick = function () {
          var cmd = btn.getAttribute("data-cmd");
          sendCommand(cmd, "quick_action");
        };
      })(btns[i]);
    }
  }

  function init() {
    initTheme();
    bindEvents();
    initVoice();
    xhrJson("GET", "/auth/check", null, function (status, data) {
      if (status === 200 && data && data.authenticated) {
        showDashboard();
      } else if (data && !data.configured) {
        showLogin("DASHBOARD_PASSWORD is not configured on the server yet.");
      } else {
        showLogin();
      }
    });
  }

  if (document.addEventListener) {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    window.onload = init;
  }
})();