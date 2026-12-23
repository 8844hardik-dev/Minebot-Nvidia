/* Minecraft AI Buddy — Classic ES5 Frontend (Old Browser Compatible)
 * Features: 3-dot menu with separate views, Frozen/Liquid Glass toggle, Beige/Coffee theme,
 * localStorage persistence for server settings, accurate Disconnected/Connected pill, 5s notch popup.
 */
(function () {
  "use strict";

  var pollTimer = null;
  var notchTimer = null;
  var recognition = null;
  var listening = false;
  var lastMcState = null;

  var KEY_THEME = "ai_buddy_theme";
  var KEY_UI = "ai_buddy_ui";
  var KEY_SERVER = "ai_buddy_server_cfg";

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
    el.className = el.className
      .replace(new RegExp("\\b" + cls + "\\b", "g"), "")
      .replace(/\s+/g, " ")
      .replace(/^\s+|\s+$/g, "");
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setText(id, val) {
    var el = $(id);
    if (el) el.innerHTML = escapeHtml(val == null ? "" : val);
  }

  function storageGet(key, fallback) {
    try {
      var v = window.localStorage.getItem(key);
      return v !== null && v !== undefined ? v : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  function storageSet(key, val) {
    try {
      window.localStorage.setItem(key, val);
    } catch (_e) {
      // ignore storage failure
    }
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

  /* ---------- Theme & UI Preference (saved to localStorage) ---------- */
  function applyVisualPrefs(theme, uiMode) {
    var t = theme === "coffee" ? "coffee" : "beige";
    var u = uiMode === "liquid" ? "liquid" : "frozen";
    document.body.className = "theme-" + t + " ui-" + u;

    var themeLabel = $("theme-label");
    if (themeLabel) themeLabel.innerHTML = t === "coffee" ? "Coffee Mode" : "Beige Mode";

    var frozenBtn = $("pref-frozen");
    var liquidBtn = $("pref-liquid");
    if (frozenBtn && liquidBtn) {
      if (u === "liquid") {
        removeClass(frozenBtn, "active");
        addClass(liquidBtn, "active");
      } else {
        addClass(frozenBtn, "active");
        removeClass(liquidBtn, "active");
      }
    }

    storageSet(KEY_THEME, t);
    storageSet(KEY_UI, u);
  }

  function getCurrentTheme() {
    return document.body.className.indexOf("theme-coffee") !== -1 ? "coffee" : "beige";
  }

  function getCurrentUi() {
    return document.body.className.indexOf("ui-liquid") !== -1 ? "liquid" : "frozen";
  }

  /* ---------- Local Server Config Persistence ---------- */
  function saveServerLocal(cfg) {
    try {
      storageSet(KEY_SERVER, JSON.stringify(cfg));
    } catch (_e) {
      // ignore
    }
  }

  function loadServerLocal() {
    try {
      var raw = storageGet(KEY_SERVER, "");
      return raw ? JSON.parse(raw) : null;
    } catch (_e) {
      return null;
    }
  }

  function populateServerForm(cfg) {
    if (!cfg) return;
    if ($("srv-name") && cfg.serverName !== undefined) $("srv-name").value = cfg.serverName;
    if ($("srv-host") && cfg.host !== undefined) $("srv-host").value = cfg.host;
    if ($("srv-port") && cfg.port !== undefined) $("srv-port").value = cfg.port;
    if ($("srv-bot") && cfg.botName !== undefined) $("srv-bot").value = cfg.botName;
    if ($("srv-ver") && cfg.version !== undefined) $("srv-ver").value = cfg.version;
  }

  function readServerForm() {
    return {
      serverName: $("srv-name").value || "",
      host: $("srv-host").value || "",
      port: Number($("srv-port").value) || 25565,
      botName: $("srv-bot").value || "AI_Buddy",
      version: $("srv-ver").value || "1.20.4"
    };
  }

  /* ---------- 5-Second Notch Popup on Connect ---------- */
  function showNotch(message) {
    var el = $("notch-popup");
    var txt = $("notch-text");
    if (!el || !txt) return;
    txt.innerHTML = escapeHtml(message);
    removeClass(el, "hidden");
    if (notchTimer) clearTimeout(notchTimer);
    notchTimer = setTimeout(function () {
      addClass(el, "hidden");
    }, 5000);
  }

  /* ---------- 3-Dot Menu & Separate Views ---------- */
  function closeMenu() {
    addClass($("glass-menu"), "hidden");
    addClass($("menu-backdrop"), "hidden");
  }

  function toggleMenu() {
    var menu = $("glass-menu");
    if (menu.className.indexOf("hidden") !== -1) {
      removeClass(menu, "hidden");
      removeClass($("menu-backdrop"), "hidden");
    } else {
      closeMenu();
    }
  }

  function switchView(viewName) {
    var views = ["home", "logs", "controls", "chat"];
    for (var i = 0; i < views.length; i++) {
      var pane = $("view-" + views[i]);
      if (pane) {
        if (views[i] === viewName) removeClass(pane, "hidden");
        else addClass(pane, "hidden");
      }
    }
    var items = document.querySelectorAll(".menu-item[data-view]");
    for (var j = 0; j < items.length; j++) {
      if (items[j].getAttribute("data-view") === viewName) {
        addClass(items[j], "active");
      } else {
        removeClass(items[j], "active");
      }
    }
    closeMenu();
  }

  /* ---------- Auth & Polling ---------- */
  function showLogin(errMsg) {
    stopPolling();
    closeMenu();
    addClass($("app-views"), "hidden");
    addClass($("menu-toggle"), "hidden");
    removeClass($("login-view"), "hidden");
    updatePill("DISCONNECTED");
    var errEl = $("login-error");
    if (errMsg) {
      errEl.innerHTML = escapeHtml(errMsg);
      removeClass(errEl, "hidden");
    } else {
      addClass(errEl, "hidden");
    }
  }

  function showApp() {
    addClass($("login-view"), "hidden");
    removeClass($("app-views"), "hidden");
    removeClass($("menu-toggle"), "hidden");
    switchView("home");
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

  function updatePill(state) {
    var pill = $("conn-pill");
    var txt = $("conn-pill-text");
    if (!pill || !txt) return;
    if (state === "CONNECTED") {
      pill.className = "status-pill is-connected";
      txt.innerHTML = "Connected";
    } else if (state === "CONNECTING" || state === "RECONNECTING") {
      pill.className = "status-pill is-connecting";
      txt.innerHTML = state === "CONNECTING" ? "Connecting..." : "Reconnecting...";
    } else {
      pill.className = "status-pill is-disconnected";
      txt.innerHTML = "Disconnected";
    }
  }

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

  function renderChatContainer(elId, msgs) {
    var el = $(elId);
    if (!el) return;
    var html = "";
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i];
      var isUser = m.source === "dashboard_text" || m.source === "dashboard_voice" || m.source === "quick_action" || m.source === "minecraft_chat";
      html += '<div class="bubble-row">'
        + '<div class="bubble ' + (isUser ? "bubble-user" : "bubble-bot") + '">'
        + '<div class="bubble-meta">' + escapeHtml(m.sender || "") + " · " + escapeHtml(formatTime(m.time)) + "</div>"
        + "<div>" + escapeHtml(m.text || "") + "</div>"
        + "</div></div>";
    }
    var nearBottom = el.scrollHeight - el.scrollTop <= el.clientHeight + 50;
    el.innerHTML = html || '<div class="muted small" style="padding:8px;">Say hey or tap a Quick Control from the menu.</div>';
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }

  function renderStatus(data) {
    if (!data) return;
    var mc = data.minecraft || {};
    var svc = data.service || {};
    var ai = data.ai || {};
    var diag = ai.diagnostics || {};
    var state = mc.state || "DISCONNECTED";

    updatePill(state);

    // Show 5-second notch popup ONLY when transitioning into CONNECTED
    if (state === "CONNECTED" && lastMcState !== null && lastMcState !== "CONNECTED") {
      showNotch("Connected \u2713");
    }
    lastMcState = state;

    // Seed form ONLY from localStorage first; fallback to server env if localStorage empty
    if (!loadServerLocal() && mc.host) {
      var fromEnv = {
        serverName: mc.serverName || "Aternos Server",
        host: mc.host,
        port: mc.port || 25565,
        botName: mc.botName || "AI_Buddy",
        version: mc.version || "1.20.4"
      };
      populateServerForm(fromEnv);
    }

    // AI status line
    var aiText = "AI: ";
    if (!ai.providers || !ai.providers.length) {
      aiText += "no API key set in Render";
    } else if (diag.lastError) {
      aiText += "error — " + diag.lastError;
    } else if (diag.lastProvider) {
      aiText += "ready (" + diag.lastProvider + ")";
    } else {
      aiText += "ready (" + ai.providers[0].model + ")";
    }
    setText("ai-status", aiText);
    setText("ai-status-full", aiText);

    // Chat views
    var msgs = data.chat || [];
    renderChatContainer("chat-log", msgs);
    renderChatContainer("chat-log-full", msgs);

    // Logs view
    setText("logs-meta", "RAM: " + (svc.rssMB != null ? svc.rssMB + " MB" : "—") + " · Updated: " + formatTime(svc.lastUpdate));
    var logsEl = $("logs-list");
    var logs = data.logs || [];
    if (!logs.length) {
      logsEl.innerHTML = '<div class="muted small">No logs yet.</div>';
    } else {
      var lHtml = "";
      for (var i = logs.length - 1; i >= 0; i--) {
        lHtml += '<div class="log-item"><strong>[' + escapeHtml(logs[i].source || "app") + "]</strong> "
          + escapeHtml(logs[i].message || "") + ' <span class="muted">(' + escapeHtml(formatTime(logs[i].time)) + ")</span></div>";
      }
      logsEl.innerHTML = lHtml;
    }

    // Alerts
    var alertsEl = $("alerts-list");
    var alerts = data.alerts || [];
    if (!alerts.length) {
      alertsEl.innerHTML = "No alerts.";
    } else {
      var aHtml = "";
      for (var j = 0; j < alerts.length; j++) {
        aHtml += '<div class="log-item"><strong>[' + escapeHtml(alerts[j].category || "info") + "]</strong> "
          + escapeHtml(alerts[j].message || "") + " (" + escapeHtml(formatTime(alerts[j].time)) + ")</div>";
      }
      alertsEl.innerHTML = aHtml;
    }

    // Saved Locations & Memory line
    var locs = data.locations || {};
    var locKeys = Object.keys(locs);
    var locsEl = $("saved-locs-list");
    if (!locKeys.length) {
      locsEl.innerHTML = "None saved yet.";
    } else {
      var locHtml = "";
      for (var k = 0; k < locKeys.length; k++) {
        var l = locs[locKeys[k]];
        locHtml += '<div class="log-item"><strong>' + escapeHtml(l.name) + "</strong>: "
          + escapeHtml(l.x + ", " + l.y + ", " + l.z) + " (" + escapeHtml(l.dimension || "overworld") + ")</div>";
      }
      locsEl.innerHTML = locHtml;
    }
    var mem = data.memory || {};
    setText("mem-summary-line", "Memory: " + (mem.status || "—") + (mem.lastSuccessfulCommitAt ? " · Last commit " + formatTime(mem.lastSuccessfulCommitAt) : ""));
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

  function sendCommand(text, source, feedbackId) {
    var clean = String(text || "").replace(/^\s+|\s+$/g, "");
    if (!clean) return;
    xhrJson("POST", "/command", { text: clean, source: source || "dashboard_text" }, function (status, data) {
      if (status === 401) {
        showLogin();
        return;
      }
      if (feedbackId && $(feedbackId)) {
        $(feedbackId).innerHTML = escapeHtml(data && data.reply ? data.reply : "Sent.");
        removeClass($(feedbackId), "hidden");
      }
      fetchStatus();
    });
  }

  function initVoiceFor(btnId, inputId) {
    var btn = $(btnId);
    if (!btn) return;
    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      btn.disabled = true;
      btn.title = "Voice not supported";
      var vs = $("voice-status");
      if (vs) {
        vs.innerHTML = "Voice not supported in this browser; text chat works fine.";
        removeClass(vs, "hidden");
      }
      return;
    }
    btn.onclick = function () {
      if (listening && recognition) {
        recognition.stop();
        return;
      }
      recognition = new SpeechRec();
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.lang = $("voice-lang") ? $("voice-lang").value : "en-IN";
      recognition.onstart = function () {
        listening = true;
        btn.innerHTML = "&#9632;";
      };
      recognition.onend = function () {
        listening = false;
        btn.innerHTML = "&#127908;";
      };
      recognition.onresult = function (e) {
        var t = e.results && e.results[0] && e.results[0][0] ? e.results[0][0].transcript : "";
        if (t && $(inputId)) {
          $(inputId).value = t;
          var vs = $("voice-status");
          if (vs) {
            vs.innerHTML = "Review transcript and tap Send.";
            removeClass(vs, "hidden");
          }
        }
      };
      try {
        recognition.start();
      } catch (_e) {
        // ignore
      }
    };
  }

  function bindEvents() {
    // 3-dot menu
    $("menu-toggle").onclick = toggleMenu;
    $("menu-backdrop").onclick = closeMenu;

    var navItems = document.querySelectorAll(".menu-item[data-view]");
    for (var i = 0; i < navItems.length; i++) {
      (function (btn) {
        btn.onclick = function () {
          switchView(btn.getAttribute("data-view"));
        };
      })(navItems[i]);
    }

    var jumpBtns = document.querySelectorAll("[data-view-jump]");
    for (var j = 0; j < jumpBtns.length; j++) {
      (function (btn) {
        btn.onclick = function () {
          switchView(btn.getAttribute("data-view-jump"));
        };
      })(jumpBtns[j]);
    }

    // Theme & UI Preferences
    $("theme-toggle").onclick = function () {
      var nextTheme = getCurrentTheme() === "coffee" ? "beige" : "coffee";
      applyVisualPrefs(nextTheme, getCurrentUi());
    };
    $("pref-frozen").onclick = function () {
      applyVisualPrefs(getCurrentTheme(), "frozen");
    };
    $("pref-liquid").onclick = function () {
      applyVisualPrefs(getCurrentTheme(), "liquid");
    };

    // Auth
    $("login-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var pw = $("password-input").value;
      xhrJson("POST", "/auth/login", { password: pw }, function (status, data) {
        if (status === 200 && data && data.ok) {
          $("password-input").value = "";
          showApp();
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

    // Auto-save server form inputs to localStorage on typing
    var srvIds = ["srv-name", "srv-host", "srv-port", "srv-bot", "srv-ver"];
    for (var s = 0; s < srvIds.length; s++) {
      var inp = $(srvIds[s]);
      if (inp) {
        inp.oninput = function () {
          saveServerLocal(readServerForm());
        };
      }
    }

    $("server-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var payload = readServerForm();
      saveServerLocal(payload);
      var msgEl = $("srv-msg");
      if (!payload.host) {
        msgEl.innerHTML = "Please enter a Server IP / Host.";
        removeClass(msgEl, "hidden");
        return false;
      }
      updatePill("CONNECTING");
      xhrJson("POST", "/server/connect", payload, function (status, data) {
        if (status === 200 && data && data.ok) {
          msgEl.innerHTML = "Saved locally. Connecting to " + escapeHtml(payload.host + ":" + payload.port) + "...";
          removeClass(msgEl, "hidden");
          fetchStatus();
        } else {
          msgEl.innerHTML = escapeHtml(data && data.error ? data.error : "Connection request failed.");
          removeClass(msgEl, "hidden");
          updatePill("DISCONNECTED");
        }
      });
      return false;
    };

    $("srv-disconnect-btn").onclick = function () {
      xhrJson("POST", "/server/disconnect", {}, function () {
        var msgEl = $("srv-msg");
        msgEl.innerHTML = "Disconnected.";
        removeClass(msgEl, "hidden");
        updatePill("DISCONNECTED");
        fetchStatus();
      });
    };

    // Chat forms (Home + Full Chat view)
    $("chat-form").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var v = $("chat-input").value;
      if (v) {
        $("chat-input").value = "";
        sendCommand(v, "dashboard_text");
      }
      return false;
    };

    $("chat-form-full").onsubmit = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var v = $("chat-input-full").value;
      if (v) {
        $("chat-input-full").value = "";
        sendCommand(v, "dashboard_text");
      }
      return false;
    };

    // Quick Controls
    var qBtns = document.querySelectorAll("[data-cmd]");
    for (var q = 0; q < qBtns.length; q++) {
      (function (btn) {
        btn.onclick = function () {
          sendCommand(btn.getAttribute("data-cmd"), "quick_action", "qc-feedback");
        };
      })(qBtns[q]);
    }

    $("sync-now-btn").onclick = function () {
      xhrJson("POST", "/memory/sync", {}, function () {
        fetchStatus();
      });
    };
  }

  function init() {
    applyVisualPrefs(storageGet(KEY_THEME, "beige"), storageGet(KEY_UI, "frozen"));
    var localSrv = loadServerLocal();
    if (localSrv) populateServerForm(localSrv);

    bindEvents();
    initVoiceFor("voice-btn", "chat-input");
    initVoiceFor("voice-btn-full", "chat-input-full");

    xhrJson("GET", "/auth/check", null, function (status, data) {
      if (status === 200 && data && data.authenticated) {
        showApp();
      } else if (data && !data.configured) {
        showLogin("DASHBOARD_PASSWORD is not configured on Render yet.");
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