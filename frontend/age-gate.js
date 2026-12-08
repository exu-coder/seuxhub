/* Site-wide 18+ confirmation for the standalone frontend. */
(function () {
  "use strict";

  var KEY = "seux_age_gate_accepted";
  var OVERLAY_ID = "seuxAgeGate";

  function hasAgeConsent() {
    try {
      var raw = window.localStorage.getItem(KEY);
      if (!raw) return false;
      if (raw === "1" || raw === "accepted") return true;
      var parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.accepted === true);
    } catch (_) {
      return false;
    }
  }

  // The Match & Call app has its own integrated 18+ gate.
  if (window.location.pathname.indexOf("/app") === 0) return;
  if (document.getElementById("ageGate") || document.getElementById(OVERLAY_ID)) return;
  if (hasAgeConsent()) return;

  var overlay = document.createElement("div");
  overlay.id = OVERLAY_ID;
  overlay.className = "sx-age-gate";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "seuxAgeGateTitle");
  overlay.setAttribute("aria-describedby", "seuxAgeGateDesc");
  overlay.innerHTML =
    '<div class="sx-age-gate-card">' +
    '<div class="sx-age-gate-top"><span class="sx-age-gate-badge">18+</span><strong>Seuxhub</strong></div>' +
    '<p class="sx-age-gate-eyebrow">Before you enter</p>' +
    '<h1 id="seuxAgeGateTitle">This space is for adults.</h1>' +
    '<p id="seuxAgeGateDesc">Please confirm you are 18 or older. Live video, creator profiles, and private chats are only for adults.</p>' +
    '<div class="sx-age-gate-points"><span>Verified creators</span><span>Respectful chat</span><span>Leave anytime</span></div>' +
    '<div class="sx-age-gate-actions">' +
    '<button id="seuxAgeGateLeave" type="button" class="sx-age-gate-ghost">I’m under 18</button>' +
    '<button id="seuxAgeGateConfirm" type="button" class="sx-age-gate-primary"><span>I am 18 or older</span><i aria-hidden="true"></i></button>' +
    "</div>" +
    '<p class="sx-age-gate-fine">By continuing you agree to use Seuxhub respectfully.</p>' +
    "</div>";

  document.body.appendChild(overlay);
  document.documentElement.classList.add("sx-age-locked");
  document.body.classList.add("sx-age-locked");

  var app = document.getElementById("app");
  var previousInert = app ? app.inert : false;
  if (app) app.inert = true;

  var confirmBtn = document.getElementById("seuxAgeGateConfirm");
  var leaveBtn = document.getElementById("seuxAgeGateLeave");
  var previousFocus = document.activeElement;

  function removeKeydown() {
    document.removeEventListener("keydown", onKeydown, true);
  }

  function closeGate() {
    overlay.remove();
    document.documentElement.classList.remove("sx-age-locked");
    document.body.classList.remove("sx-age-locked");
    if (app) app.inert = previousInert;
    removeKeydown();
    if (previousFocus && previousFocus.focus) {
      try { previousFocus.focus(); } catch (_) { /* noop */ }
    }
  }

  function accept() {
    try {
      window.localStorage.setItem(KEY, JSON.stringify({ accepted: true, acceptedAt: new Date().toISOString() }));
    } catch (_) { /* noop */ }
    closeGate();
  }

  function leave() {
    window.location.replace("https://www.google.com/");
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== "Tab") return;
    var focusable = Array.prototype.slice.call(
      overlay.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    ).filter(function (node) { return !node.disabled && node.offsetParent !== null; });
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    var active = document.activeElement;
    if (event.shiftKey && (active === first || !overlay.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !overlay.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  if (confirmBtn) confirmBtn.addEventListener("click", accept);
  if (leaveBtn) leaveBtn.addEventListener("click", leave);
  document.addEventListener("keydown", onKeydown, true);

  window.setTimeout(function () {
    if (confirmBtn && confirmBtn.focus) confirmBtn.focus();
  }, 30);
})();
