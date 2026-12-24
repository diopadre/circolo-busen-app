/* ClubManager Pro Suite v2.0 — Main Application Controller (Deduplicated & Hardened) */
(function () {
  'use strict';

  const C = window.ClubConfig;
  const DA = window.DataAdapter;
  const esc = C.escapeHtml;

  // ==================== STATE ====================
  let state = null;
  let publicMatch = null;
  let publicMatchClubId = C.DEFAULT_CLUB_ID;
  let activeJoinMatchId = null;
  let pendingCashIn = null; // { kind: 'match' | 'student', id: string }
  let chartEntrate = null;
  let chartUscite = null;
  let chartMetodi = null;
  let americanoRounds = [];
  let joinInFlight = false;
  let authUnsub = null;
  let realtimeDebounce = null;
  let currentView = 'auth'; // 'player' | 'auth' | 'app'

  function getDefaultState() {
    return {
      schemaVersion: '2.0-production',
      clubId: C.DEFAULT_CLUB_ID,
      cloudConfig: {
        provider: 'supabase',
        clubId: C.DEFAULT_CLUB_ID,
        supabaseUrl: C.DEFAULT_SUPABASE_URL,
        supabaseAnonKey: C.DEFAULT_SUPABASE_KEY,
        realtime: true
      },
      session: null,
      activeSection: 'dashboard',
      activeMatchTab: 'matches',
      waRules: C.DEFAULT_WA_RULES,
      members: [],
      courses: [],
      students: [],
      packages: [],
      transactions: [],
      matches: [],
      courtBookings: [],
      makeups: [],
      checklist: [
        { id: 'sop-1', area: 'Apertura', text: 'Verifica stato e illuminazione dei 7 campi (2 Tennis, 2 Pickleball, 3 Padel)', done: false },
        { id: 'sop-2', area: 'Cassa', text: 'Controllo terminali Nexi, SumUp e fondo cassa Cash', done: false },
        { id: 'sop-3', area: 'Matchmaking', text: 'Controllo partite aperte del giorno e conferme 4/4 su WhatsApp', done: false },
        { id: 'sop-4', area: 'Scuole', text: 'Verifica meteo per eventuali recuperi pioggia (campi scoperti)', done: false },
        { id: 'sop-5', area: 'Chiusura', text: 'Export Prima Nota e quadratura giornaliera 4 modalità', done: false }
      ],
      auditLog: []
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(C.STORAGE_KEY_SUITE);
      if (raw) {
        const parsed = JSON.parse(raw);
        state = { ...getDefaultState(), ...parsed };
        // Ensure valid cloudConfig without any secret key
        const cfg = state.cloudConfig || {};
        state.cloudConfig = {
          provider: cfg.provider === 'local' ? 'local' : 'supabase',
          clubId: cfg.clubId || C.DEFAULT_CLUB_ID,
          supabaseUrl: cfg.supabaseUrl || C.DEFAULT_SUPABASE_URL,
          supabaseAnonKey: !C.isSecretKey(cfg.supabaseAnonKey) && cfg.supabaseAnonKey
            ? cfg.supabaseAnonKey
            : C.DEFAULT_SUPABASE_KEY,
          realtime: cfg.realtime !== false
        };
      } else {
        state = getDefaultState();
      }
    } catch (_) {
      state = getDefaultState();
    }
    if (!Array.isArray(state.matches)) state.matches = [];
    if (!Array.isArray(state.courtBookings)) state.courtBookings = [];
    if (!Array.isArray(state.members)) state.members = [];
    if (!Array.isArray(state.courses)) state.courses = [];
    if (!Array.isArray(state.students)) state.students = [];
    if (!Array.isArray(state.packages)) state.packages = [];
    if (!Array.isArray(state.transactions)) state.transactions = [];
    if (!Array.isArray(state.makeups)) state.makeups = [];
    if (!Array.isArray(state.checklist)) state.checklist = getDefaultState().checklist;
    if (!Array.isArray(state.auditLog)) state.auditLog = [];
    saveState();
  }

  function saveState() {
    try {
      localStorage.setItem(C.STORAGE_KEY_SUITE, JSON.stringify(state));
    } catch (_) {
      /* ignore quota errors */
    }
  }

  function getActiveClubId() {
    return state?.cloudConfig?.clubId || C.DEFAULT_CLUB_ID;
  }

  function getCurrentRole() {
    const r = state?.session?.role;
    return C.ROLE_PERMISSIONS[r] ? r : 'player';
  }

  function can(perm) {
    return Boolean(C.ROLE_PERMISSIONS[getCurrentRole()]?.[perm]);
  }

  function recordAudit(action, details) {
    const entry = {
      id: C.generateId('aud'),
      ts: new Date().toISOString(),
      club_id: getActiveClubId(),
      user: state.session?.name || state.session?.email || 'Ospite',
      role: getCurrentRole(),
      action: String(action || ''),
      details: String(details || '')
    };
    state.auditLog = [entry, ...(state.auditLog || [])].slice(0, 120);
    saveState();
  }

  // ==================== DOM HELPERS ====================
  function $(id) {
    return document.getElementById(id);
  }

  function showView(viewName) {
    currentView = viewName;
    $('view-player')?.classList.toggle('hidden', viewName !== 'player');
    $('view-auth')?.classList.toggle('hidden', viewName !== 'auth');
    $('view-app')?.classList.toggle('hidden', viewName !== 'app');
    if (typeof lucide !== 'undefined' && lucide.createIcons) {
      lucide.createIcons();
    }
  }

  function openModal(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }

  function closeModal(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  }

  function setupDialogFallbacks() {
    // Safari fallback for closedby="any" light dismiss (Modern Web Guidance)
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => {
          pressedOutside = outside(e, dialog);
        });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog) && dialog.open) {
            dialog.close();
          }
          pressedOutside = false;
        });
      });
    }
    // Reset returnValue on close to avoid stale values across opens
    document.querySelectorAll('dialog.club-dialog').forEach((dialog) => {
      dialog.addEventListener('close', () => {
        dialog.returnValue = '';
      });
    });
  }

  function showToast(message, tone = 'navy') {
    const box = $('toast-box');
    if (!box) return;
    const el = document.createElement('div');
    const bg =
      tone === 'success' ? 'bg-emerald-700' :
      tone === 'error' ? 'bg-rose-700' :
      tone === 'warn' ? 'bg-amber-600' : 'bg-[#0F2540]';
    el.className = `${bg} text-white px-4 py-3 rounded-xl shadow-2xl text-xs font-bold fade-in pointer-events-auto flex items-center gap-2`;
    el.textContent = String(message || '');
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function copyText(text, successMsg) {
    const val = String(text || '');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(val)
        .then(() => showToast(successMsg || 'Copiato negli appunti!', 'success'))
        .catch(() => fallbackCopy(val, successMsg));
    } else {
      fallbackCopy(val, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg || 'Copiato negli appunti!', 'success');
    } catch (_) {
      showToast('Copia manuale richiesta.', 'warn');
    }
    ta.remove();
  }

  function updateSyncBadge(status) {
    const labelMap = {
      live: 'Live · Realtime',
      polling: 'Sync · Polling',
      offline: 'Locale · Offline'
    };
    const dotClass =
      status === 'live' ? 'is-live' :
      status === 'polling' ? 'is-polling' : 'is-offline';

    ['sync-status-badge', 'player-sync-badge'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.innerHTML = `<span class="pulse-dot ${dotClass}"></span><span>${esc(labelMap[status] || labelMap.offline)}</span>`;
    });
  }

  // ==================== URL LINK PARSING & WHATSAPP ====================
  function parseIncomingMatchLink() {
    const qs = new URLSearchParams(window.location.search || '');
    const qMatch = qs.get('match');
    const qClub = qs.get('club') || getActiveClubId();
    if (qMatch) {
      return { mode: 'cloud', clubId: qClub, matchId: qMatch, payload: null };
    }
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (rawHash) {
      const hp = new URLSearchParams(rawHash);
      const hMatch = hp.get('match');
      const hPayload = hp.get('payload');
      if (hMatch) {
        return {
          mode: 'hash',
          clubId: hp.get('club') || qClub,
          matchId: hMatch,
          payload: hPayload ? C.decodeOfflinePayload(hPayload) : null
        };
      }
    }
    return null;
  }

  function buildMatchUrl(m) {
    if (!m) return window.location.href.split('#')[0].split('?')[0];
    const base = window.location.href.split('#')[0].split('?')[0];
    if (DA.isSupabaseMode(state.cloudConfig)) {
      return `${base}?club=${encodeURIComponent(m.club_id || getActiveClubId())}&match=${encodeURIComponent(m.id)}`;
    }
    const payload = C.encodeOfflinePayload(m);
    return `${base}#match=${encodeURIComponent(m.id)}&club=${encodeURIComponent(m.club_id || getActiveClubId())}&payload=${encodeURIComponent(payload)}`;
  }

  function buildWaInviteMessage(m) {
    const slots = C.normalizeSlots(m.slots);
    const lines = slots.map((s, i) => (s ? `${i + 1}. ${s.name}` : `${i + 1}. [Posto libero]`));
    const wl = C.normalizeWaitlist(m.waitlist);
    const wlBlock = wl.length
      ? `\n\n⏳ Lista d'attesa (${wl.length}):\n${wl.map((w, i) => `• ${i + 1}. ${w.name}`).join('\n')}`
      : '';
    return [
      `🎾 *PARTITA APERTA ${String(m.sport).toUpperCase()} — Liv. ${m.level}*`,
      `📅 ${C.formatDateIT(m.date)} · ore ${m.time}`,
      `📍 ${m.court} (${m.cover}${m.surface ? ' · ' + m.surface : ''})`,
      `💶 €${m.fee}/testa · Pagamento: ${C.normalizePaymentMethod(m.paymentMethod)}`,
      '',
      ...lines,
      wlBlock,
      '',
      `👉 Conferma il tuo posto in 1 clic:`,
      buildMatchUrl(m)
    ].filter((l) => l !== '').join('\n').replace(/\n\n\n+/g, '\n\n');
  }

  function buildWaConfirm4Message(m) {
    const slots = C.normalizeSlots(m.slots);
    const lines = slots.map((s, i) => `✅ ${i + 1}. ${s ? s.name : '—'}`);
    const wl = C.normalizeWaitlist(m.waitlist);
    const wlNote = wl.length ? `\n\n⏳ Riserve in attesa: ${wl.map((w) => w.name).join(', ')}` : '';
    return [
      `🏆 *PARTITA CONFERMATA 4/4 — ${m.code}*`,
      `📅 ${C.formatDateIT(m.date)} · ore ${m.time}`,
      `📍 *${m.court}* (${m.cover}${m.surface ? ' · ' + m.surface : ''}) — CAMPO PRENOTATO`,
      `💶 €${m.fee}/testa · ${C.normalizePaymentMethod(m.paymentMethod)}`,
      '',
      ...lines,
      wlNote,
      '',
      `Ci vediamo in campo! 🎾`
    ].join('\n');
  }

  function findMatch(id) {
    if (publicMatch && publicMatch.id === id) return publicMatch;
    return state.matches.find((m) => m.id === id) || null;
  }

  function syncMatchLock(m) {
    m.slots = C.normalizeSlots(m.slots);
    m.waitlist = C.normalizeWaitlist(m.waitlist);
    const filled = m.slots.filter(Boolean).length;
    m.status = filled >= 4 ? 'CLOSED' : 'OPEN';
    m.courtBooked = filled >= 4;
  }

  // ==================== PUBLIC PLAYER VIEW (NO LOGIN, NO SENSITIVE DATA) ====================
  async function enterPublicPlayerView(link) {
    showView('player');
    publicMatchClubId = link.clubId || C.DEFAULT_CLUB_ID;
    const container = $('player-view-body');
    if (container) {
      container.innerHTML = `<div class="club-card p-8 text-center text-sm text-slate-500">Caricamento partita in corso...</div>`;
    }

    let found = null;
    if (DA.isSupabaseMode(state.cloudConfig)) {
      const res = await DA.fetchMatchById(state.cloudConfig, link.matchId, publicMatchClubId);
      if (res.ok && res.data) found = res.data;
    }
    if (!found && link.payload) {
      found = {
        ...link.payload,
        slots: C.normalizeSlots(link.payload.slots),
        waitlist: C.normalizeWaitlist(link.payload.waitlist)
      };
    }
    if (!found) {
      found = state.matches.find((m) => m.id === link.matchId) || null;
    }

    if (!found) {
      if (container) {
        container.innerHTML = `
          <div class="club-card p-8 text-center space-y-4">
            <div class="w-12 h-12 rounded-2xl bg-rose-100 text-rose-700 mx-auto flex items-center justify-center">
              <i data-lucide="search-x" class="w-6 h-6"></i>
            </div>
            <h2 class="font-display text-2xl font-bold text-[#0F2540]">Partita non trovata</h2>
            <p class="text-sm text-slate-500 max-w-sm mx-auto">Il link potrebbe essere scaduto o la partita è stata rimossa dalla segreteria del circolo.</p>
            <a href="${esc(window.location.pathname)}" class="btn-primary inline-flex">Torna alla Home</a>
          </div>`;
        if (typeof lucide !== 'undefined') lucide.createIcons();
      }
      return;
    }

    publicMatch = found;
    renderPublicPlayerView();

    // Realtime updates for this match
    if (DA.isSupabaseMode(state.cloudConfig)) {
      DA.subscribeRealtime(
        { ...state.cloudConfig, clubId: publicMatchClubId },
        async () => {
          const fresh = await DA.fetchMatchById(state.cloudConfig, link.matchId, publicMatchClubId);
          if (fresh.ok && fresh.data) {
            publicMatch = fresh.data;
            renderPublicPlayerView();
          }
        },
        updateSyncBadge
      );
    } else {
      updateSyncBadge('offline');
    }
  }

  function renderPublicPlayerView() {
    const container = $('player-view-body');
    const m = publicMatch;
    if (!container || !m) return;
    syncMatchLock(m);
    const filled = m.slots.filter(Boolean).length;
    const isClosed = m.status === 'CLOSED';
    const slotsHtml = m.slots.map((s, idx) => {
      if (s) {
        return `
          <div class="player-slot">
            <div class="player-avatar ${isClosed ? 'bg-emerald-100 text-emerald-800' : 'bg-[#0F2540] text-white'}">${esc(C.getInitials(s.name))}</div>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-bold text-[#0F2540] truncate">${esc(s.name)}</p>
              <p class="text-[11px] text-slate-500">Giocatore ${idx + 1} · Confermato</p>
            </div>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">OK</span>
          </div>`;
      }
      return `
        <div class="player-slot is-empty">
          <div class="player-avatar bg-white text-[#1F6B7A] border border-dashed border-[#1F6B7A]/40">${idx + 1}</div>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-bold text-[#1F6B7A]">Posto libero</p>
            <p class="text-[11px] text-slate-500">Inserisci il tuo nome qui sotto per confermare</p>
          </div>
        </div>`;
    }).join('');

    const waitlistHtml = m.waitlist.length
      ? `<div class="space-y-2 pt-3 border-t border-slate-200/70">
           <h3 class="text-xs font-extrabold uppercase tracking-wider text-amber-700">Lista d'Attesa (${m.waitlist.length})</h3>
           <div class="space-y-1.5">
             ${m.waitlist.map((w, i) => `
               <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80 text-xs">
                 <span class="font-bold text-amber-900">${i + 1}. ${esc(w.name)}</span>
                 <span class="font-mono-code text-[10px] text-amber-700">Riserva #${i + 1}</span>
               </div>`).join('')}
           </div>
         </div>`
      : '';

    const statusBanner = isClosed
      ? `<div class="rounded-2xl p-4 bg-emerald-50 border border-emerald-200 space-y-3">
           <div class="flex items-start gap-3">
             <div class="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
               <i data-lucide="check-check" class="w-5 h-5"></i>
             </div>
             <div>
               <p class="text-sm font-extrabold text-emerald-900">Partita Confermata 4/4 · Campo Prenotato</p>
               <p class="text-xs text-emerald-800/90 mt-0.5">${esc(m.court)} è stato bloccato automaticamente per ${esc(C.formatDateIT(m.date))} alle ${esc(m.time)}. Puoi comunque iscriverti in Lista d'Attesa qui sotto.</p>
             </div>
           </div>
           <div class="flex flex-col sm:flex-row gap-2">
             <button type="button" id="pv-copy-confirm" class="btn-emerald flex-1">
               <i data-lucide="copy" class="w-4 h-4"></i>
               <span>Copia Conferma 4/4 per WhatsApp</span>
             </button>
             <button type="button" id="pv-send-confirm" class="btn-ghost flex-1">
               <i data-lucide="message-circle" class="w-4 h-4 text-emerald-700"></i>
               <span>Invia su WhatsApp</span>
             </button>
           </div>
         </div>`
      : `<div class="rounded-2xl p-3.5 bg-[#E2F1F4] border border-[#1F6B7A]/20 flex items-center justify-between gap-3">
           <div>
             <p class="text-xs font-extrabold uppercase tracking-wider text-[#155360]">Posti disponibili</p>
             <p class="text-lg font-extrabold text-[#0F2540]">${4 - filled} su 4 liberi</p>
           </div>
           <div class="w-28 slot-progress">${m.slots.map((s) => `<span class="slot-pip ${s ? 'is-filled' : ''}"></span>`).join('')}</div>
         </div>`;

    container.innerHTML = `
      <div class="club-card overflow-hidden">
        <div class="club-hero-surface text-white p-6 space-y-3">
          <div class="relative flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-white/15 backdrop-blur-sm">${esc(m.sport)}</span>
              <span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#C25934] text-white">${esc(m.cover)}</span>
              <span class="font-mono-code text-[11px] text-white/75">${esc(m.code)}</span>
            </div>
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${isClosed ? 'bg-emerald-500 text-white' : 'bg-white text-[#0F2540]'}">${isClosed ? '4/4 · CHIUSA' : `${filled}/4 · APERTA`}</span>
          </div>
          <div class="relative">
            <h1 class="font-display text-2xl sm:text-3xl font-bold tracking-tight">${esc(m.court)}</h1>
            <p class="text-sm text-white/85 mt-1">${esc(C.formatDateIT(m.date))} · ore <strong>${esc(m.time)}</strong>${m.surface ? ' · ' + esc(m.surface) : ''}</p>
          </div>
          <div class="relative flex flex-wrap gap-2 pt-1 text-xs">
            <span class="px-3 py-1.5 rounded-xl bg-white/10 font-semibold">Livello: ${esc(m.level)}</span>
            <span class="px-3 py-1.5 rounded-xl bg-white/10 font-semibold">Quota: ${esc(C.formatCurrency(m.fee))}/testa</span>
            <span class="px-3 py-1.5 rounded-xl bg-white/10 font-semibold">${esc(C.normalizePaymentMethod(m.paymentMethod))}</span>
          </div>
        </div>

        <div class="p-5 sm:p-6 space-y-5">
          ${statusBanner}

          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <h2 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Giocatori (${filled}/4)</h2>
              <button type="button" id="pv-copy-link" class="text-xs font-bold text-[#1F6B7A] hover:underline cursor-pointer">Copia link partita</button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">${slotsHtml}</div>
          </div>

          ${waitlistHtml}

          <form id="pv-join-form" class="pt-4 border-t border-slate-200/80 space-y-3">
            <div>
              <h2 class="text-sm font-extrabold text-[#0F2540]">${isClosed ? 'Vuoi entrare come riserva?' : 'Conferma il tuo posto in 1 clic'}</h2>
              <p class="text-xs text-slate-500">${isClosed ? 'Se uno dei 4 giocatori disdice, verrai promosso in ordine.' : 'Al 4° giocatore il campo si blocca automaticamente.'}</p>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label for="pv-name" class="block text-[11px] font-bold text-slate-600 mb-1">Nome e Cognome *</label>
                <input type="text" id="pv-name" required autocomplete="name" placeholder="Es. Sara Moretti" class="club-input">
              </div>
              <div>
                <label for="pv-phone" class="block text-[11px] font-bold text-slate-600 mb-1">Telefono WhatsApp (opzionale)</label>
                <input type="tel" id="pv-phone" autocomplete="tel" placeholder="Es. 333 1234567" class="club-input">
              </div>
            </div>
            <p id="pv-feedback" class="hidden text-xs font-bold rounded-xl px-3 py-2"></p>
            <button type="submit" id="pv-submit-btn" class="${isClosed ? 'btn-teal' : 'btn-emerald'} w-full">
              <i data-lucide="${isClosed ? 'clock' : 'check-circle-2'}" class="w-4 h-4"></i>
              <span>${isClosed ? 'Iscriviti in Lista d\'Attesa' : 'Conferma il mio posto'}</span>
            </button>
          </form>
        </div>
      </div>`;

    $('pv-copy-link')?.addEventListener('click', () => copyText(buildMatchUrl(m), 'Link partita copiato!'));
    $('pv-copy-confirm')?.addEventListener('click', () => copyText(buildWaConfirm4Message(m), 'Conferma 4/4 copiata per WhatsApp!'));
    $('pv-send-confirm')?.addEventListener('click', () => {
      const msg = buildWaConfirm4Message(m);
      copyText(msg, 'Conferma 4/4 copiata!');
      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    });
    $('pv-join-form')?.addEventListener('submit', handlePublicPlayerJoin);
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  async function handlePublicPlayerJoin(e) {
    e.preventDefault();
    if (joinInFlight || !publicMatch) return;
    const nameInput = $('pv-name');
    const phoneInput = $('pv-phone');
    const btn = $('pv-submit-btn');
    const fb = $('pv-feedback');
    const name = nameInput?.value.trim() || '';
    const phone = phoneInput?.value.trim() || '';
    if (!name) return;

    joinInFlight = true;
    if (btn) btn.disabled = true;
    if (fb) fb.classList.add('hidden');

    try {
      const res = await DA.joinMatchAtomic(
        { ...state.cloudConfig, clubId: publicMatch.club_id || publicMatchClubId },
        publicMatch,
        name,
        phone
      );
      if (!res.ok) {
        if (fb) {
          fb.className = 'text-xs font-bold rounded-xl px-3 py-2 bg-rose-50 text-rose-800 border border-rose-200';
          fb.textContent = res.error || 'Iscrizione non riuscita.';
          fb.classList.remove('hidden');
        }
        return;
      }
      publicMatch = res.match;
      // Keep local list updated too if offline fallback
      if (res.local) {
        const idx = state.matches.findIndex((x) => x.id === publicMatch.id);
        if (idx >= 0) state.matches[idx] = publicMatch;
        else state.matches.unshift(publicMatch);
        if (publicMatch.courtBooked) upsertLocalMatchBooking(publicMatch);
        saveState();
      }
      renderPublicPlayerView();
      if (res.justClosed) {
        showToast('4/4 raggiunto! Campo bloccato automaticamente.', 'success');
      } else if (res.queue === 'waitlist') {
        showToast('Partita piena: inserito in Lista d\'Attesa!', 'warn');
      } else {
        showToast('Posto confermato! Ci vediamo in campo.', 'success');
      }
    } finally {
      joinInFlight = false;
      const curBtn = $('pv-submit-btn');
      if (curBtn) curBtn.disabled = false;
    }
  }

  // ==================== AUTH VIEW (REAL SUPABASE AUTH) ====================
  function switchAuthTab(tab) {
    const isLogin = tab === 'login';
    const isSignup = tab === 'signup';
    const isReset = tab === 'reset';

    $('auth-tab-login')?.classList.toggle('bg-[#0F2540]', isLogin);
    $('auth-tab-login')?.classList.toggle('text-white', isLogin);
    $('auth-tab-login')?.classList.toggle('text-slate-600', !isLogin);

    $('auth-tab-signup')?.classList.toggle('bg-[#0F2540]', isSignup);
    $('auth-tab-signup')?.classList.toggle('text-white', isSignup);
    $('auth-tab-signup')?.classList.toggle('text-slate-600', !isSignup);

    $('auth-form-login')?.classList.toggle('hidden', !isLogin);
    $('auth-form-signup')?.classList.toggle('hidden', !isSignup);
    $('auth-form-reset')?.classList.toggle('hidden', !isReset);
    setAuthAlert('', '');
  }

  function setAuthAlert(message, tone) {
    const el = $('auth-alert');
    if (!el) return;
    if (!message) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.className =
      tone === 'success'
        ? 'rounded-xl p-3 text-xs font-semibold bg-emerald-50 text-emerald-900 border border-emerald-200'
        : 'rounded-xl p-3 text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-200';
    el.textContent = message;
    el.classList.remove('hidden');
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const email = $('login-email')?.value.trim() || '';
    const password = $('login-password')?.value || '';
    const btn = $('login-submit-btn');
    if (btn) btn.disabled = true;
    setAuthAlert('', '');
    try {
      const res = await DA.signIn(state.cloudConfig, email, password);
      if (!res.ok) {
        setAuthAlert(res.error, 'error');
        return;
      }
      state.session = res.profile;
      recordAudit('AUTH_LOGIN', `Accesso eseguito (${res.profile.email})`);
      await enterAuthenticatedApp();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleSignupSubmit(e) {
    e.preventDefault();
    const name = $('signup-name')?.value.trim() || '';
    const email = $('signup-email')?.value.trim() || '';
    const password = $('signup-password')?.value || '';
    const btn = $('signup-submit-btn');
    if (btn) btn.disabled = true;
    setAuthAlert('', '');
    try {
      const res = await DA.signUp(state.cloudConfig, email, password, name, getActiveClubId());
      if (!res.ok) {
        setAuthAlert(res.error, 'error');
        return;
      }
      if (res.needsConfirmation) {
        setAuthAlert(
          'Account creato! Controlla la tua email per confermare l\'indirizzo, poi accedi dalla tab Accedi.',
          'success'
        );
        switchAuthTab('login');
        setAuthAlert(
          'Account creato! Conferma l\'email ricevuta e poi accedi. Per diventare Admin esegui lo script SQL di promozione in supabase_hardening.sql.',
          'success'
        );
        return;
      }
      state.session = res.profile;
      recordAudit('AUTH_SIGNUP', `Nuovo account registrato (${res.profile.email})`);
      showToast('Account creato! Per i permessi Admin promuovi il profilo via SQL.', 'success');
      await enterAuthenticatedApp();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleResetSubmit(e) {
    e.preventDefault();
    const email = $('reset-email')?.value.trim() || '';
    const btn = $('reset-submit-btn');
    if (btn) btn.disabled = true;
    setAuthAlert('', '');
    try {
      const res = await DA.resetPassword(state.cloudConfig, email);
      if (!res.ok) {
        setAuthAlert(res.error, 'error');
        return;
      }
      setAuthAlert('Ti abbiamo inviato un\'email con il link per reimpostare la password.', 'success');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function enterOfflineDemoMode() {
    state.cloudConfig.provider = 'local';
    state.session = {
      userId: 'local-admin',
      name: 'Direzione (Modalità Locale)',
      email: 'offline@circolobusen.local',
      role: 'admin',
      club_id: getActiveClubId()
    };
    if (!state.matches.length && !state.members.length && !state.transactions.length) {
      const seed = C.getDemoSeedData(getActiveClubId());
      state.members = seed.members;
      state.courses = seed.courses;
      state.students = seed.students;
      state.transactions = seed.transactions;
      state.matches = seed.matches;
      state.courtBookings = seed.courtBookings;
    }
    recordAudit('LOCAL_MODE', 'Avviata modalità locale/offline');
    saveState();
    enterAuthenticatedApp();
  }

  async function handleSignOut() {
    closeModal('modal-account');
    DA.teardownRealtime();
    if (DA.isSupabaseMode(state.cloudConfig)) {
      await DA.signOut(state.cloudConfig);
    }
    state.session = null;
    saveState();
    showView('auth');
    switchAuthTab('login');
    showToast('Disconnessione effettuata.');
  }

  // ==================== AUTHENTICATED APP ====================
  async function enterAuthenticatedApp() {
    const allowed = C.ROLE_PERMISSIONS[getCurrentRole()].sections;
    if (!allowed.includes(state.activeSection)) {
      state.activeSection = allowed[0];
    }
    showView('app');
    if (DA.isSupabaseMode(state.cloudConfig)) {
      await pullCloudData(true);
      DA.subscribeRealtime(
        state.cloudConfig,
        () => {
          clearTimeout(realtimeDebounce);
          realtimeDebounce = setTimeout(() => pullCloudData(true), 250);
        },
        updateSyncBadge
      );
    } else {
      updateSyncBadge('offline');
    }
    if (!americanoRounds.length) {
      fillDemoTournament();
      generateAmericanoRounds();
    }
    switchSection(state.activeSection);
  }

  async function pullCloudData(silent) {
    if (!DA.isSupabaseMode(state.cloudConfig)) {
      if (!silent) showToast('Modalità locale attiva.', 'warn');
      return false;
    }
    const res = await DA.pullAll(state.cloudConfig);
    if (res.matches !== null) state.matches = res.matches;
    if (res.courtBookings !== null) state.courtBookings = res.courtBookings;
    if (res.members !== null) state.members = res.members;
    if (res.courses !== null) state.courses = res.courses;
    if (res.students !== null) state.students = res.students;
    if (res.packages !== null) state.packages = res.packages;
    if (res.transactions !== null) state.transactions = res.transactions;
    saveState();
    renderAll();
    if (!silent) {
      if (res.errors.length) {
        showToast(`Sincronizzato con avvisi: ${res.errors.join(', ')}`, 'warn');
      } else {
        showToast('Dati sincronizzati da Supabase!', 'success');
      }
    }
    return res.ok;
  }

  function applyRBACToUI() {
    const role = getCurrentRole();
    const perms = C.ROLE_PERMISSIONS[role];
    const pillLabel = $('auth-user-label');
    if (pillLabel) {
      const displayName = state.session?.name || perms.label;
      pillLabel.textContent = `${displayName} · ${perms.shortLabel}`;
    }
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.classList.toggle('rbac-hidden', !perms.sections.includes(el.getAttribute('data-nav')));
    });
    document.querySelectorAll('[data-role-action]').forEach((el) => {
      el.classList.toggle('rbac-hidden', !can(el.getAttribute('data-role-action')));
    });
  }

  function switchSection(sec) {
    const allowed = C.ROLE_PERMISSIONS[getCurrentRole()].sections;
    const target = allowed.includes(sec) ? sec : allowed[0];
    state.activeSection = target;
    saveState();

    ['dashboard', 'giornaliera', 'matchmaking', 'schools', 'secretary', 'websocial', 'system'].forEach((k) => {
      $(`sec-${k}`)?.classList.toggle('hidden', k !== target);
      const navBtn = $(`nav-${k}`);
      if (navBtn) {
        navBtn.className = `nav-btn ${k === target ? 'nav-active' : 'nav-idle'}`;
      }
      const mBtn = $(`mnav-${k}`);
      if (mBtn) {
        mBtn.classList.toggle('is-active', k === target);
      }
    });
    if (target === 'giornaliera') {
      window.GiornalieraModule?.onShow(state.cloudConfig);
    }
    if (target === 'system' && can('system_admin')) {
      loadNotificationPrefs();
    }
    renderAll();
  }

  function switchMatchTab(tab) {
    state.activeMatchTab = tab;
    saveState();
    ['matches', 'smart', 'courts', 'americano', 'rules'].forEach((k) => {
      $(`msec-${k}`)?.classList.toggle('hidden', k !== tab);
      const btn = $(`mtab-${k}`);
      if (btn) {
        btn.className =
          k === tab
            ? 'px-4 py-2.5 rounded-xl text-xs font-bold bg-[#0F2540] text-white cursor-pointer whitespace-nowrap shadow-sm'
            : 'px-4 py-2.5 rounded-xl text-xs font-bold bg-white border border-slate-200/90 text-slate-600 hover:text-[#0F2540] cursor-pointer whitespace-nowrap';
      }
    });
    renderMatches();
    if (tab === 'smart') renderSmartMatchmaking();
    renderCourtsSchedule();
  }

  function renderAll() {
    if (currentView !== 'app') return;
    applyRBACToUI();
    renderDashboard();
    renderMatches();
    renderCourtsSchedule();
    renderStudents();
    renderSchoolGrid();
    renderMakeups();
    renderPackages();
    renderMembers();
    renderTransactions();
    renderChecklist();
    renderSystemSection();
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }

  // ==================== DASHBOARD ====================
  function renderDashboard() {
    let certOk = 0, certWarn = 0, certBad = 0;
    state.members.forEach((m) => {
      const code = C.certStatus(m.certExpiry).code;
      if (code === 'OK') certOk += 1;
      else if (code === 'WARN') certWarn += 1;
      else certBad += 1;
    });

    let totE = 0, totU = 0;
    const catE = {};
    const catU = {};
    const payTotals = { 'Nexi (Carta)': 0, 'SumUp (Carta)': 0, 'Cash': 0, 'Bonifico': 0 };

    state.transactions.forEach((t) => {
      const val = Number(t.importo) || 0;
      const mt = C.normalizePaymentMethod(t.metodo);
      if (t.tipo === 'Entrata') {
        totE += val;
        catE[t.categoria] = (catE[t.categoria] || 0) + val;
        payTotals[mt] = (payTotals[mt] || 0) + val;
      } else {
        totU += val;
        catU[t.categoria] = (catU[t.categoria] || 0) + val;
      }
    });

    const cashVal = payTotals['Cash'];
    const elecVal = payTotals['Nexi (Carta)'] + payTotals['SumUp (Carta)'] + payTotals['Bonifico'];
    const cashPct = totE ? Math.round((cashVal / totE) * 100) : 0;
    const elecPct = totE ? Math.round((elecVal / totE) * 100) : 0;

    setText('kpi-members-active', state.members.filter((m) => m.active !== false).length);
    setText('kpi-members-sub', `${state.members.length} totali`);
    setText('kpi-cert-ok', certOk);
    setText('kpi-cert-warn', `${certWarn} in scadenza`);
    setText('kpi-cert-bad', certBad);
    const pendingFees =
      state.members.filter((m) => m.feeStatus === 'Da Pagare').length +
      state.students.filter((s) => s.feeStatus === 'Da Pagare').length;
    setText('kpi-pending-fees', pendingFees);
    setText('kpi-net-balance', C.formatCurrency(totE - totU));
    setText('kpi-flow-sub', `E ${C.formatCurrency(totE)} · U ${C.formatCurrency(totU)}`);

    setText('macro-cash', `Cash: ${C.formatCurrency(cashVal)} (${cashPct}%)`);
    setText('macro-elec', `Elettronico: ${C.formatCurrency(elecVal)} (${elecPct}%)`);
    const barCash = $('pay-bar-cash');
    const barElec = $('pay-bar-elec');
    if (barCash) barCash.style.width = `${cashPct}%`;
    if (barElec) barElec.style.width = `${elecPct}%`;

    setText('pay-nexi', C.formatCurrency(payTotals['Nexi (Carta)']));
    setText('pay-sumup', C.formatCurrency(payTotals['SumUp (Carta)']));
    setText('pay-cash', C.formatCurrency(payTotals['Cash']));
    setText('pay-bonifico', C.formatCurrency(payTotals['Bonifico']));

    const dashMatches = $('dash-open-matches');
    if (dashMatches) {
      const openList = state.matches.filter((m) => m.status !== 'CLOSED').slice(0, 5);
      dashMatches.innerHTML = openList.length
        ? openList.map((m) => `
            <div class="p-3.5 rounded-xl bg-[#F6F3EC]/70 border border-slate-200/70 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${C.sportBadgeClass(m.sport)}">${esc(m.sport)}</span>
                  <span class="text-xs font-extrabold text-[#0F2540] truncate">${esc(m.court)}</span>
                </div>
                <p class="text-[11px] text-slate-500 mt-1">${esc(C.formatDateIT(m.date))} · ${esc(m.time)} · Liv. ${esc(m.level)}</p>
              </div>
              <button type="button" data-action="open-join" data-id="${esc(m.id)}" class="btn-teal !min-h-8 !px-3 !py-1.5 !text-xs shrink-0">${m.slots.filter(Boolean).length}/4</button>
            </div>`).join('')
        : `<p class="text-xs text-slate-400 py-4 text-center">Nessuna partita aperta al momento.</p>`;
    }

    const dashCerts = $('dash-cert-alerts');
    if (dashCerts) {
      const alerts = state.members.filter((m) => C.certStatus(m.certExpiry).code !== 'OK').slice(0, 5);
      dashCerts.innerHTML = alerts.length
        ? alerts.map((m) => {
            const st = C.certStatus(m.certExpiry);
            return `
              <div class="p-3.5 rounded-xl bg-[#F6F3EC]/70 border border-slate-200/70 flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <p class="text-xs font-extrabold text-[#0F2540] truncate">${esc(m.name)}</p>
                  <span class="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${st.cls}">${esc(st.label)}</span>
                </div>
                <button type="button" data-action="cert-wa" data-id="${esc(m.id)}" class="btn-emerald !min-h-8 !px-3 !py-1.5 !text-[11px] shrink-0">WhatsApp</button>
              </div>`;
          }).join('')
        : `<p class="text-xs text-slate-400 py-4 text-center">Tutti i certificati medici sono in regola.</p>`;
    }

    // Charts
    if (typeof Chart !== 'undefined') {
      const buildChart = (prev, canvasId, map, palette) => {
        if (prev) prev.destroy();
        const canvas = $(canvasId);
        if (!canvas) return null;
        const keys = Object.keys(map);
        const vals = Object.values(map);
        const hasData = vals.some((v) => v > 0);
        return new Chart(canvas.getContext('2d'), {
          type: 'doughnut',
          data: {
            labels: hasData ? keys : ['Nessun dato'],
            datasets: [{
              data: hasData ? vals : [1],
              backgroundColor: hasData ? palette : ['#E5E0D5'],
              borderWidth: 2,
              borderColor: '#FFFFFF'
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            plugins: {
              legend: { position: 'bottom', labels: { boxWidth: 10, padding: 12, font: { size: 11, family: 'Plus Jakarta Sans' } } }
            }
          }
        });
      };
      chartEntrate = buildChart(chartEntrate, 'chart-entrate', catE, ['#157A4B', '#1F6B7A', '#0F2540', '#C25934', '#6366F1']);
      chartUscite = buildChart(chartUscite, 'chart-uscite', catU, ['#BE123C', '#D97706', '#64748B', '#0F2540']);
      chartMetodi = buildChart(chartMetodi, 'chart-metodi', payTotals, ['#1E3A8A', '#1F6B7A', '#D97706', '#4338CA']);
    }
  }

  function setText(id, val) {
    const el = $(id);
    if (el) el.textContent = String(val ?? '');
  }

  // ==================== MATCHMAKING & 7 COURTS ====================
  function renderMatches() {
    const grid = $('matches-grid');
    if (!grid) return;
    const sf = $('m-filter-sport')?.value || '';
    const cf = $('m-filter-cover')?.value || '';
    const stf = $('m-filter-status')?.value || '';
    const list = state.matches.filter(
      (m) => (!sf || m.sport === sf) && (!cf || m.cover === cf) && (!stf || m.status === stf)
    );

    grid.innerHTML = list.length
      ? list.map((m) => {
          syncMatchLock(m);
          const filled = m.slots.filter(Boolean).length;
          const isClosed = m.status === 'CLOSED';
          const wlCount = m.waitlist.length;
          return `
            <article class="club-card club-card-interactive p-5 space-y-4 ${isClosed ? 'border-emerald-300/80' : ''}">
              <div class="flex items-start justify-between gap-2">
                <div class="space-y-1.5 min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${C.sportBadgeClass(m.sport)}">${esc(m.sport)}</span>
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${m.cover === 'Indoor' ? 'bg-indigo-100 text-indigo-800' : 'bg-amber-100 text-amber-800'}">${esc(m.cover)}</span>
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${isClosed ? 'bg-emerald-100 text-emerald-800' : 'bg-[#E2F1F4] text-[#155360]'}">${isClosed ? 'CHIUSA 4/4 · PRENOTATO' : `${filled}/4 APERTA`}</span>
                    ${wlCount ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">+${wlCount} attesa</span>` : ''}
                  </div>
                  <h3 class="text-base font-extrabold text-[#0F2540]">${esc(m.court)}</h3>
                  <p class="text-xs text-slate-500">${esc(C.formatDateIT(m.date))} · <strong>${esc(m.time)}</strong> · Liv. ${esc(m.level)} · <strong>${esc(C.formatCurrency(m.fee))}</strong>/testa</p>
                </div>
                ${can('match_delete') ? `<button type="button" data-action="delete-match" data-id="${esc(m.id)}" title="Elimina partita" class="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"><i data-lucide="trash-2" class="w-4 h-4"></i></button>` : ''}
              </div>

              <div class="slot-progress">${m.slots.map((s) => `<span class="slot-pip ${s ? (isClosed ? 'is-closed' : 'is-filled') : ''}"></span>`).join('')}</div>

              <div class="grid grid-cols-2 gap-2 text-xs">
                ${m.slots.map((s, idx) => s
                  ? `<div class="px-3 py-2.5 rounded-xl bg-[#F6F3EC] border border-slate-200/70 font-bold text-[#0F2540] truncate">${idx + 1}. ${esc(s.name)}</div>`
                  : `<button type="button" data-action="open-join" data-id="${esc(m.id)}" class="px-3 py-2.5 rounded-xl border border-dashed border-[#1F6B7A]/45 bg-[#E2F1F4]/30 text-[#155360] font-bold hover:bg-[#E2F1F4]/70 cursor-pointer">${idx + 1}. Libero</button>`
                ).join('')}
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                <div class="flex flex-wrap gap-1.5">
                  <button type="button" data-action="copy-match-link" data-id="${esc(m.id)}" class="btn-ghost !min-h-8 !px-2.5 !py-1 !text-[11px]">Link Breve</button>
                  <button type="button" data-action="share-match-wa" data-id="${esc(m.id)}" class="btn-emerald !min-h-8 !px-2.5 !py-1 !text-[11px]">WhatsApp</button>
                  ${isClosed ? `<button type="button" data-action="copy-confirm4" data-id="${esc(m.id)}" class="btn-teal !min-h-8 !px-2.5 !py-1 !text-[11px]">Conferma 4/4</button>` : ''}
                  ${isClosed && can('finance_write') && !m.cashedIn ? `<button type="button" data-action="cashin-match" data-id="${esc(m.id)}" class="px-2.5 py-1 min-h-8 rounded-lg bg-[#C25934] text-white text-[11px] font-bold cursor-pointer hover:opacity-90">Incassa</button>` : ''}
                  ${m.cashedIn ? `<span class="px-2.5 py-1 min-h-8 inline-flex items-center rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">Incassata</span>` : ''}
                </div>
                <button type="button" data-action="open-join" data-id="${esc(m.id)}" class="btn-primary !min-h-8 !px-3 !py-1 !text-[11px]">Vista Giocatore</button>
              </div>
            </article>`;
        }).join('')
      : `<div class="col-span-full club-card p-10 text-center space-y-2">
           <p class="text-sm font-bold text-[#0F2540]">Nessuna partita corrisponde ai filtri</p>
           <p class="text-xs text-slate-500">Crea una nuova partita aperta per generare il link WhatsApp.</p>
         </div>`;
  }

  // ==================== SMART MATCHMAKING (TROVA COPPIE) ====================
  let selectedSmartIds = [];
  let pendingMatchSlots = null;
  let showAllMembers = false;
  let showAllStudents = false;
  let smartMode = 'idle'; // 'idle' | 'all' | 'pairs'

  function getTopPairs(sportFilter, limit = 24) {
    const memberMap = new Map(state.members.map((m) => [m.id, m]));
    const pairMap = new Map();
    state.members.forEach((m) => {
      if (m.active === false) return;
      if (sportFilter && m.sport !== sportFilter) return;
      (Array.isArray(m.topPartners) ? m.topPartners : []).forEach((p) => {
        const other = memberMap.get(p.id);
        if (!other || other.active === false) return;
        const key = m.id < other.id ? `${m.id}::${other.id}` : `${other.id}::${m.id}`;
        const existing = pairMap.get(key);
        const cnt = Number(p.count) || 0;
        if (!existing || cnt > existing.count) {
          pairMap.set(key, {
            a: m.id < other.id ? m : other,
            b: m.id < other.id ? other : m,
            count: cnt
          });
        }
      });
    });
    return [...pairMap.values()].sort((x, y) => y.count - x.count).slice(0, limit);
  }

  function populateSmartPartnerSelect() {
    const sel = $('smart-partner-of');
    if (!sel) return;
    const prev = sel.value;
    const active = state.members
      .filter((m) => Array.isArray(m.topPartners) && m.topPartners.length > 0)
      .sort((a, b) => (b.matchesPlayed || 0) - (a.matchesPlayed || 0) || a.name.localeCompare(b.name));
    sel.innerHTML =
      `<option value="">Compagni abituali di...</option>` +
      active.map((m) => `<option value="${esc(m.id)}" ${m.id === prev ? 'selected' : ''}>${esc(m.name)} (${m.matchesPlayed || 0})</option>`).join('');
  }

  function renderSmartSelectionBar() {
    const bar = $('smart-selected-bar');
    if (!bar) return;
    if (!selectedSmartIds.length) {
      bar.classList.add('hidden');
      return;
    }
    const chosen = selectedSmartIds
      .map((id) => state.members.find((m) => m.id === id))
      .filter(Boolean);
    bar.classList.remove('hidden');
    setText('smart-selected-label', `${chosen.length}/4 selezionati`);
    setText('smart-selected-names', chosen.map((m) => `${m.name}${m.preferredSide ? ` (${m.preferredSide.slice(0, 2)})` : ''}`).join(', '));
  }

  function renderSmartMatchmaking() {
    const grid = $('smart-players-grid');
    if (!grid) return;
    populateSmartPartnerSelect();
    renderSmartSelectionBar();

    const q = ($('smart-search')?.value || '').trim().toLowerCase();
    const sp = $('smart-sport')?.value || '';
    const sd = $('smart-side')?.value || '';
    const sl = $('smart-slot')?.value || '';
    const partnerOfId = $('smart-partner-of')?.value || '';
    const hasActiveFilter = Boolean(q || sp || sd || sl || partnerOfId);
    const targetMember = partnerOfId ? state.members.find((m) => m.id === partnerOfId) : null;
    const partnerMap = new Map();
    if (targetMember && Array.isArray(targetMember.topPartners)) {
      targetMember.topPartners.forEach((p) => partnerMap.set(p.id, Number(p.count) || 0));
    }

    // Default compact launcher (no endless scroll!)
    const smartVisBtn = $('btn-toggle-smart-vis');
    if (smartVisBtn) {
      smartVisBtn.textContent = (!hasActiveFilter && smartMode === 'idle') ? 'Mostra giocatori' : 'Nascondi giocatori';
    }
    if (!hasActiveFilter && smartMode === 'idle') {
      const activeTotal = state.members.filter((m) => m.active !== false).length;
      setText('smart-count-badge', `${activeTotal} in archivio`);
      grid.innerHTML = `
        <div class="col-span-full club-card p-6 text-center space-y-4">
          <div class="space-y-1">
            <p class="text-sm font-extrabold text-[#0F2540]">Ricerca rapida giocatori e coppie</p>
            <p class="text-xs text-slate-500">Scrivi un nome, scegli un filtro qui sopra oppure apri una ricerca veloce:</p>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2">
            <button type="button" data-action="smart-mode-pairs" class="btn-emerald !min-h-9 !text-xs">Top Coppie Abituali</button>
            <button type="button" data-action="smart-quick" data-filter-side="Destra" class="btn-ghost !min-h-9 !text-xs">Solo Destra (Dx)</button>
            <button type="button" data-action="smart-quick" data-filter-side="Sinistra" class="btn-ghost !min-h-9 !text-xs">Solo Sinistra (Sx)</button>
            <button type="button" data-action="smart-quick" data-filter-sport="Padel" data-filter-slot="Sera" class="btn-ghost !min-h-9 !text-xs">Padel Sera</button>
            <button type="button" data-action="smart-mode-all" class="btn-primary !min-h-9 !text-xs">Mostra Top 20 giocatori</button>
          </div>
        </div>`;
      return;
    }

    // Top Coppie Abituali mode (real co-player pairs from MatchPoint history)
    if (!hasActiveFilter && smartMode === 'pairs') {
      const pairs = getTopPairs('', 24);
      setText('smart-count-badge', `${pairs.length} coppie top`);
      grid.innerHTML = `
        <div class="col-span-full flex items-center justify-between gap-2 px-1">
          <p class="text-xs font-extrabold text-[#0F2540]">Coppie più frequenti dallo storico MatchPoint</p>
          <button type="button" data-action="smart-mode-idle" class="text-xs font-bold text-[#1F6B7A] hover:underline cursor-pointer">Chiudi elenco</button>
        </div>` +
        pairs.map((pair) => {
          const bothSelected = selectedSmartIds.includes(pair.a.id) && selectedSmartIds.includes(pair.b.id);
          return `
            <div class="club-card p-4 space-y-2.5 ${bothSelected ? 'ring-2 ring-emerald-500 border-emerald-300' : ''}">
              <div class="flex items-center justify-between gap-2">
                <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${C.sportBadgeClass(pair.a.sport)}">${esc(pair.a.sport)}</span>
                <span class="font-mono-code text-xs font-extrabold text-emerald-700">${pair.count} partite insieme</span>
              </div>
              <div class="text-sm font-extrabold text-[#0F2540] space-y-0.5">
                <p class="truncate">1. ${esc(pair.a.name)} ${pair.a.preferredSide ? `<span class="text-[10px] font-bold text-[#1F6B7A]">(${esc(pair.a.preferredSide.slice(0, 2))})</span>` : ''}</p>
                <p class="truncate">2. ${esc(pair.b.name)} ${pair.b.preferredSide ? `<span class="text-[10px] font-bold text-[#1F6B7A]">(${esc(pair.b.preferredSide.slice(0, 2))})</span>` : ''}</p>
              </div>
              <button type="button" data-action="smart-pick-pair" data-a="${esc(pair.a.id)}" data-b="${esc(pair.b.id)}" class="${bothSelected ? 'btn-emerald' : 'btn-primary'} !min-h-8 !py-1 !text-[11px] w-full">
                ${bothSelected ? '✓ Coppia selezionata' : '+ Scegli Coppia'}
              </button>
            </div>`;
        }).join('');
      return;
    }

    let list = state.members.filter((m) => {
      if (m.active === false) return false;
      if (q && !`${m.name} ${m.phone || ''}`.toLowerCase().includes(q)) return false;
      if (sp && m.sport !== sp) return false;
      if (sd === 'UNSET' && m.preferredSide) return false;
      if (sd && sd !== 'UNSET' && m.preferredSide !== sd) return false;
      if (sl && m.preferredSlot !== sl) return false;
      if (targetMember && m.id !== targetMember.id && !partnerMap.has(m.id)) return false;
      return true;
    });

    if (targetMember) {
      list.sort((a, b) => (partnerMap.get(b.id) || 0) - (partnerMap.get(a.id) || 0));
    } else {
      list.sort((a, b) => (b.matchesPlayed || 0) - (a.matchesPlayed || 0) || a.name.localeCompare(b.name));
    }

    setText('smart-count-badge', `${list.length} giocatori`);
    const maxShown = hasActiveFilter ? 60 : 20;
    const shown = list.slice(0, maxShown);
    const collapseHeader = !hasActiveFilter
      ? `<div class="col-span-full flex items-center justify-between gap-2 px-1">
           <p class="text-xs font-semibold text-slate-500">Top ${shown.length} giocatori più attivi</p>
           <button type="button" data-action="smart-mode-idle" class="text-xs font-bold text-[#1F6B7A] hover:underline cursor-pointer">Comprimi</button>
         </div>`
      : '';

    grid.innerHTML = shown.length
      ? collapseHeader + shown.map((m) => {
          const isSel = selectedSmartIds.includes(m.id);
          const sharedCount = partnerMap.get(m.id) || 0;
          const topP = (Array.isArray(m.topPartners) ? m.topPartners : []).slice(0, 3);
          const sideBtn = (val, label) => `
            <button type="button" data-action="smart-set-side" data-id="${esc(m.id)}" data-side="${val}"
              class="px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer border ${m.preferredSide === val ? 'bg-[#0F2540] text-white border-[#0F2540]' : 'bg-white text-slate-600 border-slate-200 hover:border-[#0F2540]/40'}">
              ${label}
            </button>`;
          return `
            <div class="club-card p-3.5 space-y-2.5 ${isSel ? 'ring-2 ring-emerald-500 border-emerald-300' : ''}">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <h4 class="text-sm font-extrabold text-[#0F2540] truncate">${esc(m.name)}</h4>
                  <div class="flex flex-wrap items-center gap-1 mt-1 text-[10px]">
                    <span class="px-2 py-0.5 rounded-full font-bold ${C.sportBadgeClass(m.sport)}">${esc(m.sport)}</span>
                    ${m.level ? `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold">Liv. ${esc(m.level)}</span>` : ''}
                    ${m.preferredSlot ? `<span class="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 font-semibold">${esc(m.preferredSlot)}</span>` : ''}
                    <span class="font-mono-code text-slate-500">${m.matchesPlayed || 0} part.</span>
                  </div>
                </div>
                <button type="button" data-action="smart-toggle" data-id="${esc(m.id)}" class="${isSel ? 'btn-emerald' : 'btn-ghost'} !min-h-8 !px-2.5 !py-1 !text-[10px] shrink-0">
                  ${isSel ? '✓ Scelto' : '+ Scegli'}
                </button>
              </div>
              ${sharedCount ? `<p class="text-[11px] font-bold text-emerald-700">🤝 Ha giocato ${sharedCount} ${sharedCount === 1 ? 'volta' : 'volte'} con ${esc(targetMember?.name || '')}</p>` : ''}
              ${topP.length ? `
                <div class="flex flex-wrap items-center gap-1 text-[10px]">
                  <span class="text-slate-400 font-semibold">Spesso con:</span>
                  ${topP.map((p) => `<span class="px-2 py-0.5 rounded-full bg-[#F6F3EC] border border-slate-200/70 text-[#0F2540] font-semibold">${esc(p.name)} (${p.count})</span>`).join('')}
                </div>` : ''}
              <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <span class="text-[10px] font-bold text-slate-500">Lato:</span>
                <div class="flex gap-1">
                  ${sideBtn('Destra', 'Dx')}
                  ${sideBtn('Sinistra', 'Sx')}
                  ${sideBtn('Indifferente', 'Indiff.')}
                </div>
              </div>
            </div>`;
        }).join('') + (list.length > maxShown ? `<p class="col-span-full text-center text-xs text-slate-500 py-2">Mostrati i primi ${maxShown} di ${list.length} giocatori. Usa la ricerca o i filtri per restringere.</p>` : '')
      : `<div class="col-span-full club-card p-8 text-center text-xs text-slate-400">Nessun giocatore trovato con questi filtri.</div>`;
  }

  async function setSmartPlayerSide(id, side) {
    const m = state.members.find((x) => x.id === id);
    if (!m) return;
    m.preferredSide = m.preferredSide === side ? '' : side;
    const res = await DA.upsertMember(state.cloudConfig, m);
    if (!res.ok) {
      showToast(`Errore salvataggio lato: ${res.error}`, 'error');
      return;
    }
    saveState();
    renderSmartMatchmaking();
    showToast(`${m.name}: lato ${m.preferredSide || 'rimosso'}.`, 'success');
  }

  function openCreateMatchFromSmart() {
    const chosen = selectedSmartIds
      .map((id) => state.members.find((m) => m.id === id))
      .filter(Boolean)
      .slice(0, 4);
    if (!chosen.length) return;
    pendingMatchSlots = chosen.map((m) => ({ name: m.name, phone: m.phone || '' }));
    while (pendingMatchSlots.length < 4) pendingMatchSlots.push(null);
    openCreateMatchModal();
    const spEl = $('cm-sport');
    if (spEl && chosen[0].sport) {
      spEl.value = ['Padel', 'Tennis', 'Pickleball'].includes(chosen[0].sport) ? chosen[0].sport : 'Padel';
      populateMatchCourts();
    }
    const hostEl = $('cm-host');
    if (hostEl) hostEl.value = chosen[0].name;
  }

  function populateMatchCourts() {
    const sp = $('cm-sport')?.value || 'Padel';
    const sel = $('cm-court');
    if (!sel) return;
    sel.innerHTML = C.COURTS_CATALOG
      .filter((c) => c.sport === sp)
      .map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${esc(c.cover)} · ${esc(c.surface)})</option>`)
      .join('');
  }

  function openCreateMatchModal() {
    const dateEl = $('cm-date');
    if (dateEl) dateEl.value = C.offsetDate(0);
    const hostEl = $('cm-host');
    if (hostEl) hostEl.value = '';
    populateMatchCourts();
    openModal('modal-create-match');
  }

  async function handleCreateMatch(e) {
    e.preventDefault();
    const sport = $('cm-sport')?.value || 'Padel';
    const courtName = $('cm-court')?.value || 'Campo Padel 1';
    const meta = C.COURTS_CATALOG.find((c) => c.name === courtName) || { cover: 'Scoperto', surface: '' };
    const host = $('cm-host')?.value.trim() || '';
    const initialSlots = pendingMatchSlots
      ? pendingMatchSlots.slice(0, 4)
      : [host ? { name: host, phone: '' } : null, null, null, null];
    pendingMatchSlots = null;
    selectedSmartIds = [];
    const match = {
      id: C.generateId('mt'),
      club_id: getActiveClubId(),
      code: `${sport.slice(0, 3).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`,
      sport,
      court: courtName,
      cover: meta.cover,
      surface: meta.surface,
      date: $('cm-date')?.value || C.offsetDate(0),
      time: $('cm-time')?.value || '19:30',
      level: $('cm-level')?.value || '3.5-4.0',
      fee: parseFloat($('cm-fee')?.value) || 0,
      paymentMethod: C.normalizePaymentMethod($('cm-payment')?.value),
      slots: initialSlots,
      waitlist: [],
      status: 'OPEN',
      courtBooked: false,
      cashedIn: false
    };
    syncMatchLock(match);
    const res = await DA.upsertMatch(state.cloudConfig, match);
    if (!res.ok) {
      showToast(`Errore salvataggio cloud: ${res.error}`, 'error');
      return;
    }
    state.matches.unshift(match);
    recordAudit('MATCH_CREATE', `${match.code} su ${match.court} (${match.date} ${match.time})`);
    saveState();
    closeModal('modal-create-match');
    renderAll();
    const url = buildMatchUrl(match);
    copyText(url, `Partita ${match.code} creata! Link WhatsApp copiato.`);
  }

  async function handleDeleteMatch(id) {
    const m = findMatch(id);
    if (!m) return;
    if (!window.confirm(`Eliminare la partita ${m.code} su ${m.court}?`)) return;
    const res = await DA.deleteMatch(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione: ${res.error}`, 'error');
      return;
    }
    state.matches = state.matches.filter((x) => x.id !== id);
    state.courtBookings = state.courtBookings.filter((b) => !(b.sourceType === 'match' && b.sourceId === id));
    recordAudit('MATCH_DELETE', `${m.code} eliminata`);
    saveState();
    renderAll();
    showToast('Partita eliminata.');
  }

  function openJoinModal(id) {
    const m = findMatch(id);
    if (!m) return;
    activeJoinMatchId = id;
    syncMatchLock(m);
    const filled = m.slots.filter(Boolean).length;
    const isClosed = m.status === 'CLOSED';
    setText('join-title', `${m.sport} · ${m.court}`);
    setText('join-subtitle', `${C.formatDateIT(m.date)} · ${m.time} · ${C.formatCurrency(m.fee)}/testa · ${m.code}`);
    const body = $('join-body');
    if (!body) return;

    body.innerHTML = `
      <div class="p-3.5 rounded-2xl ${isClosed ? 'bg-emerald-50 text-emerald-900 border border-emerald-200' : 'bg-[#E2F1F4] text-[#155360]'} text-xs font-extrabold flex items-center justify-between gap-2">
        <span>${isClosed ? 'CHIUSA 4/4 · CAMPO PRENOTATO' : `POSTI LIBERI: ${4 - filled} su 4`}</span>
        <button type="button" data-action="copy-match-link" data-id="${esc(m.id)}" class="underline cursor-pointer">Copia Link</button>
      </div>
      <div class="space-y-2">
        ${m.slots.map((s, idx) => s
          ? `<div class="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F6F3EC] border border-slate-200/70 text-xs font-bold">
               <span class="truncate">${idx + 1}. ${esc(s.name)}</span>
               <button type="button" data-action="remove-slot" data-id="${esc(m.id)}" data-idx="${idx}" class="text-rose-600 hover:underline cursor-pointer shrink-0 ml-2">Rimuovi</button>
             </div>`
          : `<div class="px-3.5 py-2.5 rounded-xl border border-dashed border-slate-300 text-xs text-slate-400">${idx + 1}. Posto libero</div>`
        ).join('')}
      </div>
      ${m.waitlist.length ? `
        <div class="space-y-1.5 pt-2 border-t border-slate-100">
          <p class="text-[11px] font-extrabold uppercase text-amber-700">Lista d'Attesa (${m.waitlist.length})</p>
          ${m.waitlist.map((w, i) => `
            <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80 text-xs">
              <span class="font-bold text-amber-900">${i + 1}. ${esc(w.name)}</span>
              <button type="button" data-action="remove-wait" data-id="${esc(m.id)}" data-idx="${i}" class="text-rose-600 font-semibold cursor-pointer">Rimuovi</button>
            </div>`).join('')}
        </div>` : ''}
      ${isClosed ? `
        <button type="button" data-action="copy-confirm4" data-id="${esc(m.id)}" class="btn-emerald w-full">
          <i data-lucide="copy" class="w-4 h-4"></i>
          <span>Copia Conferma 4/4 per WhatsApp</span>
        </button>` : ''}
      <form id="modal-join-form" class="flex flex-col sm:flex-row gap-2 pt-3 border-t border-slate-100">
        <input type="text" id="join-name" required placeholder="Nome giocatore..." class="club-input flex-1">
        <button type="submit" class="${isClosed ? 'btn-teal' : 'btn-emerald'} shrink-0">${isClosed ? 'Lista d\'attesa' : 'Conferma Posto'}</button>
      </form>`;

    $('modal-join-form')?.addEventListener('submit', handleJoinMatch);
    openModal('modal-join-match');
  }

  async function handleJoinMatch(e) {
    e.preventDefault();
    if (joinInFlight || !activeJoinMatchId) return;
    const m = findMatch(activeJoinMatchId);
    const name = $('join-name')?.value.trim() || '';
    if (!m || !name) return;

    joinInFlight = true;
    try {
      const res = await DA.joinMatchAtomic(state.cloudConfig, m, name, '');
      if (!res.ok) {
        showToast(res.error || 'Errore iscrizione.', 'error');
        return;
      }
      const idx = state.matches.findIndex((x) => x.id === m.id);
      if (idx >= 0) state.matches[idx] = res.match;
      if (res.match.courtBooked) upsertLocalMatchBooking(res.match);
      recordAudit('MATCH_JOIN', `${name} → ${m.code} (${res.queue})`);
      saveState();
      renderAll();
      openJoinModal(m.id);
      showToast(
        res.justClosed
          ? '4/4 raggiunto! Campo bloccato automaticamente.'
          : res.queue === 'waitlist'
            ? 'Inserito in Lista d\'Attesa!'
            : 'Posto confermato!',
        res.queue === 'waitlist' ? 'warn' : 'success'
      );
    } finally {
      joinInFlight = false;
    }
  }

  async function removeMatchSlot(id, idx) {
    const m = findMatch(id);
    if (!m) return;
    const wasBooked = m.courtBooked;
    m.slots[idx] = m.waitlist.length ? m.waitlist.shift() : null;
    syncMatchLock(m);
    const res = await DA.upsertMatch(state.cloudConfig, m);
    if (!res.ok) {
      showToast(`Errore aggiornamento: ${res.error}`, 'error');
      return;
    }
    if (wasBooked && !m.courtBooked) {
      await DA.deleteCourtBookingBySource(state.cloudConfig, 'match', m.id);
      state.courtBookings = state.courtBookings.filter((b) => !(b.sourceType === 'match' && b.sourceId === m.id));
    }
    saveState();
    renderAll();
    openJoinModal(id);
    showToast('Posto liberato.');
  }

  async function removeWaitlistEntry(id, idx) {
    const m = findMatch(id);
    if (!m) return;
    m.waitlist.splice(idx, 1);
    const res = await DA.upsertMatch(state.cloudConfig, m);
    if (!res.ok) {
      showToast(`Errore aggiornamento: ${res.error}`, 'error');
      return;
    }
    saveState();
    renderAll();
    openJoinModal(id);
  }

  function upsertLocalMatchBooking(m) {
    const id = `bk_match_${m.id}`;
    const existingIdx = state.courtBookings.findIndex((b) => b.sourceType === 'match' && b.sourceId === m.id);
    const entry = {
      id,
      club_id: m.club_id || getActiveClubId(),
      court: m.court,
      date: m.date,
      slotLabel: `${m.time} · ${m.code} (4/4)`,
      sourceType: 'match',
      sourceId: m.id
    };
    if (existingIdx >= 0) state.courtBookings[existingIdx] = entry;
    else state.courtBookings.push(entry);
  }

  function renderCourtsSchedule() {
    const dateEl = $('schedule-date');
    if (!dateEl) return;
    if (!dateEl.value) dateEl.value = C.offsetDate(0);
    const day = dateEl.value;
    const grid = $('courts-schedule-grid');
    if (!grid) return;

    grid.innerHTML = C.COURTS_CATALOG.map((court) => {
      const bookings = state.courtBookings.filter((b) => b.court === court.name && b.date === day);
      const closedMatches = state.matches.filter((m) => m.court === court.name && m.date === day && m.courtBooked);
      // Merge deduplicated match bookings
      const maintBlocks = bookings.filter((b) => b.sourceType === 'maintenance');
      const matchBookings = bookings.filter((b) => b.sourceType === 'match');
      const extraMatches = closedMatches.filter((m) => !matchBookings.some((b) => b.sourceId === m.id));
      const hasMaint = maintBlocks.length > 0;
      const hasBooking = matchBookings.length > 0 || extraMatches.length > 0;
      const statusBadge = hasMaint
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">MANUTENZIONE</span>`
        : hasBooking
          ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">PRENOTATO</span>`
          : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">LIBERO</span>`;

      return `
        <div class="club-card p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h4 class="text-sm font-extrabold text-[#0F2540]">${esc(court.name)}</h4>
              <p class="text-[11px] text-slate-500">${esc(court.sport)} · ${esc(court.cover)} · ${esc(court.surface)}</p>
            </div>
            ${statusBadge}
          </div>
          <div class="space-y-1.5 text-xs">
            ${matchBookings.map((b) => `<div class="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200/70 font-bold text-emerald-900">${esc(b.slotLabel || 'Partita 4/4')}</div>`).join('')}
            ${extraMatches.map((m) => `<div class="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200/70 font-bold text-emerald-900">${esc(m.time)} · ${esc(m.code)} (4/4)</div>`).join('')}
            ${maintBlocks.map((b) => `
              <div class="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80 flex items-center justify-between gap-2">
                <span class="font-semibold text-amber-900 truncate">${esc(b.slotLabel || 'Manutenzione')}</span>
                ${can('court_block') ? `<button type="button" data-action="unblock-court" data-id="${esc(b.id)}" class="text-rose-700 font-bold cursor-pointer shrink-0">Sblocca</button>` : ''}
              </div>`).join('')}
            ${!hasMaint && !hasBooking ? `<p class="text-[11px] text-slate-400 italic">Nessuna occupazione programmata per il ${esc(C.formatDateIT(day))}.</p>` : ''}
          </div>
        </div>`;
    }).join('');
  }

  function openBlockCourtModal() {
    const sel = $('blk-court');
    if (sel) {
      sel.innerHTML = C.COURTS_CATALOG
        .map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${esc(c.cover)})</option>`)
        .join('');
    }
    const d = $('blk-date');
    if (d) d.value = $('schedule-date')?.value || C.offsetDate(0);
    openModal('modal-block-court');
  }

  async function handleBlockCourt(e) {
    e.preventDefault();
    const id = C.generateId('bk');
    const slot = $('blk-slot')?.value.trim() || '14:00-16:00';
    const reason = $('blk-reason')?.value.trim() || 'Manutenzione';
    const booking = {
      id,
      club_id: getActiveClubId(),
      court: $('blk-court')?.value || 'Campo Tennis 1',
      date: $('blk-date')?.value || C.offsetDate(0),
      slotLabel: `${slot} · ${reason}`,
      sourceType: 'maintenance',
      sourceId: id
    };
    const res = await DA.upsertCourtBooking(state.cloudConfig, booking);
    if (!res.ok) {
      showToast(`Errore blocco campo: ${res.error}`, 'error');
      return;
    }
    state.courtBookings.push(booking);
    recordAudit('COURT_BLOCK', `${booking.court} (${booking.date} ${booking.slotLabel})`);
    saveState();
    closeModal('modal-block-court');
    renderAll();
    showToast('Blocco campo salvato!', 'success');
  }

  async function handleUnblockCourt(id) {
    const res = await DA.deleteCourtBooking(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore sblocco: ${res.error}`, 'error');
      return;
    }
    state.courtBookings = state.courtBookings.filter((b) => b.id !== id);
    saveState();
    renderAll();
    showToast('Campo sbloccato.');
  }

  // ==================== TORNEO AMERICANO (FULL 7-ROUND BERGER ROTATION) ====================
  function fillDemoTournament() {
    const box = $('tourney-inputs');
    if (!box) return;
    const names = ['Marco', 'Giulia', 'Luca', 'Elena', 'Matteo', 'Sara', 'Davide', 'Chiara'];
    box.innerHTML = names
      .map((n, i) => `<input type="text" data-t-idx="${i}" value="${esc(n)}" aria-label="Giocatore ${i + 1}" class="club-input text-xs font-semibold">`)
      .join('');
  }

  function generateAmericanoRounds() {
    let inputs = [...document.querySelectorAll('[data-t-idx]')];
    if (inputs.length < 8) {
      fillDemoTournament();
      inputs = [...document.querySelectorAll('[data-t-idx]')];
    }
    const p = inputs.map((el, i) => el.value.trim() || `G${i + 1}`);
    // Exact 7-round Americano schedule for 8 players (every player partners every other exactly once)
    const schedule = [
      [[0, 1, 2, 3], [4, 5, 6, 7]],
      [[0, 2, 4, 6], [1, 3, 5, 7]],
      [[0, 3, 5, 6], [1, 2, 4, 7]],
      [[0, 4, 1, 5], [2, 6, 3, 7]],
      [[0, 5, 2, 7], [1, 4, 3, 6]],
      [[0, 6, 1, 7], [2, 5, 3, 4]],
      [[0, 7, 3, 5], [1, 6, 2, 4]]
    ];
    americanoRounds = schedule.map((pairings, rIdx) => ({
      r: rIdx + 1,
      matches: pairings.map(([a1, a2, b1, b2]) => ({
        a: [p[a1], p[a2]],
        b: [p[b1], p[b2]],
        sa: 0,
        sb: 0
      }))
    }));
    renderAmericano();
  }

  function renderAmericano() {
    const box = $('tourney-rounds');
    if (!box) return;
    box.innerHTML = americanoRounds.map((rd, ri) => `
      <div class="p-3.5 rounded-2xl bg-[#F6F3EC]/80 border border-slate-200/80 space-y-2">
        <p class="text-xs font-extrabold uppercase tracking-wider text-[#0F2540]">Turno ${rd.r}</p>
        ${rd.matches.map((mt, mi) => `
          <div class="flex flex-wrap items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200/60 text-xs">
            <span class="font-bold text-[#0F2540]">${esc(mt.a[0])} / ${esc(mt.a[1])} <span class="text-slate-400 font-normal">vs</span> ${esc(mt.b[0])} / ${esc(mt.b[1])}</span>
            <div class="flex items-center gap-1.5">
              <input type="number" min="0" value="${mt.sa}" data-am-score="1" data-r="${ri}" data-m="${mi}" data-s="sa" class="w-12 h-8 border border-slate-300 rounded-lg text-center font-bold" aria-label="Punteggio coppia A turno ${rd.r}">
              <span class="text-slate-400 font-bold">-</span>
              <input type="number" min="0" value="${mt.sb}" data-am-score="1" data-r="${ri}" data-m="${mi}" data-s="sb" class="w-12 h-8 border border-slate-300 rounded-lg text-center font-bold" aria-label="Punteggio coppia B turno ${rd.r}">
            </div>
          </div>`).join('')}
      </div>`).join('');

    box.querySelectorAll('[data-am-score]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        const t = e.currentTarget;
        const r = Number(t.dataset.r);
        const m = Number(t.dataset.m);
        const s = t.dataset.s;
        if (americanoRounds[r]?.matches[m]) {
          americanoRounds[r].matches[m][s] = Math.max(0, parseInt(t.value, 10) || 0);
          renderStandings();
        }
      });
    });
    renderStandings();
  }

  function getStandingsArray() {
    const pts = {};
    americanoRounds.forEach((rd) => {
      rd.matches.forEach((mt) => {
        mt.a.forEach((n) => { pts[n] = (pts[n] || 0) + (Number(mt.sa) || 0); });
        mt.b.forEach((n) => { pts[n] = (pts[n] || 0) + (Number(mt.sb) || 0); });
      });
    });
    return Object.entries(pts).sort((a, b) => b[1] - a[1]);
  }

  function renderStandings() {
    const el = $('tourney-standings');
    if (!el) return;
    el.innerHTML = getStandingsArray()
      .map(([n, p], i) => `
        <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-white border border-slate-200/70">
          <span class="font-bold text-[#0F2540]">${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} ${esc(n)}</span>
          <span class="font-mono-code font-bold text-[#1F6B7A]">${p} pt</span>
        </div>`).join('');
  }

  // ==================== CASH-IN MODAL (4 OFFICIAL PAYMENT METHODS) ====================
  function openCashInModal(kind, id) {
    pendingCashIn = { kind, id };
    const descEl = $('cashin-summary');
    if (kind === 'match') {
      const m = findMatch(id);
      if (!m) return;
      const total = (Number(m.fee) || 0) * m.slots.filter(Boolean).length;
      if (descEl) descEl.textContent = `${m.code} · ${m.court} (${m.slots.filter(Boolean).length} giocatori × ${C.formatCurrency(m.fee)}) = ${C.formatCurrency(total)}`;
      const amtEl = $('cashin-amount');
      if (amtEl) amtEl.value = total.toFixed(2);
      const mtEl = $('cashin-method');
      if (mtEl) mtEl.value = C.normalizePaymentMethod(m.paymentMethod);
    } else if (kind === 'student') {
      const s = state.students.find((x) => x.id === id);
      if (!s) return;
      if (descEl) descEl.textContent = `Retta Scuola — ${s.name} (${s.sport})`;
      const amtEl = $('cashin-amount');
      if (amtEl) amtEl.value = (Number(s.fee) || 0).toFixed(2);
      const mtEl = $('cashin-method');
      if (mtEl) mtEl.value = 'Nexi (Carta)';
    }
    openModal('modal-cashin');
  }

  async function handleCashInSubmit(e) {
    e.preventDefault();
    if (!pendingCashIn) return;
    const method = C.normalizePaymentMethod($('cashin-method')?.value);
    const amount = parseFloat($('cashin-amount')?.value) || 0;
    if (amount <= 0) return;

    let tx = null;
    if (pendingCashIn.kind === 'match') {
      const m = findMatch(pendingCashIn.id);
      if (!m) return;
      tx = {
        id: C.generateId('tx'),
        club_id: getActiveClubId(),
        data: C.offsetDate(0),
        tipo: 'Entrata',
        categoria: 'Partite Organizzate / Tornei',
        sport: m.sport,
        descrizione: `Incasso partita ${m.code} · ${m.court}`,
        metodo: method,
        importo: amount
      };
      const txRes = await DA.upsertTransaction(state.cloudConfig, tx);
      if (!txRes.ok) {
        showToast(`Errore Prima Nota: ${txRes.error}`, 'error');
        return;
      }
      m.cashedIn = true;
      m.paymentMethod = method;
      await DA.upsertMatch(state.cloudConfig, m);
      state.transactions.unshift(tx);
      recordAudit('CASH_IN_MATCH', `${m.code} · ${C.formatCurrency(amount)} (${method})`);
    } else if (pendingCashIn.kind === 'student') {
      const s = state.students.find((x) => x.id === pendingCashIn.id);
      if (!s) return;
      tx = {
        id: C.generateId('tx'),
        club_id: getActiveClubId(),
        data: C.offsetDate(0),
        tipo: 'Entrata',
        categoria: 'Scuola Tennis/Padel/Pickleball',
        sport: s.sport,
        descrizione: `Retta Scuola — ${s.name}`,
        metodo: method,
        importo: amount
      };
      const txRes = await DA.upsertTransaction(state.cloudConfig, tx);
      if (!txRes.ok) {
        showToast(`Errore Prima Nota: ${txRes.error}`, 'error');
        return;
      }
      s.feeStatus = 'Pagata';
      await DA.upsertStudent(state.cloudConfig, s);
      state.transactions.unshift(tx);
      recordAudit('CASH_IN_STUDENT', `${s.name} · ${C.formatCurrency(amount)} (${method})`);
    }

    pendingCashIn = null;
    saveState();
    closeModal('modal-cashin');
    renderAll();
    showToast(`Incasso registrato in Prima Nota (${method})!`, 'success');
  }

  // ==================== TENNIS LESSONS & PACKAGES ====================
  function renderTennisCatalog() {
    const grid = $('tennis-catalog-grid');
    if (!grid) return;
    const groups = [
      { key: 'seduta', title: 'Lezioni a Seduta', tone: 'bg-[#FBECE6]/70 border-[#C25934]/25', badge: 'sport-tennis' },
      { key: 'singola', title: 'Pacchetti Singole', tone: 'bg-[#E2F1F4]/60 border-[#1F6B7A]/25', badge: 'sport-padel' },
      { key: 'coppia', title: 'Pacchetti Coppia', tone: 'bg-emerald-50/70 border-emerald-200', badge: 'sport-pickleball' }
    ];
    grid.innerHTML = groups.map((g) => {
      const items = C.TENNIS_PACKAGES_CATALOG.filter((it) => it.group === g.key);
      return `
        <div class="rounded-2xl border p-3.5 space-y-2 ${g.tone}">
          <p class="text-[11px] font-extrabold uppercase tracking-wider text-[#0F2540]">${esc(g.title)}</p>
          <div class="space-y-1.5">
            ${items.map((it) => `
              <button type="button" data-action="sell-package" data-id="${esc(it.key)}" class="w-full text-left px-3 py-2 rounded-xl bg-white border border-slate-200/80 hover:border-[#0F2540]/40 flex items-center justify-between gap-2 transition cursor-pointer">
                <div class="min-w-0">
                  <p class="text-xs font-extrabold text-[#0F2540] truncate">${esc(it.name)}</p>
                  <p class="text-[10px] text-slate-500">${esc(it.label)}</p>
                </div>
                <span class="font-mono-code text-xs font-extrabold text-emerald-700 shrink-0">${esc(C.formatCurrency(it.price))}</span>
              </button>`).join('')}
          </div>
        </div>`;
    }).join('');
  }

  function packageStatus(pkg) {
    const remaining = Math.max(0, (Number(pkg.totalLessons) || 1) - (Number(pkg.usedLessons) || 0));
    if (remaining === 0) return { code: 'DONE', remaining, label: 'ESAURITO', cls: 'bg-rose-100 text-rose-800' };
    if (pkg.totalLessons > 1 && remaining <= 2) return { code: 'LOW', remaining, label: remaining === 1 ? 'ULTIMA LEZIONE!' : 'QUASI FINITO (2)', cls: 'bg-amber-100 text-amber-800' };
    return { code: 'ACTIVE', remaining, label: `${remaining} residue`, cls: 'bg-emerald-100 text-emerald-800' };
  }

  function renderPackages() {
    renderTennisCatalog();
    const list = state.packages || [];
    const alertsBox = $('packages-alerts');
    const tb = $('packages-tbody');
    const sub = $('packages-summary-sub');

    const activeCount = list.filter((p) => packageStatus(p).code !== 'DONE').length;
    const lowOrDone = list.filter((p) => {
      const st = packageStatus(p);
      return p.totalLessons > 1 && (st.code === 'LOW' || st.code === 'DONE');
    });
    if (sub) {
      sub.textContent = `${activeCount} attivi · ${lowOrDone.length} da rinnovare / in esaurimento`;
    }

    if (alertsBox) {
      if (lowOrDone.length) {
        alertsBox.classList.remove('hidden');
        alertsBox.innerHTML = `
          <div class="rounded-2xl p-4 bg-amber-50 border border-amber-200 space-y-2.5">
            <p class="text-xs font-extrabold uppercase tracking-wider text-amber-900">Avvisi Pacchetti in Esaurimento / Terminati (${lowOrDone.length})</p>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
              ${lowOrDone.map((p) => {
                const st = packageStatus(p);
                return `
                  <div class="px-3.5 py-2.5 rounded-xl bg-white border border-amber-200/80 flex items-center justify-between gap-2 text-xs">
                    <div class="min-w-0">
                      <p class="font-extrabold text-[#0F2540] truncate">${esc(p.clientName)} <span class="font-normal text-slate-500">· ${esc(p.packageName)}</span></p>
                      <span class="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${st.cls}">${esc(st.label)} (${p.usedLessons}/${p.totalLessons})</span>
                    </div>
                    <button type="button" data-action="pkg-wa" data-id="${esc(p.id)}" class="btn-emerald !min-h-7 !px-2.5 !py-1 !text-[10px] shrink-0">WA</button>
                  </div>`;
              }).join('')}
            </div>
          </div>`;
      } else {
        alertsBox.classList.add('hidden');
        alertsBox.innerHTML = '';
      }
    }

    if (!tb) return;
    const q = ($('package-search')?.value || '').toLowerCase();
    const sf = $('package-status-filter')?.value || '';
    const rows = list.filter((p) => {
      const st = packageStatus(p).code;
      return (!sf || st === sf) && (!q || `${p.clientName} ${p.coach} ${p.packageName}`.toLowerCase().includes(q));
    });

    tb.innerHTML = rows.length
      ? rows.map((p) => {
          const st = packageStatus(p);
          const pct = Math.min(100, Math.round(((Number(p.usedLessons) || 0) / Math.max(1, Number(p.totalLessons) || 1)) * 100));
          const lastDate = Array.isArray(p.history) && p.history.length ? C.formatDateIT(p.history[p.history.length - 1]) : '—';
          return `
            <tr>
              <th>
                ${esc(p.clientName)}
                ${p.coach ? `<span class="block text-[10px] font-normal text-slate-500">${esc(p.coach)}</span>` : ''}
                ${p.clientPhone ? `<span class="block text-[10px] font-normal text-slate-400">${esc(p.clientPhone)}</span>` : ''}
              </th>
              <td data-label="Tipologia">
                <span class="font-bold text-[#0F2540]">${esc(p.packageName)}</span>
                <span class="block text-[10px] text-slate-400">Acq. ${esc(C.formatDateIT(p.purchasedAt))} · Ultima: ${esc(lastDate)}</span>
              </td>
              <td data-label="Progresso">
                <div class="w-28 space-y-1 ml-auto sm:ml-0">
                  <div class="flex justify-between text-[10px] font-mono-code font-bold text-slate-600">
                    <span>${p.usedLessons}/${p.totalLessons}</span>
                    <span>${pct}%</span>
                  </div>
                  <div class="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div class="h-full ${st.code === 'DONE' ? 'bg-rose-500' : st.code === 'LOW' ? 'bg-amber-500' : 'bg-[#157A4B]'}" style="width:${pct}%"></div>
                  </div>
                </div>
              </td>
              <td data-label="Residue"><span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${st.cls}">${esc(st.label)}</span></td>
              <td data-label="Pagamento">
                <span class="font-mono-code font-bold text-[#0F2540]">${esc(C.formatCurrency(p.price))}</span>
                <span class="block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold inline-block ${C.paymentBadgeClass(p.paymentMethod)}">${esc(C.normalizePaymentMethod(p.paymentMethod))}</span>
              </td>
              <td data-actions="true">
                <div class="flex flex-wrap gap-1.5 justify-end">
                  ${st.remaining > 0 && can('school_write') ? `<button type="button" data-action="pkg-use" data-id="${esc(p.id)}" class="btn-primary !min-h-7 !px-2.5 !py-1 !text-[10px]">+1 Svolta</button>` : ''}
                  ${p.usedLessons > 0 && can('school_write') ? `<button type="button" data-action="pkg-undo" data-id="${esc(p.id)}" class="btn-ghost !min-h-7 !px-2 !py-1 !text-[10px]" title="Annulla ultima lezione">-1</button>` : ''}
                  <button type="button" data-action="pkg-wa" data-id="${esc(p.id)}" class="btn-emerald !min-h-7 !px-2.5 !py-1 !text-[10px]">WA</button>
                  ${can('school_write') ? `<button type="button" data-action="pkg-delete" data-id="${esc(p.id)}" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[10px] font-bold cursor-pointer">Elimina</button>` : ''}
                </div>
              </td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="6" class="text-center py-8 text-xs text-slate-400">Nessun pacchetto o lezione registrata. Clicca su una voce del listino qui sopra per iniziare!</td></tr>`;
  }

  function populatePackageSelect(selectedKey) {
    const sel = $('pkg-select');
    if (!sel) return;
    sel.innerHTML = C.TENNIS_PACKAGES_CATALOG.map(
      (it) => `<option value="${esc(it.key)}" ${it.key === selectedKey ? 'selected' : ''}>${esc(it.name)} — ${esc(C.formatCurrency(it.price))} (${esc(it.label)})</option>`
    ).join('');
    const chosen = C.TENNIS_PACKAGES_CATALOG.find((it) => it.key === (selectedKey || sel.value)) || C.TENNIS_PACKAGES_CATALOG[0];
    if ($('pkg-price')) $('pkg-price').value = chosen.price;
  }

  function openPackageModal(presetKey) {
    populatePackageSelect(presetKey || 'tennis-single-5');
    if ($('pkg-client')) $('pkg-client').value = '';
    if ($('pkg-phone')) $('pkg-phone').value = '';
    if ($('pkg-coach')) $('pkg-coach').value = 'Andrea Del Pace';
    if ($('pkg-notes')) $('pkg-notes').value = '';
    if ($('pkg-date')) $('pkg-date').value = C.offsetDate(0);
    if ($('pkg-record-tx')) $('pkg-record-tx').checked = can('finance_write');
    openModal('modal-package');
  }

  async function savePackage(e) {
    e.preventDefault();
    const key = $('pkg-select')?.value || '';
    const item = C.TENNIS_PACKAGES_CATALOG.find((it) => it.key === key) || C.TENNIS_PACKAGES_CATALOG[0];
    const price = parseFloat($('pkg-price')?.value) || item.price;
    const method = C.normalizePaymentMethod($('pkg-method')?.value);
    const clientName = $('pkg-client')?.value.trim() || '';
    if (!clientName) return;

    const pkg = {
      id: C.generateId('pkg'),
      club_id: getActiveClubId(),
      clientName,
      clientPhone: $('pkg-phone')?.value.trim() || '',
      sport: 'Tennis',
      packageKey: item.key,
      packageName: item.name,
      totalLessons: item.total,
      usedLessons: 0,
      price,
      paymentMethod: method,
      coach: $('pkg-coach')?.value.trim() || '',
      purchasedAt: $('pkg-date')?.value || C.offsetDate(0),
      history: [],
      notes: $('pkg-notes')?.value.trim() || ''
    };
    const res = await DA.upsertPackage(state.cloudConfig, pkg);
    if (!res.ok) {
      showToast(`Errore salvataggio pacchetto: ${res.error}`, 'error');
      return;
    }
    state.packages.unshift(pkg);

    // Optional automatic Prima Nota entry
    if ($('pkg-record-tx')?.checked && can('finance_write')) {
      const tx = {
        id: C.generateId('tx'),
        club_id: getActiveClubId(),
        data: pkg.purchasedAt,
        tipo: 'Entrata',
        categoria: 'Lezioni Tennis / Pacchetti',
        sport: 'Tennis',
        descrizione: `${pkg.packageName} — ${pkg.clientName}`,
        metodo: method,
        importo: price
      };
      const txRes = await DA.upsertTransaction(state.cloudConfig, tx);
      if (txRes.ok) state.transactions.unshift(tx);
    }

    recordAudit('PACKAGE_SALE', `${pkg.packageName} → ${pkg.clientName} (${C.formatCurrency(price)} · ${method})`);
    saveState();
    closeModal('modal-package');
    renderAll();
    showToast(`${pkg.packageName} assegnato a ${pkg.clientName}!`, 'success');
  }

  async function handlePackageStep(id, delta) {
    const p = state.packages.find((x) => x.id === id);
    if (!p) return;
    if (delta > 0) {
      if (p.usedLessons >= p.totalLessons) return;
      p.usedLessons += 1;
      p.history = [...(Array.isArray(p.history) ? p.history : []), C.offsetDate(0)];
    } else if (delta < 0) {
      if (p.usedLessons <= 0) return;
      p.usedLessons -= 1;
      p.history = Array.isArray(p.history) ? p.history.slice(0, -1) : [];
    }
    const res = await DA.upsertPackage(state.cloudConfig, p);
    if (!res.ok) {
      showToast(`Errore aggiornamento: ${res.error}`, 'error');
      return;
    }
    saveState();
    renderAll();
    const st = packageStatus(p);
    if (delta > 0) {
      if (st.remaining === 0) {
        showToast(`ATTENZIONE: pacchetto di ${p.clientName} ESAURITO! (${p.usedLessons}/${p.totalLessons})`, 'error');
      } else if (st.remaining <= 2 && p.totalLessons > 1) {
        showToast(`Avviso: a ${p.clientName} rimangono solo ${st.remaining} lezioni!`, 'warn');
      } else {
        showToast(`Lezione segnata (${p.usedLessons}/${p.totalLessons}) — ${st.remaining} residue.`, 'success');
      }
    } else {
      showToast(`Ultima lezione annullata (${p.usedLessons}/${p.totalLessons}).`);
    }
  }

  async function handlePackageDelete(id) {
    if (!window.confirm('Eliminare questo pacchetto / lezione?')) return;
    const res = await DA.deletePackage(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione: ${res.error}`, 'error');
      return;
    }
    state.packages = state.packages.filter((x) => x.id !== id);
    saveState();
    renderAll();
    showToast('Pacchetto eliminato.');
  }

  function sendPackageWA(id) {
    const p = state.packages.find((x) => x.id === id);
    if (!p) return;
    const st = packageStatus(p);
    const phone = String(p.clientPhone || '').replace(/\D/g, '');
    const msg = st.remaining === 0
      ? `Ciao ${p.clientName}, il tuo *${p.packageName}* è completato (${p.usedLessons}/${p.totalLessons} lezioni svolte)! Quando vuoi siamo pronti per rinnovarlo al Circolo Busen. 🎾`
      : `Ciao ${p.clientName}, ti aggiorniamo sul tuo *${p.packageName}* al Circolo Busen: ${p.usedLessons}/${p.totalLessons} lezioni svolte, ne rimangono *${st.remaining}*! 🎾`;
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  }

  // ==================== SCHOOLS & COACHES ====================
  function renderStudents() {
    const tb = $('students-tbody');
    if (!tb) return;
    const q = ($('student-search')?.value || '').trim().toLowerCase();
    const sf = $('student-sport-filter')?.value || '';
    const isStOpen = Boolean(q || sf || showAllStudents);
    const stVisBtn = $('btn-toggle-students-vis');
    if (stVisBtn) stVisBtn.textContent = isStOpen ? 'Nascondi allievi' : 'Mostra allievi';
    if (!isStOpen) {
      tb.innerHTML = `
        <tr>
          <td colspan="7" class="text-center py-6 px-4 text-xs text-slate-500">
            <span class="font-bold text-[#0F2540]">${state.students.length} allievi</span> in archivio — scrivi nella ricerca o scegli uno sport per aprire l'elenco.
            <button type="button" data-action="toggle-all-students" class="ml-2 btn-ghost !min-h-8 !px-3 !py-1 !text-[11px]">Mostra tutti (${state.students.length})</button>
          </td>
        </tr>`;
      return;
    }
    const rows = state.students.filter(
      (s) => (!sf || s.sport === sf) && (!q || `${s.name} ${s.parent}`.toLowerCase().includes(q))
    );

    const collapseRow = showAllStudents && !q && !sf
      ? `<tr><td colspan="7" class="text-center py-2.5 bg-[#F6F3EC]/60"><button type="button" data-action="toggle-all-students" class="text-xs font-bold text-[#1F6B7A] hover:underline cursor-pointer">Comprimi elenco allievi</button></td></tr>`
      : '';

    tb.innerHTML = rows.length
      ? collapseRow + rows.map((s) => {
          const course = state.courses.find((c) => c.id === s.courseId);
          const cs = C.certStatus(s.certExpiry);
          return `
            <tr>
              <th>${esc(s.name)}</th>
              <td data-label="Sport & Corso"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${C.sportBadgeClass(s.sport)} mr-1">${esc(s.sport)}</span>${esc(course?.name || '—')}</td>
              <td data-label="Tutore">${esc(s.parent || 'Adulto')}${s.parentPhone ? `<span class="block text-[11px] text-slate-400">${esc(s.parentPhone)}</span>` : ''}</td>
              <td data-label="Certificato"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${cs.cls}">${esc(cs.label)}</span></td>
              <td data-label="Presenze">
                <div class="inline-flex items-center gap-1.5">
                  <span class="font-mono-code font-bold">${s.attendance || 0}</span>
                  ${can('school_write') ? `<button type="button" data-action="inc-att" data-id="${esc(s.id)}" class="px-2 py-0.5 rounded-lg bg-[#0F2540] text-white text-[10px] font-bold cursor-pointer">+1</button>` : ''}
                </div>
              </td>
              <td data-label="Retta">
                <span class="font-bold">${esc(C.formatCurrency(s.fee))}</span>
                <span class="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${s.feeStatus === 'Pagata' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${esc(s.feeStatus)}</span>
              </td>
              <td data-actions="true">
                <div class="flex flex-wrap gap-1.5 justify-end">
                  ${s.feeStatus !== 'Pagata' && can('finance_write') ? `<button type="button" data-action="cashin-student" data-id="${esc(s.id)}" class="btn-emerald !min-h-7 !px-2.5 !py-1 !text-[10px]">Incassa</button>` : ''}
                  ${can('school_write') ? `<button type="button" data-action="edit-student" data-id="${esc(s.id)}" class="btn-ghost !min-h-7 !px-2.5 !py-1 !text-[10px]">Modifica</button>` : ''}
                  ${can('school_write') ? `<button type="button" data-action="delete-student" data-id="${esc(s.id)}" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[10px] font-bold cursor-pointer">Elimina</button>` : ''}
                </div>
              </td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="7" class="text-center py-8 text-xs text-slate-400">Nessun allievo presente.</td></tr>`;
  }

  async function handleIncAttendance(id) {
    const s = state.students.find((x) => x.id === id);
    if (!s) return;
    s.attendance = (Number(s.attendance) || 0) + 1;
    const res = await DA.upsertStudent(state.cloudConfig, s);
    if (!res.ok) {
      showToast(`Errore salvataggio: ${res.error}`, 'error');
      return;
    }
    saveState();
    renderAll();
    showToast(`Presenza +1 registrata per ${s.name}.`, 'success');
  }

  function syncStudentCourseSelect(selectedId = '') {
    const sp = $('st-sport')?.value || 'Padel';
    const sel = $('st-course');
    if (!sel) return;
    sel.innerHTML =
      `<option value="">Nessun corso</option>` +
      state.courses
        .filter((c) => c.sport === sp)
        .map((c) => `<option value="${esc(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.name)} (${esc(c.day)} ${esc(c.time)})</option>`)
        .join('');
  }

  function openStudentModal(id = null) {
    const s = id ? state.students.find((x) => x.id === id) : null;
    setText('student-modal-title', s ? 'Modifica Allievo' : 'Nuovo Allievo');
    if ($('st-id')) $('st-id').value = s?.id || '';
    if ($('st-name')) $('st-name').value = s?.name || '';
    if ($('st-phone')) $('st-phone').value = s?.phone || '';
    if ($('st-sport')) $('st-sport').value = s?.sport || 'Padel';
    syncStudentCourseSelect(s?.courseId || '');
    if ($('st-parent')) $('st-parent').value = s?.parent || '';
    if ($('st-parent-phone')) $('st-parent-phone').value = s?.parentPhone || '';
    if ($('st-cert')) $('st-cert').value = s?.certExpiry || C.offsetDate(180);
    if ($('st-fee')) $('st-fee').value = s?.fee ?? 95;
    openModal('modal-student');
  }

  async function saveStudent(e) {
    e.preventDefault();
    const id = $('st-id')?.value || '';
    const prev = id ? state.students.find((x) => x.id === id) : null;
    const obj = {
      id: id || C.generateId('st'),
      club_id: getActiveClubId(),
      name: $('st-name')?.value.trim() || '',
      phone: $('st-phone')?.value.trim() || '',
      sport: $('st-sport')?.value || 'Padel',
      courseId: $('st-course')?.value || '',
      parent: $('st-parent')?.value.trim() || '',
      parentPhone: $('st-parent-phone')?.value.trim() || '',
      certExpiry: $('st-cert')?.value || '',
      fee: parseFloat($('st-fee')?.value) || 0,
      feeStatus: prev?.feeStatus || 'Da Pagare',
      attendance: prev?.attendance || 0
    };
    const res = await DA.upsertStudent(state.cloudConfig, obj);
    if (!res.ok) {
      showToast(`Errore salvataggio allievo: ${res.error}`, 'error');
      return;
    }
    state.students = id ? state.students.map((x) => (x.id === id ? obj : x)) : [obj, ...state.students];
    saveState();
    closeModal('modal-student');
    renderAll();
    showToast('Allievo salvato!', 'success');
  }

  async function handleDeleteStudent(id) {
    if (!window.confirm('Eliminare questo allievo?')) return;
    const res = await DA.deleteStudent(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione: ${res.error}`, 'error');
      return;
    }
    state.students = state.students.filter((x) => x.id !== id);
    saveState();
    renderAll();
    showToast('Allievo eliminato.');
  }

  function syncCourseCourtSelect() {
    const sp = $('c-sport')?.value || 'Padel';
    const sel = $('c-court');
    if (!sel) return;
    sel.innerHTML = C.COURTS_CATALOG
      .filter((c) => c.sport === sp)
      .map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${esc(c.cover)})</option>`)
      .join('');
  }

  function openCourseModal() {
    if ($('c-sport')) $('c-sport').value = 'Padel';
    syncCourseCourtSelect();
    openModal('modal-course');
  }

  async function saveCourse(e) {
    e.preventDefault();
    const obj = {
      id: C.generateId('cr'),
      club_id: getActiveClubId(),
      name: $('c-name')?.value.trim() || '',
      sport: $('c-sport')?.value || 'Padel',
      court: $('c-court')?.value || 'Campo Padel 1',
      coach: $('c-coach')?.value.trim() || '',
      day: $('c-day')?.value || 'Lun',
      time: $('c-time')?.value.trim() || '17:00-18:30',
      capacity: parseInt($('c-cap')?.value, 10) || 4
    };
    const res = await DA.upsertCourse(state.cloudConfig, obj);
    if (!res.ok) {
      showToast(`Errore salvataggio corso: ${res.error}`, 'error');
      return;
    }
    state.courses.push(obj);
    saveState();
    closeModal('modal-course');
    renderAll();
    showToast('Corso creato!', 'success');
  }

  async function handleDeleteCourse(id) {
    if (!window.confirm('Eliminare questo corso?')) return;
    const res = await DA.deleteCourse(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione corso: ${res.error}`, 'error');
      return;
    }
    state.courses = state.courses.filter((c) => c.id !== id);
    saveState();
    renderAll();
    showToast('Corso eliminato.');
  }

  function renderSchoolGrid() {
    const tb = $('school-grid-tbody');
    if (!tb) return;
    tb.innerHTML = C.COURTS_CATALOG.map((court) => `
      <tr>
        <th class="whitespace-nowrap !bg-[#F6F3EC]/70">${esc(court.name)}<span class="block text-[10px] font-normal text-slate-500">${esc(court.cover)}</span></th>
        ${C.DAYS.map((day) => {
          const items = state.courses.filter((cr) => cr.court === court.name && cr.day === day);
          return `<td class="p-1.5 align-top min-w-[115px]">
            ${items.map((cr) => `
              <div class="p-2 mb-1 rounded-lg bg-[#E2F1F4] text-[#155360] text-[10px] space-y-0.5">
                <div class="flex items-start justify-between gap-1">
                  <span class="font-extrabold leading-tight">${esc(cr.name)}</span>
                  ${can('school_write') ? `<button type="button" data-action="delete-course" data-id="${esc(cr.id)}" class="text-rose-600 font-bold cursor-pointer leading-none">×</button>` : ''}
                </div>
                <span class="block font-mono-code text-[9px]">${esc(cr.time)}</span>
                <span class="block text-[9px] opacity-80">${esc(cr.coach)}</span>
              </div>`).join('')}
          </td>`;
        }).join('')}
      </tr>`).join('');
  }

  function openMakeupModal() {
    const stSel = $('mk-student');
    if (stSel) {
      stSel.innerHTML = state.students.length
        ? state.students.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')
        : `<option value="">Nessun allievo</option>`;
    }
    const cSel = $('mk-court');
    if (cSel) {
      cSel.innerHTML = C.COURTS_CATALOG
        .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
        .join('');
    }
    if ($('mk-date')) $('mk-date').value = C.offsetDate(2);
    openModal('modal-makeup');
  }

  function saveMakeup(e) {
    e.preventDefault();
    state.makeups.unshift({
      id: C.generateId('mk'),
      studentId: $('mk-student')?.value || '',
      reason: $('mk-reason')?.value || 'Pioggia',
      court: $('mk-court')?.value || 'Campo Padel 1',
      date: $('mk-date')?.value || C.offsetDate(2),
      time: $('mk-time')?.value || '16:00-17:00',
      status: 'Programmato'
    });
    saveState();
    closeModal('modal-makeup');
    renderAll();
    showToast('Recupero programmato (locale).', 'success');
  }

  function renderMakeups() {
    const box = $('makeups-grid');
    if (!box) return;
    box.innerHTML = state.makeups.map((mk) => {
      const name = state.students.find((s) => s.id === mk.studentId)?.name || 'Allievo';
      const done = mk.status === 'Completato';
      return `
        <div class="club-card p-4 flex items-center justify-between gap-3 text-xs">
          <div>
            <p class="font-extrabold text-[#0F2540]">${esc(name)} · ${esc(mk.reason)}</p>
            <p class="text-slate-500 mt-0.5">${esc(mk.court)} · ${esc(C.formatDateIT(mk.date))} ${esc(mk.time)}</p>
          </div>
          <button type="button" data-action="complete-makeup" data-id="${esc(mk.id)}" class="${done ? 'btn-ghost' : 'btn-emerald'} !min-h-8 !px-3 !py-1 !text-[11px]">${esc(mk.status)}</button>
        </div>`;
    }).join('');
  }

  // ==================== MEMBERS & PRIMA NOTA ====================
  function renderMembers() {
    const tb = $('members-tbody');
    if (!tb) return;
    const q = ($('member-search')?.value || '').trim().toLowerCase();
    const sf = $('member-sport-filter')?.value || '';
    const cf = $('member-cert-filter')?.value || '';
    const isMbOpen = Boolean(q || sf || cf || showAllMembers);
    const mbVisBtn = $('btn-toggle-members-vis');
    if (mbVisBtn) mbVisBtn.textContent = isMbOpen ? 'Nascondi soci' : 'Mostra soci';
    if (!isMbOpen) {
      tb.innerHTML = `
        <tr>
          <td colspan="5" class="text-center py-6 px-4 text-xs text-slate-500">
            <span class="font-bold text-[#0F2540]">${state.members.length} soci</span> in archivio — scrivi un nome/telefono o scegli un filtro per visualizzare.
            <button type="button" data-action="toggle-all-members" class="ml-2 btn-ghost !min-h-8 !px-3 !py-1 !text-[11px]">Mostra primi 50</button>
          </td>
        </tr>`;
      return;
    }
    const rows = state.members.filter(
      (m) => (!sf || m.sport === sf) && (!cf || C.certStatus(m.certExpiry).code === cf) && (!q || `${m.name} ${m.phone} ${m.email || ''}`.toLowerCase().includes(q))
    );
    const maxMembers = q || sf || cf ? 80 : 50;
    const shownMembers = rows.slice(0, maxMembers);
    const collapseMemberRow = showAllMembers && !q && !sf && !cf
      ? `<tr><td colspan="5" class="text-center py-2.5 bg-[#F6F3EC]/60"><button type="button" data-action="toggle-all-members" class="text-xs font-bold text-[#1F6B7A] hover:underline cursor-pointer">Comprimi elenco soci</button></td></tr>`
      : '';
    const moreMemberRow = rows.length > maxMembers
      ? `<tr><td colspan="5" class="text-center py-3 text-[11px] text-slate-500">Mostrati i primi ${maxMembers} di ${rows.length} soci. Affina la ricerca per trovare altri contatti.</td></tr>`
      : '';

    tb.innerHTML = shownMembers.length
      ? collapseMemberRow + shownMembers.map((m) => {
          const cs = C.certStatus(m.certExpiry);
          const meta = [m.age ? `${m.age} anni` : '', m.gender || ''].filter(Boolean).join(' · ');
          return `
            <tr>
              <th>
                ${esc(m.name)}
                ${meta ? `<span class="ml-1.5 text-[10px] font-semibold text-slate-500">(${esc(meta)})</span>` : ''}
                ${m.phone ? `<span class="block text-[11px] font-normal text-slate-400">${esc(m.phone)}</span>` : ''}
                ${m.email ? `<span class="block text-[11px] font-normal text-[#1F6B7A]">${esc(m.email)}</span>` : ''}
              </th>
              <td data-label="Sport & Liv."><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${C.sportBadgeClass(m.sport)} mr-1">${esc(m.sport)}</span>Liv. ${esc(m.level || '—')}</td>
              <td data-label="Certificato"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${cs.cls}">${esc(cs.label)}</span></td>
              <td data-label="Quota"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${m.feeStatus === 'Pagata' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${esc(m.feeStatus)}</span></td>
              <td data-actions="true">
                <div class="flex flex-wrap gap-1.5 justify-end">
                  <button type="button" data-action="cert-wa" data-id="${esc(m.id)}" class="btn-emerald !min-h-7 !px-2.5 !py-1 !text-[10px]">WA</button>
                  ${can('member_write') ? `<button type="button" data-action="edit-member" data-id="${esc(m.id)}" class="btn-ghost !min-h-7 !px-2.5 !py-1 !text-[10px]">Modifica</button>` : ''}
                  ${can('member_write') ? `<button type="button" data-action="delete-member" data-id="${esc(m.id)}" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[10px] font-bold cursor-pointer">Elimina</button>` : ''}
                </div>
              </td>
            </tr>`;
        }).join('') + moreMemberRow
      : `<tr><td colspan="5" class="text-center py-8 text-xs text-slate-400">Nessun socio presente.</td></tr>`;
  }

  function sendCertWA(id) {
    const m = state.members.find((x) => x.id === id);
    if (!m) return;
    const phone = String(m.phone || '').replace(/\D/g, '');
    const text = `Ciao ${m.name}, ti ricordiamo di rinnovare il certificato medico sportivo per continuare a giocare al Circolo Busen. Grazie!`;
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }

  function openMemberModal(id = null) {
    const m = id ? state.members.find((x) => x.id === id) : null;
    setText('member-modal-title', m ? 'Modifica Socio' : 'Nuovo Socio');
    if ($('mb-id')) $('mb-id').value = m?.id || '';
    if ($('mb-name')) $('mb-name').value = m?.name || '';
    if ($('mb-phone')) $('mb-phone').value = m?.phone || '';
    if ($('mb-email')) $('mb-email').value = m?.email || '';
    if ($('mb-age')) $('mb-age').value = m?.age || '';
    if ($('mb-gender')) $('mb-gender').value = m?.gender || '';
    if ($('mb-sport')) $('mb-sport').value = m?.sport || 'Padel';
    if ($('mb-level')) $('mb-level').value = m?.level || '3.5';
    if ($('mb-side')) $('mb-side').value = m?.preferredSide || '';
    if ($('mb-cert')) $('mb-cert').value = m?.certExpiry || C.offsetDate(180);
    if ($('mb-fee')) $('mb-fee').value = m?.feeStatus || 'Da Pagare';
    openModal('modal-member');
  }

  async function saveMember(e) {
    e.preventDefault();
    const id = $('mb-id')?.value || '';
    const prev = id ? state.members.find((x) => x.id === id) : null;
    const obj = {
      id: id || C.generateId('mb'),
      club_id: getActiveClubId(),
      name: $('mb-name')?.value.trim() || '',
      phone: $('mb-phone')?.value.trim() || '',
      email: $('mb-email')?.value.trim() || '',
      age: $('mb-age')?.value.trim() || '',
      gender: $('mb-gender')?.value.trim() || '',
      sport: $('mb-sport')?.value || 'Padel',
      level: $('mb-level')?.value.trim() || '',
      preferredSide: $('mb-side')?.value || '',
      preferredSlot: prev?.preferredSlot || '',
      matchesPlayed: prev?.matchesPlayed || 0,
      topPartners: Array.isArray(prev?.topPartners) ? prev.topPartners : [],
      certExpiry: $('mb-cert')?.value || '',
      feeStatus: $('mb-fee')?.value || 'Da Pagare',
      active: true
    };
    const res = await DA.upsertMember(state.cloudConfig, obj);
    if (!res.ok) {
      showToast(`Errore salvataggio socio: ${res.error}`, 'error');
      return;
    }
    state.members = id ? state.members.map((x) => (x.id === id ? obj : x)) : [obj, ...state.members];
    recordAudit(id ? 'MEMBER_UPDATE' : 'MEMBER_CREATE', obj.name);
    saveState();
    closeModal('modal-member');
    renderAll();
    showToast('Socio salvato!', 'success');
  }

  async function handleDeleteMember(id) {
    if (!window.confirm('Eliminare questo socio dall\'anagrafica?')) return;
    const res = await DA.deleteMember(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione: ${res.error}`, 'error');
      return;
    }
    state.members = state.members.filter((x) => x.id !== id);
    saveState();
    renderAll();
    showToast('Socio eliminato.');
  }

  function normalizeImportedDate(val) {
    if (!val) return '';
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    const str = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    const itMatch = str.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
    if (itMatch) {
      return `${itMatch[3]}-${itMatch[2].padStart(2, '0')}-${itMatch[1].padStart(2, '0')}`;
    }
    return '';
  }

  function parseCsvFallback(text) {
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const sep = lines[0].includes(';') ? ';' : ',';
    const splitLine = (line) => line.split(sep).map((c) => c.trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
    const headers = splitLine(lines[0]);
    return lines.slice(1).map((line) => {
      const vals = splitLine(line);
      const obj = {};
      headers.forEach((h, i) => { obj[h] = vals[i] ?? ''; });
      return obj;
    });
  }

  function pickImportedField(row, patterns) {
    const keys = Object.keys(row || {});
    for (const pat of patterns) {
      const found = keys.find((k) => pat.test(k.trim().toLowerCase()));
      if (found && String(row[found] ?? '').trim() !== '') return row[found];
    }
    return '';
  }

  async function handleImportMembersFile(ev) {
    const file = ev.target?.files?.[0];
    if (!file) return;
    ev.target.value = '';

    try {
      let rawRows = [];
      const isCsv = /\.csv$/i.test(file.name);
      if (typeof window.XLSX !== 'undefined') {
        const buf = await file.arrayBuffer();
        const wb = window.XLSX.read(buf, { type: 'array', cellDates: true });
        const firstSheet = wb.SheetNames[0];
        if (firstSheet) {
          rawRows = window.XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { defval: '' });
        }
      } else if (isCsv) {
        const txt = await file.text();
        rawRows = parseCsvFallback(txt);
      } else {
        showToast('Libreria Excel non disponibile. Prova con un file .csv.', 'error');
        return;
      }

      if (!rawRows.length) {
        showToast('Il file sembra vuoto o senza righe valide.', 'warn');
        return;
      }

      const existingPhones = new Set();
      const existingNames = new Set();
      state.members.forEach((m) => {
        const digits = String(m.phone || '').replace(/\D/g, '');
        if (digits.length >= 7) existingPhones.add(digits);
        const nm = String(m.name || '').trim().toLowerCase();
        if (nm) existingNames.add(nm);
      });

      const toAdd = [];
      let skipped = 0;
      const clubId = getActiveClubId();

      for (const row of rawRows) {
        const fullNameRaw = String(pickImportedField(row, [/^nome\s*e?\s*cognome$/, /^nominativo$/, /^nome\s*completo$/, /^full\s*name$/, /^cliente$/, /^socio$/, /^name$/]) || '').trim();
        const firstName = String(pickImportedField(row, [/^nome$/, /^first\s*name$/]) || '').trim();
        const lastName = String(pickImportedField(row, [/^cognome$/, /^last\s*name$/, /^surname$/]) || '').trim();
        const name = fullNameRaw || [firstName, lastName].filter(Boolean).join(' ').trim();
        if (!name) {
          skipped += 1;
          continue;
        }

        const rawPhone = String(pickImportedField(row, [/telefono\s*cellulare/, /whatsapp/, /cell/, /^tel/, /phone/, /numero/, /mobile/, /contatto/]) || '').trim();
        const email = String(pickImportedField(row, [/^e-?mail$/, /mail/, /posta/]) || '').trim();
        const age = String(pickImportedField(row, [/^et[àa]$/, /^age$/, /anni/]) || '').trim();
        const gender = String(pickImportedField(row, [/^sesso$/, /^genere$/, /^gender$/, /^sex$/]) || '').trim();
        const digits = rawPhone.replace(/\D/g, '');
        const lowerName = name.toLowerCase();

        if ((digits.length >= 7 && existingPhones.has(digits)) || existingNames.has(lowerName)) {
          skipped += 1;
          continue;
        }

        const rawSport = String(pickImportedField(row, [/disciplina\s*sportiva/, /disciplina/, /sport/]) || '').toLowerCase();
        const sport = rawSport.includes('tennis')
          ? 'Tennis'
          : rawSport.includes('pickle')
            ? 'Pickleball'
            : rawSport.includes('multi')
              ? 'Multi-sport'
              : 'Padel';
        const level = String(pickImportedField(row, [/livell/, /level/, /rating/]) || '').trim();
        const certExpiry = normalizeImportedDate(pickImportedField(row, [/certif/, /scadenz/, /expiry/]));
        const rawFee = String(pickImportedField(row, [/quota/, /fee/, /pagamento/]) || '').toLowerCase();
        const feeStatus = /pagat|ok|paid|si|sì/.test(rawFee) ? 'Pagata' : 'Da Pagare';

        toAdd.push({
          id: C.generateId('mb'),
          club_id: clubId,
          name,
          phone: rawPhone,
          email,
          age,
          gender,
          sport,
          level,
          certExpiry,
          feeStatus,
          active: true
        });
        if (digits.length >= 7) existingPhones.add(digits);
        existingNames.add(lowerName);
      }

      if (!toAdd.length) {
        showToast(`Nessun nuovo contatto da importare (${skipped} duplicati o righe vuote saltate).`, 'warn');
        return;
      }

      showToast(`Importazione di ${toAdd.length} contatti in corso...`);
      const res = await DA.upsertMembersBatch(state.cloudConfig, toAdd);
      if (!res.ok) {
        showToast(`Errore salvataggio rubrica: ${res.error}`, 'error');
        return;
      }

      state.members = [...toAdd, ...state.members];
      recordAudit('MEMBERS_IMPORT', `Importati ${toAdd.length} contatti da ${file.name} (${skipped} saltati)`);
      saveState();
      renderAll();
      showToast(`Rubrica importata! ${toAdd.length} aggiunti, ${skipped} duplicati saltati.`, 'success');
    } catch (err) {
      showToast(`Errore lettura file: ${err?.message || 'formato non valido'}`, 'error');
    }
  }

  function renderTransactions() {
    const tb = $('pn-tbody');
    if (!tb) return;
    const tf = $('pn-type-filter')?.value || '';
    const mf = $('pn-method-filter')?.value || '';
    const list = state.transactions.filter(
      (t) => (!tf || t.tipo === tf) && (!mf || C.normalizePaymentMethod(t.metodo) === mf)
    );
    let ent = 0, usc = 0;
    list.forEach((t) => {
      if (t.tipo === 'Entrata') ent += Number(t.importo) || 0;
      else usc += Number(t.importo) || 0;
    });
    const totals = $('pn-totals-bar');
    if (totals) {
      totals.innerHTML = `
        <span class="text-slate-600">Movimenti: <strong>${list.length}</strong></span>
        <span class="text-emerald-700">Entrate: <strong>${esc(C.formatCurrency(ent))}</strong></span>
        <span class="text-rose-700">Uscite: <strong>${esc(C.formatCurrency(usc))}</strong></span>
        <span class="text-[#0F2540]">Saldo: <strong>${esc(C.formatCurrency(ent - usc))}</strong></span>`;
    }
    tb.innerHTML = list.length
      ? list.map((t) => {
          const mt = C.normalizePaymentMethod(t.metodo);
          const isIn = t.tipo === 'Entrata';
          return `
            <tr>
              <th class="font-mono-code text-xs">${esc(C.formatDateIT(t.data))}</th>
              <td data-label="Categoria"><span class="font-semibold text-[#0F2540]">${esc(t.categoria)}</span></td>
              <td data-label="Descrizione">${esc(t.descrizione)}</td>
              <td data-label="Modalità"><span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${C.paymentBadgeClass(mt)}">${esc(mt)}</span></td>
              <td data-label="Importo" class="text-right font-mono-code font-extrabold ${isIn ? 'text-emerald-700' : 'text-rose-700'}">${isIn ? '+' : '-'}${esc(C.formatCurrency(t.importo))}</td>
              <td data-actions="true">
                ${can('finance_write') ? `<button type="button" data-action="delete-tx" data-id="${esc(t.id)}" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[11px] font-bold cursor-pointer">Elimina</button>` : ''}
              </td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="6" class="text-center py-8 text-xs text-slate-400">Nessun movimento registrato.</td></tr>`;
  }

  function openTxModal() {
    if ($('tx-date')) $('tx-date').value = C.offsetDate(0);
    if ($('tx-desc')) $('tx-desc').value = '';
    if ($('tx-amount')) $('tx-amount').value = '';
    openModal('modal-tx');
  }

  async function saveTx(e) {
    e.preventDefault();
    const obj = {
      id: C.generateId('tx'),
      club_id: getActiveClubId(),
      data: $('tx-date')?.value || C.offsetDate(0),
      tipo: $('tx-type')?.value === 'Uscita' ? 'Uscita' : 'Entrata',
      categoria: $('tx-cat')?.value.trim() || 'Altro',
      sport: $('tx-sport')?.value || 'Generale / Circolo',
      metodo: C.normalizePaymentMethod($('tx-method')?.value),
      importo: parseFloat($('tx-amount')?.value) || 0,
      descrizione: $('tx-desc')?.value.trim() || ''
    };
    const res = await DA.upsertTransaction(state.cloudConfig, obj);
    if (!res.ok) {
      showToast(`Errore salvataggio movimento: ${res.error}`, 'error');
      return;
    }
    state.transactions.unshift(obj);
    recordAudit('TX_CREATE', `${obj.tipo} ${C.formatCurrency(obj.importo)} · ${obj.metodo}`);
    saveState();
    closeModal('modal-tx');
    renderAll();
    showToast('Movimento salvato in Prima Nota!', 'success');
  }

  async function handleDeleteTx(id) {
    if (!window.confirm('Eliminare questo movimento dalla Prima Nota?')) return;
    const res = await DA.deleteTransaction(state.cloudConfig, id);
    if (!res.ok) {
      showToast(`Errore eliminazione: ${res.error}`, 'error');
      return;
    }
    state.transactions = state.transactions.filter((x) => x.id !== id);
    saveState();
    renderAll();
    showToast('Movimento eliminato.');
  }

  function exportCSV() {
    const rows = [['Data', 'Tipo', 'Categoria', 'Sport', 'Descrizione', 'Modalita', 'Importo']];
    state.transactions.forEach((t) => {
      rows.push([
        t.data,
        t.tipo,
        String(t.categoria || '').replace(/;/g, ','),
        t.sport,
        String(t.descrizione || '').replace(/;/g, ','),
        C.normalizePaymentMethod(t.metodo),
        String(t.importo).replace('.', ',')
      ]);
    });
    const blob = new Blob(['\uFEFF' + rows.map((r) => r.join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `prima_nota_${getActiveClubId()}_${C.offsetDate(0)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ==================== CHECKLIST & SYSTEM ====================
  function renderChecklist() {
    const el = $('sop-list');
    if (!el) return;
    const doneCount = state.checklist.filter((x) => x.done).length;
    setText('sop-progress-text', `${doneCount}/${state.checklist.length} completate`);
    el.innerHTML = state.checklist.map((item) => `
      <label class="flex items-center gap-3 p-3.5 rounded-xl bg-[#F6F3EC]/70 border border-slate-200/70 text-xs cursor-pointer hover:bg-[#F6F3EC]">
        <input type="checkbox" ${item.done ? 'checked' : ''} data-sop-id="${esc(item.id)}" class="w-4 h-4 accent-[#0F2540] shrink-0">
        <span class="${item.done ? 'line-through text-slate-400' : 'font-semibold text-[#0F2540]'}"><strong class="text-[#1F6B7A]">[${esc(item.area)}]</strong> ${esc(item.text)}</span>
      </label>`).join('');
    el.querySelectorAll('[data-sop-id]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const it = state.checklist.find((x) => x.id === cb.dataset.sopId);
        if (it) {
          it.done = cb.checked;
          saveState();
          renderChecklist();
        }
      });
    });
  }

  function renderSystemSection() {
    const cfg = DA.getConfig(state.cloudConfig);
    if ($('cfg-provider')) $('cfg-provider').value = cfg.provider;
    if ($('cfg-club-id')) $('cfg-club-id').value = cfg.clubId;
    if ($('cfg-sb-url')) $('cfg-sb-url').value = cfg.supabaseUrl;
    if ($('cfg-sb-key')) $('cfg-sb-key').value = cfg.supabaseKey;
    if ($('cfg-realtime')) $('cfg-realtime').checked = Boolean(cfg.realtime);
    setText('cloud-mode-pill', cfg.provider);
    if ($('wa-rules-text')) $('wa-rules-text').value = state.waRules || C.DEFAULT_WA_RULES;

    const rbac = $('rbac-summary');
    if (rbac) {
      rbac.innerHTML = `
        <p><strong>Utente:</strong> ${esc(state.session?.name || '—')}</p>
        <p><strong>Email:</strong> ${esc(state.session?.email || '—')}</p>
        <p><strong>Ruolo attivo:</strong> <span class="font-mono-code font-bold text-[#1F6B7A]">${esc(getCurrentRole())}</span></p>
        <p><strong>Club ID:</strong> <span class="font-mono-code">${esc(getActiveClubId())}</span></p>`;
    }
    const inspector = $('schema-inspector');
    if (inspector) {
      inspector.textContent = JSON.stringify({
        club_id: getActiveClubId(),
        provider: cfg.provider,
        realtime_status: DA.getRealtimeStatus(),
        courts_count: C.COURTS_CATALOG.length,
        courts: C.COURTS_CATALOG.map((c) => `${c.name} (${c.sport} · ${c.cover})`),
        payment_methods: C.PAYMENT_METHODS
      }, null, 2);
    }
    const auditTb = $('audit-tbody');
    if (auditTb) {
      auditTb.innerHTML = (state.auditLog || []).length
        ? state.auditLog.map((a) => `
            <tr>
              <th class="font-mono-code text-[11px]">${esc(new Date(a.ts).toLocaleString('it-IT'))}</th>
              <td data-label="Utente">${esc(a.user)} <span class="text-slate-400">(${esc(a.role)})</span></td>
              <td data-label="Azione" class="font-mono-code text-[#1F6B7A] font-semibold">${esc(a.action)}</td>
              <td data-label="Dettagli">${esc(a.details)}</td>
            </tr>`).join('')
        : `<tr><td colspan="4" class="text-center py-6 text-xs text-slate-400">Nessun evento registrato.</td></tr>`;
    }
  }

  // ==================== COACH NOTIFICATIONS UI ====================
  let notifPrefs = [];

  async function loadNotificationPrefs() {
    const box = $('notif-prefs-list');
    if (!box) return;
    if (!DA.isSupabaseMode(state.cloudConfig)) {
      box.innerHTML = `<p class="text-slate-500">Disponibile in modalità Supabase.</p>`;
      return;
    }
    const res = await DA.fetchNotificationPrefs(state.cloudConfig);
    if (!res.ok) {
      box.innerHTML = `<p class="text-rose-700">${esc(res.error || 'Impossibile caricare le preferenze.')}</p>`;
      return;
    }
    notifPrefs = res.data || [];
    box.innerHTML = notifPrefs.map((p, idx) => `
      <div class="p-3.5 rounded-xl bg-white border border-slate-200/80 grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-end" data-notif-row="${idx}">
        <div class="lg:col-span-4">
          <p class="text-xs font-extrabold text-[#0F2540]">${esc(p.coach_name)}</p>
          <p class="text-[10px] text-slate-400 font-mono-code">${p.match_keywords === '*' ? 'Tutte le lezioni' : `Filtro: ${esc(p.match_keywords)}`}</p>
        </div>
        <div class="lg:col-span-4">
          <label class="block text-[10px] font-bold text-slate-500 mb-1">Telegram Chat ID</label>
          <input type="text" data-np="tg" data-idx="${idx}" value="${esc(p.telegram_chat_id || '')}" placeholder="Es. 123456789" class="club-input !min-h-9 !text-xs font-mono-code">
        </div>
        <div class="lg:col-span-2 flex items-center gap-3 pb-1.5 text-[11px] font-semibold">
          <label class="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" data-np="2h" data-idx="${idx}" ${p.notify_2h_before ? 'checked' : ''} class="accent-[#1F6B7A]">2h</label>
          <label class="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" data-np="eve" data-idx="${idx}" ${p.notify_evening_report ? 'checked' : ''} class="accent-[#157A4B]">22:00</label>
        </div>
        <div class="lg:col-span-2 flex justify-end">
          <button type="button" data-np-save="${idx}" class="btn-primary !min-h-9 !px-3 !py-1 !text-[11px] w-full lg:w-auto">Salva</button>
        </div>
      </div>`).join('') || `<p class="text-slate-400">Nessun destinatario configurato.</p>`;

    box.querySelectorAll('[data-np-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.npSave);
        const orig = notifPrefs[idx];
        if (!orig) return;
        const tg = box.querySelector(`[data-np="tg"][data-idx="${idx}"]`)?.value.trim() || '';
        const n2h = Boolean(box.querySelector(`[data-np="2h"][data-idx="${idx}"]`)?.checked);
        const neve = Boolean(box.querySelector(`[data-np="eve"][data-idx="${idx}"]`)?.checked);
        const updated = { ...orig, telegram_chat_id: tg, whatsapp_phone: '', notify_2h_before: n2h, notify_evening_report: neve };
        btn.disabled = true;
        const r = await DA.saveNotificationPref(state.cloudConfig, updated);
        btn.disabled = false;
        if (!r.ok) {
          showToast(`Errore salvataggio: ${r.error}`, 'error');
          return;
        }
        notifPrefs[idx] = updated;
        showToast(`Preferenze salvate per ${orig.coach_name}!`, 'success');
      });
    });
  }

  async function handleTriggerNotifications(mode) {
    const out = $('notif-status-out');
    if (out) out.textContent = 'Invio in corso...';
    const res = await DA.triggerCoachNotifications(state.cloudConfig, mode);
    if (!res.ok) {
      if (out) out.textContent = `Errore: ${res.error}`;
      showToast(res.error || 'Errore invio notifiche', 'error');
      return;
    }
    const list = Array.isArray(res.results) ? res.results : [];
    const okCount = list.filter((x) => x.ok).length;
    const summary = list.length
      ? `${okCount}/${list.length} inviati · ${list.map((x) => `${x.to} (${x.channel}): ${x.ok ? 'OK' : x.error}`).join(' | ')}`
      : 'Nessun messaggio inviato (inserisci prima Chat ID Telegram o numero WhatsApp e salva).';
    if (out) out.textContent = summary;
    showToast(okCount > 0 ? `${okCount} notifica/e inviate!` : 'Nessun destinatario pronto.', okCount > 0 ? 'success' : 'warn');
  }

  function saveCloudConfig() {
    const rawKey = $('cfg-sb-key')?.value.trim() || '';
    if (C.isSecretKey(rawKey)) {
      showToast('Chiave segreta (sb_secret / service_role) RIFIUTATA! Usa solo la Publishable Key.', 'error');
      return;
    }
    state.cloudConfig = {
      provider: $('cfg-provider')?.value === 'local' ? 'local' : 'supabase',
      clubId: $('cfg-club-id')?.value.trim() || C.DEFAULT_CLUB_ID,
      supabaseUrl: $('cfg-sb-url')?.value.trim() || C.DEFAULT_SUPABASE_URL,
      supabaseAnonKey: rawKey || C.DEFAULT_SUPABASE_KEY,
      realtime: Boolean($('cfg-realtime')?.checked)
    };
    DA.resetClient();
    saveState();
    renderSystemSection();
    showToast('Configurazione cloud salvata!', 'success');
  }

  async function handleTestConnection() {
    saveCloudConfig();
    const res = await DA.testConnection(state.cloudConfig);
    setText('cloud-test-result', `Stato: ${res.message}`);
    showToast(res.message, res.ok ? 'success' : 'error');
  }

  function exportFullJSON() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `clubmanager_${getActiveClubId()}_${C.offsetDate(0)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Backup JSON esportato!', 'success');
  }

  function importFullJSON(ev) {
    const f = ev.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        state = { ...getDefaultState(), ...parsed, session: state.session };
        saveState();
        renderAll();
        showToast('Backup JSON importato!', 'success');
      } catch (_) {
        showToast('File JSON non valido.', 'error');
      }
    };
    reader.readAsText(f);
  }

  // ==================== EVENT DELEGATION ====================
  function bindDelegatedActions() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id || '';
      const idx = Number(btn.dataset.idx);

      switch (action) {
        case 'open-join': openJoinModal(id); break;
        case 'copy-match-link': {
          const m = findMatch(id);
          if (m) copyText(buildMatchUrl(m), 'Link breve copiato!');
          break;
        }
        case 'share-match-wa': {
          const m = findMatch(id);
          if (m) {
            const msg = buildWaInviteMessage(m);
            copyText(msg, 'Messaggio WhatsApp copiato!');
            window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
          }
          break;
        }
        case 'copy-confirm4': {
          const m = findMatch(id);
          if (m) copyText(buildWaConfirm4Message(m), 'Conferma 4/4 copiata per WhatsApp!');
          break;
        }
        case 'smart-toggle': {
          if (selectedSmartIds.includes(id)) {
            selectedSmartIds = selectedSmartIds.filter((x) => x !== id);
          } else if (selectedSmartIds.length < 4) {
            selectedSmartIds.push(id);
          } else {
            showToast('Puoi selezionare al massimo 4 giocatori per partita.', 'warn');
          }
          renderSmartMatchmaking();
          break;
        }
        case 'smart-set-side': setSmartPlayerSide(id, btn.dataset.side || ''); break;
        case 'smart-mode-pairs': smartMode = 'pairs'; renderSmartMatchmaking(); break;
        case 'smart-mode-all': smartMode = 'all'; renderSmartMatchmaking(); break;
        case 'smart-mode-idle':
          smartMode = 'idle';
          ['smart-search', 'smart-sport', 'smart-side', 'smart-slot', 'smart-partner-of'].forEach((fid) => {
            const el = $(fid);
            if (el) el.value = '';
          });
          renderSmartMatchmaking();
          break;
        case 'smart-quick':
          if (btn.dataset.filterSide && $('smart-side')) $('smart-side').value = btn.dataset.filterSide;
          if (btn.dataset.filterSport && $('smart-sport')) $('smart-sport').value = btn.dataset.filterSport;
          if (btn.dataset.filterSlot && $('smart-slot')) $('smart-slot').value = btn.dataset.filterSlot;
          renderSmartMatchmaking();
          break;
        case 'smart-pick-pair': {
          const idA = btn.dataset.a;
          const idB = btn.dataset.b;
          [idA, idB].forEach((pid) => {
            if (pid && !selectedSmartIds.includes(pid) && selectedSmartIds.length < 4) {
              selectedSmartIds.push(pid);
            }
          });
          renderSmartMatchmaking();
          showToast('Coppia aggiunta alla partita!', 'success');
          break;
        }
        case 'toggle-all-members': showAllMembers = !showAllMembers; renderMembers(); break;
        case 'toggle-all-students': showAllStudents = !showAllStudents; renderStudents(); break;
        case 'delete-match': handleDeleteMatch(id); break;
        case 'remove-slot': removeMatchSlot(id, idx); break;
        case 'remove-wait': removeWaitlistEntry(id, idx); break;
        case 'cashin-match': openCashInModal('match', id); break;
        case 'cashin-student': openCashInModal('student', id); break;
        case 'unblock-court': handleUnblockCourt(id); break;
        case 'inc-att': handleIncAttendance(id); break;
        case 'sell-package': openPackageModal(id); break;
        case 'pkg-use': handlePackageStep(id, 1); break;
        case 'pkg-undo': handlePackageStep(id, -1); break;
        case 'pkg-wa': sendPackageWA(id); break;
        case 'pkg-delete': handlePackageDelete(id); break;
        case 'edit-student': openStudentModal(id); break;
        case 'delete-student': handleDeleteStudent(id); break;
        case 'delete-course': handleDeleteCourse(id); break;
        case 'complete-makeup': {
          const mk = state.makeups.find((x) => x.id === id);
          if (mk) {
            mk.status = mk.status === 'Completato' ? 'Programmato' : 'Completato';
            saveState();
            renderMakeups();
          }
          break;
        }
        case 'cert-wa': sendCertWA(id); break;
        case 'edit-member': openMemberModal(id); break;
        case 'delete-member': handleDeleteMember(id); break;
        case 'delete-tx': handleDeleteTx(id); break;
        case 'copy-text': copyText(btn.dataset.copy || '', btn.dataset.msg || 'Copiato!'); break;
        default: break;
      }
    });
  }

  function bindStaticHandlers() {
    // Nav tabs
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.getAttribute('data-nav')));
    });
    // Match sub-tabs
    ['matches', 'smart', 'courts', 'americano', 'rules'].forEach((t) => {
      $(`mtab-${t}`)?.addEventListener('click', () => switchMatchTab(t));
    });
    // Smart matchmaking filters
    ['smart-search', 'smart-sport', 'smart-side', 'smart-slot', 'smart-partner-of'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener(id === 'smart-search' ? 'input' : 'change', renderSmartMatchmaking);
    });
    $('smart-clear-sel')?.addEventListener('click', () => {
      selectedSmartIds = [];
      renderSmartMatchmaking();
    });
    $('smart-create-match')?.addEventListener('click', openCreateMatchFromSmart);
    $('btn-toggle-smart-vis')?.addEventListener('click', () => {
      const hasF = Boolean(
        ($('smart-search')?.value || '').trim() ||
        $('smart-sport')?.value ||
        $('smart-side')?.value ||
        $('smart-slot')?.value ||
        $('smart-partner-of')?.value
      );
      if (hasF || smartMode !== 'idle') {
        smartMode = 'idle';
        ['smart-search', 'smart-sport', 'smart-side', 'smart-slot', 'smart-partner-of'].forEach((fid) => {
          const el = $(fid);
          if (el) el.value = '';
        });
      } else {
        smartMode = 'all';
      }
      renderSmartMatchmaking();
    });
    $('btn-toggle-students-vis')?.addEventListener('click', () => {
      if (showAllStudents || ($('student-search')?.value || '').trim() || $('student-sport-filter')?.value) {
        showAllStudents = false;
        if ($('student-search')) $('student-search').value = '';
        if ($('student-sport-filter')) $('student-sport-filter').value = '';
      } else {
        showAllStudents = true;
      }
      renderStudents();
    });
    $('btn-toggle-members-vis')?.addEventListener('click', () => {
      if (showAllMembers || ($('member-search')?.value || '').trim() || $('member-sport-filter')?.value || $('member-cert-filter')?.value) {
        showAllMembers = false;
        if ($('member-search')) $('member-search').value = '';
        if ($('member-sport-filter')) $('member-sport-filter').value = '';
        if ($('member-cert-filter')) $('member-cert-filter').value = '';
      } else {
        showAllMembers = true;
      }
      renderMembers();
    });
    // Auth forms & tabs
    $('auth-tab-login')?.addEventListener('click', () => switchAuthTab('login'));
    $('auth-tab-signup')?.addEventListener('click', () => switchAuthTab('signup'));
    $('auth-forgot-link')?.addEventListener('click', () => switchAuthTab('reset'));
    $('auth-back-login')?.addEventListener('click', () => switchAuthTab('login'));
    $('auth-form-login')?.addEventListener('submit', handleLoginSubmit);
    $('auth-form-signup')?.addEventListener('submit', handleSignupSubmit);
    $('auth-form-reset')?.addEventListener('submit', handleResetSubmit);
    $('auth-offline-btn')?.addEventListener('click', enterOfflineDemoMode);

    // Header actions
    $('btn-account-pill')?.addEventListener('click', () => {
      setText('acc-name', state.session?.name || '—');
      setText('acc-email', state.session?.email || '—');
      setText('acc-role', C.ROLE_PERMISSIONS[getCurrentRole()].label);
      setText('acc-club', getActiveClubId());
      openModal('modal-account');
    });
    $('btn-open-system')?.addEventListener('click', () => {
      closeModal('modal-account');
      switchSection('system');
    });
    $('btn-logout')?.addEventListener('click', handleSignOut);
    $('btn-logout-system')?.addEventListener('click', handleSignOut);
    $('btn-header-new-match')?.addEventListener('click', openCreateMatchModal);
    $('btn-header-new-tx')?.addEventListener('click', openTxModal);
    $('btn-header-export')?.addEventListener('click', exportFullJSON);

    // Matchmaking controls
    $('btn-new-match')?.addEventListener('click', openCreateMatchModal);
    $('m-filter-sport')?.addEventListener('change', renderMatches);
    $('m-filter-cover')?.addEventListener('change', renderMatches);
    $('m-filter-status')?.addEventListener('change', renderMatches);
    $('cm-sport')?.addEventListener('change', populateMatchCourts);
    $('form-create-match')?.addEventListener('submit', handleCreateMatch);

    // Courts
    $('schedule-date')?.addEventListener('change', renderCourtsSchedule);
    $('btn-block-court')?.addEventListener('click', openBlockCourtModal);
    $('form-block-court')?.addEventListener('submit', handleBlockCourt);

    // Americano
    $('btn-am-demo')?.addEventListener('click', fillDemoTournament);
    $('btn-am-gen')?.addEventListener('click', generateAmericanoRounds);
    $('btn-am-copy')?.addEventListener('click', () => {
      const lines = getStandingsArray().map(([n, p], i) => `${i + 1}. ${n} — ${p} pt`);
      copyText(`🏆 *Classifica Torneo Americano*\n${lines.join('\n')}`, 'Classifica copiata per WhatsApp!');
    });

    // WA Rules
    $('btn-copy-wa-rules')?.addEventListener('click', () => copyText($('wa-rules-text')?.value || '', 'Regolamento copiato!'));
    $('wa-rules-text')?.addEventListener('change', () => {
      state.waRules = $('wa-rules-text')?.value || C.DEFAULT_WA_RULES;
      saveState();
      showToast('Regolamento salvato!');
    });

    // Schools & Tennis Packages
    $('btn-new-package')?.addEventListener('click', () => openPackageModal('tennis-single-5'));
    $('pkg-select')?.addEventListener('change', (e) => {
      const it = C.TENNIS_PACKAGES_CATALOG.find((x) => x.key === e.target.value);
      if (it && $('pkg-price')) $('pkg-price').value = it.price;
    });
    $('form-package')?.addEventListener('submit', savePackage);
    $('package-search')?.addEventListener('input', renderPackages);
    $('package-status-filter')?.addEventListener('change', renderPackages);
    $('student-search')?.addEventListener('input', renderStudents);
    $('student-sport-filter')?.addEventListener('change', renderStudents);
    $('btn-new-student')?.addEventListener('click', () => openStudentModal(null));
    $('btn-new-course')?.addEventListener('click', openCourseModal);
    $('btn-new-makeup')?.addEventListener('click', openMakeupModal);
    $('st-sport')?.addEventListener('change', () => syncStudentCourseSelect(''));
    $('form-student')?.addEventListener('submit', saveStudent);
    $('c-sport')?.addEventListener('change', syncCourseCourtSelect);
    $('form-course')?.addEventListener('submit', saveCourse);
    $('form-makeup')?.addEventListener('submit', saveMakeup);

    // Members & Prima Nota
    $('btn-new-member')?.addEventListener('click', () => openMemberModal(null));
    $('input-import-members')?.addEventListener('change', handleImportMembersFile);
    $('member-search')?.addEventListener('input', renderMembers);
    $('member-sport-filter')?.addEventListener('change', renderMembers);
    $('member-cert-filter')?.addEventListener('change', renderMembers);
    $('form-member')?.addEventListener('submit', saveMember);

    $('pn-type-filter')?.addEventListener('change', renderTransactions);
    $('pn-method-filter')?.addEventListener('change', renderTransactions);
    $('btn-export-csv')?.addEventListener('click', exportCSV);
    $('btn-new-tx')?.addEventListener('click', openTxModal);
    $('form-tx')?.addEventListener('submit', saveTx);
    $('form-cashin')?.addEventListener('submit', handleCashInSubmit);

    // SOP & System
    $('btn-reset-sop')?.addEventListener('click', () => {
      state.checklist.forEach((x) => { x.done = false; });
      saveState();
      renderChecklist();
    });
    $('btn-save-cloud')?.addEventListener('click', saveCloudConfig);
    $('btn-test-cloud')?.addEventListener('click', handleTestConnection);
    $('btn-sync-cloud')?.addEventListener('click', () => pullCloudData(false));
    $('btn-notif-test')?.addEventListener('click', () => handleTriggerNotifications('test'));
    $('btn-notif-report-now')?.addEventListener('click', () => handleTriggerNotifications('evening_report'));
    $('btn-clear-audit')?.addEventListener('click', () => {
      state.auditLog = [];
      saveState();
      renderSystemSection();
    });
    $('btn-export-json')?.addEventListener('click', exportFullJSON);
    $('input-import-json')?.addEventListener('change', importFullJSON);
    $('btn-load-demo')?.addEventListener('click', () => {
      const seed = C.getDemoSeedData(getActiveClubId());
      state.members = seed.members;
      state.courses = seed.courses;
      state.students = seed.students;
      state.transactions = seed.transactions;
      state.matches = seed.matches;
      saveState();
      renderAll();
      showToast('Dati demo caricati localmente!', 'success');
    });

    // Dialog close buttons
    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeDialog));
    });
  }

  // ==================== PWA INSTALL (iOS & Android) ====================
  let deferredInstallPrompt = null;

  function isStandalonePwa() {
    return (
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator?.standalone === true
    );
  }

  function isIosDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  }

  function updateInstallButtons() {
    const show = !isStandalonePwa() && (Boolean(deferredInstallPrompt) || isIosDevice());
    document.querySelectorAll('[data-pwa-install]').forEach((btn) => {
      btn.classList.toggle('hidden', !show);
    });
  }

  function initPwa() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallButtons();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      updateInstallButtons();
      showToast('App Circolo Busen installata sul dispositivo!', 'success');
    });
    document.querySelectorAll('[data-pwa-install]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          await deferredInstallPrompt.userChoice.catch(() => {});
          deferredInstallPrompt = null;
          updateInstallButtons();
        } else {
          openModal('modal-install-ios');
        }
      });
    });
    updateInstallButtons();
  }

  // ==================== BOOTSTRAP ====================
  async function init() {
    loadState();
    setupDialogFallbacks();
    bindDelegatedActions();
    bindStaticHandlers();
    initPwa();

    // 1. Check if opened from a WhatsApp public match link (?club=...&match=... or #match=...)
    const incoming = parseIncomingMatchLink();
    if (incoming) {
      await enterPublicPlayerView(incoming);
      return;
    }

    // 2. Local/offline mode skips Auth gate
    if (!DA.isSupabaseMode(state.cloudConfig)) {
      if (!state.session) {
        state.session = {
          userId: 'local-admin',
          name: 'Direzione (Locale)',
          email: 'offline@circolobusen.local',
          role: 'admin',
          club_id: getActiveClubId()
        };
      }
      await enterAuthenticatedApp();
      return;
    }

    // 3. Real Supabase Auth flow
    const existingSession = await DA.getSession(state.cloudConfig);
    if (existingSession?.user) {
      state.session = await DA.fetchUserProfile(state.cloudConfig, existingSession.user);
      saveState();
      await enterAuthenticatedApp();
    } else {
      state.session = null;
      saveState();
      showView('auth');
      switchAuthTab('login');
    }

    // Listen to auth changes (logout, token refresh, password recovery)
    if (authUnsub) authUnsub();
    authUnsub = DA.onAuthStateChange(state.cloudConfig, async (event, session) => {
      if (event === 'SIGNED_OUT') {
        if (currentView !== 'player') {
          DA.teardownRealtime();
          state.session = null;
          saveState();
          showView('auth');
        }
      } else if (event === 'TOKEN_REFRESHED' && session?.user) {
        state.session = await DA.fetchUserProfile(state.cloudConfig, session.user);
        saveState();
        applyRBACToUI();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
