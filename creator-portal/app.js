(() => {
  const API_KEY = 'seux_creator_api_base';
  const TOKEN_KEY = 'seux_creator_token';
  const $ = (id) => document.getElementById(id);
  const authMsg = $('authMsg');
  const applyMsg = $('applyMsg');
  const profileMsg = $('profileMsg');
  const statusLine = $('statusLine');
  const statusBadge = $('statusBadge');
  const earningsLine = $('earningsLine');

  let verifiedCreator = false;

  const DEFAULT_API_BASE = window.SEUX_API_BASE || '';
  function getApiBase() {
    return (localStorage.getItem(API_KEY) || DEFAULT_API_BASE || window.location.origin).replace(/\/$/, '');
  }
  function setApiBase(v) { localStorage.setItem(API_KEY, v.replace(/\/$/, '')); }
  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function setToken(t) { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }

  function esc(v){ return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function showMsg(el, text, type) {
    el.textContent = text || '';
    el.className = 'msg' + (type ? ' ' + type : '');
  }

  async function api(path, opts = {}) {
    const base = getApiBase();
    if (!base) throw new Error('Service is temporarily unavailable. Please try again later.');
    const headers = { ...(opts.headers || {}) };
    if (!(opts.body instanceof FormData)) headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(base + path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      const err = new Error(data.message || data.error || ('Request failed (' + res.status + ')'));
      err.status = res.status; err.data = data; throw err;
    }
    return data;
  }

  function setLoggedIn(loggedIn) {
    $('authCard').classList.toggle('hidden', loggedIn);
    $('appCard').classList.toggle('hidden', !loggedIn);
    $('logoutBtn').classList.toggle('hidden', !loggedIn);
  }

  function setBadge(status) {
    const map = {
      approved: ['Approved', 'approved'],
      pending: ['Pending review', 'pending'],
      rejected: ['Rejected', 'rejected'],
      not_applied: ['Not applied', ''],
    };
    const [label, cls] = map[status] || ['Not applied', ''];
    statusBadge.textContent = label;
    statusBadge.className = 'badge' + (cls ? ' ' + cls : '');
  }

  function toNumberOrEmpty(v) {
    if (v === null || v === undefined || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) ? n : '';
  }

  function normalizeChatPricingEnabled(v) {
    if (v === true || v === 'true' || v === 1 || v === '1') return true;
    if (v === false || v === 'false' || v === 0 || v === '0') return false;
    return null;
  }

  function syncChatPriceUI() {
    const enabled = $('chatPricingEnabled').value === 'true';
    const wrap = $('chatPriceWrap');
    const input = $('chatPrice');
    wrap.classList.toggle('field-disabled', !enabled);
    input.disabled = !enabled;
    if (!enabled) {
      if (input.value !== '') input.dataset.lastValue = input.value;
      input.value = '';
      input.placeholder = 'Free (no start price)';
    } else {
      input.placeholder = 'e.g. 15';
      if (input.value === '') input.value = input.dataset.lastValue || '';
    }
  }

  function prefillProfileForm(app, user) {
    const f = $('profileForm');
    if (!f) return;
    const name = app?.name ?? app?.displayName ?? user?.name ?? '';
    const age = app?.age ?? '';
    const country = app?.country ?? '';
    const bio = app?.bio ?? '';

    // Always overwrite from server so a different user never sees stale values.
    f.displayName.value = name ?? '';
    f.age.value = (age === '' || age === null || age === undefined) ? '' : age;
    f.country.value = country ?? '';
    f.bio.value = bio ?? '';

    // Pricing: always reflect server values when present.
    const hasCallRate = app && (app.callRatePerMinute !== undefined && app.callRatePerMinute !== null);
    const hasChatPrice = app && (app.chatPrice !== undefined && app.chatPrice !== null);
    const chatEnabled = normalizeChatPricingEnabled(app?.chatPricingEnabled);

    $('callRatePerMinute').value = hasCallRate ? toNumberOrEmpty(app.callRatePerMinute) : '';
    if (chatEnabled !== null) $('chatPricingEnabled').value = chatEnabled ? 'true' : 'false';
    else if (hasChatPrice && Number(app.chatPrice) > 0) $('chatPricingEnabled').value = 'true';
    else $('chatPricingEnabled').value = 'false';

    $('chatPrice').value = hasChatPrice ? toNumberOrEmpty(app.chatPrice) : '';
    $('chatPrice').dataset.lastValue = hasChatPrice ? String(toNumberOrEmpty(app.chatPrice)) : '';

    const hasImagePrice = app && (app.imagePrice !== undefined && app.imagePrice !== null);
    if ($('imagePrice')) $('imagePrice').value = hasImagePrice ? toNumberOrEmpty(app.imagePrice) : 0;
    syncChatPriceUI();
  }

  function clearMedia() {
    photoDataUrl = '';
    voiceDataUrl = '';
    const pp = $('photoPreview');
    if (pp) { pp.removeAttribute('src'); pp.classList.add('hidden'); }
    const vp = $('voicePreview');
    if (vp) { vp.removeAttribute('src'); vp.classList.add('hidden'); }
    const pi = $('photoInput'); if (pi) pi.value = '';
    const vi = $('voiceInput'); if (vi) vi.value = '';
    const rs = $('recordState'); if (rs) rs.textContent = 'Or upload an audio file.';
  }

  function resetDashboardState() {
    ['loginForm','registerForm','applyForm','profileForm','withdrawForm'].forEach((id) => {
      const f = $(id); if (f) f.reset();
    });
    clearMedia();
    ['authMsg','applyMsg','profileMsg','withdrawMsg'].forEach((id) => {
      const el = $(id); if (el) showMsg(el, '');
    });
    const wl = $('withdrawList'); if (wl) wl.innerHTML = '<span class="hint">No withdraw requests yet.</span>';
    const wb = $('walletBalance'); if (wb) wb.textContent = '0';
    const el = $('earningsLine'); if (el) el.textContent = 'Total earned: 0 tokens';
    const badge = $('statusBadge'); if (badge) { badge.textContent = 'Not applied'; badge.className = 'badge'; }
    resetCallsState();
  }

  async function loadWithdrawals() {
    try {
      const [eRes, wRes] = await Promise.all([api('/api/creator/earnings'), api('/api/creator/withdrawals')]);
      const e = eRes.data || {};
      if ($('walletBalance')) $('walletBalance').textContent = String(e.available ?? e.balance ?? 0);
      if ($('withdrawHint')) $('withdrawHint').textContent = `Minimum withdraw: ${e.minWithdrawCoins || 50} coins. Withdraw methods: bKash, Nagad, Rocket.`;
      const list = wRes.data || [];
      const el = $('withdrawList');
      if (!el) return;
      if (!list.length) { el.innerHTML = '<span class="hint">No withdraw requests yet.</span>'; return; }
      el.innerHTML = list.map(w => `
        <div style="padding:10px 0;border-bottom:1px solid #eef1f6;font-size:13px">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
            <strong>${Number(w.coins||0)} coins</strong>
            <span class="badge ${w.status==='paid'||w.status==='approved'?'approved':(w.status==='pending'?'pending':(w.status==='rejected'?'rejected':''))}" style="font-size:11px;padding:6px 10px">${esc(w.status||'pending')}</span>
          </div>
          <div class="hint">${esc(w.method||'')} • ${esc(w.accountNumber||'')} • ${new Date(w.createdAt).toLocaleString()}</div>
          ${w.note?`<div class="hint">Note: ${esc(w.note)}</div>`:''}
        </div>`).join('');
    } catch (err) {
      if ($('withdrawHint')) $('withdrawHint').textContent = 'Withdraw info unavailable: ' + err.message;
    }
  }

  async function loadMe() {
    try {
      const res = await api('/api/creator/me');
      const d = res.data;
      $('welcomeTitle').textContent = 'Welcome, ' + (d.user?.name || 'Creator');
      setBadge(d.creatorStatus || 'not_applied');
      verifiedCreator = !!d.isVerifiedCreator;
      updateCallsAvailability();
      if (d.isVerifiedCreator) {
        statusLine.textContent = 'Your account is verified. You can receive calls from male users on Seuxhub and earn 70% per minute.';
      } else if (d.creatorStatus === 'pending') {
        statusLine.textContent = 'Your application is pending admin review. You will be able to receive calls after approval.';
      } else if (d.creatorStatus === 'rejected') {
        statusLine.textContent = 'Your application was rejected. ' + (d.application?.reviewNote ? ('Reason: ' + d.application.reviewNote) : 'You can submit again.');
      } else {
        statusLine.textContent = 'Submit photo + voice to apply for female creator verification.';
      }
      earningsLine.textContent = 'Total earned: ' + (d.earnings?.totalTokens || 0) + ' tokens (' + (d.earnings?.count || 0) + ' call sessions)';
      // prefill apply form (always reset first to avoid stale cross-user data)
      {
        const f = $('applyForm');
        const a = d.application || {};
        f.displayName.value = a.name || '';
        f.age.value = a.age || '';
        f.country.value = a.country || '';
        f.bio.value = a.bio || '';
        clearMedia();
      }
      prefillProfileForm(d.application || null, d.user || null);
      await loadWithdrawals();
      setLoggedIn(true);
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        setToken('');
        resetDashboardState();
        setLoggedIn(false);
      } else {
        showMsg(authMsg, e.message, 'error');
        setLoggedIn(false);
      }
    }
  }

  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      $('loginForm').classList.toggle('hidden', tab !== 'login');
      $('registerForm').classList.toggle('hidden', tab !== 'register');
      showMsg(authMsg, '');
    });
  });

  // API base is configured automatically (no manual input).

  $('logoutBtn').addEventListener('click', () => {
    setToken('');
    resetDashboardState();
    setLoggedIn(false);
    showMsg(authMsg, 'Logged out.');
  });

  // Login
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg(authMsg, 'Logging in...');
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) });
      setToken(res.data.token);
      showMsg(authMsg, 'Login successful.', 'success');
      await loadMe();
    } catch (err) { showMsg(authMsg, err.message, 'error'); }
  });

  // Register
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg(authMsg, 'Creating account...');
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password'), gender: 'female' }) });
      setToken(res.data.token);
      showMsg(authMsg, 'Account created.', 'success');
      await loadMe();
    } catch (err) { showMsg(authMsg, err.message, 'error'); }
  });

  // Photo preview
  let photoDataUrl = '';
  $('photoInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    photoDataUrl = await fileToDataUrl(file, 1280);
    $('photoPreview').src = photoDataUrl;
    $('photoPreview').classList.remove('hidden');
  });

  function fileToDataUrl(file, maxDim) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) {
        const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); return;
      }
      const img = new Image();
      const r = new FileReader();
      r.onload = () => { img.onload = () => {
        let { width, height } = img;
        if (maxDim && (width > maxDim || height > maxDim)) {
          const scale = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * scale); height = Math.round(height * scale);
        }
        const c = document.createElement('canvas'); c.width = width; c.height = height;
        c.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      }; img.onerror = reject; img.src = r.result; };
      r.onerror = reject; r.readAsDataURL(file);
    });
  }

  function fileToDataUrlRaw(file) {
    return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
  }

  // Voice recording / upload
  let voiceDataUrl = '';
  let mediaRecorder = null;
  let chunks = [];
  $('voiceInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    voiceDataUrl = await fileToDataUrlRaw(file);
    $('voicePreview').src = voiceDataUrl;
    $('voicePreview').classList.remove('hidden');
    $('recordState').textContent = 'Audio file selected.';
  });

  $('recordBtn').addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
      mediaRecorder.onstop = async () => {
        const blob = new Blob(chunks, { type: 'audio/webm' });
        voiceDataUrl = await fileToDataUrlRaw(blob);
        $('voicePreview').src = voiceDataUrl;
        $('voicePreview').classList.remove('hidden');
        $('recordState').textContent = 'Voice recorded.';
        stream.getTracks().forEach(t => t.stop());
      };
      mediaRecorder.start();
      $('recordBtn').disabled = true;
      $('stopRecordBtn').disabled = false;
      $('recordState').textContent = 'Recording...';
    } catch (err) {
      $('recordState').textContent = 'Microphone unavailable. Upload an audio file instead.';
    }
  });
  $('stopRecordBtn').addEventListener('click', () => {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    $('recordBtn').disabled = false;
    $('stopRecordBtn').disabled = true;
  });

  // Profile & pricing
  $('chatPricingEnabled').addEventListener('change', () => {
    // remember last non-empty chat price when switching modes
    const chatPriceInput = $('chatPrice');
    if (chatPriceInput.value !== '') chatPriceInput.dataset.lastValue = chatPriceInput.value;
    syncChatPriceUI();
  });
  syncChatPriceUI();

  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg(profileMsg, 'Saving profile & pricing...');
    const f = e.target;
    const chatPricingEnabled = $('chatPricingEnabled').value === 'true';
    const callRateRaw = $('callRatePerMinute').value;
    const chatPriceRaw = $('chatPrice').value;
    const imagePriceRaw = $('imagePrice') ? $('imagePrice').value : '';

    const payload = {
      displayName: (f.displayName.value || '').trim(),
      age: f.age.value ? Number(f.age.value) : undefined,
      country: (f.country.value || '').trim(),
      bio: (f.bio.value || '').trim(),
      callRatePerMinute: callRateRaw === '' ? null : Math.max(0, Math.floor(Number(callRateRaw))),
      chatPricingEnabled,
      chatPrice: chatPricingEnabled ? (chatPriceRaw === '' ? 0 : Math.max(0, Math.floor(Number(chatPriceRaw)))) : 0,
      imagePrice: imagePriceRaw === '' ? 0 : Math.max(0, Math.floor(Number(imagePriceRaw))),
    };

    // remove undefined age to avoid sending NaN-ish values; keep empty strings as-is (backend can ignore)
    if (payload.age === undefined || !Number.isFinite(payload.age)) delete payload.age;
    if (payload.callRatePerMinute !== null && !Number.isFinite(payload.callRatePerMinute)) payload.callRatePerMinute = null;
    if (!Number.isFinite(payload.chatPrice)) payload.chatPrice = 0;
    if (!Number.isFinite(payload.imagePrice)) payload.imagePrice = 0;

    try {
      const res = await api('/api/creator/profile', { method: 'PATCH', body: JSON.stringify(payload) });
      showMsg(profileMsg, (res && (res.message || 'Profile & pricing saved.')) || 'Profile & pricing saved.', 'success');
      // Refresh from server so displayed values reflect saved state.
      await loadMe();
      showMsg(profileMsg, (res && (res.message || 'Profile & pricing saved.')) || 'Profile & pricing saved.', 'success');
    } catch (err) {
      const msg = err.status === 404
        ? 'Profile/pricing endpoint not found. Please update the backend (PATCH /api/creator/profile).'
        : err.message;
      showMsg(profileMsg, msg, 'error');
    }
  });

  // Apply
  $('applyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg(applyMsg, 'Submitting application...');
    try {
      const fd = new FormData(e.target);
      if (!photoDataUrl) {
        const photoFile = $('photoInput').files?.[0];
        if (photoFile) photoDataUrl = await fileToDataUrl(photoFile, 1280);
      }
      if (!voiceDataUrl) {
        const voiceFile = $('voiceInput').files?.[0];
        if (voiceFile) voiceDataUrl = await fileToDataUrlRaw(voiceFile);
      }
      if (!photoDataUrl) throw new Error('Photo is required.');
      if (!voiceDataUrl) throw new Error('Voice is required (record or upload).');

      const res = await api('/api/creator/apply', {
        method: 'POST',
        body: JSON.stringify({
          displayName: fd.get('displayName'),
          age: Number(fd.get('age')),
          country: fd.get('country'),
          bio: fd.get('bio'),
          gender: 'female',
          photoDataUrl,
          voiceDataUrl,
        })
      });
      showMsg(applyMsg, res.message || 'Application submitted.', 'success');
      await loadMe();
    } catch (err) { showMsg(applyMsg, err.message, 'error'); }
  });

  // Withdraw
  $('withdrawForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg($('withdrawMsg'), 'Submitting withdraw request...');
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/creator/withdrawals', {
        method: 'POST',
        body: JSON.stringify({
          method: fd.get('method'),
          accountNumber: fd.get('accountNumber'),
          accountName: fd.get('accountName'),
          coins: Number(fd.get('coins')),
        })
      });
      showMsg($('withdrawMsg'), res.message || 'Withdraw request submitted.', 'success');
      e.target.reset();
      await loadMe();
    } catch (err) {
      showMsg($('withdrawMsg'), err.message, 'error');
    }
  });

  // ---------------------------------------------------------------------------
  // Receive calls (verified creators)
  // ---------------------------------------------------------------------------
  let callsOnline = false;
  let pendingTimer = null;
  let pendingBusy = false;
  let pendingWarned = false;
  let lastPending = [];
  let activeCall = null;
  const ignoredCallIds = new Set();

  function setCallsMessage(text, type) {
    const el = $('callsMsg');
    if (el) showMsg(el, text, type);
  }

  function fmtDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function estimateEarnings(elapsedSeconds, rate) {
    return Math.ceil(Math.max(0, elapsedSeconds) / 60) * Number(rate || 0) * 0.7;
  }

  function updateCallsAvailability() {
    const locked = $('callsLocked');
    const controls = $('callsControls');
    const body = $('callsBody');
    if (!locked) return;
    locked.classList.toggle('hidden', verifiedCreator);
    if (controls) controls.classList.toggle('hidden', !verifiedCreator);
    if (body) body.classList.toggle('hidden', !verifiedCreator);
    if (!verifiedCreator) setCallsOnline(false);
  }

  function updateCallsStateRow() {
    const dot = $('callsStateDot');
    const text = $('callsStateText');
    if (!dot || !text) return;
    dot.classList.toggle('on', callsOnline);
    const btn = $('onlineToggle');
    if (btn) btn.disabled = !!activeCall;
    if (activeCall) text.textContent = 'In call with ' + (activeCall.callerName || 'caller') + '.';
    else if (callsOnline) text.textContent = 'Online. Waiting for incoming calls...';
    else text.textContent = 'Offline. Go online to receive calls.';
  }

  function updateCallsIdle() {
    const idle = $('callsIdle');
    const wrap = $('incomingWrap');
    if (!idle) return;
    const hasIncoming = !!wrap && !wrap.classList.contains('hidden') && wrap.children.length > 0;
    idle.classList.toggle('hidden', !!activeCall || hasIncoming);
    if (!callsOnline) idle.textContent = 'Go online to start receiving calls.';
    else if (!activeCall) idle.textContent = 'You are online. Waiting for incoming calls...';
  }

  function syncOnlineToggle() {
    const btn = $('onlineToggle');
    const label = $('onlineLabel');
    if (btn) {
      btn.classList.toggle('on', callsOnline);
      btn.setAttribute('aria-pressed', callsOnline ? 'true' : 'false');
    }
    if (label) label.textContent = callsOnline ? 'Online' : 'Offline';
  }

  function setCallsOnline(next) {
    const online = !!next && verifiedCreator;
    if (callsOnline === online) { syncOnlineToggle(); return; }
    callsOnline = online;
    syncOnlineToggle();
    if (callsOnline) {
      pendingWarned = false;
      setCallsMessage('You are online. Waiting for incoming calls...');
      startPendingPoll();
      pollPending();
    } else {
      stopPendingPoll();
      lastPending = [];
      renderPending([]);
      setCallsMessage('You are offline.');
    }
    updateCallsStateRow();
    updateCallsIdle();
  }

  function startPendingPoll() {
    if (pendingTimer) return;
    pendingTimer = setInterval(pollPending, 3000);
  }

  function stopPendingPoll() {
    if (pendingTimer) { clearInterval(pendingTimer); pendingTimer = null; }
  }

  async function pollPending() {
    if (!callsOnline || pendingBusy) return;
    pendingBusy = true;
    try {
      const res = await api('/api/signaling/pending');
      pendingWarned = false;
      lastPending = Array.isArray(res.data) ? res.data : [];
      if (!activeCall) renderPending(lastPending);
    } catch (err) {
      if (!pendingWarned && err.status !== 401 && err.status !== 403) {
        pendingWarned = true;
        setCallsMessage(
          err.status === 404
            ? 'Call service is not available yet. Please try again later.'
            : ('Could not check incoming calls: ' + err.message),
          'error'
        );
      }
    } finally {
      pendingBusy = false;
    }
  }

  function renderPending(list) {
    const wrap = $('incomingWrap');
    if (!wrap) return;
    const items = (Array.isArray(list) ? list : []).filter((c) =>
      c && c.id && (!c.status || c.status === 'ringing') && !ignoredCallIds.has(String(c.id))
    );
    if (activeCall || !items.length) {
      wrap.innerHTML = '';
      wrap.classList.add('hidden');
      updateCallsIdle();
      return;
    }
    wrap.classList.remove('hidden');
    wrap.innerHTML = items.map((c) => {
      const initial = esc(String(c.callerName || 'C').trim().charAt(0).toUpperCase() || 'C');
      const avatar = c.callerAvatar
        ? `<img src="${esc(c.callerAvatar)}" alt="" onerror="this.remove()" />`
        : `<span>${initial}</span>`;
      const rate = Number(c.ratePerMinute || 0);
      return `
        <div class="incoming-card">
          <div class="caller-avatar">${avatar}</div>
          <div class="incoming-info">
            <strong>${esc(c.callerName || 'Incoming caller')}</strong>
            <span class="hint">${rate} coins/min &bull; you earn ${Math.floor(rate * 0.7)}/min</span>
          </div>
          <div class="incoming-actions">
            <button class="decline-btn" type="button" data-decline="${esc(c.id)}">Decline</button>
            <button class="accept-btn" type="button" data-accept="${esc(c.id)}">Accept</button>
          </div>
        </div>`;
    }).join('');
    updateCallsIdle();
  }

  async function declineIncomingCall(item, btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Declining...'; }
    try {
      await api('/api/call/decline', { method: 'POST', body: JSON.stringify({ sessionId: item.id }) });
      ignoredCallIds.add(String(item.id));
      lastPending = lastPending.filter((c) => String(c.id) !== String(item.id));
      renderPending(lastPending);
      setCallsMessage('Call declined.');
    } catch (err) {
      setCallsMessage('Could not decline the call: ' + err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Decline'; }
    }
  }

  async function acceptIncomingCall(item, btn) {
    if (activeCall) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }
    setCallsMessage('Accepting call...');

    let session;
    try {
      const res = await api('/api/call/accept', { method: 'POST', body: JSON.stringify({ sessionId: item.id }) });
      session = res.data || {};
    } catch (err) {
      setCallsMessage('Could not accept the call: ' + err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Accept'; }
      return;
    }

    ignoredCallIds.add(String(item.id));
    const call = {
      sessionId: item.id,
      callerId: item.callerId || session.callerId || '',
      callerName: item.callerName || session.callerName || 'Caller',
      rate: Number(session.ratePerMinute ?? item.ratePerMinute ?? 0) || 0,
      pc: null,
      localStream: null,
      remoteStream: null,
      seen: new Set(),
      iceQueue: [],
      lastSince: 0,
      pollBusy: false,
      remoteSet: false,
      baseElapsed: Math.max(0, Number(session.elapsedSeconds) || 0),
      connectedAt: Date.now(),
      timerId: null,
      pollId: null,
    };
    activeCall = call;
    showActiveCall(call);

    // Build the peer connection before any signaling arrives.
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
    } catch (err) {
      activeCall = null;
      const wrap = $('activeCall');
      if (wrap) wrap.classList.add('hidden');
      setCallsMessage('Your browser cannot start calls: ' + err.message, 'error');
      updateCallsStateRow();
      updateCallsIdle();
      try { await api('/api/call/end', { method: 'POST', body: JSON.stringify({ sessionId: item.id, seconds: 0 }) }); } catch (e) {}
      if (callsOnline) pollPending();
      return;
    }
    call.pc = pc;
    pc.onicecandidate = (ev) => {
      if (ev.candidate) sendSignal(call, 'ice', ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate);
    };
    pc.ontrack = (ev) => attachRemoteStream(call, ev);
    pc.onconnectionstatechange = () => {
      if (activeCall !== call) return;
      if (pc.connectionState === 'connected') {
        setCallPlaceholder('');
      } else if (pc.connectionState === 'failed') {
        setCallPlaceholder('Connection lost. Hang up and wait for a new call.');
        setCallsMessage('The media connection failed. Please hang up and try again.', 'error');
      }
    };

    const stream = await getCallMedia();
    if (activeCall !== call) {
      // Hung up while the permission prompt was open.
      if (stream) stream.getTracks().forEach((t) => t.stop());
      return;
    }
    if (stream) {
      call.localStream = stream;
      stream.getTracks().forEach((track) => { try { pc.addTrack(track, stream); } catch (e) {} });
      attachLocalStream(stream);
    }

    startCallTimer(call);
    startSignalingPoll(call);
  }

  function showActiveCall(call) {
    const wrap = $('activeCall');
    if (!wrap) return;
    ignoredCallIds.add(String(call.sessionId));
    lastPending = [];
    renderPending([]);
    wrap.classList.remove('hidden');

    const peer = $('callPeer');
    if (peer) peer.textContent = `${call.callerName} - ${call.rate} coins/min - you earn ${Math.floor(call.rate * 0.7)}/min`;
    const rateEl = $('callRate');
    if (rateEl) rateEl.textContent = call.rate + '/min';

    const rv = $('remoteVideo'); if (rv) rv.srcObject = null;
    const lv = $('localVideo'); if (lv) { lv.srcObject = null; lv.classList.add('hidden'); }
    setCallPlaceholder('Connecting...');
    updateCallTimer(call);
    updateCallsStateRow();
    updateCallsIdle();
  }

  function attachLocalStream(stream) {
    const lv = $('localVideo');
    if (!lv) return;
    lv.srcObject = stream;
    lv.classList.toggle('hidden', !stream.getVideoTracks().length);
    if (!lv.classList.contains('hidden')) {
      const p = lv.play(); if (p && p.catch) p.catch(() => {});
    }
  }

  function attachRemoteStream(call, ev) {
    if (activeCall !== call) return;
    let stream = ev.streams && ev.streams[0];
    if (!stream) {
      if (!call.remoteStream) call.remoteStream = new MediaStream();
      call.remoteStream.addTrack(ev.track);
      stream = call.remoteStream;
    }
    call.remoteStream = stream;
    const rv = $('remoteVideo');
    if (rv) {
      if (rv.srcObject !== stream) rv.srcObject = stream;
      const p = rv.play(); if (p && p.catch) p.catch(() => {});
    }
    setCallPlaceholder('');
  }

  function setCallPlaceholder(text) {
    const el = $('remotePlaceholder');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('hidden', !text);
  }

  async function getCallMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCallsMessage('Camera and microphone are not supported in this browser. You can still receive the caller\'s audio and video.', 'error');
      return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    } catch (err) {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
        setCallsMessage('Camera unavailable - joined with audio only.');
        return audioOnly;
      } catch (err2) {
        setCallsMessage('Camera and microphone unavailable. You can still see and hear the caller.', 'error');
        return null;
      }
    }
  }

  function callElapsed(call) {
    return Math.max(0, Math.floor(call.baseElapsed + (Date.now() - call.connectedAt) / 1000));
  }

  function updateCallTimer(call) {
    if (activeCall !== call) return;
    const elapsed = callElapsed(call);
    const timer = $('callTimer');
    if (timer) timer.textContent = fmtDuration(elapsed);
    const earn = $('callEarnings');
    if (earn) earn.textContent = Math.floor(estimateEarnings(elapsed, call.rate)) + ' coins';
  }

  function startCallTimer(call) {
    updateCallTimer(call);
    if (call.timerId) clearInterval(call.timerId);
    call.timerId = setInterval(() => updateCallTimer(call), 1000);
  }

  function startSignalingPoll(call) {
    if (call.pollId) clearInterval(call.pollId);
    pollSignals(call);
    call.pollId = setInterval(() => pollSignals(call), 700);
  }

  function stopSignalingPoll(call) {
    if (call.pollId) { clearInterval(call.pollId); call.pollId = null; }
  }

  function signalTimeMs(msg) {
    const v = msg && (msg.createdAt ?? msg.ts ?? msg.at ?? msg.time ?? msg.timestamp);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function signalKey(msg) {
    if (msg.id !== undefined && msg.id !== null) return 'id:' + msg.id;
    let payload = '';
    try { payload = JSON.stringify(msg.payload || null); } catch (e) { payload = ''; }
    return 'k:' + signalTimeMs(msg) + ':' + msg.type + ':' + payload.slice(0, 120);
  }

  async function pollSignals(call) {
    if (activeCall !== call || call.pollBusy) return;
    call.pollBusy = true;
    try {
      const since = encodeURIComponent(String(call.lastSince || 0));
      const res = await api(`/api/signaling/poll?since=${since}&sessionId=${encodeURIComponent(call.sessionId)}`);
      const d = res.data || {};
      const messages = Array.isArray(d.messages) ? d.messages : [];
      let maxSeen = call.lastSince || 0;
      for (const msg of messages) {
        if (!msg || !msg.type) continue;
        maxSeen = Math.max(maxSeen, signalTimeMs(msg));
        const key = signalKey(msg);
        if (call.seen.has(key)) continue;
        call.seen.add(key);
        await handleSignal(call, msg);
        if (activeCall !== call) break;
      }
      const serverNow = Number(d.now);
      if (Number.isFinite(serverNow)) maxSeen = Math.max(maxSeen, serverNow);
      call.lastSince = maxSeen;
    } catch (err) {
      // Transient poll failures are expected; keep the loop alive.
    } finally {
      call.pollBusy = false;
    }
  }

  function extractDescription(payload, fallbackType) {
    let value = payload;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { return { type: fallbackType || 'offer', sdp: payload }; }
    }
    if (!value || typeof value !== 'object') return null;
    const desc = value.sdp ? value : (value.description || value.offer || value.answer || null);
    if (!desc) return null;
    if (typeof desc === 'string') return { type: fallbackType || 'offer', sdp: desc };
    if (!desc.sdp) return null;
    return { type: desc.type || fallbackType || 'offer', sdp: desc.sdp };
  }

  function extractCandidate(payload) {
    let value = payload;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { return { candidate: payload }; }
    }
    if (!value || typeof value !== 'object') return null;
    const candidate = value.candidate !== undefined ? value.candidate : value;
    if (typeof candidate === 'string') return { candidate };
    if (!candidate || typeof candidate !== 'object' || !candidate.candidate) return null;
    return candidate;
  }

  async function handleSignal(call, msg) {
    const pc = call.pc;
    if (!pc) return;
    const type = String(msg.type);

    if (type === 'offer') {
      const desc = extractDescription(msg.payload, 'offer');
      if (!desc) return;
      try {
        await pc.setRemoteDescription(desc);
        call.remoteSet = true;
        for (const candidate of call.iceQueue.splice(0)) {
          try { await pc.addIceCandidate(candidate); } catch (e) {}
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await sendSignal(call, 'answer', pc.localDescription);
        setCallPlaceholder('Connecting...');
      } catch (err) {
        setCallsMessage('Could not establish the call: ' + err.message, 'error');
      }
    } else if (type === 'ice') {
      const candidate = extractCandidate(msg.payload);
      if (!candidate) return;
      if (call.remoteSet) {
        try { await pc.addIceCandidate(candidate); } catch (e) {}
      } else {
        call.iceQueue.push(candidate);
      }
    } else if (type === 'hangup') {
      if (activeCall !== call) return;
      setCallsMessage('The caller ended the call.');
      await endCall({ notify: false });
    }
  }

  async function sendSignal(call, type, payload) {
    try {
      await api('/api/signaling/send', {
        method: 'POST',
        body: JSON.stringify({ sessionId: call.sessionId, to: call.callerId || undefined, type, payload }),
      });
    } catch (err) {
      if (type === 'hangup' && err.status !== 404) {
        setCallsMessage('Call ended locally; the server notice failed.', 'error');
      }
    }
  }

  async function endCall(opts = {}) {
    const call = activeCall;
    if (!call) return;
    activeCall = null;
    const elapsed = callElapsed(call);

    stopSignalingPoll(call);
    if (call.timerId) { clearInterval(call.timerId); call.timerId = null; }

    try { if (call.localStream) call.localStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try {
      if (call.pc) {
        call.pc.ontrack = null;
        call.pc.onicecandidate = null;
        call.pc.onconnectionstatechange = null;
        call.pc.close();
      }
    } catch (e) {}
    call.pc = null;
    call.localStream = null;
    call.remoteStream = null;

    const wrap = $('activeCall');
    if (wrap) wrap.classList.add('hidden');
    const rv = $('remoteVideo'); if (rv) rv.srcObject = null;
    const lv = $('localVideo'); if (lv) { lv.srcObject = null; lv.classList.add('hidden'); }
    setCallPlaceholder('Connecting...');

    if (opts.notify !== false) await sendSignal(call, 'hangup', { reason: opts.reason || 'hangup' });
    try {
      await api('/api/call/end', { method: 'POST', body: JSON.stringify({ sessionId: call.sessionId, seconds: elapsed }) });
      if (opts.notify !== false) setCallsMessage('Call ended.');
    } catch (err) {
      if (opts.notify !== false && err.status !== 404) {
        setCallsMessage('Call disconnected, but billing confirmation failed: ' + err.message, 'error');
      }
    }

    updateCallsStateRow();
    updateCallsIdle();
    if (callsOnline) pollPending();
    loadWithdrawals();
  }

  function resetCallsState() {
    stopPendingPoll();
    pendingBusy = false;
    pendingWarned = false;
    lastPending = [];
    ignoredCallIds.clear();

    if (activeCall) {
      const call = activeCall;
      activeCall = null;
      stopSignalingPoll(call);
      if (call.timerId) clearInterval(call.timerId);
      try { if (call.localStream) call.localStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      try {
        if (call.pc) {
          call.pc.ontrack = null;
          call.pc.onicecandidate = null;
          call.pc.onconnectionstatechange = null;
          call.pc.close();
        }
      } catch (e) {}
      // Best-effort notify + settle the session (never awaited on logout).
      sendSignal(call, 'hangup', { reason: 'logout' });
      api('/api/call/end', { method: 'POST', body: JSON.stringify({ sessionId: call.sessionId, seconds: callElapsed(call) }) }).catch(() => {});
    }

    callsOnline = false;
    verifiedCreator = false;
    syncOnlineToggle();
    const wrap = $('incomingWrap'); if (wrap) { wrap.innerHTML = ''; wrap.classList.add('hidden'); }
    const active = $('activeCall'); if (active) active.classList.add('hidden');
    const rv = $('remoteVideo'); if (rv) rv.srcObject = null;
    const lv = $('localVideo'); if (lv) { lv.srcObject = null; lv.classList.add('hidden'); }
    setCallPlaceholder('Connecting...');
    setCallsMessage('');
    updateCallsAvailability();
    updateCallsStateRow();
    updateCallsIdle();
  }

  $('onlineToggle').addEventListener('click', () => {
    setCallsOnline(!callsOnline);
  });

  $('hangupBtn').addEventListener('click', () => {
    endCall({ notify: true, reason: 'hangup' });
  });

  $('incomingWrap').addEventListener('click', (e) => {
    const acceptBtn = e.target.closest('[data-accept]');
    if (acceptBtn) {
      const item = lastPending.find((c) => c && String(c.id) === acceptBtn.dataset.accept);
      if (item) acceptIncomingCall(item, acceptBtn);
      return;
    }
    const declineBtn = e.target.closest('[data-decline]');
    if (declineBtn) {
      const item = lastPending.find((c) => c && String(c.id) === declineBtn.dataset.decline);
      if (item) declineIncomingCall(item, declineBtn);
    }
  });

  // Some browsers block remote audio until a user gesture; let a tap resume it.
  $('remoteVideo').addEventListener('click', () => {
    const p = $('remoteVideo').play(); if (p && p.catch) p.catch(() => {});
  });

  // Best-effort hangup/settle when the tab is closed mid-call.
  window.addEventListener('beforeunload', () => {
    if (!activeCall) return;
    const call = activeCall;
    try { if (call.localStream) call.localStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try {
      const base = getApiBase();
      const token = getToken();
      if (!base || !token) return;
      fetch(base + '/api/call/end', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ sessionId: call.sessionId, seconds: callElapsed(call) }),
      }).catch(() => {});
    } catch (e) {}
  });

  // init
  (async () => {
    if (getToken()) {
      setLoggedIn(true);
      await loadMe();
    } else {
      setLoggedIn(false);
    }
  })();
})();

// Dashboard sub-page tabs (Verification / Withdraw / Profile / Calls)
(function(){
  const tabs = Array.from(document.querySelectorAll('[data-dash-page]'));
  const pages = Array.from(document.querySelectorAll('.dash-page'));
  if (!tabs.length) return;
  function show(name){
    tabs.forEach(t=>{
      const on = t.dataset.dashPage === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    pages.forEach(p=>p.classList.toggle('hidden', p.id !== 'dash-page-' + name));
  }
  tabs.forEach(t=>t.addEventListener('click', ()=>show(t.dataset.dashPage)));
  show('verification');
})();
