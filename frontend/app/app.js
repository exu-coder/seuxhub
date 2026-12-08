/* ============================================================
   Seuxhub — Match & Call
   Vanilla JS. Same-origin API; optional window.SEUX_API_BASE only.
============================================================ */
(() => {
  "use strict";

  const TOKEN_KEY = "seux_app_token";
  const API_BASE = String(window.SEUX_API_BASE || "").replace(/\/+$/, "");
  const RING_TIMEOUT_MS = 45000;
  const SIGNAL_POLL_MS = 700;
  const SESSION_POLL_MS = 1500;
  const CHAT_POLL_MS = 4000;

  const $ = (id) => document.getElementById(id);

  const state = {
    token: readStoredToken(),
    user: null,
    creators: [],
    creatorsState: "idle", // idle | loading | ready | error
    creatorsMessage: "",
    wallet: null,
    query: "",
    sort: "recommended",
    chat: null,
    call: null,
    confirmCreator: null,
    confirmTrigger: null,
    isCreator: false,
    imagePriceDefault: 0,
  };

  /* ============================================================
     Utilities
  ============================================================ */

  function readStoredToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function storeToken(token) {
    state.token = token || "";
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (_) {
      /* Storage may be unavailable in private contexts. */
    }
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeImageUrl(value) {
    const url = String(value == null ? "" : value).trim();
    if (!url) return "";
    if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url)) return url;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith("/") && !url.startsWith("//")) return url;
    if (/^\.{0,2}\//.test(url)) return url;
    return "";
  }

  function initialOf(name) {
    const chars = Array.from(String(name || "").trim());
    return (chars[0] || "S").toUpperCase();
  }

  function toneFor(seed) {
    const str = String(seed == null ? "" : seed);
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return (hash % 5) + 1;
  }

  function toNumber(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function formatNumber(value) {
    const n = toNumber(value, 0);
    try {
      return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
    } catch (_) {
      return String(n);
    }
  }

  function tokenText(value, suffix) {
    const n = toNumber(value, 0);
    const word = n === 1 ? "token" : "tokens";
    return formatNumber(n) + " " + word + (suffix ? " " + suffix : "");
  }

  function formatDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(toNumber(totalSeconds, 0)));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const mm = h > 0 ? String(m).padStart(2, "0") : String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return h > 0 ? h + ":" + mm + ":" + ss : mm + ":" + ss;
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  function parseDateMs(value) {
    if (!value) return 0;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  function firstName(name) {
    return String(name || "Creator").trim().split(/\s+/)[0] || "Creator";
  }

  function errorMessage(err, fallback) {
    if (!err) return fallback || "Something went wrong. Please try again.";
    if (err.status === 0) {
      return "Could not reach Seuxhub. Check your connection and try again.";
    }
    if (err.status === 401) {
      return "Your session has expired. Please log in again.";
    }
    if (err.status === 402) {
      return err.message || "Not enough tokens for this action.";
    }
    if (err.status === 403) {
      return err.message || "This action is not available for your account.";
    }
    if (err.status === 404) {
      return err.message || "That creator is no longer available.";
    }
    if (err.status === 429) {
      return "Too many requests. Please wait a moment and try again.";
    }
    return err.message || fallback || "Something went wrong. Please try again.";
  }

  function authErrorMessage(err, fallback) {
    if (!err) return fallback || "Something went wrong. Please try again.";
    if (err.status === 0) {
      return "Could not reach Seuxhub. Check your connection and try again.";
    }
    if (err.status === 429) {
      return "Too many attempts. Please wait a moment and try again.";
    }
    return err.message || fallback || "Something went wrong. Please try again.";
  }

  function setFormMsg(node, text, type) {
    if (!node) return;
    node.textContent = text || "";
    node.className = "form-msg" + (type ? " is-" + type : "");
  }

  function syncOverlayState() {
    const ageGate = $("ageGate");
    const ageGateOpen = Boolean(ageGate && !ageGate.hidden);
    const overlayOpen =
      ageGateOpen ||
      !$("callScreen").hidden ||
      !$("chatDrawer").hidden ||
      !$("confirmModal").hidden;
    document.body.classList.toggle("is-locked", overlayOpen);
    const app = $("appScreen");
    if (!app.hidden) app.inert = overlayOpen;
    const auth = $("authScreen");
    if (auth && !auth.hidden) auth.inert = overlayOpen;
    const skipLink = document.querySelector(".skip-link");
    if (skipLink) skipLink.inert = overlayOpen;
  }

  /* ============================================================
     18+ age confirmation
     ============================================================ */

  function hasAgeConsent() {
    try {
      const raw = localStorage.getItem(AGE_KEY);
      if (!raw) return false;
      if (raw === "1" || raw === "accepted") return true;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.accepted === true);
    } catch (_) {
      return false;
    }
  }

  function showAgeGate() {
    const gate = $("ageGate");
    if (!gate) return;
    gate.hidden = false;
    syncOverlayState();
    setTimeout(() => {
      if (gate.hidden) return;
      const target = $("ageGateConfirm");
      if (target) target.focus();
    }, 40);
  }

  function hideAgeGate() {
    const gate = $("ageGate");
    if (!gate) return;
    gate.hidden = true;
    syncOverlayState();
  }

  function confirmAgeGate() {
    let persisted = false;
    try {
      localStorage.setItem(
        AGE_KEY,
        JSON.stringify({ accepted: true, acceptedAt: new Date().toISOString() })
      );
      persisted = hasAgeConsent();
    } catch (_) { /* storage may be unavailable */ }
    hideAgeGate();
    if (persisted) {
      toast("Welcome in. Conversations are for adults.", "success");
    } else {
      // Explicit confirmation still opens this session; don't claim it was saved.
      toast("Welcome in. Your confirmation can't be saved for next time.", "info", 6000);
    }
    setTimeout(() => {
      if (!$("appScreen").hidden) {
        const home = $("homeLink");
        if (home) home.focus();
      } else {
        const email = $("loginForm") && $("loginForm").elements.email;
        if (email) email.focus();
      }
    }, 40);
  }

  function leaveAgeGate() {
    // No app content is exposed to anyone who can't confirm they are an adult.
    window.location.replace("https://www.google.com/");
  }

  function renderAvatar(node, name, avatar, seed) {
    if (!node) return;
    node.classList.remove("is-broken");
    node.textContent = "";
    node.dataset.tone = String(toneFor(seed == null ? name : seed));
    const src = safeImageUrl(avatar);
    if (src) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener(
        "error",
        () => {
          node.classList.add("is-broken");
          img.remove();
        },
        { once: true }
      );
      img.src = src;
      node.appendChild(img);
    }
    node.appendChild(document.createTextNode(initialOf(name)));
  }

  function avatarHTML(name, avatar, className, seed) {
    const initial = esc(initialOf(name));
    const tone = toneFor(seed == null ? name : seed);
    const src = safeImageUrl(avatar);
    return (
      '<span class="avatar ' +
      className +
      '" data-tone="' +
      tone +
      '" data-initial="' +
      initial +
      '" aria-hidden="true">' +
      (src ? '<img src="' + esc(src) + '" alt="" loading="lazy" />' : "") +
      initial +
      "</span>"
    );
  }

  const ICONS = {
    check:
      '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>',
    pin:
      '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
    video:
      '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="6" width="13" height="12" rx="2"/><path d="m15 10 7-4v12l-7-4z"/></svg>',
    chat:
      '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  };

  /* ============================================================
     API
  ============================================================ */

  async function api(path, options) {
    const opts = options || {};
    const method = opts.method || "GET";
    const headers = { Accept: "application/json" };
    const token = opts.auth === false ? "" : state.token;
    if (token) headers.Authorization = "Bearer " + token;

    let body;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      Number.isFinite(opts.timeout) ? opts.timeout : 20000
    );

    let response;
    try {
      response = await fetch(API_BASE + path, {
        method,
        headers,
        body,
        signal: controller.signal,
        cache: "no-store",
      });
    } catch (err) {
      clearTimeout(timeout);
      const networkError = new Error(
        err && err.name === "AbortError"
          ? "The request timed out. Please try again."
          : "Could not reach Seuxhub. Check your connection."
      );
      networkError.status = 0;
      networkError.cause = err;
      throw networkError;
    }
    clearTimeout(timeout);

    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }

    if (!response.ok || (data && data.ok === false)) {
      const message =
        (data && (data.message || data.error)) ||
        (response.status === 401
          ? "Please log in again."
          : "Request failed (" + response.status + ")");
      const apiError = new Error(message);
      apiError.status = response.status;
      apiError.code = data && data.error;
      apiError.data = data;
      throw apiError;
    }

    return data || { ok: true, data: null };
  }

  /* ============================================================
     Toasts
  ============================================================ */

  function toast(message, type, duration) {
    if (!message) return;
    const region = $("toasts");
    const node = document.createElement("div");
    node.className = "toast toast--" + (type || "info");
    node.innerHTML =
      '<span class="toast-dot" aria-hidden="true"></span><span class="toast-text"></span>';
    node.querySelector(".toast-text").textContent = message;
    node.addEventListener("click", () => removeToast(node));
    region.appendChild(node);

    const ms = Number.isFinite(duration) ? duration : 4800;
    setTimeout(() => removeToast(node), ms);
  }

  function removeToast(node) {
    if (!node || !node.parentNode) return;
    node.classList.add("is-hiding");
    setTimeout(() => {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 220);
  }

  /* ============================================================
     Auth views
  ============================================================ */

  function setSkipTarget(mode) {
    const link = document.querySelector(".skip-link");
    if (!link) return;
    if (mode === "app") {
      link.href = "#main";
      link.textContent = "Skip to content";
    } else {
      link.href = "#loginForm";
      link.textContent = "Skip to login";
    }
  }

  function showAuth(focusEmail) {
    $("authScreen").hidden = false;
    $("appScreen").hidden = true;
    $("appScreen").inert = false;
    syncOverlayState();
    setSkipTarget("auth");
    closeUserMenu();
    if (focusEmail) {
      setTimeout(() => {
        const email = $("loginForm") && $("loginForm").elements.email;
        if (email) email.focus();
      }, 30);
    }
  }

  function showApp() {
    $("authScreen").hidden = true;
    $("appScreen").hidden = false;
    syncOverlayState();
    setSkipTarget("app");
  }

  function renderUser() {
    const user = state.user || {};
    const name = user.name || (user.email ? String(user.email).split("@")[0] : "You");
    const email = user.email || "Signed in";

    renderAvatar($("userAvatar"), name, user.avatar, user.id || name);
    renderAvatar($("menuAvatar"), name, user.avatar, user.id || name);

    $("userChipName").textContent = firstName(name);
    $("menuName").textContent = name;
    $("menuEmail").textContent = email;

    if (state.wallet == null && Number.isFinite(Number(user.tokens))) {
      state.wallet = Number(user.tokens);
    }
    updateWalletUI();
  }

  function updateWalletUI() {
    const text = state.wallet == null ? "—" : formatNumber(state.wallet);
    $("walletBalance").textContent = text;
    $("menuWalletBalance").textContent = text;
    $("walletBalance").setAttribute(
      "aria-label",
      state.wallet == null ? "Token balance loading" : tokenText(state.wallet)
    );
  }

  function activateTab(tab, focusPanel) {
    const isLogin = tab !== "register";
    $("tabLogin").classList.toggle("is-active", isLogin);
    $("tabRegister").classList.toggle("is-active", !isLogin);
    $("tabLogin").setAttribute("aria-selected", String(isLogin));
    $("tabRegister").setAttribute("aria-selected", String(!isLogin));
    $("tabLogin").tabIndex = isLogin ? 0 : -1;
    $("tabRegister").tabIndex = isLogin ? -1 : 0;
    $("loginPanel").hidden = !isLogin;
    $("registerPanel").hidden = isLogin;

    const title = $("authTitle");
    if (title) title.textContent = isLogin ? "Step inside." : "Make your entrance.";
    const eyebrow = document.querySelector(".auth-card-head .eyebrow");
    if (eyebrow) eyebrow.textContent = isLogin ? "Welcome back" : "New here?";
    setFormMsg($("loginMsg"), "");
    setFormMsg($("registerMsg"), "");
    if (focusPanel) {
      const form = isLogin ? $("loginForm") : $("registerForm");
      if (form) {
        const first = form.querySelector("input, select");
        if (first) setTimeout(() => first.focus(), 20);
      }
    }
  }

  function subscribeAuthSuccess(payload) {
    const data = (payload && payload.data) || {};
    const token = data.token || "";
    const user = data.user || data;
    if (!token) {
      throw new Error(
        "Your account was created, but no session was returned. Please log in."
      );
    }
    storeToken(token);
    state.user = user && user.id ? user : { id: user.id, name: user.name, email: user.email };
    state.wallet = Number.isFinite(Number(user.tokens)) ? Number(user.tokens) : null;
  }

  async function afterAuth() {
    renderUser();
    showApp();
    $("loginForm").reset();
    $("registerForm").reset();
    setFormMsg($("loginMsg"), "");
    setFormMsg($("registerMsg"), "");
    await Promise.allSettled([loadCreators(), loadWallet({ silent: true }), loadCreatorStatus()]);
    await loadActiveCall();
  }

  function clearSessionState() {
    abortActiveCall();
    closeChat({ restoreFocus: false });
    closeConfirm({ restoreFocus: false });
    closeUserMenu();
    storeToken("");
    state.user = null;
    state.creators = [];
    state.creatorsState = "idle";
    state.creatorsMessage = "";
    state.wallet = null;
    state.query = "";
    state.sort = "recommended";
    $("searchInput").value = "";
    $("sortSelect").value = "recommended";
    $("creatorGrid").innerHTML = "";
    $("creatorGrid").hidden = true;
    $("gridLoading").hidden = true;
    $("gridError").hidden = true;
    $("emptyState").hidden = true;
    $("creatorCount").textContent = "—";
    updateWalletUI();
  }

  function handleAuthExpired() {
    if (!state.token && !state.user) return;
    clearSessionState();
    showAuth(false);
    toast("Your session expired. Please log in again.", "info", 6000);
  }

  async function loadMe() {
    const res = await api("/api/users/me");
    state.user = res.data || res.user || {};
  }

  /* ============================================================
     User menu
  ============================================================ */

  function openUserMenu() {
    const menu = $("userMenu");
    menu.hidden = false;
    $("userMenuBtn").setAttribute("aria-expanded", "true");
  }

  function closeUserMenu() {
    const menu = $("userMenu");
    if (!menu) return;
    menu.hidden = true;
    const button = $("userMenuBtn");
    if (button) button.setAttribute("aria-expanded", "false");
  }

  function toggleUserMenu() {
    if ($("userMenu").hidden) openUserMenu();
    else closeUserMenu();
  }

  /* ============================================================
     Discover
  ============================================================ */

  const busyLabels = new WeakMap();

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (!busyLabels.has(button)) busyLabels.set(button, button.innerHTML);
      button.disabled = true;
      button.classList.add("is-busy");
      if (label) button.textContent = label;
    } else {
      const previous = busyLabels.get(button);
      if (previous != null) button.innerHTML = previous;
      button.disabled = false;
      button.classList.remove("is-busy");
    }
  }

  function toBool(value) {
    if (value === true || value === 1 || value === "1" || value === "true") return true;
    return false;
  }

  function normalizeCreator(raw) {
    const creator = raw || {};
    const chatPrice = toNumber(creator.chatPrice, 0);
    const rawChatFlag = creator.chatPricingEnabled;
    const chatPricingEnabled =
      rawChatFlag === undefined || rawChatFlag === null
        ? chatPrice > 0
        : toBool(rawChatFlag);
    return {
      id: String(creator.id == null ? "" : creator.id),
      name: creator.name || "Creator",
      avatar: creator.avatar || null,
      bio: creator.bio || "",
      country: creator.country || "",
      callRatePerMinute: toNumber(creator.callRatePerMinute, 0),
      chatPrice,
      chatPricingEnabled,
    };
  }

  function chatPriceLabel(creator) {
    if (creator.chatPricingEnabled && creator.chatPrice > 0) {
      return tokenText(creator.chatPrice);
    }
    return "Free";
  }

  function rateLabel(rate) {
    return rate > 0 ? tokenText(rate, "/ min") : "Free";
  }

  function creatorCardHTML(creator) {
    const name = creator.name;
    const rate = creator.callRatePerMinute;
    const paidChat = creator.chatPricingEnabled && creator.chatPrice > 0;
    const rateChip =
      rate > 0
        ? esc(formatNumber(rate)) +
          " <span>" + (toNumber(rate, 0) === 1 ? "token" : "tokens") + "/min</span>"
        : "Free <span>call</span>";
    const chatPill = paidChat
      ? '<span class="pill pill--chat">' +
        ICONS.chat +
        esc(tokenText(creator.chatPrice, "to chat")) +
        "</span>"
      : '<span class="pill pill--muted">' + ICONS.chat + "Free chat</span>";
    const callPill =
      rate > 0
        ? '<span class="pill pill--call">' +
          ICONS.video +
          esc(tokenText(rate, "/ min")) +
          "</span>"
        : '<span class="pill pill--call">' + ICONS.video + "Free video call</span>";

    return (
      '<article class="creator-card" data-creator-id="' +
      esc(creator.id) +
      '">' +
      '<div class="creator-media">' +
      avatarHTML(name, creator.avatar, "avatar--card", creator.id || name) +
      '<span class="verified-chip">' +
      ICONS.check +
      "Verified</span>" +
      '<span class="rate-chip">' +
      rateChip +
      "</span>" +
      "</div>" +
      '<div class="creator-body">' +
      '<div class="creator-title-row">' +
      '<h3 class="creator-name" title="' +
      esc(name) +
      '">' +
      esc(name) +
      "</h3>" +
      '<span class="creator-country">' +
      ICONS.pin +
      esc(creator.country || "Worldwide") +
      "</span>" +
      "</div>" +
      '<p class="creator-bio">' +
      esc(creator.bio || "A new conversation is waiting.") +
      "</p>" +
      '<div class="creator-pills">' +
      callPill +
      chatPill +
      "</div>" +
      '<div class="creator-actions">' +
      '<button class="card-btn card-btn--call" type="button" data-action="call" data-id="' +
      esc(creator.id) +
      '" aria-label="Start a video call with ' +
      esc(name) +
      '">' +
      ICONS.video +
      "Call</button>" +
      '<button class="card-btn card-btn--chat" type="button" data-action="chat" data-id="' +
      esc(creator.id) +
      '" aria-label="Chat with ' +
      esc(name) +
      '">' +
      ICONS.chat +
      "Message</button>" +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  function showGridLoading() {
    $("gridLoading").hidden = false;
    $("creatorGrid").hidden = true;
    $("gridError").hidden = true;
    $("emptyState").hidden = true;
    $("creatorCount").textContent = "—";
  }

  function showGridError(text) {
    $("gridLoading").hidden = true;
    $("creatorGrid").hidden = true;
    $("emptyState").hidden = true;
    $("gridError").hidden = false;
    $("gridErrorText").textContent = text;
    $("creatorCount").textContent = "—";
  }

  function visibleCreators() {
    const query = state.query.trim().toLowerCase();
    let list = state.creators.slice();

    if (query) {
      list = list.filter((creator) => {
        const haystack = [creator.name, creator.country, creator.bio]
          .join(" ")
          .toLowerCase();
        return haystack.includes(query);
      });
    }

    if (state.sort === "price") {
      list.sort((a, b) => a.callRatePerMinute - b.callRatePerMinute);
    } else if (state.sort === "chat") {
      list.sort((a, b) => {
        const aFree = !(a.chatPricingEnabled && a.chatPrice > 0);
        const bFree = !(b.chatPricingEnabled && b.chatPrice > 0);
        if (aFree !== bFree) return aFree ? -1 : 1;
        return a.chatPrice - b.chatPrice;
      });
    } else if (state.sort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }

    return list;
  }

  function renderCreators() {
    if (state.creatorsState === "loading") {
      showGridLoading();
      return;
    }
    if (state.creatorsState === "error") return;

    const list = visibleCreators();
    $("gridLoading").hidden = true;
    $("gridError").hidden = true;
    $("creatorCount").textContent =
      state.creators.length > 0 ? formatNumber(state.creators.length) : "0";

    if (!list.length) {
      $("creatorGrid").innerHTML = "";
      $("creatorGrid").hidden = true;
      $("emptyState").hidden = false;

      if (state.query.trim()) {
        $("emptyTitle").textContent = "No matches found.";
        $("emptyText").textContent =
          'No creators match “' + state.query.trim() + '”. Try a different name or country.';
        $("emptyClearBtn").hidden = false;
      } else {
        $("emptyTitle").textContent = "No creators to call right now.";
        $("emptyText").textContent =
          state.creatorsMessage ||
          "New verified creators appear here as they come online. Check back in a moment.";
        $("emptyClearBtn").hidden = true;
      }
      return;
    }

    $("emptyState").hidden = true;
    $("creatorGrid").hidden = false;
    $("creatorGrid").innerHTML = list.map(creatorCardHTML).join("");
  }

  async function loadCreators() {
    state.creatorsState = "loading";
    showGridLoading();
    try {
      const res = await api("/api/match/list?limit=50");
      const rawList = Array.isArray(res.data) ? res.data : [];
      const seen = new Set();
      state.creators = rawList
        .map(normalizeCreator)
        .filter((creator) => {
          if (!creator.id || seen.has(creator.id)) return false;
          seen.add(creator.id);
          return true;
        });
      state.creatorsMessage = res.message || "";
      state.creatorsState = "ready";
      renderCreators();
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      state.creatorsState = "error";
      showGridError(
        errorMessage(err, "We could not load creators. Check your connection and try again.")
      );
    }
  }

  async function loadWallet(options) {
    const opts = options || {};
    if (!state.token) return;
    try {
      const res = await api("/api/wallet");
      state.wallet = toNumber(res.data && res.data.tokens, 0);
      updateWalletUI();
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      if (!opts.silent) {
        updateWalletUI();
      }
    }
  }

  async function surpriseMe() {
    const button = $("matchBtn");
    if (button.disabled) return;
    setBusy(button, true, "Finding…");
    try {
      const res = await api("/api/match/random");
      if (!res.data) {
        toast(res.message || "No creators are available right now.", "info");
        return;
      }
      openConfirm(normalizeCreator(res.data), button);
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      toast(errorMessage(err, "We could not find a match right now."), "error");
    } finally {
      setBusy(button, false);
    }
  }

  /* ============================================================
     Call confirmation
  ============================================================ */

  function openConfirm(creator, trigger) {
    if (!creator || !creator.id) {
      toast("That creator is no longer available.", "error");
      return;
    }
    if (state.call) {
      toast("A call is already in progress.", "info");
      return;
    }

    state.confirmCreator = creator;
    state.confirmTrigger = trigger || document.activeElement;

    const rate = creator.callRatePerMinute;
    const paidChat = creator.chatPricingEnabled && creator.chatPrice > 0;

    renderAvatar($("confirmAvatar"), creator.name, creator.avatar, creator.id);
    $("confirmTitle").textContent = "Call " + firstName(creator.name);
    $("confirmMeta").textContent =
      (creator.country || "Verified creator") + " · Video & chat";
    $("confirmRate").textContent = rate > 0 ? rateLabel(rate) : "Free";
    $("confirmChat").textContent = paidChat
      ? tokenText(creator.chatPrice, "to start")
      : "Free";
    $("confirmBalance").textContent =
      state.wallet == null ? "—" : tokenText(state.wallet);

    const warning = $("confirmWarning");
    const lowBalance = state.wallet != null && rate > 0 && state.wallet < rate;
    if (lowBalance) {
      warning.hidden = false;
      warning.classList.remove("is-ok");
      warning.textContent =
        "Your balance is below the first minute price. You need at least " +
        tokenText(rate, "to start this call.");
      $("confirmStart").disabled = true;
    } else {
      $("confirmStart").disabled = false;
      if (rate === 0) {
        warning.hidden = false;
        warning.classList.add("is-ok");
        warning.textContent = "This creator offers free video calls.";
      } else {
        warning.hidden = true;
        warning.classList.remove("is-ok");
        warning.textContent = "";
      }
    }

    $("confirmError").hidden = true;
    $("confirmError").textContent = "";
    $("confirmModal").hidden = false;
    syncOverlayState();
    setTimeout(() => {
      if ($("confirmModal").hidden) return;
      const target = $("confirmStart").disabled ? $("confirmClose") : $("confirmStart");
      target.focus();
    }, 40);
  }

  function closeConfirm(options) {
    const opts = options || {};
    if ($("confirmModal").hidden) return;
    $("confirmModal").hidden = true;
    $("confirmError").hidden = true;
    const trigger = state.confirmTrigger;
    state.confirmCreator = null;
    state.confirmTrigger = null;
    $("confirmStart").disabled = false;
    syncOverlayState();
    if (opts.restoreFocus !== false && trigger && trigger.isConnected) {
      setTimeout(() => trigger.focus(), 20);
    }
  }

  async function startOutgoingCall(creator) {
    if (!creator) return;
    if (state.call) {
      toast("A call is already in progress.", "info");
      return;
    }

    const startButton = $("confirmStart");
    const closeButton = $("confirmClose");
    const cancelButton = $("confirmCancel");
    setFormMsg($("confirmError"), "", "");
    $("confirmError").hidden = true;
    setBusy(startButton, true, "Starting…");
    closeButton.disabled = true;
    cancelButton.disabled = true;

    try {
      const res = await api("/api/call/invite", {
        method: "POST",
        body: { creatorId: creator.id },
      });
      const session = res.data;
      if (!session || !session.id) {
        throw new Error("The call could not be started. Please try again.");
      }

      const trigger = state.confirmTrigger;
      closeConfirm({ restoreFocus: false });
      const call = createCall(session, "caller", creator, trigger);
      openCall(call, "outgoing");
      scheduleRingTimeout(call);
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      const message =
        err.status === 402
          ? err.message ||
            "Not enough tokens to start this call. Add tokens and try again."
          : errorMessage(err, "We could not start the call. Please try again.");
      $("confirmError").hidden = false;
      setFormMsg($("confirmError"), message, "error");
      if (err.status === 402) toast(message, "error");
    } finally {
      setBusy(startButton, false);
      closeButton.disabled = false;
      cancelButton.disabled = false;
    }
  }

  /* ============================================================
     Chat drawer
  ============================================================ */

  function openChat(creator, trigger) {
    if (!creator || !creator.id) {
      toast("That creator is no longer available.", "error");
      return;
    }
    if (state.call) {
      toast("End the video call before opening chat.", "info");
      return;
    }

    if (state.chat) closeChat({ restoreFocus: false });

    const opener = trigger || document.activeElement;
    const chat = {
      creator,
      messages: [],
      loading: true,
      initialised: false,
      sending: false,
      pollTimer: null,
      lastFocused: opener,
      signature: "",
    };
    state.chat = chat;

    const paid = creator.chatPricingEnabled && creator.chatPrice > 0;
    renderAvatar($("chatAvatar"), creator.name, creator.avatar, creator.id);
    $("chatTitle").textContent = creator.name;
    $("chatStatus").textContent =
      "Verified creator" + (creator.country ? " · " + creator.country : "");
    $("chatPriceBadge").textContent = paid
      ? tokenText(creator.chatPrice)
      : "Free chat";
    $("chatPriceBadge").className = "badge" + (paid ? " badge--paid" : "");
    $("chatWarning").hidden = true;
    $("chatError").hidden = true;
    $("chatError").textContent = "";
    $("chatLoading").hidden = false;
    $("chatEmpty").hidden = true;
    $("chatList").innerHTML = "";
    $("chatInput").value = "";
    resetComposer();
    $("chatInput").disabled = false;
    $("chatSend").disabled = true;
    $("chatDrawer").hidden = false;
    $("chatMessages").scrollTop = 0;
    autoGrowChat();
    syncOverlayState();

    setTimeout(() => {
      if (state.chat === chat) $("chatClose").focus();
    }, 40);

    loadChatMessages(chat, false).then(() => {
      if (state.chat === chat) scheduleChatPoll(chat);
    });
  }

  function closeChat(options) {
    const opts = options || {};
    const chat = state.chat;
    if (!chat) {
      if (!$("chatDrawer").hidden) {
        resetComposer();
        $("chatDrawer").hidden = true;
        $("chatError").hidden = true;
        $("chatError").textContent = "";
        $("chatWarning").hidden = true;
        $("chatList").innerHTML = "";
        syncOverlayState();
      }
      return;
    }
    if (chat.pollTimer) clearTimeout(chat.pollTimer);
    chat.pollTimer = null;
    state.chat = null;
    resetComposer();
    $("chatList").innerHTML = "";
    $("chatDrawer").hidden = true;
    $("chatError").hidden = true;
    $("chatError").textContent = "";
    $("chatWarning").hidden = true;
    $("chatInput").disabled = false;
    $("chatSend").disabled = true;
    syncOverlayState();
    if (opts.restoreFocus !== false && chat.lastFocused && chat.lastFocused.isConnected) {
      setTimeout(() => chat.lastFocused.focus(), 20);
    }
  }

  async function loadChatMessages(chat, quiet) {
    if (!chat || state.chat !== chat) return;
    try {
      const res = await api("/api/chat/messages/" + encodeURIComponent(chat.creator.id));
      if (state.chat !== chat) return;
      const raw = Array.isArray(res.data) ? res.data : [];
      const messages = raw.slice().sort((a, b) => {
        const aTime = parseDateMs(a.createdAt);
        const bTime = parseDateMs(b.createdAt);
        return aTime - bTime;
      });
      const signature = chatSignature(messages);
      chat.loading = false;
      chat.initialised = true;
      $("chatLoading").hidden = true;
      $("chatError").hidden = true;

      if (quiet && signature === chat.signature) return;

      const wasNearBottom = isChatNearBottom();
      const hadMessages = chat.messages.length > 0;
      chat.messages = messages;
      chat.signature = signature;
      renderChatMessages(chat, !hadMessages || wasNearBottom);
      updateChatWarning(chat);
    } catch (err) {
      if (state.chat !== chat) return;
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      if (quiet) return;
      chat.loading = false;
      $("chatLoading").hidden = true;
      $("chatEmpty").hidden = true;
      $("chatError").hidden = false;
      $("chatError").textContent = errorMessage(
        err,
        "Messages could not load. We will keep trying."
      );
    }
  }

  function scheduleChatPoll(chat) {
    if (!chat || state.chat !== chat) return;
    if (chat.pollTimer) clearTimeout(chat.pollTimer);
    chat.pollTimer = setTimeout(async () => {
      if (state.chat !== chat) return;
      await loadChatMessages(chat, true);
      if (state.chat === chat) scheduleChatPoll(chat);
    }, CHAT_POLL_MS);
  }

  function isChatNearBottom() {
    const container = $("chatMessages");
    return container.scrollHeight - container.scrollTop - container.clientHeight < 90;
  }

  function repairAudioDuration(audio) {
    if (!audio || audio.dataset.durationFixed === "1") return;
    // MediaRecorder blobs often report Infinity/NaN until the browser seeks.
    if (Number.isFinite(audio.duration)) return;
    audio.dataset.durationFixed = "1";
    const reset = () => {
      audio.removeEventListener("timeupdate", reset);
      if (Number.isFinite(audio.duration)) {
        try { audio.currentTime = 0; } catch (_) { /* noop */ }
      }
    };
    audio.addEventListener("timeupdate", reset);
    try { audio.currentTime = 1e7; } catch (_) { /* noop */ }
  }

  function installAudioDurationFix() {
    if (installAudioDurationFix.installed) return;
    installAudioDurationFix.installed = true;
    document.addEventListener(
      "loadedmetadata",
      (event) => {
        const target = event.target;
        if (target && String(target.tagName || "").toUpperCase() === "AUDIO") {
          repairAudioDuration(target);
        }
      },
      true
    );
  }

  // Custom voice player. Native <audio controls> renders a white/blue pill that
  // clashes with the chat bubbles, so keep the media element hidden and draw
  // our own play/pause, seek bar, and time label.
  function voicePlayerHTML(src) {
    return (
      '<div class="voice-player">' +
      '<audio class="msg-audio" preload="metadata" src="' + esc(src) + '"></audio>' +
      '<button type="button" class="voice-toggle" data-voice-toggle aria-label="Play voice message" aria-pressed="false">' +
      '<svg class="icon voice-icon voice-icon--play" aria-hidden="true" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>' +
      '<svg class="icon voice-icon voice-icon--pause" aria-hidden="true" viewBox="0 0 24 24"><path d="M7 5h4v14H7zm6 0h4v14h-4z"/></svg>' +
      "</button>" +
      '<input class="voice-seek" type="range" min="0" max="1" step="0.1" value="0" aria-label="Seek voice message" disabled>' +
      '<span class="voice-time" aria-hidden="true">0:00 / 0:00</span>' +
      "</div>"
    );
  }

  function syncVoicePlayer(player) {
    if (!player) return;
    const audio = player.querySelector("audio");
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const current = Number.isFinite(audio.currentTime) && audio.currentTime > 0
      ? (duration ? Math.min(audio.currentTime, duration) : 0)
      : 0;
    const seek = player.querySelector(".voice-seek");
    const time = player.querySelector(".voice-time");
    if (seek) {
      seek.disabled = !duration;
      seek.max = String(duration || 1);
      seek.value = String(current);
      seek.setAttribute(
        "aria-valuetext",
        formatRecordingTime(current * 1000) + " of " + formatRecordingTime(duration * 1000)
      );
    }
    if (time) time.textContent = formatRecordingTime(current * 1000) + " / " + formatRecordingTime(duration * 1000);
    player.classList.toggle("is-playing", !audio.paused);
    const toggle = player.querySelector("[data-voice-toggle]");
    if (toggle) {
      toggle.setAttribute("aria-pressed", audio.paused ? "false" : "true");
      toggle.setAttribute("aria-label", audio.paused ? "Play voice message" : "Pause voice message");
    }
  }

  function installVoicePlayers() {
    if (installVoicePlayers.installed) return;
    installVoicePlayers.installed = true;

    document.addEventListener("click", (event) => {
      const toggle = event.target && event.target.closest ? event.target.closest("[data-voice-toggle]") : null;
      if (!toggle) return;
      const player = toggle.closest(".voice-player");
      const audio = player && player.querySelector("audio");
      if (!audio) return;
      event.preventDefault();
      if (audio.paused) {
        document.querySelectorAll(".voice-player audio").forEach((other) => {
          if (other !== audio && !other.paused) other.pause();
        });
        const attempt = audio.play();
        if (attempt && attempt.catch) attempt.catch(() => syncVoicePlayer(player));
      } else {
        audio.pause();
      }
    });

    document.addEventListener("input", (event) => {
      const seek = event.target;
      if (!seek || !seek.classList || !seek.classList.contains("voice-seek")) return;
      const player = seek.closest(".voice-player");
      const audio = player && player.querySelector("audio");
      if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      audio.currentTime = Math.max(0, Math.min(audio.duration, Number(seek.value) || 0));
      syncVoicePlayer(player);
    });

    const syncFromEvent = (event) => {
      const audio = event.target;
      if (!audio || String(audio.tagName || "").toUpperCase() !== "AUDIO") return;
      const player = audio.closest ? audio.closest(".voice-player") : null;
      if (player) syncVoicePlayer(player);
    };
    ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "seeking", "seeked"].forEach((name) => {
      document.addEventListener(name, syncFromEvent, true);
    });
  }

  function safeAudioUrl(value) {
    const url = String(value == null ? "" : value).trim();
    if (!url) return "";
    if (/^data:audio\/(webm|ogg|mp3|mpeg|wav|mp4|x-m4a|x-wav);base64,/i.test(url)) return url;
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith("/") && !url.startsWith("//")) return url;
    return "";
  }

  function chatSignature(messages) {
    return (messages || [])
      .map((m) =>
        [
          String(m.id || ""),
          String(m.type || "text"),
          m.locked ? "locked" : "open",
          m.imagePrice == null ? "" : String(m.imagePrice),
          m.text ? String(m.text).length : 0,
        ].join(":")
      )
      .join("|");
  }

  function renderMessageBubble(message) {
    const type = String(message.type || "text").toLowerCase();
    const raw = message.text || "";
    const id = esc(message.id == null ? "" : message.id);

    if (type === "image") {
      if (message.locked) {
        const price = toNumber(message.imagePrice, 0);
        const priceLabel = price > 0 ? tokenText(price) : "Free to view";
        return (
          '<div class="msg-bubble msg-bubble--media msg-bubble--locked">' +
          '<div class="msg-image-locked">' +
          '<svg class="icon msg-lock-icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' +
          '<span class="msg-image-locked-title">Photo locked</span>' +
          '<span class="msg-image-locked-price">' +
          esc(priceLabel) +
          "</span>" +
          '<button type="button" class="msg-unlock-btn sx-u-btn sx-u-btn--primary sx-u-btn--compact" data-action="unlock-image" data-id="' +
          id +
          '"><span class="sx-u-btn__label">' +
          esc(price > 0 ? "Unlock for " + tokenText(price) : "View image") +
          '</span><span class="sx-u-btn__ink" aria-hidden="true"></span></button>' +
          "</div></div>"
        );
      }
      const src = safeImageUrl(raw);
      if (!src) {
        return '<div class="msg-bubble msg-bubble--media"><span class="msg-media-note">Image unavailable</span></div>';
      }
      return (
        '<div class="msg-bubble msg-bubble--media msg-bubble--image">' +
        '<a class="msg-image-link" href="' +
        esc(src) +
        '" target="_blank" rel="noopener noreferrer" aria-label="Open shared photo">' +
        '<img class="msg-image" src="' +
        esc(src) +
        '" alt="Shared photo" loading="lazy" decoding="async" /></a></div>'
      );
    }

    if (type === "voice" || type === "audio") {
      const src = safeAudioUrl(raw);
      if (!src) {
        return '<div class="msg-bubble msg-bubble--media"><span class="msg-media-note">Voice note unavailable</span></div>';
      }
      return (
        '<div class="msg-bubble msg-bubble--media msg-bubble--voice">' +
        voicePlayerHTML(src) +
        "</div>"
      );
    }

    return '<div class="msg-bubble">' + esc(raw) + "</div>";
  }

  function renderChatMessages(chat, scrollToBottom) {
    if (state.chat !== chat) return;
    const list = $("chatList");
    const myId = String((state.user && state.user.id) || "");
    const container = $("chatMessages");
    const prevScrollTop = container.scrollTop || 0;

    if (!chat.messages.length) {
      list.innerHTML = "";
      $("chatEmpty").hidden = false;
      $("chatEmptyTitle").textContent = "Say hello to " + firstName(chat.creator.name) + ".";
      $("chatEmptyText").textContent =
        chat.creator.chatPricingEnabled && chat.creator.chatPrice > 0
          ? "Starting this chat costs " + tokenText(chat.creator.chatPrice) + "."
          : "A friendly hello goes a long way.";
    } else {
      $("chatEmpty").hidden = true;
      list.innerHTML = chat.messages
        .map((message) => {
          const outgoing = String(message.from) === myId;
          return (
            '<div class="msg-row' +
            (outgoing ? " msg-row--out" : "") +
            '">' +
            renderMessageBubble(message) +
            '<span class="msg-time">' +
            esc(formatTime(message.createdAt)) +
            "</span></div>"
          );
        })
        .join("");
    }

    if (scrollToBottom) {
      requestAnimationFrame(() => {
        container.scrollTop = container.scrollHeight;
      });
    } else {
      // Preserve reading position while polling updates re-render messages.
      container.scrollTop = prevScrollTop;
    }
  }

  
function updateChatWarning(chat) {
    if (!chat || state.chat !== chat) return;
    const paid = chat.creator.chatPricingEnabled && chat.creator.chatPrice > 0;
    const show = paid && chat.messages.length === 0 && chat.initialised;
    $("chatWarning").hidden = !show;
    if (show) {
      $("chatWarningText").textContent =
        "Starting this chat costs " +
        tokenText(chat.creator.chatPrice) +
        ". It is charged once, when you send your first message.";
    }
  }

  let imagePickSequence = 0;
  let voiceRequestSequence = 0;

  const chatComposer = {
    image: null,      // { dataUrl, name }
    voice: null,      // { dataUrl, durationMs, previewUrl }
    recording: null,  // { recorder, stream, chunks, timer, startedAt, mimeType, discard }
    emojiOpen: false,
  };

  const MAX_IMAGE_RAW_BYTES = 8 * 1024 * 1024;
  const MAX_MEDIA_CHARS = 3500000;
  const MAX_VOICE_MS = 60000;
  const MAX_VOICE_BYTES = 1800000;
  const RECENT_EMOJI_KEY = "seux_recent_emoji";
  const AGE_KEY = "seux_age_gate_accepted";

  const EMOJI_SETS = [
    {
      name: "Smileys",
      emojis: ["😀","😃","😄","😁","😆","😅","😂","🤣","😊","😇","🙂","😉","😌","😍","🥰","😘","😋","😛","😜","🤪","🤨","🧐","🤓","😎","🥳","🤩","🙃","🤗","🤭","🫢","🤫","🤔","🫡","😶","😐","😑","🙄","😏","😣","😥","😮","🤐","😯","😪","😫","🥱","😴","😌","🤤","😋","😷","🤒","🤕","🤢","🤮","🥵","🥶","🥴","😵","🤯","🤠","🥸","😈","👻","💀","🤖","👽","🎃","😺","😸","😹","😻","😼","🙀","😿","😾"],
    },
    {
      name: "Gestures",
      emojis: ["👋","👍","👎","👏","🙌","🙏","🤝","✌️","🤞","🤟","🤘","🤙","👌","🤌","🤏","👉","👈","👆","👇","☝️","👊","✊","🤛","🤜","💪","🤲","🫶","❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💕","💞","💓","💗","💖","💘","💝","💟","❣️","💔","❤️‍🔥","✨","⭐","🌟","💫","🔥","💥","💯","🎉","🎊","🎁","🌹","🌷","🌸","💐"],
    },
    {
      name: "Chat",
      emojis: ["😊","🙂","😉","😍","🥰","😘","😎","🤔","😅","😂","🙏","👍","👎","👏","🙌","❤️","💯","🔥","✨","🎉","🤝","💬","📷","🎙️","🎧","📞","💌","🌙","☀️","🌹","😴","🤯","😇","🥺","😭","😤","🤗","🫶","✅","❌","💎","💋","😏","🙃","🤪","😜","😋","🤭","😚","😻","🤩","🥳","🤠","😈","👀","🌈","🍀","🍓","🍕","☕"],
    },
  ];

  /* ============================================================
     Chat composer: emoji + image + voice
     ============================================================ */

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Could not read file"));
      reader.readAsDataURL(file);
    });
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Could not read recording"));
      reader.readAsDataURL(blob);
    });
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      let objectUrl = "";
      try {
        objectUrl = URL.createObjectURL(file);
      } catch (_) {
        reject(new Error("Could not read image"));
        return;
      }
      const img = new Image();
      img.onload = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        resolve(img);
      };
      img.onerror = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not read image"));
      };
      img.src = objectUrl;
    });
  }

  async function compressImageFile(file) {
    if (!file || !/^image\//i.test(file.type || "")) throw new Error("Please choose an image.");
    if (file.size > MAX_IMAGE_RAW_BYTES) throw new Error("Image is too large. Choose a smaller photo.");

    // Animated GIFs can't be canvas-compressed without losing animation; allow small GIFs only.
    if (/^image\/gif$/i.test(file.type)) {
      const original = await readFileAsDataURL(file);
      if (original.length > MAX_MEDIA_CHARS) throw new Error("GIF is too large. Choose a smaller file.");
      return { dataUrl: original, width: 0, height: 0 };
    }

    let source = null;
    let sourceTemporary = false;
    if (typeof window.createImageBitmap === "function") {
      try {
        source = await window.createImageBitmap(file);
        sourceTemporary = true;
      } catch (_) {
        source = null;
      }
    }
    if (!source) source = await loadImageFromFile(file);

    const srcW = source.width || source.naturalWidth || 1;
    const srcH = source.height || source.naturalHeight || 1;

    function encode(maxSide, quality) {
      const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
      const width = Math.max(1, Math.round(srcW * scale));
      const height = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Image processing is not available.");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(source, 0, 0, width, height);
      return { dataUrl: canvas.toDataURL("image/jpeg", quality), width, height };
    }

    let result = encode(1280, 0.82);
    if (result.dataUrl.length > MAX_MEDIA_CHARS) result = encode(1280, 0.68);
    if (result.dataUrl.length > MAX_MEDIA_CHARS) result = encode(960, 0.62);
    if (result.dataUrl.length > MAX_MEDIA_CHARS) throw new Error("Image is too large. Choose a smaller photo.");

    if (sourceTemporary && source.close) {
      try { source.close(); } catch (_) { /* noop */ }
    }
    return result;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function formatRecordingTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ":" + String(s).padStart(2, "0");
  }

  function currentImagePrice() {
    if (!state.isCreator) return 0;
    const field = document.getElementById("chatImagePriceInput");
    let raw;
    if (field) raw = field.value;
    else raw = chatComposer.image && chatComposer.image.imagePrice;
    if (raw === "" || raw == null) return 0;
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, 1000000);
  }

  function renderAttachmentPreview() {
    const tray = $("chatAttachmentPreview");
    if (!tray) return;
    let html = "";
    const rec = chatComposer.recording;

    if (rec) {
      html =
        '<div class="chat-preview-card chat-preview-card--recording" role="status">' +
        '<span class="recording-dot" aria-hidden="true"></span>' +
        '<span class="chat-preview-copy"><strong>Recording voice…</strong><small><span id="chatRecordingTime">0:00</span> · max 1 minute</small></span>' +
        '<span class="chat-preview-actions">' +
        '<button type="button" class="sx-icon-btn sx-icon-btn--danger" data-composer-action="cancel-voice-recording" aria-label="Cancel voice note"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>' +
        '<button type="button" class="sx-icon-btn sx-icon-btn--ok" data-composer-action="stop-voice-recording" aria-label="Stop recording"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg></button>' +
        "</span></div>";
    } else if (chatComposer.image) {
      const img = chatComposer.image;
      const safe = safeImageUrl(img.dataUrl);
      const price = img.imagePrice == null ? (state.imagePriceDefault || 0) : img.imagePrice;
      const priceField = state.isCreator
        ? '<label class="chat-price-field">Image price (tokens)' +
          '<input id="chatImagePriceInput" type="number" min="0" step="1" max="1000000" inputmode="numeric" value="' +
          esc(String(price)) +
          '" placeholder="0 = free" />' +
          '<small>Viewers pay once to unlock. Leave 0 = free to see.</small></label>'
        : "";
      html =
        '<div class="chat-preview-card chat-preview-card--image">' +
        (safe ? '<img class="chat-preview-thumb" src="' + esc(safe) + '" alt="Image ready to send" />' : '<span class="msg-media-note">Image unavailable</span>') +
        '<span class="chat-preview-copy"><strong>Photo ready</strong><small>' +
        esc(img.name || "Image") +
        (img.size ? " · " + esc(formatBytes(img.size)) : "") +
        "</small>" +
        priceField +
        "</span>" +
        '<button type="button" class="sx-icon-btn sx-icon-btn--danger" data-composer-action="remove-image" aria-label="Remove image"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>' +
        "</div>";
    } else if (chatComposer.voice) {
      const voice = chatComposer.voice;
      const src = safeAudioUrl(voice.dataUrl);
      html =
        '<div class="chat-preview-card chat-preview-card--voice">' +
        '<span class="chat-preview-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 11a7 7 0 0 1-14 0"/><path d="M12 18v4"/></svg></span>' +
        '<span class="chat-preview-copy"><strong>Voice note ready</strong><small>' +
        esc(formatRecordingTime(voice.durationMs || 0)) +
        " recorded</small>" +
        (src ? voicePlayerHTML(src) : '<span class="msg-media-note">Voice note unavailable</span>') +
        "</span>" +
        '<button type="button" class="sx-icon-btn sx-icon-btn--danger" data-composer-action="remove-voice" aria-label="Remove voice note"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>' +
        "</div>";
    }

    tray.innerHTML = html;
    tray.hidden = !html;
    updateComposerHint();
  }

  function updateComposerHint(message) {
    const hint = $("chatComposerHint");
    if (!hint) return;
    if (message) {
      hint.textContent = message;
      return;
    }
    if (chatComposer.recording) hint.textContent = "Recording… press Stop, then Send.";
    else if (chatComposer.image) {
      hint.textContent = state.isCreator
        ? "Set a token price or leave it free, then Send."
        : "Press Send to share this photo.";
    } else if (chatComposer.voice) hint.textContent = "Press Send to share this voice note.";
    else hint.textContent = "";
  }

  function updateComposerSendState() {
    const chatSend = $("chatSend");
    const chatInput = $("chatInput");
    if (!chatSend || !chatInput) return;
    const hasText = Boolean(chatInput.value.trim());
    const hasMedia = Boolean(chatComposer.image || chatComposer.voice);
    const recording = Boolean(chatComposer.recording);
    const busy = Boolean(state.chat && state.chat.sending);
    chatSend.disabled = !(hasText || hasMedia) || recording || busy;
    // Don't let newly typed content be erased by an in-flight send completion.
    chatInput.disabled = recording || busy;
    const imageBtn = $("chatImageBtn");
    if (imageBtn) imageBtn.disabled = recording || busy;
    const voiceBtn = $("chatVoiceBtn");
    if (voiceBtn) {
      voiceBtn.disabled = busy;
      voiceBtn.setAttribute("aria-pressed", String(recording));
      voiceBtn.classList.toggle("is-recording", recording);
    }
    const emojiBtn = $("chatEmojiBtn");
    if (emojiBtn) emojiBtn.disabled = recording || busy;
  }

  function clearPendingImage() {
    imagePickSequence += 1;
    chatComposer.image = null;
    renderAttachmentPreview();
    updateComposerSendState();
  }

  function clearPendingVoice() {
    if (chatComposer.recording) cancelVoiceRecording();
    if (chatComposer.voice && chatComposer.voice.previewUrl) {
      try { URL.revokeObjectURL(chatComposer.voice.previewUrl); } catch (_) { /* noop */ }
    }
    chatComposer.voice = null;
    renderAttachmentPreview();
    updateComposerSendState();
  }

  function clearPendingImageQuiet() {
    chatComposer.image = null;
  }

  function clearPendingVoiceQuiet() {
    if (chatComposer.voice && chatComposer.voice.previewUrl) {
      try { URL.revokeObjectURL(chatComposer.voice.previewUrl); } catch (_) { /* noop */ }
    }
    chatComposer.voice = null;
  }

  function resetComposer() {
    imagePickSequence += 1;
    cancelVoiceRecording();
    clearPendingImageQuiet();
    clearPendingVoiceQuiet();
    closeEmojiPicker();
    const input = $("chatInput");
    if (input) input.value = "";
    autoGrowChat();
    renderAttachmentPreview();
    updateComposerSendState();
  }

  async function loadCreatorStatus() {
    if (!state.token) return;
    try {
      const res = await api("/api/creator/me");
      const data = (res && res.data) || {};
      state.isCreator = Boolean(data.isVerifiedCreator);
      const pricing = data.pricing || {};
      const app = data.application || {};
      const raw = pricing.imagePrice != null ? pricing.imagePrice : (app.imagePrice != null ? app.imagePrice : 0);
      const n = Math.floor(Number(raw));
      state.imagePriceDefault = Number.isFinite(n) && n > 0 ? n : 0;
    } catch (_) {
      state.isCreator = false;
      state.imagePriceDefault = 0;
    }
  }

  async function handleImagePick(event) {
    const input = event.target;
    const file = input && input.files && input.files[0];
    if (input) input.value = "";
    if (!file) return;
    if (!/^image\//i.test(file.type || "")) {
      toast("Please choose an image file.", "error");
      return;
    }

    const requestId = ++imagePickSequence;
    const originChat = state.chat;
    try {
      await loadCreatorStatus();
      const processed = await compressImageFile(file);
      // A slow pick from a closed/reopened chat must not populate another chat.
      if (requestId !== imagePickSequence || !originChat || state.chat !== originChat) return;
      clearPendingVoiceQuiet();
      chatComposer.image = {
        dataUrl: processed.dataUrl,
        name: file.name || "Photo",
        size: file.size,
        imagePrice: state.imagePriceDefault || 0,
      };
      renderAttachmentPreview();
      updateComposerSendState();
      closeEmojiPicker();
    } catch (err) {
      if (requestId !== imagePickSequence || state.chat !== originChat) return;
      toast(err.message || "Could not read that image.", "error");
    }
  }

  function pickVoiceMimeType() {
    if (typeof window.MediaRecorder === "undefined") return "";
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/ogg",
      "audio/mp4",
      "audio/mp4;codecs=mp4a.40.2",
      "audio/wav",
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      try {
        if (window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (_) { /* try next */ }
    }
    return "";
  }

  function recordingElapsedMs() {
    return chatComposer.recording ? Date.now() - chatComposer.recording.startedAt : 0;
  }

  function tickRecordingTimer() {
    if (!chatComposer.recording) return;
    const elapsed = recordingElapsedMs();
    const timeNode = document.getElementById("chatRecordingTime");
    if (timeNode) timeNode.textContent = formatRecordingTime(elapsed);
    if (elapsed >= MAX_VOICE_MS) stopVoiceRecording();
  }

  async function startVoiceRecording() {
    if (chatComposer.recording) {
      stopVoiceRecording();
      return;
    }
    if (chatComposer.voiceStarting) return;
    if (typeof window.MediaRecorder === "undefined") {
      toast("Voice notes are not supported in this browser.", "error");
      return;
    }
    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== "function") {
      toast("Microphone is not available. Check browser permissions.", "error");
      return;
    }

    const requestId = ++voiceRequestSequence;
    const originChat = state.chat;
    chatComposer.voiceStarting = true;
    let stream = null;
    try {
      try {
        stream = await media.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: false,
        });
      } catch (_) {
        // If cancellation happened while waiting, don't attempt a fallback acquisition.
        if (requestId !== voiceRequestSequence) return;
        stream = await media.getUserMedia({ audio: true });
      }
    } catch (_) {
      if (requestId === voiceRequestSequence && originChat && state.chat === originChat) {
        toast("Microphone access was blocked. Allow it in your browser to send voice notes.", "error", 6000);
      }
      if (requestId === voiceRequestSequence) chatComposer.voiceStarting = false;
      return;
    }

    // The user may have closed/reopened chat or cancelled while permission was pending.
    if (requestId !== voiceRequestSequence || !originChat || state.chat !== originChat) {
      stopStream(stream);
      if (requestId === voiceRequestSequence) chatComposer.voiceStarting = false;
      return;
    }

    let recorder = null;
    const mimeType = pickVoiceMimeType();
    try {
      recorder = mimeType ? new window.MediaRecorder(stream, { mimeType }) : new window.MediaRecorder(stream);
    } catch (_) {
      try { recorder = new window.MediaRecorder(stream); } catch (_) { recorder = null; }
    }
    if (!recorder) {
      stopStream(stream);
      chatComposer.voiceStarting = false;
      if (originChat && state.chat === originChat) toast("Voice recording is not available here.", "error");
      return;
    }

    const rec = {
      recorder,
      stream,
      chunks: [],
      startedAt: Date.now(),
      timer: null,
      mimeType: recorder.mimeType || mimeType || "audio/webm",
      discard: false,
      finalized: false,
      requestId,
      originChat,
    };
    chatComposer.recording = rec;
    chatComposer.voiceStarting = false;
    clearPendingImageQuiet();
    clearPendingVoiceQuiet();
    closeEmojiPicker();

    recorder.ondataavailable = (event) => {
      if (event && event.data && event.data.size > 0) rec.chunks.push(event.data);
    };
    recorder.onstop = () => {
      finalizeVoiceRecording(rec);
    };
    recorder.onerror = () => {
      rec.discard = true;
      toast("Voice recording failed. Please try again.", "error");
      // Ensure cleanup even when the browser does not emit `onstop`.
      stopVoiceRecording();
    };

    try {
      try { recorder.start(250); } catch (_) { recorder.start(); }
    } catch (_) {
      chatComposer.recording = null;
      chatComposer.voiceStarting = false;
      stopStream(stream);
      if (originChat && state.chat === originChat) toast("Could not start voice recording.", "error");
      return;
    }

    renderAttachmentPreview();
    updateComposerSendState();
    rec.timer = setInterval(tickRecordingTimer, 200);
    tickRecordingTimer();
  }

  
  function stopVoiceRecording() {
    const rec = chatComposer.recording;
    if (!rec || rec.finalized) return;
    if (rec.timer) {
      clearInterval(rec.timer);
      rec.timer = null;
    }
    try {
      if (rec.recorder && rec.recorder.state !== "inactive") rec.recorder.stop();
      else finalizeVoiceRecording(rec);
    } catch (_) {
      finalizeVoiceRecording(rec);
    }
  }

  function cancelVoiceRecording() {
    // Invalidate a `getUserMedia` request that has not produced a recorder yet.
    voiceRequestSequence += 1;
    const rec = chatComposer.recording;
    if (!rec) {
      chatComposer.voiceStarting = false;
      return;
    }
    rec.discard = true;
    stopVoiceRecording();
  }

  async function finalizeVoiceRecording(rec) {
    if (!rec || rec.finalized) return;
    rec.finalized = true;
    const requestId = rec.requestId == null ? voiceRequestSequence : rec.requestId;
    const originChat = rec.originChat || null;
    if (rec.timer) {
      clearInterval(rec.timer);
      rec.timer = null;
    }
    if (rec.stream) stopStream(rec.stream);
    rec.stream = null;
    if (chatComposer.recording === rec) chatComposer.recording = null;

    if (rec.discard) {
      renderAttachmentPreview();
      updateComposerSendState();
      return;
    }

    const durationMs = Date.now() - rec.startedAt;
    if (durationMs < 600) {
      toast("Voice note was too short. Hold a little longer.", "info");
      renderAttachmentPreview();
      updateComposerSendState();
      return;
    }

    try {
      const rawType = (rec.recorder && rec.recorder.mimeType) || rec.mimeType || "audio/webm";
      // Blob types with `;codecs=...` make data URLs such as
      // `data:audio/webm;codecs=opus;base64,`; keep a plain MIME type for server-side validation.
      const type = String(rawType).split(";")[0].trim() || "audio/webm";
      const blob = new Blob(rec.chunks || [], { type });
      if (blob.size > MAX_VOICE_BYTES) {
        toast("Voice note is too large. Record a shorter message.", "error");
        renderAttachmentPreview();
        updateComposerSendState();
        return;
      }
      const dataUrl = await blobToDataURL(blob);
      // Close/reset/cancel/reopen invalidates this recorder. A slow conversion
      // from an old chat must never populate a newly opened chat.
      if (requestId !== voiceRequestSequence || !originChat || state.chat !== originChat) return;
      if (rec.discard) {
        renderAttachmentPreview();
        updateComposerSendState();
        return;
      }
      if (dataUrl.length > MAX_MEDIA_CHARS) {
        toast("Voice note is too large. Record a shorter message.", "error");
        renderAttachmentPreview();
        updateComposerSendState();
        return;
      }
      let previewUrl = "";
      try { previewUrl = URL.createObjectURL(blob); } catch (_) { previewUrl = ""; }
      clearPendingVoiceQuiet();
      chatComposer.voice = { dataUrl, durationMs, previewUrl };
    } catch (_) {
      toast("Could not process your voice note.", "error");
    }
    renderAttachmentPreview();
    updateComposerSendState();
  }

  function getRecentEmoji() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter(Boolean).slice(0, 16) : [];
    } catch (_) { return []; }
  }

  function addRecentEmoji(emoji) {
    try {
      const recent = getRecentEmoji().filter((item) => item !== emoji);
      recent.unshift(emoji);
      localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(recent.slice(0, 16)));
    } catch (_) { /* noop */ }
  }

  function emojiButtonHTML(emoji, label) {
    const safe = esc(emoji);
    return '<button type="button" class="chat-emoji-btn" role="option" aria-selected="false" aria-label="' + esc(label || emoji) + '" data-emoji="' + safe + '">' + safe + "</button>";
  }

  function renderEmojiGrid() {
    const grid = $("chatEmojiGrid");
    if (!grid) return;
    let html = "";
    const recent = getRecentEmoji();
    if (recent.length) {
      html += '<div class="chat-emoji-group"><span class="chat-emoji-label">Recent</span><div class="chat-emoji-row">' + recent.map((e) => emojiButtonHTML(e)).join("") + "</div></div>";
    }
    for (let i = 0; i < EMOJI_SETS.length; i += 1) {
      const set = EMOJI_SETS[i];
      html += '<div class="chat-emoji-group"><span class="chat-emoji-label">' + esc(set.name) + '</span><div class="chat-emoji-row">' + set.emojis.map((e) => emojiButtonHTML(e)).join("") + "</div></div>";
    }
    grid.innerHTML = html;
  }

  function openEmojiPicker() {
    const picker = $("chatEmojiPicker");
    if (!picker) return;
    renderEmojiGrid();
    picker.hidden = false;
    chatComposer.emojiOpen = true;
    const btn = $("chatEmojiBtn");
    if (btn) btn.setAttribute("aria-expanded", "true");
    updateComposerSendState();
  }

  function closeEmojiPicker() {
    const picker = $("chatEmojiPicker");
    if (!picker) return;
    picker.hidden = true;
    chatComposer.emojiOpen = false;
    const btn = $("chatEmojiBtn");
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function toggleEmojiPicker() {
    if (chatComposer.emojiOpen) closeEmojiPicker();
    else openEmojiPicker();
  }

  function insertEmojiAtCaret(emoji) {
    const input = $("chatInput");
    if (!input || (state.chat && state.chat.sending)) return;
    const value = input.value || "";
    const start = typeof input.selectionStart === "number" ? input.selectionStart : value.length;
    const end = typeof input.selectionEnd === "number" ? input.selectionEnd : start;
    input.value = value.slice(0, start) + emoji + value.slice(end);
    const pos = start + emoji.length;
    try { input.setSelectionRange(pos, pos); } catch (_) { /* noop */ }
    input.focus();
    autoGrowChat();
    updateComposerSendState();
    addRecentEmoji(emoji);
  }

  async function deliverChatPayload(chat, payload) {
    const res = await api("/api/chat/messages", {
      method: "POST",
      body: Object.assign({ to: chat.creator.id }, payload),
    });
    if (state.chat !== chat) return null;
    const message = res.data;
    if (message && message.id && !chat.messages.some((existing) => existing.id === message.id)) {
      chat.messages.push(message);
      chat.signature = chatSignature(chat.messages);
    }
    return message;
  }

  async function sendChatMessage() {
    const chat = state.chat;
    if (!chat || chat.sending) return;
    if (chatComposer.recording) {
      toast("Stop recording before sending.", "info");
      return;
    }
    const input = $("chatInput");
    const text = input.value.trim();
    const image = chatComposer.image;
    const voice = chatComposer.voice;
    if (!text && !image && !voice) {
      input.focus();
      return;
    }

    chat.sending = true;
    updateComposerSendState();
    $("chatError").hidden = true;
    let sentAnything = false;

    try {
      if (image) {
        await deliverChatPayload(chat, {
          text: image.dataUrl,
          type: "image",
          imagePrice: currentImagePrice(),
        });
        if (state.chat !== chat) return;
        clearPendingImageQuiet();
        renderAttachmentPreview();
        sentAnything = true;
      }

      if (voice) {
        await deliverChatPayload(chat, { text: voice.dataUrl, type: "voice" });
        if (state.chat !== chat) return;
        clearPendingVoiceQuiet();
        renderAttachmentPreview();
        sentAnything = true;
      }

      if (text) {
        await deliverChatPayload(chat, { text, type: "text" });
        if (state.chat !== chat) return;
        input.value = "";
        autoGrowChat();
        sentAnything = true;
      }

      if (sentAnything) renderChatMessages(chat, true);
      updateChatWarning(chat);
      loadWallet({ silent: true });
      renderAttachmentPreview();
    } catch (err) {
      if (state.chat !== chat) return;
      // If an earlier part succeeded, render it immediately. The signature may
      // already match the server, so relying on polling would hide the sent part.
      if (sentAnything) {
        renderChatMessages(chat, true);
        updateChatWarning(chat);
        renderAttachmentPreview();
        loadWallet({ silent: true });
      }
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      let message = errorMessage(err, "Your message could not be sent. Please try again.");
      if (sentAnything) message = "Part of your message was sent. Check the conversation before retrying. " + message;
      if (err.status === 402) {
        message =
          (sentAnything ? "Part of your message was sent. " : "") +
          (err.message ||
            ("Not enough tokens" +
              (state.wallet != null ? ". Your balance is " + tokenText(state.wallet) : "") +
              "."));
        toast(message, "error", 6000);
      } else {
        toast(message, "error");
      }
      $("chatError").hidden = false;
      $("chatError").textContent = message;
    } finally {
      if (state.chat === chat) {
        chat.sending = false;
        updateComposerSendState();
      }
    }
  }

  async function unlockChatImage(messageId) {
    const chat = state.chat;
    if (!chat || !messageId) return;
    const id = String(messageId);
    $("chatError").hidden = true;
    try {
      const res = await api("/api/chat/unlock-image/" + encodeURIComponent(id), { method: "POST" });
      if (state.chat !== chat) return;
      const message = res.data;
      if (message && message.id) {
        const idx = chat.messages.findIndex((m) => String(m.id) === String(message.id));
        if (idx !== -1) chat.messages[idx] = message;
        else chat.messages.push(message);
        chat.signature = chatSignature(chat.messages);
        renderChatMessages(chat, false);
      }
      loadWallet({ silent: true });
      toast("Photo unlocked.", "success");
    } catch (err) {
      if (state.chat !== chat) return;
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      const message = errorMessage(err, "Could not unlock this photo. Please try again.");
      $("chatError").hidden = false;
      $("chatError").textContent = message;
      toast(message, "error", 6000);
    }
  }

function autoGrowChat() {
    const input = $("chatInput");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight || 46, 124) + "px";
  }

  /* ============================================================
     Call lifecycle
  ============================================================ */

  function createCall(session, role, creator, trigger) {
    const fallbackRate = creator ? creator.callRatePerMinute : 0;
    const rate = toNumber(
      session && session.ratePerMinute != null ? session.ratePerMinute : fallbackRate,
      0
    );
    const safeCreator = creator || { id: "", name: "Creator", avatar: null };
    const peerId = role === "caller" ? safeCreator.id : session && session.callerId;

    return {
      session: Object.assign({}, session || {}, { ratePerMinute: rate }),
      role,
      peerId: String(peerId || ""),
      creator: {
        id: String(safeCreator.id || ""),
        name: safeCreator.name || "Creator",
        avatar: safeCreator.avatar || null,
      },
      rate,
      trigger: trigger || null,
      startedAtMs: parseDateMs(session && session.startedAt),
      signalingSince: Date.now() - 1500,
      processed: new Set(),
      pc: null,
      localStream: null,
      remoteStream: null,
      offerStarted: false,
      answerApplied: false,
      lastOfferSdp: "",
      answerBusy: false,
      pendingAnswer: null,
      pendingIce: [],
      active: false,
      connected: false,
      live: false,
      ended: false,
      ending: false,
      incoming: false,
      accepted: false,
      mediaAttempted: false,
      muted: false,
      cameraOff: false,
      signalTimer: null,
      sessionTimer: null,
      metricsTimer: null,
      ringTimer: null,
      signalFails: 0,
      connectionToastShown: false,
    };
  }

  function openCall(call, mode) {
    state.call = call;
    call.incoming = mode === "incoming";
    if (call.incoming) call.accepted = false;

    const name = call.creator.name;
    const initial = initialOf(name);

    renderAvatar($("callAvatar"), name, call.creator.avatar, call.creator.id);
    renderAvatar($("callWaitingAvatar"), name, call.creator.avatar, call.creator.id);
    $("callBackdropInitial").textContent = initial;
    $("callName").textContent = name;
    $("localPipFallback").textContent = initialOf((state.user && state.user.name) || "You");

    $("remoteVideo").srcObject = null;
    $("localVideo").srcObject = null;
    $("localPip").hidden = true;
    $("localPip").classList.remove("cam-off");
    $("localPipFallback").hidden = true;
    const pipLabel = $("localPip").querySelector(".local-pip-label");
    if (pipLabel) pipLabel.textContent = "You";
    $("audioHint").hidden = true;
    $("callScreen").classList.remove("is-live", "is-audio");
    $("callWaiting").setAttribute("aria-hidden", "false");
    $("remoteVideo").setAttribute("aria-hidden", "true");

    $("muteBtn").setAttribute("aria-pressed", "false");
    $("cameraBtn").setAttribute("aria-pressed", "false");
    $("muteBtn").disabled = true;
    $("cameraBtn").disabled = true;
    const muteLabel = $("muteBtn").querySelector(".call-btn-label");
    const cameraLabel = $("cameraBtn").querySelector(".call-btn-label");
    if (muteLabel) muteLabel.textContent = "Mute";
    if (cameraLabel) cameraLabel.textContent = "Camera";

    $("callControlsCaller").hidden = mode === "incoming";
    $("callControlsIncoming").hidden = mode !== "incoming";
    $("callScreen").hidden = false;
    syncOverlayState();

    setCallRate(call.rate);
    $("callTimer").textContent = "00:00";
    $("callCost").textContent = "0";

    if (mode === "incoming") {
      setCallStatus("Incoming call", "ringing");
      setWaiting("Incoming video call", "Someone would like to start a video call with you.");
    } else if (mode === "creator") {
      setCallStatus("Connecting…", "ringing");
      setWaiting("Connecting video…", "Setting up a secure video link.");
    } else {
      setCallStatus("Ringing", "ringing");
      setWaiting("Calling " + firstName(name), "Waiting for them to answer…");
    }

    startCallMetrics(call);
    startSignalPolling(call);
    startSessionPolling(call);

    setTimeout(() => {
      if (state.call !== call) return;
      if (mode === "incoming") $("acceptBtn").focus();
      else $("hangupBtn").focus();
    }, 60);

    if (call.startedAtMs) markCallActive(call);
    if (mode === "outgoing" && call.session.status === "active") {
      markCallActive(call);
      beginOffer(call);
    }
    if (mode === "creator" && call.session.status === "active") {
      markCallActive(call);
    }
  }

  function setCallRate(rate) {
    const pretty = rate > 0 ? formatNumber(rate) + " / min" : "Free";
    $("callRate").textContent = pretty;
    $("callWaitingRate").textContent =
      rate > 0 ? tokenText(rate, "/ minute") : "Free video call";
  }

  function setCallStatus(text, kind) {
    const node = $("callStatus");
    node.classList.remove("is-ringing", "is-error");
    if (kind === "ringing") node.classList.add("is-ringing");
    if (kind === "error") node.classList.add("is-error");
    node.innerHTML = '<span class="status-dot" aria-hidden="true"></span>' + esc(text);
  }

  function setWaiting(title, text) {
    $("callWaitingTitle").textContent = title;
    $("callWaitingText").textContent = text;
  }

  function markCallActive(call) {
    if (!call || call.ended) return;
    call.active = true;
    if (call.ringTimer) {
      clearTimeout(call.ringTimer);
      call.ringTimer = null;
    }
    const sessionStart = parseDateMs(call.session && call.session.startedAt);
    if (sessionStart) call.startedAtMs = sessionStart;
    if (!call.startedAtMs) call.startedAtMs = Date.now();
    if (!call.connected) {
      setCallStatus("Connecting video…", "ringing");
      setWaiting("Connecting video…", "They answered. Setting up a secure video link.");
    }
    updateCallMetrics(call);
  }

  function startCallMetrics(call) {
    if (call.metricsTimer) clearInterval(call.metricsTimer);
    call.metricsTimer = setInterval(() => {
      if (state.call !== call) {
        clearInterval(call.metricsTimer);
        return;
      }
      updateCallMetrics(call);
    }, 1000);
    updateCallMetrics(call);
  }

  function updateCallMetrics(call) {
    if (!call) return;
    const elapsed = call.startedAtMs
      ? Math.max(0, Math.floor((Date.now() - call.startedAtMs) / 1000))
      : 0;
    const cost = call.rate > 0 ? Math.ceil(elapsed / 60) * call.rate : 0;
    $("callTimer").textContent = formatDuration(elapsed);
    $("callCost").textContent = formatNumber(cost);
  }

  function scheduleRingTimeout(call) {
    if (!call || call.role !== "caller") return;
    if (call.ringTimer) clearTimeout(call.ringTimer);
    call.ringTimer = setTimeout(() => {
      call.ringTimer = null;
      if (state.call !== call || call.ended || call.active) return;
      cancelCall(call, firstName(call.creator.name) + " did not answer.");
    }, RING_TIMEOUT_MS);
  }

  /* ============================================================
     Signaling (polling)
  ============================================================ */

  async function sendSignal(call, type, payload, options) {
    const opts = options || {};
    if (!call || !call.session || !call.session.id || !call.peerId) return false;
    try {
      await api("/api/signaling/send", {
        method: "POST",
        body: {
          sessionId: call.session.id,
          to: call.peerId,
          type,
          payload: payload || {},
        },
        timeout: 12000,
      });
      return true;
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return false;
      }
      if (!opts.quiet && type !== "ice") {
        toast("Could not reach the other side. We will keep trying.", "error");
      }
      return false;
    }
  }

  function startSignalPolling(call) {
    if (call.signalTimer) clearTimeout(call.signalTimer);
    call.signalTimer = setTimeout(() => pollSignals(call), 250);
  }

  async function pollSignals(call) {
    if (state.call !== call || call.ended) return;
    try {
      const since = Math.max(0, Math.floor(call.signalingSince || 0));
      const path =
        "/api/signaling/poll?since=" +
        since +
        "&sessionId=" +
        encodeURIComponent(call.session.id);
      const res = await api(path, { timeout: 10000 });
      if (state.call !== call) return;

      const data = res.data || {};
      const messages = Array.isArray(data.messages) ? data.messages : [];
      for (let i = 0; i < messages.length; i += 1) {
        receiveSignal(call, messages[i]);
      }

      const now = Number(data.now);
      if (Number.isFinite(now)) {
        call.signalingSince = Math.max(call.signalingSince || 0, now - 250);
      } else {
        call.signalingSince = Date.now() - 250;
      }
      call.signalFails = 0;
    } catch (err) {
      if (state.call !== call) return;
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      call.signalFails += 1;
      if (call.signalFails === 3 && !call.connected) {
        setCallStatus("Reconnecting…", "ringing");
      }
    }

    if (state.call === call && !call.ended) {
      call.signalTimer = setTimeout(() => pollSignals(call), SIGNAL_POLL_MS);
    }
  }

  function receiveSignal(call, message) {
    if (!message || state.call !== call || call.ended) return;
    if (message.sessionId && String(message.sessionId) !== String(call.session.id)) return;

    const myId = String((state.user && state.user.id) || "");
    if (message.from != null && String(message.from) === myId) return;

    const id = message.id != null ? String(message.id) : "";
    if (id) {
      if (call.processed.has(id)) return;
      call.processed.add(id);
      if (call.processed.size > 600) call.processed.clear();
    }

    const payload = message.payload || {};

    switch (message.type) {
      case "invite_accepted":
        if (call.role === "caller") {
          markCallActive(call);
          beginOffer(call);
        }
        break;
      case "invite_declined":
        if (call.role === "caller") {
          closeCallLocal(call);
          toast(firstName(call.creator.name) + " declined the call.", "info");
        }
        break;
      case "offer":
        if (call.role === "creator") {
          markCallActive(call);
          handleOffer(call, payload);
        }
        break;
      case "answer":
        if (call.role === "caller") applyAnswer(call, payload);
        break;
      case "ice":
        addRemoteIce(call, payload);
        break;
      case "hangup":
        handlePeerHangup(call);
        break;
      default:
        break;
    }
  }

  /* ============================================================
     Session polling / restore
  ============================================================ */

  function startSessionPolling(call) {
    if (call.sessionTimer) clearTimeout(call.sessionTimer);
    call.sessionTimer = setTimeout(() => pollSession(call), 1100);
  }

  async function pollSession(call) {
    if (state.call !== call || call.ended) return;
    try {
      const res = await api(
        "/api/call/session/" + encodeURIComponent(call.session.id),
        { timeout: 10000 }
      );
      if (state.call !== call) return;

      const session = res.data;
      if (!session) throw new Error("Call session not found");

      call.session = Object.assign({}, call.session, session);

      if (session.ratePerMinute != null) {
        const rate = toNumber(session.ratePerMinute, call.rate);
        if (rate !== call.rate) {
          call.rate = rate;
          setCallRate(rate);
        }
      }

      if (session.status === "active") {
        markCallActive(call);
        if (call.role === "caller" && !call.offerStarted) beginOffer(call);
      } else if (session.status === "ended") {
        finishFromSession(call, session);
        return;
      } else if (session.status === "cancelled" || session.status === "declined") {
        closeCallLocal(call);
        toast("Call ended.", "info");
        return;
      }
    } catch (err) {
      if (state.call !== call) return;
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      if (err.status === 404) {
        closeCallLocal(call);
        toast("This call is no longer available.", "info");
        return;
      }
    }

    if (state.call === call && !call.ended) {
      call.sessionTimer = setTimeout(() => pollSession(call), SESSION_POLL_MS);
    }
  }

  function finishFromSession(call, session) {
    if (state.call !== call) return;
    closeCallLocal(call);
    const duration = toNumber(session && session.durationSeconds, 0);
    const tokens = toNumber(session && session.tokensSpent, 0);
    if (duration > 0 || tokens > 0) {
      showCallSummary({ durationSeconds: duration, tokensSpent: tokens });
    } else {
      toast("Call ended.", "info");
    }
    loadWallet({ silent: true });
  }

  async function loadActiveCall() {
    if (!state.token || !state.user) return;
    try {
      const res = await api("/api/call/active", { timeout: 10000 });
      if (res.data) restoreCall(res.data);
    } catch (err) {
      if (err.status === 401) handleAuthExpired();
      /* No active call is the normal case; stay quiet otherwise. */
    }
  }

  function restoreCall(session) {
    if (!session || !session.id || state.call) return;
    const myId = String((state.user && state.user.id) || "");
    const role = String(session.creatorId) === myId ? "creator" : "caller";
    if (role === "caller" && String(session.callerId) !== myId) return;

    const creator =
      role === "caller"
        ? findCreator(session.creatorId) ||
          (session.creator && normalizeCreator(session.creator)) || {
            id: String(session.creatorId || ""),
            name: session.creatorName || "Creator",
            avatar: session.creatorAvatar || null,
          }
        : {
            id: String(session.callerId || ""),
            name:
              (session.caller && session.caller.name) ||
              session.callerName ||
              "Caller",
            avatar:
              (session.caller && session.caller.avatar) ||
              session.callerAvatar ||
              null,
          };

    if (role === "creator" && session.status === "ringing") {
      const call = createCall(session, "creator", creator, null);
      call.incoming = true;
      openCall(call, "incoming");
      return;
    }

    const call = createCall(session, role, creator, null);
    if (role === "creator") call.signalingSince = 0;

    if (role === "caller") {
      openCall(call, "outgoing");
      if (session.status === "active") {
        markCallActive(call);
        beginOffer(call);
      } else {
        scheduleRingTimeout(call);
      }
    } else {
      openCall(call, "creator");
      if (session.status === "active") {
        markCallActive(call);
        setCallStatus("Reconnecting…", "ringing");
        setWaiting("Reconnecting video…", "Waiting for the caller to reconnect.");
      }
    }
  }

  function findCreator(id) {
    const target = String(id);
    const found = state.creators.find((creator) => creator.id === target);
    return found ? normalizeCreator(found) : null;
  }

  /* ============================================================
     Media + WebRTC
  ============================================================ */

  async function acquireLocalMedia(call) {
    if (!call || call.mediaAttempted) return call ? call.localStream : null;
    call.mediaAttempted = true;

    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== "function") {
      toast("Camera and microphone are unavailable here. You can still see and hear them.", "info");
      return null;
    }

    let stream = null;
    try {
      stream = await media.getUserMedia({
        video: { facingMode: "user" },
        audio: true,
      });
    } catch (mediaErr) {
      const blocked =
        mediaErr &&
        (mediaErr.name === "NotAllowedError" || mediaErr.name === "SecurityError");
      try {
        stream = await media.getUserMedia({ audio: true });
        toast("Camera unavailable. Joining with audio only.", "info");
      } catch (_) {
        try {
          stream = await media.getUserMedia({
            video: { facingMode: "user" },
            audio: false,
          });
          toast("Microphone unavailable. Joining with camera only.", "info");
        } catch (_) {
          toast(
            blocked
              ? "Camera and microphone access was blocked. Allow access in your browser, or continue by watching and listening."
              : "Camera and microphone are unavailable. You can still see and hear the creator.",
            "error",
            6000
          );
          stream = null;
        }
      }
    }

    if (state.call !== call || call.ended) {
      if (stream) stopStream(stream);
      return null;
    }
    call.localStream = stream;
    applyLocalMedia(call);
    return stream;
  }

  function applyLocalMedia(call) {
    if (!call || !call.localStream) return;
    const stream = call.localStream;
    const hasVideo = stream.getVideoTracks().length > 0;
    const hasAudio = stream.getAudioTracks().length > 0;

    const localVideo = $("localVideo");
    localVideo.srcObject = stream;
    const playPromise = localVideo.play();
    if (playPromise && playPromise.catch) playPromise.catch(() => {});

    const pip = $("localPip");
    pip.hidden = false;
    pip.classList.toggle("cam-off", !hasVideo);
    $("localPipFallback").hidden = hasVideo;
    $("localPipFallback").textContent = initialOf((state.user && state.user.name) || "You");
    const label = pip.querySelector(".local-pip-label");
    if (label) label.textContent = hasVideo ? "You" : "Mic only";

    call.cameraOff = !hasVideo;
    call.muted = !hasAudio;
    $("muteBtn").disabled = !hasAudio;
    $("cameraBtn").disabled = !hasVideo;
    updateMediaButtons(call);
  }

  function updateMediaButtons(call) {
    if (!call) return;
    const muteBtn = $("muteBtn");
    const cameraBtn = $("cameraBtn");
    muteBtn.setAttribute("aria-pressed", String(call.muted));
    muteBtn.setAttribute("aria-label", call.muted ? "Unmute microphone" : "Mute microphone");
    cameraBtn.setAttribute("aria-pressed", String(call.cameraOff));
    cameraBtn.setAttribute("aria-label", call.cameraOff ? "Turn camera on" : "Turn camera off");
    const muteLabel = muteBtn.querySelector(".call-btn-label");
    const cameraLabel = cameraBtn.querySelector(".call-btn-label");
    if (muteLabel) muteLabel.textContent = call.muted ? "Unmute" : "Mute";
    if (cameraLabel) cameraLabel.textContent = call.cameraOff ? "Start cam" : "Camera";

    if (call.localStream) {
      call.localStream.getAudioTracks().forEach((track) => {
        track.enabled = !call.muted;
      });
      call.localStream.getVideoTracks().forEach((track) => {
        track.enabled = !call.cameraOff;
      });
    }

    $("localPip").classList.toggle("cam-off", call.cameraOff);
    $("localPipFallback").hidden = !call.cameraOff;
    $("localPipFallback").textContent = initialOf((state.user && state.user.name) || "You");
    const label = $("localPip").querySelector(".local-pip-label");
    if (label && call.localStream) {
      const hasVideo = call.localStream.getVideoTracks().length > 0;
      label.textContent = hasVideo ? "You" : "Mic only";
    }
  }

  function toggleMute() {
    const call = state.call;
    if (!call) return;
    if (!call.localStream || !call.localStream.getAudioTracks().length) {
      toast("No microphone is connected to this call.", "info");
      return;
    }
    call.muted = !call.muted;
    updateMediaButtons(call);
  }

  function toggleCamera() {
    const call = state.call;
    if (!call) return;
    if (!call.localStream || !call.localStream.getVideoTracks().length) {
      toast("No camera is connected to this call.", "info");
      return;
    }
    call.cameraOff = !call.cameraOff;
    updateMediaButtons(call);
  }

  function stopStream(stream) {
    if (!stream) return;
    try {
      stream.getTracks().forEach((track) => track.stop());
    } catch (_) {
      /* Already stopped. */
    }
  }

  function attachPeerHandlers(call, pc) {
    pc.onicecandidate = (event) => {
      if (!event || !event.candidate) return;
      const candidate =
        typeof event.candidate.toJSON === "function"
          ? event.candidate.toJSON()
          : event.candidate;
      sendSignal(call, "ice", { candidate }, { quiet: true });
    };

    pc.ontrack = (event) => {
      attachRemoteStream(call, event);
    };

    pc.onconnectionstatechange = () => {
      if (state.call !== call || call.ended) return;
      if (pc.connectionState === "connected") {
        call.connected = true;
        if (!call.active) markCallActive(call);
        setCallStatus("Connected", "live");
        attemptRemotePlayback();
      } else if (pc.connectionState === "disconnected") {
        setCallStatus("Reconnecting…", "ringing");
      } else if (pc.connectionState === "failed") {
        setCallStatus("Connection failed", "error");
        if (!call.connectionToastShown) {
          call.connectionToastShown = true;
          toast("The video connection failed. You can hang up and try again.", "error", 6000);
        }
      }
    };
  }

  function createPeerConnection(call) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    call.pc = pc;

    const kinds = new Set();
    if (call.localStream && call.localStream.getTracks().length) {
      call.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, call.localStream);
        kinds.add(track.kind);
      });
    }
    // Always negotiate both audio and video so a caller with only one kind of
    // local media can still receive the creator's complete stream.
    if (!kinds.has("audio")) {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }
    if (!kinds.has("video")) {
      pc.addTransceiver("video", { direction: "recvonly" });
    }

    attachPeerHandlers(call, pc);
    return pc;
  }

  async function beginOffer(call) {
    if (!call || state.call !== call || call.ended || call.offerStarted) return;
    call.offerStarted = true;

    if (typeof window.RTCPeerConnection !== "function") {
      setCallStatus("Video unavailable", "error");
      setWaiting("Video is unavailable", "Your browser does not support secure video calls.");
      toast("Your browser does not support video calls.", "error");
      return;
    }

    setCallStatus("Connecting video…", "ringing");
    setWaiting("Connecting video…", "They answered. Setting up a secure video link.");

    const stream = await acquireLocalMedia(call);
    if (state.call !== call || call.ended) {
      if (stream) stopStream(stream);
      return;
    }

    try {
      const pc = createPeerConnection(call);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(call, "offer", { sdp: pc.localDescription.sdp }, { quiet: false });
      if (call.pendingAnswer) {
        const pending = call.pendingAnswer;
        call.pendingAnswer = null;
        await applyAnswer(call, pending);
      }
      if (call.active && !call.connected) {
        setCallStatus("Connecting video…", "ringing");
      }
    } catch (err) {
      setCallStatus("Could not start video", "error");
      setWaiting("Could not start the video", "The connection could not be created. Please hang up and try again.");
      toast("We could not start the video connection. Please try again.", "error");
    }
  }

  async function handleOffer(call, payload) {
    if (!call || state.call !== call || call.ended) return;
    if (call.answerBusy) {
      call.queuedOffer = payload;
      return;
    }
    const sdp = payload && (payload.sdp || (typeof payload === "string" ? payload : ""));
    if (!sdp) return;
    if (call.lastOfferSdp === sdp) return;
    call.lastOfferSdp = sdp;

    call.answerBusy = true;
    try {
      if (typeof window.RTCPeerConnection !== "function") {
        throw new Error("WebRTC is not supported");
      }
      if (!call.mediaAttempted) await acquireLocalMedia(call);
      if (state.call !== call || call.ended) return;

      const pc = call.pc || createPeerConnection(call);
      await pc.setRemoteDescription({ type: "offer", sdp });
      await flushPendingIce(call);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendSignal(call, "answer", { sdp: pc.localDescription.sdp }, { quiet: false });

      markCallActive(call);
      if (!call.connected) {
        setCallStatus("Connecting video…", "ringing");
        setWaiting("Connecting video…", "Setting up the video link.");
      }
    } catch (err) {
      setCallStatus("Call connection failed", "error");
      setWaiting("Could not connect the call", "The video link could not be established. Try hanging up and calling again.");
      toast("The call connection failed. Please try again.", "error");
    } finally {
      call.answerBusy = false;
      if (call.queuedOffer) {
        const queued = call.queuedOffer;
        call.queuedOffer = null;
        handleOffer(call, queued);
      }
    }
  }

  async function applyAnswer(call, payload) {
    if (!call || state.call !== call || call.ended) return;
    const sdp = payload && (payload.sdp || (typeof payload === "string" ? payload : ""));
    if (!sdp) return;
    if (!call.pc) {
      call.pendingAnswer = payload;
      return;
    }
    if (call.answerApplied || call.pc.remoteDescription) return;
    try {
      await call.pc.setRemoteDescription({ type: "answer", sdp });
      call.answerApplied = true;
      await flushPendingIce(call);
      markCallActive(call);
    } catch (err) {
      if (!call.answerErrorShown) {
        call.answerErrorShown = true;
        toast("The video answer could not be applied. Try reconnecting.", "error");
      }
    }
  }

  function normalizeIcePayload(payload) {
    let value = payload;
    if (value == null) return null;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch (_) {
        return { candidate: value };
      }
    }
    if (!value || typeof value !== "object") return null;

    if (value.candidate !== undefined) {
      const inner = value.candidate;
      if (inner && typeof inner === "object") return inner;
      if (typeof inner === "string") {
        // A full RTCIceCandidateInit also has a "candidate" string. A wrapper
        // around a bare candidate string has no sdpMid/sdpMLineIndex.
        if (
          value.sdpMid != null ||
          value.sdpMLineIndex != null ||
          value.usernameFragment != null
        ) {
          return value;
        }
        return { candidate: inner };
      }
      return null;
    }

    return value.sdpMid != null || value.sdpMLineIndex != null ? value : null;
  }

  function addRemoteIce(call, payload) {
    if (!call || state.call !== call || call.ended) return;
    const candidate = normalizeIcePayload(payload);
    if (!candidate || candidate.candidate == null || candidate.candidate === "") return;

    if (call.pc && call.pc.remoteDescription) {
      const ice = new RTCIceCandidate(candidate);
      call.pc.addIceCandidate(ice).catch(() => {});
    } else {
      call.pendingIce.push(candidate);
      if (call.pendingIce.length > 150) call.pendingIce.shift();
    }
  }

  async function flushPendingIce(call) {
    if (!call.pc || !call.pc.remoteDescription) return;
    const queue = call.pendingIce.splice(0);
    for (let i = 0; i < queue.length; i += 1) {
      try {
        await call.pc.addIceCandidate(new RTCIceCandidate(queue[i]));
      } catch (_) {
        /* A stale candidate should not break the call. */
      }
    }
  }

  function attachRemoteStream(call, event) {
    if (!call || state.call !== call || call.ended) return;
    let stream = event.streams && event.streams[0];
    if (!stream) {
      if (!call.remoteStream) call.remoteStream = new MediaStream();
      call.remoteStream.addTrack(event.track);
      stream = call.remoteStream;
    } else {
      call.remoteStream = stream;
    }

    const remote = $("remoteVideo");
    if (remote.srcObject !== stream) remote.srcObject = stream;

    const hasVideo =
      event.track.kind === "video" || stream.getVideoTracks().length > 0;
    call.connected = true;
    markCallActive(call);

    if (hasVideo) {
      $("callScreen").classList.add("is-live");
      $("callScreen").classList.remove("is-audio");
      $("remoteVideo").setAttribute("aria-hidden", "false");
    } else {
      $("callScreen").classList.add("is-audio");
      $("remoteVideo").setAttribute("aria-hidden", "true");
    }
    $("callWaiting").setAttribute("aria-hidden", "true");
    setCallStatus("Connected", "live");
    attemptRemotePlayback();
  }

  function attemptRemotePlayback() {
    const remote = $("remoteVideo");
    $("audioHint").hidden = true;
    const playPromise = remote.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch(() => {
        $("audioHint").hidden = false;
      });
    }
  }

  /* ============================================================
     Incoming calls + hangup
  ============================================================ */

  async function acceptIncoming() {
    const call = state.call;
    if (!call || !call.incoming || call.accepted || call.ended) return;
    call.accepted = true;
    $("acceptBtn").disabled = true;
    $("declineBtn").disabled = true;
    $("callControlsIncoming").hidden = true;
    $("callControlsCaller").hidden = false;
    setCallStatus("Connecting…", "ringing");
    setWaiting("Connecting video…", "Letting them know you are ready.");
    await sendSignal(call, "invite_accepted", {}, { quiet: false });
    if (state.call === call && !call.ended) {
      setCallStatus("Connecting video…", "ringing");
      setWaiting("Connecting video…", "Waiting for their video…");
    }
  }

  async function declineIncoming() {
    const call = state.call;
    if (!call || call.ended) return;
    call.ending = true;
    $("acceptBtn").disabled = true;
    $("declineBtn").disabled = true;
    await sendSignal(call, "invite_declined", {}, { quiet: true });
    api("/api/call/end", {
      method: "POST",
      body: { sessionId: call.session.id },
    }).catch(() => {});
    closeCallLocal(call);
    toast("Call declined.", "info");
  }

  function userHangup() {
    const call = state.call;
    if (!call) return;
    if (call.incoming && !call.accepted) {
      declineIncoming();
      return;
    }
    if (call.active || call.connected) {
      endActiveCall(call, { notifyPeer: true });
    } else {
      cancelCall(call, "Call cancelled.");
    }
  }

  function cancelCall(call, message) {
    if (!call || call.ending) return;
    call.ending = true;
    sendSignal(call, "hangup", {}, { quiet: true });
    api("/api/call/cancel", {
      method: "POST",
      body: { sessionId: call.session.id },
    }).catch((err) => {
      if (err && (err.status === 409 || err.status === 403)) {
        api("/api/call/end", {
          method: "POST",
          body: { sessionId: call.session.id },
        }).catch(() => {});
      }
    });
    closeCallLocal(call);
    loadWallet({ silent: true });
    if (message) toast(message, "info");
  }

  function handlePeerHangup(call) {
    if (!call || state.call !== call) return;
    const wasActive =
      call.active ||
      call.connected ||
      (call.session && call.session.status === "active");
    if (wasActive) {
      endActiveCall(call, { notifyPeer: false });
    } else {
      api("/api/call/end", {
        method: "POST",
        body: { sessionId: call.session.id },
      }).catch(() => {});
      closeCallLocal(call);
      toast("Call ended.", "info");
      loadWallet({ silent: true });
    }
  }

  async function endActiveCall(call, options) {
    const opts = options || {};
    if (!call || state.call !== call || call.ending) return;
    call.ending = true;

    if (opts.notifyPeer !== false) {
      sendSignal(call, "hangup", {}, { quiet: true });
    }

    const sessionId = call.session && call.session.id;
    closeCallLocal(call);
    if (!sessionId) return;

    try {
      const res = await api("/api/call/end", {
        method: "POST",
        body: { sessionId },
        timeout: 15000,
      });
      if (!opts.quiet) showCallSummary(res.data || {});
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      if (!opts.quiet && err.status !== 404) {
        toast(
          "The call ended, but the final bill could not be synced. Your wallet will update shortly.",
          "error",
          6500
        );
      }
    } finally {
      loadWallet({ silent: true });
    }
  }

  function closeCallLocal(call, options) {
    const opts = options || {};
    if (!call) return;
    call.ended = true;
    stopCallResources(call);
    if (state.call === call) state.call = null;
    $("callScreen").hidden = true;
    syncOverlayState();
    if (opts.restoreFocus !== false && call.trigger && call.trigger.isConnected) {
      setTimeout(() => {
        if (call.trigger) call.trigger.focus();
      }, 30);
    }
  }

  function stopCallResources(call) {
    if (!call) return;
    if (call.ringTimer) clearTimeout(call.ringTimer);
    if (call.signalTimer) clearTimeout(call.signalTimer);
    if (call.sessionTimer) clearTimeout(call.sessionTimer);
    if (call.metricsTimer) clearInterval(call.metricsTimer);
    call.ringTimer = null;
    call.signalTimer = null;
    call.sessionTimer = null;
    call.metricsTimer = null;

    if (call.localStream) stopStream(call.localStream);
    call.localStream = null;

    if (call.pc) {
      const pc = call.pc;
      call.pc = null;
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch (_) {
        /* Already closed. */
      }
    }

    $("remoteVideo").srcObject = null;
    $("localVideo").srcObject = null;
    $("localPip").hidden = true;
    $("localPip").classList.remove("cam-off");
    $("audioHint").hidden = true;
    $("callScreen").classList.remove("is-live", "is-audio");
    $("callWaiting").setAttribute("aria-hidden", "false");
    $("remoteVideo").setAttribute("aria-hidden", "true");
    $("muteBtn").disabled = true;
    $("cameraBtn").disabled = true;
    $("acceptBtn").disabled = false;
    $("declineBtn").disabled = false;
  }

  function showCallSummary(data) {
    const duration = toNumber(data && data.durationSeconds, 0);
    const tokens = toNumber(data && data.tokensSpent, 0);
    const parts = ["Call ended"];
    if (duration > 0) parts.push(formatDuration(duration));
    parts.push(tokens > 0 ? tokenText(tokens) : "no tokens charged");
    toast(parts.join(" · "), tokens > 0 ? "info" : "success", 6500);
  }

  function abortActiveCall() {
    const call = state.call;
    if (!call) {
      if (!$("callScreen").hidden) {
        $("callScreen").hidden = true;
        syncOverlayState();
      }
      return;
    }
    call.ended = true;
    stopCallResources(call);
    state.call = null;
    $("callScreen").hidden = true;
    syncOverlayState();
  }

  /* ============================================================
     Events
  ============================================================ */

  function submitLogin(event) {
    event.preventDefault();
    const form = $("loginForm");
    const email = String(form.elements.email.value || "").trim();
    const password = String(form.elements.password.value || "");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormMsg($("loginMsg"), "Enter a valid email address.", "error");
      form.elements.email.focus();
      return;
    }
    if (!password) {
      setFormMsg($("loginMsg"), "Enter your password.", "error");
      form.elements.password.focus();
      return;
    }

    const button = $("loginBtn");
    setBusy(button, true, "Logging in…");
    setFormMsg($("loginMsg"), "Checking your details…", "");

    (async () => {
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          auth: false,
          body: { email, password },
        });
        subscribeAuthSuccess(res);
        setFormMsg($("loginMsg"), "Logged in.", "success");
        await afterAuth();
        toast("Welcome back, " + firstName(state.user && state.user.name) + ".", "success");
      } catch (err) {
        setFormMsg($("loginMsg"), authErrorMessage(err, "Could not log in."), "error");
      } finally {
        setBusy(button, false);
      }
    })();
  }

  function submitRegister(event) {
    event.preventDefault();
    const form = $("registerForm");
    const name = String(form.elements.name.value || "").trim();
    const email = String(form.elements.email.value || "").trim();
    const password = String(form.elements.password.value || "");
    const gender = String(form.elements.gender.value || "male");

    if (!name) {
      setFormMsg($("registerMsg"), "Enter your name.", "error");
      form.elements.name.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormMsg($("registerMsg"), "Enter a valid email address.", "error");
      form.elements.email.focus();
      return;
    }
    if (password.length < 6) {
      setFormMsg($("registerMsg"), "Use at least 6 characters for your password.", "error");
      form.elements.password.focus();
      return;
    }

    const button = $("registerBtn");
    setBusy(button, true, "Creating…");
    setFormMsg($("registerMsg"), "Creating your account…", "");

    (async () => {
      try {
        const res = await api("/api/auth/register", {
          method: "POST",
          auth: false,
          body: { name, email, password, gender },
        });
        const data = (res && res.data) || {};
        if (!data.token) {
          activateTab("login", true);
          $("loginForm").elements.email.value = email;
          setFormMsg(
            $("loginMsg"),
            "Account created. Log in to continue with your new account.",
            "success"
          );
          return;
        }
        subscribeAuthSuccess(res);
        await afterAuth();
        toast("Welcome, " + firstName(state.user && state.user.name) + ".", "success");
      } catch (err) {
        setFormMsg($("registerMsg"), authErrorMessage(err, "Could not create your account."), "error");
      } finally {
        setBusy(button, false);
      }
    })();
  }

  function logout() {
    clearSessionState();
    showAuth(true);
    activateTab("login", false);
    $("loginForm").reset();
    $("registerForm").reset();
    toast("You are logged out.", "info");
  }

  function handleCreatorGridClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || !$("creatorGrid").contains(button)) return;
    const creator = findCreator(button.dataset.id);
    if (!creator) {
      toast("That creator is no longer available.", "error");
      return;
    }
    if (button.dataset.action === "call") {
      openConfirm(creator, button);
    } else if (button.dataset.action === "chat") {
      openChat(creator, button);
    }
  }

  function clearSearch() {
    state.query = "";
    $("searchInput").value = "";
    renderCreators();
    $("searchInput").focus();
  }

  function resetToDiscover(event) {
    if (event) event.preventDefault();
    closeUserMenu();
    state.query = "";
    state.sort = "recommended";
    $("searchInput").value = "";
    $("sortSelect").value = "recommended";
    renderCreators();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function guardConfirmClose() {
    if ($("confirmStart").classList.contains("is-busy")) return;
    closeConfirm();
  }

  function trapFocus(event) {
    const overlays = [$("ageGate"), $("confirmModal"), $("chatDrawer"), $("callScreen")];
    const container = overlays.find((node) => node && !node.hidden);
    if (!container) return;

    const focusable = Array.from(
      container.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => node.getClientRects().length > 0 && !node.closest("[hidden]"));

    if (!focusable.length) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !container.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function onGlobalKeydown(event) {
    // Hard block: nothing in the app can be operated until 18+ is confirmed.
    if ($("ageGate") && !$("ageGate").hidden) {
      if (event.key === "Escape") event.preventDefault();
      if (event.key === "Tab") trapFocus(event);
      if (
        event.key === "Enter" &&
        event.target &&
        event.target.classList &&
        event.target.classList.contains("skip-link")
      ) event.preventDefault();
      return;
    }

    if (event.key === "Escape") {
      if (chatComposer.emojiOpen) {
        event.preventDefault();
        closeEmojiPicker();
        const emojiBtn = $("chatEmojiBtn");
        if (emojiBtn) emojiBtn.focus();
        return;
      }
      if (!$("confirmModal").hidden) {
        event.preventDefault();
        guardConfirmClose();
        return;
      }
      if (!$("chatDrawer").hidden) {
        event.preventDefault();
        closeChat();
        return;
      }
      if (!$("userMenu").hidden) {
        event.preventDefault();
        closeUserMenu();
        return;
      }
    }
    if (event.key === "Tab") trapFocus(event);
  }

  function bindEvents() {
    // 18+ gate
    const ageConfirm = $("ageGateConfirm");
    if (ageConfirm) ageConfirm.addEventListener("click", confirmAgeGate);
    const ageLeave = $("ageGateLeave");
    if (ageLeave) ageLeave.addEventListener("click", leaveAgeGate);

    $("tabLogin").addEventListener("click", () => activateTab("login", false));
    $("tabRegister").addEventListener("click", () => activateTab("register", false));
    document.querySelector(".tabs").addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const isLogin = !$("loginPanel").hidden;
      let next = isLogin ? "register" : "login";
      if (event.key === "Home") next = "login";
      if (event.key === "End") next = "register";
      activateTab(next, true);
    });

    $("loginForm").addEventListener("submit", submitLogin);
    $("registerForm").addEventListener("submit", submitRegister);

    $("userMenuBtn").addEventListener("click", toggleUserMenu);
    $("logoutBtn").addEventListener("click", logout);
    $("homeLink").addEventListener("click", resetToDiscover);

    document.addEventListener("click", (event) => {
      const wrap = document.querySelector(".user-menu-wrap");
      if (wrap && !wrap.contains(event.target) && !$("userMenu").hidden) closeUserMenu();

      // Close emoji picker when clicking outside it.
      if (chatComposer.emojiOpen) {
        const picker = $("chatEmojiPicker");
        const emojiBtn = $("chatEmojiBtn");
        if (
          picker &&
          emojiBtn &&
          !picker.contains(event.target) &&
          !emojiBtn.contains(event.target)
        ) {
          closeEmojiPicker();
        }
      }
    });

    let searchTimer = null;
    $("searchInput").addEventListener("input", (event) => {
      const value = event.target.value;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = value;
        renderCreators();
      }, 140);
    });

    $("sortSelect").addEventListener("change", (event) => {
      state.sort = event.target.value;
      renderCreators();
    });

    $("matchBtn").addEventListener("click", surpriseMe);
    $("retryBtn").addEventListener("click", loadCreators);
    $("emptyRetryBtn").addEventListener("click", loadCreators);
    $("emptyClearBtn").addEventListener("click", clearSearch);

    $("creatorGrid").addEventListener("click", handleCreatorGridClick);
    $("creatorGrid").addEventListener(
      "error",
      (event) => {
        const target = event.target;
        if (target && target.tagName === "IMG") {
          const avatar = target.closest(".avatar");
          if (avatar) avatar.classList.add("is-broken");
        }
      },
      true
    );

    $("chatClose").addEventListener("click", () => closeChat());
    $("chatBackdrop").addEventListener("click", () => closeChat());
    $("chatForm").addEventListener("submit", (event) => {
      event.preventDefault();
      sendChatMessage();
    });
    $("chatInput").addEventListener("input", () => {
      autoGrowChat();
      updateComposerSendState();
    });

    // Composer tools: emoji
    $("chatEmojiBtn").addEventListener("click", () => toggleEmojiPicker());
    $("chatEmojiClose").addEventListener("click", () => {
      closeEmojiPicker();
      $("chatEmojiBtn").focus();
    });
    $("chatEmojiGrid").addEventListener("click", (event) => {
      const target = event.target;
      const button = target && target.closest ? target.closest("[data-emoji]") : null;
      if (!button || !$("chatEmojiGrid").contains(button)) return;
      const emoji = button.dataset.emoji || button.textContent || "";
      if (emoji) insertEmojiAtCaret(emoji);
      // Keep currently rendered emoji mounted; recent list refreshes next time the picker opens.
    });

    // Composer tools: image
    $("chatImageBtn").addEventListener("click", () => {
      $("chatImageInput").click();
    });
    $("chatImageInput").addEventListener("change", handleImagePick);

    // Composer tools: voice note
    $("chatVoiceBtn").addEventListener("click", () => startVoiceRecording());

    // Attachment tray actions
    $("chatAttachmentPreview").addEventListener("click", (event) => {
      const target = event.target;
      const button = target && target.closest ? target.closest("[data-composer-action]") : null;
      if (!button || !$("chatAttachmentPreview").contains(button)) return;
      const action = button.dataset.composerAction || "";
      if (action === "remove-image") clearPendingImage();
      else if (action === "remove-voice") clearPendingVoice();
      else if (action === "stop-voice-recording") stopVoiceRecording();
      else if (action === "cancel-voice-recording") cancelVoiceRecording();
    });
    $("chatAttachmentPreview").addEventListener("input", (event) => {
      if (event.target && event.target.id === "chatImagePriceInput" && chatComposer.image) {
        chatComposer.image.imagePrice = event.target.value;
      }
    });

    // Unlock paid images
    $("chatList").addEventListener("click", (event) => {
      const target = event.target;
      const button = target && target.closest ? target.closest('[data-action="unlock-image"]') : null;
      if (!button || !$("chatList").contains(button)) return;
      event.preventDefault();
      unlockChatImage(button.dataset.id || "");
    });

    // Browser decode/network failures inside a message shouldn't leave a broken
    // native media element; replace it with an accessible fallback.
    $("chatList").addEventListener("error", (event) => {
      const target = event.target;
      if (!target) return;
      if (target.tagName === "IMG" && target.classList && target.classList.contains("msg-image")) {
        const bubble = target.closest(".msg-bubble");
        if (bubble) bubble.innerHTML = '<span class="msg-media-note">Image unavailable</span>';
      } else if (target.tagName === "AUDIO" && target.classList && target.classList.contains("msg-audio")) {
        const bubble = target.closest(".msg-bubble");
        if (bubble) bubble.innerHTML = '<span class="msg-media-note">Voice note unavailable</span>';
      }
    }, true);
    $("chatInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendChatMessage();
      }
    });

    $("confirmClose").addEventListener("click", guardConfirmClose);
    $("confirmCancel").addEventListener("click", guardConfirmClose);
    $("confirmBackdrop").addEventListener("click", guardConfirmClose);
    $("confirmStart").addEventListener("click", () => {
      if (state.confirmCreator) startOutgoingCall(state.confirmCreator);
    });

    $("muteBtn").addEventListener("click", toggleMute);
    $("cameraBtn").addEventListener("click", toggleCamera);
    $("hangupBtn").addEventListener("click", userHangup);
    $("acceptBtn").addEventListener("click", acceptIncoming);
    $("declineBtn").addEventListener("click", declineIncoming);
    $("enableAudioBtn").addEventListener("click", () => {
      attemptRemotePlayback();
    });

    document.addEventListener("keydown", onGlobalKeydown);

    window.addEventListener("offline", () => {
      toast("You are offline. Calls and messages may pause.", "error");
    });
    window.addEventListener("online", () => {
      toast("Back online.", "success");
    });

  }

  async function initialize() {
    installAudioDurationFix();
    installVoicePlayers();
    bindEvents();
    activateTab("login", false);
    updateWalletUI();

    if (hasAgeConsent()) hideAgeGate();
    else showAgeGate();

    if (!state.token) {
      showAuth(false);
      return;
    }

    $("authScreen").hidden = true;
    $("appScreen").hidden = false;
    syncOverlayState();
    setSkipTarget("app");
    $("creatorCount").textContent = "—";

    try {
      await loadMe();
      state.wallet = Number.isFinite(Number(state.user && state.user.tokens))
        ? Number(state.user.tokens)
        : null;
      renderUser();
      showApp();
      await Promise.allSettled([loadCreators(), loadWallet({ silent: true }), loadCreatorStatus()]);
      await loadActiveCall();
    } catch (err) {
      if (err.status === 401) {
        handleAuthExpired();
        return;
      }
      showAuth(false);
      setFormMsg(
        $("loginMsg"),
        errorMessage(err, "Could not verify your session. Please log in again."),
        "error"
      );
      toast(errorMessage(err, "Could not reach Seuxhub."), "error");
    }
  }

  initialize();
})();
