(() => {
  const $ = (id) => document.getElementById(id);
  const qsa = (s, el=document) => Array.from(el.querySelectorAll(s));

  const state = {
    token: localStorage.getItem('seuxhub_admin_token') || '',
    page: 'dashboard',
    users: [],
    reports: [],
    messages: [],
    transactions: [],
    config: null,
    stats: null,
  };

  const loginView = $('loginView');
  const appView = $('appView');
  const loginError = $('loginError');
  const loginInfo = $('loginInfo');
  const otpInput = $('otpInput');

  function toast(msg, type='ok') {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (type === 'error' ? ' error' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  function fmtDate(v) {
    if (!v) return '-';
    try {
      const d = new Date(v);
      if (isNaN(d.getTime())) return v;
      return d.toLocaleString();
    } catch { return v; }
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g,'&amp;')
      .replace(/</g,'&lt;')
      .replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;')
      .replace(/'/g,'&#39;');
  }

  async function api(path, opts={}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    const res = await fetch(path, { ...opts, headers });
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = { ok:false, error:'INVALID_JSON', raw:text }; }
    if (!res.ok) {
      const msg = data?.message || data?.error || ('HTTP ' + res.status);
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function showApp() {
    loginView.classList.add('hidden');
    appView.classList.remove('hidden');
  }
  function showLogin() {
    appView.classList.add('hidden');
    loginView.classList.remove('hidden');
  }
  function showVerifyStep() {
    $('otpRequestStep').classList.add('hidden');
    $('otpVerifyStep').classList.remove('hidden');
  }
  function showRequestStep() {
    $('otpVerifyStep').classList.add('hidden');
    $('otpRequestStep').classList.remove('hidden');
  }

  function setPage(page) {
    state.page = page;
    qsa('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.page === page));
    qsa('.page').forEach(p => p.classList.toggle('hidden', p.id !== 'page-' + page));
    const titles = {
      dashboard: ['Overview', 'Dashboard'],
      users: ['Management', 'Users'],
      reports: ['Moderation', 'Reports'],
      messages: ['Moderation', 'Messages'],
      transactions: ['Billing', 'Transactions'],
      orders: ['Billing', 'Payment Orders'],
      blocks: ['Moderation', 'Blocks'],
      wallets: ['Billing', 'Wallets'],
      creators: ['Creator Program', 'Creator Verify'],
      withdrawals: ['Creator Program', 'Withdrawals'],
      'vip-users': ['Monetization', 'VIP Users'],
      plans: ['Monetization', 'Topups & VIP'],
      config: ['System', 'Config'],
    };
    const [eyebrow, title] = titles[page] || ['',''];
    $('pageEyebrow').textContent = eyebrow;
    $('pageTitle').textContent = title;
    loadPage(page);
  }

  async function loadPage(page) {
    try {
      if (page === 'dashboard') await loadDashboard();
      if (page === 'users') await loadUsers();
      if (page === 'reports') await loadReports();
      if (page === 'messages') await loadMessages();
      if (page === 'transactions') await loadTransactions();
      if (page === 'orders') await loadOrders();
      if (page === 'blocks') await loadBlocks();
      if (page === 'wallets') await loadWallets();
      if (page === 'creators') await loadCreators();
      if (page === 'withdrawals') await loadWithdrawals();
      if (page === 'vip-users') await loadVipUsers();
      if (page === 'plans') await loadPlans();
      if (page === 'config') await loadConfig();
    } catch (e) {
      handleErr(e);
    }
  }

  function handleErr(e) {
    if (e && e.status === 401) {
      localStorage.removeItem('seuxhub_admin_token');
      state.token = '';
      showLogin();
      showRequestStep();
      loginError.textContent = 'Session expired. Please sign in again.';
      return;
    }
    toast(e.message || 'Request failed', 'error');
  }

  async function sendOtp() {
    loginError.textContent = '';
    loginInfo.textContent = '';
    const btn = $('sendOtpBtn');
    btn.disabled = true;
    btn.textContent = 'Sending...';
    try {
      const res = await fetch('/api/admin/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to send OTP');
      showVerifyStep();
      loginInfo.textContent = `Code sent to ${data.data?.email || 'admin email'}. It expires in ${data.data?.expiresMinutes || 10} minutes.`;
      toast('OTP sent');
      otpInput.focus();
    } catch (e) {
      loginError.textContent = e.message || 'Failed to send OTP';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send OTP code';
    }
  }

  async function verifyOtp() {
    loginError.textContent = '';
    const code = otpInput.value.trim();
    if (!code) { loginError.textContent = 'Enter the OTP code.'; return; }
    const btn = $('verifyOtpBtn');
    btn.disabled = true;
    btn.textContent = 'Verifying...';
    try {
      const res = await fetch('/api/admin/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Verification failed');
      state.token = data.data.token;
      localStorage.setItem('seuxhub_admin_token', state.token);
      loginInfo.textContent = '';
      otpInput.value = '';
      showApp();
      setPage('dashboard');
      toast('Signed in');
    } catch (e) {
      loginError.textContent = e.message || 'Verification failed';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Verify & sign in';
    }
  }

  function logout() {
    localStorage.removeItem('seuxhub_admin_token');
    state.token = '';
    otpInput.value = '';
    loginError.textContent = '';
    loginInfo.textContent = '';
    showRequestStep();
    showLogin();
  }

  async function loadDashboard() {
    const [statsRes, usersRes, healthRes] = await Promise.all([
      api('/api/admin/stats'),
      api('/api/admin/users?limit=6'),
      fetch('/api/health').then(r => r.json()).catch(() => null)
    ]);
    state.stats = statsRes.data;
    const s = statsRes.data;
    $('statUsers').textContent = s.totals.users;
    $('statMessages').textContent = s.totals.messages;
    $('statReports').textContent = s.totals.openReports;
    $('statTx').textContent = s.totals.transactions;
    $('statUsersMeta').textContent = `${s.recent.newUsers24h} new in last 24h`;
    $('statMessagesMeta').textContent = `${s.recent.messages24h} in last 24h`;
    $('statReportsMeta').textContent = `${s.totals.reports} total reports`;

    const users = usersRes.data || [];
    const body = $('dashUsersBody');
    if (!users.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">No users yet</td></tr>';
    } else {
      body.innerHTML = users.map(u => `
        <tr>
          <td>${esc(u.name || '-')}</td>
          <td class="mono">${esc(u.email || '—')}</td>
          <td><span class="pill pill-muted">${esc(u.role || 'user')}</span></td>
          <td class="muted">${esc(fmtDate(u.createdAt))}</td>
        </tr>
      `).join('');
    }

    const cfg = s.config || {};
    const feat = cfg.features || {};
    const pay = cfg.payment || {};
    $('statusList').innerHTML = `
      <div class="status-row"><span class="status-key">API health</span><span class="pill ${healthRes?.ok ? 'pill-ok':'pill-danger'}">${healthRes?.ok ? 'Online':'Offline'}</span></div>
      <div class="status-row"><span class="status-key">Service</span><span class="status-val">${esc(healthRes?.service || 'seuxhub-backend')}</span></div>
      <div class="status-row"><span class="status-key">Video chat</span><span class="pill ${feat.videoChat ? 'pill-ok':'pill-muted'}">${feat.videoChat ? 'Enabled':'Off'}</span></div>
      <div class="status-row"><span class="status-key">Random match</span><span class="pill ${feat.randomMatch ? 'pill-ok':'pill-muted'}">${feat.randomMatch ? 'Enabled':'Off'}</span></div>
      <div class="status-row"><span class="status-key">Payment</span><span class="pill ${pay.enabled ? 'pill-warn':'pill-muted'}">${pay.enabled ? 'Enabled':'Deferred'}</span></div>
      <div class="status-row"><span class="status-key">Admin auth</span><span class="status-val">Gmail OTP (exucoder@gmail.com)</span></div>
    `;
  }

  async function loadUsers() {
    const q = $('userSearch').value.trim();
    const res = await api('/api/admin/users?limit=100&q=' + encodeURIComponent(q));
    state.users = res.data || [];
    const body = $('usersBody');
    if (!state.users.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No users found</td></tr>';
      return;
    }
    body.innerHTML = state.users.map(u => `
      <tr>
        <td>
          <div style="font-weight:600">${esc(u.name || 'Unnamed')}</div>
          <div class="mono">${esc(u.id)}</div>
        </td>
        <td class="mono">${esc(u.email || '—')}</td>
        <td><span class="pill ${u.role==='admin'?'pill-warn':'pill-muted'}">${esc(u.role || 'user')}</span></td>
        <td>${esc(u.tokens ?? 0)}</td>
        <td class="muted">${esc(fmtDate(u.createdAt))}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" data-action="role" data-id="${esc(u.id)}">Role</button>
            <button class="btn btn-secondary btn-sm" data-action="tokens" data-id="${esc(u.id)}">Tokens</button>
            <button class="btn btn-danger btn-sm" data-action="delete" data-id="${esc(u.id)}">Delete</button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  async function loadReports() {
    const res = await api('/api/admin/reports');
    state.reports = res.data || [];
    const filter = ($('reportFilter')?.value || 'all');
    const items = state.reports.filter(r => filter === 'all' ? true : (r.status || 'open') === filter);
    const body = $('reportsBody');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No reports</td></tr>';
      return;
    }
    body.innerHTML = items.map(r => {
      const pill = r.status === 'open' ? 'pill-danger' : (r.status === 'resolved' ? 'pill-ok' : 'pill-muted');
      return `
      <tr>
        <td class="mono">${esc(r.targetUserId || '-')}</td>
        <td>
          <div style="font-weight:600">${esc(r.reason || '-')}</div>
          <div class="muted truncate">${esc(r.details || '')}</div>
        </td>
        <td class="mono">${esc(r.reporterId || 'anonymous')}</td>
        <td><span class="pill ${pill}">${esc(r.status || 'open')}</span></td>
        <td class="muted">${esc(fmtDate(r.createdAt))}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" data-rpt="resolve" data-id="${esc(r.id)}">Resolve</button>
            <button class="btn btn-ghost btn-sm" data-rpt="open" data-id="${esc(r.id)}">Reopen</button>
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadMessages() {
    const res = await api('/api/admin/messages?limit=100');
    state.messages = res.data || [];
    const body = $('messagesBody');
    if (!state.messages.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty">No messages</td></tr>';
      return;
    }
    body.innerHTML = state.messages.map(m => `
      <tr>
        <td class="mono">${esc(m.from)}</td>
        <td class="mono">${esc(m.to)}</td>
        <td><span class="pill pill-muted">${esc(m.type || 'text')}</span></td>
        <td class="truncate" title="${esc(m.text)}">${esc(m.text)}</td>
        <td class="muted">${esc(fmtDate(m.createdAt))}</td>
      </tr>
    `).join('');
  }

  async function loadTransactions() {
    const res = await api('/api/admin/transactions');
    state.transactions = res.data || [];
    const body = $('txBody');
    if (!state.transactions.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty">No transactions</td></tr>';
      return;
    }
    body.innerHTML = state.transactions.map(t => `
      <tr>
        <td class="mono">${esc(t.id)}</td>
        <td class="mono">${esc(t.userId || '-')}</td>
        <td>${esc(t.type || '-')}</td>
        <td>${esc((t.amount ?? '-') + (t.currency ? ' ' + t.currency : ''))}</td>
        <td class="muted">${esc(fmtDate(t.createdAt))}</td>
      </tr>
    `).join('');
  }

  async function loadOrders() {
    const res = await api('/api/admin/orders');
    const items = res.data || [];
    const body = $('ordersBody');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty">No payment orders</td></tr>';
      return;
    }
    body.innerHTML = items.map(o => {
      const pill = o.status === 'paid' ? 'pill-ok' : (o.status === 'failed' ? 'pill-danger' : 'pill-warn');
      return `
      <tr>
        <td class="mono">${esc(o.id)}</td>
        <td class="mono">${esc(o.userId || '-')}</td>
        <td><span class="pill pill-muted">${esc(o.provider || '-')}</span></td>
        <td>${esc(o.amount)} ${esc(o.currency || '')}</td>
        <td><span class="pill ${pill}">${esc(o.status || 'pending')}</span></td>
        <td class="muted">${esc(fmtDate(o.createdAt))}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" data-order="paid" data-id="${esc(o.id)}">Mark paid</button>
            <button class="btn btn-ghost btn-sm" data-order="failed" data-id="${esc(o.id)}">Mark failed</button>
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadCreators() {
    const status = $('creatorStatusFilter')?.value || '';
    const q = status ? ('?status=' + encodeURIComponent(status)) : '';
    const res = await api('/api/admin/creators/applications' + q);
    const items = res.data || [];
    const body = $('creatorsBody');
    if (!items.length) { body.innerHTML = '<tr><td colspan="7" class="empty">No creator applications</td></tr>'; return; }
    body.innerHTML = items.map(a => {
      const pill = a.status === 'approved' ? 'pill-ok' : (a.status === 'rejected' ? 'pill-bad' : 'pill-warn');
      const photo = a.photoDataUrl ? `<a href="${esc(a.photoDataUrl)}" target="_blank" rel="noopener"><img src="${esc(a.photoDataUrl)}" alt="photo" style="width:48px;height:48px;object-fit:cover;border-radius:10px;border:1px solid #ddd"/></a>` : '<span class="muted">No photo</span>';
      const voice = a.voiceDataUrl ? `<audio controls preload="none" src="${esc(a.voiceDataUrl)}" style="width:180px;max-width:100%"></audio>` : '<span class="muted">No voice</span>';
      const hasCall = a.callRatePerMinute !== undefined && a.callRatePerMinute !== null && a.callRatePerMinute !== '';
      const callRate = hasCall ? `${esc(Number(a.callRatePerMinute))} tk/min` : '<span class="muted">—</span>';
      const chatEnabled = a.chatPricingEnabled === true || a.chatPricingEnabled === 'true' || a.chatPricingEnabled === 1;
      const hasChatPrice = a.chatPrice !== undefined && a.chatPrice !== null && a.chatPrice !== '';
      const hasChatInfo = (a.chatPricingEnabled !== undefined && a.chatPricingEnabled !== null) || hasChatPrice;
      const chatLabel = !hasChatInfo ? '<span class="muted">—</span>' : (chatEnabled ? `${esc(hasChatPrice ? Number(a.chatPrice) : 0)} tk` : 'Free');
      const pricing = `<div style="font-size:13px;line-height:1.5"><div><span class="muted">Call:</span> ${callRate}</div><div><span class="muted">Chat:</span> ${chatLabel}</div></div>`;
      return `<tr>
        <td><div style="font-weight:700">${esc(a.name||'-')}</div><div class="mono">${esc(a.email||'')}</div><div class="muted" style="font-size:12px">${esc((a.bio||'').slice(0,60))}</div></td>
        <td>${esc(a.country||'-')} ${a.age?`<span class="muted">/ ${esc(a.age)}</span>`:''}</td>
        <td>${photo}</td>
        <td>${voice}</td>
        <td>${pricing}</td>
        <td><span class="pill ${pill}">${esc(a.status||'pending')}</span>${a.reviewNote?`<div class="muted" style="font-size:11px;margin-top:4px">${esc(a.reviewNote)}</div>`:''}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-primary btn-sm" data-creator-review="${esc(a.id)}" data-status="approved">Approve</button>
          <button class="btn btn-secondary btn-sm" data-creator-review="${esc(a.id)}" data-status="rejected">Reject</button>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadWithdrawals() {
    const res = await api('/api/admin/withdrawals');
    const items = res.data || [];
    const body = $('withdrawalsBody');
    if (!items.length) { body.innerHTML = '<tr><td colspan="6" class="empty">No withdrawal requests</td></tr>'; return; }
    body.innerHTML = items.map(w => {
      const pill = w.status === 'paid' || w.status === 'approved' ? 'pill-ok' : (w.status === 'rejected' ? 'pill-bad' : 'pill-warn');
      return `<tr>
        <td><div style="font-weight:700">${esc(w.creatorName||'-')}</div><div class="mono">${esc(w.email||'')}</div></td>
        <td><div style="font-weight:600;text-transform:uppercase">${esc(w.method||'-')}</div><div class="mono">${esc(w.accountNumber||'-')}</div><div class="muted">${esc(w.accountName||'')}</div></td>
        <td><strong>${esc(w.coins||0)}</strong> coins<div class="muted">${esc(w.moneyAmount||w.coins||0)} ${esc(w.currency||'BDT')}</div></td>
        <td><span class="pill ${pill}">${esc(w.status||'pending')}</span></td>
        <td class="muted">${esc(fmtDate(w.createdAt))}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-primary btn-sm" data-wd-review="${esc(w.id)}" data-status="paid">Mark paid</button>
          <button class="btn btn-secondary btn-sm" data-wd-review="${esc(w.id)}" data-status="rejected">Reject</button>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadWallets() {
    const res = await api('/api/admin/wallets');
    const wallets = res.data?.wallets || [];
    const body = $('walletsBody');
    if (!wallets.length) { body.innerHTML = '<tr><td colspan="4" class="empty">No users</td></tr>'; return; }
    body.innerHTML = wallets.map(w => `<tr><td><div style="font-weight:600">${esc(w.name||'-')}</div><div class="mono">${esc(w.userId)}</div></td><td class="mono">${esc(w.email||'—')}</td><td><span class="pill pill-muted">${esc(w.role||'user')}</span></td><td>${esc(w.tokens)}</td></tr>`).join('');
  }

  async function loadVipUsers() {
    const res = await api('/api/admin/vip-users');
    const items = res.data || [];
    const body = $('vipUsersBody');
    if (!items.length) { body.innerHTML = '<tr><td colspan="6" class="empty">No VIP users</td></tr>'; return; }
    body.innerHTML = items.map(v => {
      const pill = v.active ? 'pill-ok' : 'pill-muted';
      return `<tr><td><div style="font-weight:600">${esc(v.userName||'-')}</div><div class="mono">${esc(v.userId)}</div></td><td>${esc(v.planName||'VIP')}</td><td>${esc(v.price)} ${esc(v.currency||'')}</td><td><span class="pill ${pill}">${v.active?'Active':'Inactive'}</span></td><td class="muted">${esc(fmtDate(v.expiresAt))}</td><td><button class="btn btn-secondary btn-sm" data-vip-toggle="${esc(v.id)}" data-status="${v.status==='active'?'inactive':'active'}">${v.status==='active'?'Disable':'Enable'}</button></td></tr>`;
    }).join('');
  }

  async function loadBlocks() {
    const res = await api('/api/admin/blocks');
    const items = res.data || [];
    const body = $('blocksBody');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty">No blocks</td></tr>';
      return;
    }
    body.innerHTML = items.map(b => `
      <tr>
        <td class="mono">${esc(b.id)}</td>
        <td class="mono">${esc(b.userId || '-')}</td>
        <td class="mono">${esc(b.targetUserId || '-')}</td>
        <td class="muted">${esc(fmtDate(b.createdAt))}</td>
        <td><button class="btn btn-danger btn-sm" data-block-del="${esc(b.id)}">Remove</button></td>
      </tr>
    `).join('');
  }

  function showProviderFields(provider) {
    ['nagorikpay','aamarpay','manual'].forEach(id => {
      const el = $('payFields-' + id);
      if (el) el.classList.toggle('hidden', id !== provider);
    });
  }

  async function loadConfig() {
    const res = await api('/api/admin/config');
    const cfg = res.data || {};
    state.config = cfg;
    $('cfgAppName').value = cfg.appName || '';
    $('cfgVersion').value = cfg.version || '';
    $('cfgVideoChat').checked = !!cfg.features?.videoChat;
    $('cfgRandomMatch').checked = !!cfg.features?.randomMatch;
    $('cfgGifts').checked = !!cfg.features?.gifts;
    $('cfgPayment').checked = !!cfg.payment?.enabled || !!cfg.features?.payment;

    const pay = cfg.payment || {};
    $('cfgPayProvider').value = pay.provider || 'nagorikpay';
    $('cfgPayMode').value = pay.mode || 'sandbox';
    $('cfgPayCurrency').value = pay.currency || 'BDT';
    $('cfgNagorikApiKey').value = pay.nagorikpay?.apiKey || '';
    $('cfgNagorikBaseUrl').value = pay.nagorikpay?.baseUrl || 'https://secure-pay.nagorikpay.com';
    $('cfgAamarStoreId').value = pay.aamarpay?.storeId || '';
    $('cfgAamarSignatureKey').value = pay.aamarpay?.signatureKey || '';
    $('cfgAamarSandboxUrl').value = pay.aamarpay?.sandboxUrl || 'https://sandbox.aamarpay.com';
    $('cfgAamarLiveUrl').value = pay.aamarpay?.liveUrl || 'https://secure.aamarpay.com';
    $('cfgManualUrl').value = pay.manual?.paymentUrl || '';
    $('cfgManualInstructions').value = pay.manual?.instructions || '';
    // Track redacted secret values so we don't send placeholders back as real secrets.
    state._loadedSecrets = {
      nagorikApiKey: pay.nagorikpay?.apiKey || '',
      aamarSignatureKey: pay.aamarpay?.signatureKey || '',
    };
    showProviderFields($('cfgPayProvider').value);
    $('configMsg').textContent = '';
  }

  async function saveConfig() {
    const provider = $('cfgPayProvider').value;
    const nagorikApiKey = $('cfgNagorikApiKey').value.trim();
    const aamarSignatureKey = $('cfgAamarSignatureKey').value.trim();
    const loadedSecrets = state._loadedSecrets || {};

    const nagorikpay = {
      ...(state.config?.payment?.nagorikpay || {}),
      baseUrl: $('cfgNagorikBaseUrl').value.trim() || 'https://secure-pay.nagorikpay.com'
    };
    // Never send redacted placeholder back as a real secret.
    delete nagorikpay.apiKey;
    // Only send secret when user entered a new value (not the redacted placeholder).
    if (nagorikApiKey && nagorikApiKey !== loadedSecrets.nagorikApiKey) {
      nagorikpay.apiKey = nagorikApiKey;
    }

    const aamarpay = {
      ...(state.config?.payment?.aamarpay || {}),
      storeId: $('cfgAamarStoreId').value.trim(),
      sandboxUrl: $('cfgAamarSandboxUrl').value.trim() || 'https://sandbox.aamarpay.com',
      liveUrl: $('cfgAamarLiveUrl').value.trim() || 'https://secure.aamarpay.com'
    };
    delete aamarpay.signatureKey;
    if (aamarSignatureKey && aamarSignatureKey !== loadedSecrets.aamarSignatureKey) {
      aamarpay.signatureKey = aamarSignatureKey;
    }

    const body = {
      appName: $('cfgAppName').value.trim() || 'Seuxhub',
      version: $('cfgVersion').value.trim() || '1.0.0',
      features: {
        ...(state.config?.features || {}),
        videoChat: $('cfgVideoChat').checked,
        randomMatch: $('cfgRandomMatch').checked,
        gifts: $('cfgGifts').checked,
        payment: $('cfgPayment').checked,
      },
      payment: {
        ...(state.config?.payment || {}),
        enabled: $('cfgPayment').checked,
        provider,
        mode: $('cfgPayMode').value,
        currency: ($('cfgPayCurrency').value.trim() || 'BDT').toUpperCase(),
        note: $('cfgPayment').checked ? `Payment enabled via ${provider}` : 'Payment disabled.',
        nagorikpay,
        aamarpay,
        manual: {
          ...(state.config?.payment?.manual || {}),
          paymentUrl: $('cfgManualUrl').value.trim(),
          instructions: $('cfgManualInstructions').value.trim()
        }
      }
    };
    const res = await api('/api/admin/config', { method: 'PATCH', body: JSON.stringify(body) });
    state.config = res.data;
    // Refresh secret tracking from server-redacted response.
    const pay = res.data?.payment || {};
    state._loadedSecrets = {
      nagorikApiKey: pay.nagorikpay?.apiKey || '',
      aamarSignatureKey: pay.aamarpay?.signatureKey || '',
    };
    $('cfgNagorikApiKey').value = pay.nagorikpay?.apiKey || '';
    $('cfgAamarSignatureKey').value = pay.aamarpay?.signatureKey || '';
    $('configMsg').textContent = 'Saved at ' + new Date().toLocaleTimeString();
    toast('Config saved');
  }

  async function loadPlans() {
    const [cfgRes, topupsRes] = await Promise.all([api('/api/admin/config'), api('/api/admin/topups')]);
    const cfg = cfgRes.data || {};
    state.config = cfg;
    const b = cfg.billing || {};
    $('billingRate').value = b.ratePerMinute ?? b.ratePerSecond ?? 1;
    $('billingUnit').value = b.unit || 'token minutes';

    const v = cfg.vipPass || {};
    $('vipName').value = v.name || 'VIP Pass';
    $('vipPrice').value = v.price ?? 0;
    $('vipCurrency').value = v.currency || 'BDT';
    $('vipDays').value = v.durationDays ?? 30;
    $('vipEnabled').checked = !!v.enabled;
    $('vipBenefits').value = Array.isArray(v.benefits) ? v.benefits.join('\n') : (v.benefits || '');

    const items = topupsRes.data || [];
    const body = $('topupsBody');
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No top-up packages yet</td></tr>';
    } else {
      body.innerHTML = items.map(t => `
        <tr>
          <td><div style="font-weight:600">${esc(t.name)}</div><div class="mono">${esc(t.id)}</div></td>
          <td>${esc(t.tokens)}</td>
          <td>${esc(t.price)} ${esc(t.currency || '')}</td>
          <td>${esc(t.bonus || 0)}</td>
          <td><span class="pill ${t.active ? 'pill-ok':'pill-muted'}">${t.active ? 'Active':'Off'}</span></td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button class="btn btn-secondary btn-sm" data-topup-toggle="${esc(t.id)}" data-active="${t.active ? '1':'0'}">${t.active ? 'Disable':'Enable'}</button>
              <button class="btn btn-danger btn-sm" data-topup-del="${esc(t.id)}">Delete</button>
            </div>
          </td>
        </tr>`).join('');
    }
  }

  async function saveBilling() {
    const ratePerMinute = Number($('billingRate').value);
    const unit = $('billingUnit').value.trim() || 'token minutes';
    if (Number.isNaN(ratePerMinute) || ratePerMinute < 0) return toast('Invalid rate', 'error');
    const res = await api('/api/admin/config', { method:'PATCH', body: JSON.stringify({ billing: { ...(state.config?.billing||{}), ratePerMinute, unit, note: 'Amount charged per minute (token minutes)' } }) });
    state.config = res.data;
    toast('Billing rate saved');
  }

  async function saveVip() {
    const benefits = $('vipBenefits').value.split('\n').map(s => s.trim()).filter(Boolean);
    const body = {
      vipPass: {
        ...(state.config?.vipPass || {}),
        name: $('vipName').value.trim() || 'VIP Pass',
        price: Number($('vipPrice').value) || 0,
        currency: ($('vipCurrency').value.trim() || 'BDT').toUpperCase(),
        durationDays: Math.max(1, Number($('vipDays').value) || 30),
        enabled: $('vipEnabled').checked,
        benefits
      }
    };
    const res = await api('/api/admin/config', { method:'PATCH', body: JSON.stringify(body) });
    state.config = res.data;
    toast('VIP pass saved');
  }

  async function addTopup() {
    const body = {
      name: $('topupName').value.trim(),
      tokens: Number($('topupTokens').value) || 0,
      price: Number($('topupPrice').value),
      currency: ($('topupCurrency').value.trim() || 'BDT').toUpperCase(),
      bonus: Number($('topupBonus').value) || 0,
      sortOrder: Number($('topupSort').value) || 0,
      active: true
    };
    if (!body.name || !body.price || body.price <= 0) return toast('Name and valid price required', 'error');
    await api('/api/admin/topups', { method:'POST', body: JSON.stringify(body) });
    $('topupName').value = '';
    $('topupTokens').value = '';
    $('topupPrice').value = '';
    $('topupBonus').value = '';
    $('topupSort').value = '0';
    toast('Top-up package added');
    loadPlans();
  }

  // Events
  $('sendOtpBtn').addEventListener('click', sendOtp);
  $('verifyOtpBtn').addEventListener('click', verifyOtp);
  $('resendOtpBtn').addEventListener('click', sendOtp);
  otpInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') verifyOtp(); });
  $('logoutBtn').addEventListener('click', logout);
  $('refreshBtn').addEventListener('click', () => loadPage(state.page));
  $('saveConfigBtn').addEventListener('click', () => saveConfig().catch(handleErr));
  $('cfgPayProvider').addEventListener('change', (e) => showProviderFields(e.target.value));

  qsa('.nav-item').forEach(btn => btn.addEventListener('click', () => setPage(btn.dataset.page)));

  let searchTimer;
  $('userSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadUsers().catch(handleErr), 250);
  });

  $('addUserBtn')?.addEventListener('click', async () => {
    const name = prompt('User name:');
    if (!name) return;
    const email = prompt('Email (optional):', '');
    const role = prompt('Role (user/admin/anchor/host/guest):', 'user') || 'user';
    try {
      await api('/api/admin/users', { method:'POST', body: JSON.stringify({ name, email: email || null, role }) });
      toast('User created');
      loadUsers();
    } catch (err) { handleErr(err); }
  });

  $('exportUsersBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/users?limit=200');
      const rows = res.data || [];
      const header = ['id','name','email','role','tokens','createdAt'];
      const csv = [header.join(',')].concat(rows.map(u => header.map(k => `"${String(u[k] ?? '').replace(/"/g,'""')}"`).join(','))).join('\n');
      const blob = new Blob([csv], {type:'text/csv'});
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'seuxhub-users.csv';
      a.click();
      URL.revokeObjectURL(a.href);
      toast('Users exported');
    } catch (err) { handleErr(err); }
  });

  $('reportFilter')?.addEventListener('change', () => loadReports().catch(handleErr));
  $('refreshOrdersBtn')?.addEventListener('click', () => loadOrders().catch(handleErr));
  $('saveBillingBtn')?.addEventListener('click', () => saveBilling().catch(handleErr));
  $('saveVipBtn')?.addEventListener('click', () => saveVip().catch(handleErr));
  $('addTopupBtn')?.addEventListener('click', () => addTopup().catch(handleErr));
  $('adjustWalletBtn')?.addEventListener('click', async () => {
    const userId = prompt('User ID:'); if(!userId) return;
    const amount = Number(prompt('Amount to add/subtract (e.g. 100 or -50):','100'));
    if (!Number.isFinite(amount) || amount === 0) return toast('Invalid amount','error');
    const reason = prompt('Reason:','admin_adjustment') || 'admin_adjustment';
    try { await api('/api/admin/wallets/adjust', {method:'POST', body: JSON.stringify({userId, amount, reason})}); toast('Wallet updated'); loadWallets(); } catch(e){ handleErr(e); }
  });
  $('refreshCreatorsBtn')?.addEventListener('click', () => loadCreators().catch(handleErr));
  $('creatorStatusFilter')?.addEventListener('change', () => loadCreators().catch(handleErr));
  $('refreshWithdrawalsBtn')?.addEventListener('click', () => loadWithdrawals().catch(handleErr));
  $('addVipUserBtn')?.addEventListener('click', async () => {
    const userId = prompt('User ID:'); if(!userId) return;
    const days = Number(prompt('Duration days:','30')) || 30;
    try { await api('/api/admin/vip-users', {method:'POST', body: JSON.stringify({userId, durationDays: days})}); toast('VIP user added'); loadVipUsers(); } catch(e){ handleErr(e); }
  });

  document.addEventListener('click', async (e) => {
    const roleBtn = e.target.closest('[data-action="role"]');
    const tokBtn = e.target.closest('[data-action="tokens"]');
    const delBtn = e.target.closest('[data-action="delete"]');
    const rptResolve = e.target.closest('[data-rpt="resolve"]');
    const rptOpen = e.target.closest('[data-rpt="open"]');
    const orderPaid = e.target.closest('[data-order="paid"]');
    const orderFailed = e.target.closest('[data-order="failed"]');
    const blockDel = e.target.closest('[data-block-del]');
    const topupToggle = e.target.closest('[data-topup-toggle]');
    const topupDel = e.target.closest('[data-topup-del]');
    const vipToggle = e.target.closest('[data-vip-toggle]');
    const creatorReview = e.target.closest('[data-creator-review]');
    const wdReview = e.target.closest('[data-wd-review]');
    try {
      if (roleBtn) {
        const id = roleBtn.dataset.id;
        const u = state.users.find(x => x.id === id);
        const role = prompt('Set role for user (user, admin, anchor, host, guest):', u?.role || 'user');
        if (!role) return;
        await api('/api/admin/users/' + encodeURIComponent(id), { method:'PATCH', body: JSON.stringify({ role: role.trim() }) });
        toast('Role updated');
        loadUsers();
      }
      if (tokBtn) {
        const id = tokBtn.dataset.id;
        const u = state.users.find(x => x.id === id);
        const val = prompt('Set token balance:', String(u?.tokens ?? 0));
        if (val === null) return;
        const tokens = Number(val);
        if (Number.isNaN(tokens)) return toast('Invalid number', 'error');
        await api('/api/admin/users/' + encodeURIComponent(id), { method:'PATCH', body: JSON.stringify({ tokens }) });
        toast('Tokens updated');
        loadUsers();
      }
      if (delBtn) {
        const id = delBtn.dataset.id;
        if (!confirm('Delete this user? This cannot be undone.')) return;
        await api('/api/admin/users/' + encodeURIComponent(id), { method:'DELETE' });
        toast('User deleted');
        loadUsers();
      }
      if (rptResolve) {
        await api('/api/admin/reports/' + encodeURIComponent(rptResolve.dataset.id), { method:'PATCH', body: JSON.stringify({ status: 'resolved' }) });
        toast('Report resolved');
        loadReports();
      }
      if (rptOpen) {
        await api('/api/admin/reports/' + encodeURIComponent(rptOpen.dataset.id), { method:'PATCH', body: JSON.stringify({ status: 'open' }) });
        toast('Report reopened');
        loadReports();
      }
      if (orderPaid) {
        await api('/api/admin/orders/' + encodeURIComponent(orderPaid.dataset.id), { method:'PATCH', body: JSON.stringify({ status: 'paid' }) });
        toast('Order marked paid');
        loadOrders();
      }
      if (orderFailed) {
        await api('/api/admin/orders/' + encodeURIComponent(orderFailed.dataset.id), { method:'PATCH', body: JSON.stringify({ status: 'failed' }) });
        toast('Order marked failed');
        loadOrders();
      }
      if (blockDel) {
        if (!confirm('Remove this block?')) return;
        await api('/api/admin/blocks/' + encodeURIComponent(blockDel.dataset.blockDel), { method:'DELETE' });
        toast('Block removed');
        loadBlocks();
      }
      if (topupToggle) {
        const id = topupToggle.dataset.topupToggle;
        const active = topupToggle.dataset.active !== '1';
        await api('/api/admin/topups/' + encodeURIComponent(id), { method:'PATCH', body: JSON.stringify({ active }) });
        toast(active ? 'Package enabled' : 'Package disabled');
        loadPlans();
      }
      if (topupDel) {
        const id = topupDel.dataset.topupDel;
        if (!confirm('Delete this top-up package?')) return;
        await api('/api/admin/topups/' + encodeURIComponent(id), { method:'DELETE' });
        toast('Package deleted');
        loadPlans();
      }
      if (vipToggle) {
        const id = vipToggle.dataset.vipToggle;
        const status = vipToggle.dataset.status;
        await api('/api/admin/vip-users/' + encodeURIComponent(id), { method:'PATCH', body: JSON.stringify({ status }) });
        toast('VIP status updated');
        loadVipUsers();
      }
      if (creatorReview) {
        const id = creatorReview.dataset.creatorReview;
        const status = creatorReview.dataset.status;
        let note = '';
        if (status === 'rejected') note = prompt('Rejection reason (optional):', '') || '';
        await api('/api/admin/creators/applications/' + encodeURIComponent(id) + '/review', { method:'POST', body: JSON.stringify({ status, note }) });
        toast('Creator ' + status);
        loadCreators();
      }
      if (wdReview) {
        const id = wdReview.dataset.wdReview;
        const status = wdReview.dataset.status;
        let note = '';
        if (status === 'rejected') note = prompt('Reason (optional):', '') || '';
        if (status === 'paid') note = prompt('Payment note/transaction id (optional):', '') || '';
        await api('/api/admin/withdrawals/' + encodeURIComponent(id) + '/review', { method:'POST', body: JSON.stringify({ status, note }) });
        toast('Withdrawal ' + status);
        loadWithdrawals();
      }
    } catch (err) {
      handleErr(err);
    }
  });

  // boot
  $('footerTime').textContent = new Date().toLocaleString();
  if (state.token) {
    (async () => {
      try {
        await api('/api/admin/auth/me');
        showApp();
        setPage('dashboard');
      } catch {
        localStorage.removeItem('seuxhub_admin_token');
        state.token = '';
        showLogin();
        showRequestStep();
      }
    })();
  } else {
    showLogin();
    showRequestStep();
  }
})();
