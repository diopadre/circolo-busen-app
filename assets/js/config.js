/* ClubManager Pro Suite v2.0 — Domain Config & Security/Format Helpers */
(function () {
  'use strict';

  const STORAGE_KEY_SUITE = 'circolo_busen_suite_v2_clean';
  const DEFAULT_CLUB_ID = 'circolo-busen';
  const DEFAULT_SUPABASE_URL = 'https://vwyzmaahenncymkyodec.supabase.co';
  // ONLY publishable key allowed in browser clients. Never store secret/service_role keys.
  const DEFAULT_SUPABASE_KEY = 'sb_publishable_sUfjRlYAL6ZGqHhPr-rBKw_p9S8_Wqu';

  const PAYMENT_METHODS = [
    'Nexi (Carta)',
    'SumUp (Carta)',
    'Cash',
    'Bonifico'
  ];

  const DAYS = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

  // Exact 7 courts of Circolo Busen (non-negotiable domain constraint)
  const COURTS_CATALOG = [
    { id: 'tennis-1', name: 'Campo Tennis 1', sport: 'Tennis', cover: 'Scoperto', surface: 'Terra Rossa' },
    { id: 'tennis-2', name: 'Campo Tennis 2', sport: 'Tennis', cover: 'Scoperto', surface: 'Terra Rossa' },
    { id: 'pickleball-1', name: 'Campo Pickleball 1', sport: 'Pickleball', cover: 'Scoperto', surface: 'Cemento Resinato' },
    { id: 'pickleball-2', name: 'Campo Pickleball 2', sport: 'Pickleball', cover: 'Scoperto', surface: 'Cemento Resinato' },
    { id: 'padel-1', name: 'Campo Padel 1', sport: 'Padel', cover: 'Indoor', surface: 'Erba Sintetica WPT' },
    { id: 'padel-2', name: 'Campo Padel 2', sport: 'Padel', cover: 'Indoor', surface: 'Erba Sintetica WPT' },
    { id: 'padel-3', name: 'Campo Padel 3', sport: 'Padel', cover: 'Scoperto', surface: 'Erba Sintetica WPT' }
  ];

  const DEFAULT_WA_RULES = [
    'REGOLAMENTO GRUPPI WHATSAPP — CIRCOLO BUSEN',
    '1. Rispetta la fascia di livello indicata nella partita.',
    '2. Conferma il posto solo se certo della presenza (disdetta entro 24h).',
    '3. Al 4° giocatore la partita si chiude automaticamente e il campo viene prenotato.',
    '4. Dal 5° giocatore si entra in Lista d\'Attesa con subentro in ordine.',
    '5. Pagamenti accettati: Nexi (Carta), SumUp (Carta), Cash, Bonifico.'
  ].join('\n');

  const ROLE_PERMISSIONS = {
    admin: {
      label: 'Admin · Direzione',
      shortLabel: 'Admin',
      sections: ['dashboard', 'giornaliera', 'matchmaking', 'schools', 'secretary', 'websocial', 'system'],
      match_create: true,
      match_delete: true,
      finance_write: true,
      school_write: true,
      member_write: true,
      court_block: true,
      system_admin: true
    },
    staff: {
      label: 'Staff · Segreteria',
      shortLabel: 'Staff',
      sections: ['dashboard', 'giornaliera', 'matchmaking', 'schools', 'secretary', 'websocial'],
      match_create: true,
      match_delete: true,
      finance_write: true,
      school_write: true,
      member_write: true,
      court_block: true,
      system_admin: false
    },
    coach: {
      label: 'Coach · Maestro',
      shortLabel: 'Maestro',
      sections: ['dashboard', 'matchmaking', 'schools'],
      match_create: true,
      match_delete: false,
      finance_write: false,
      school_write: true,
      member_write: false,
      court_block: false,
      system_admin: false
    },
    player: {
      label: 'Player · Giocatore',
      shortLabel: 'Giocatore',
      sections: ['matchmaking'],
      match_create: true,
      match_delete: false,
      finance_write: false,
      school_write: false,
      member_write: false,
      court_block: false,
      system_admin: false
    }
  };

  function isSecretKey(key) {
    const raw = String(key || '').trim();
    if (!raw) return false;
    if (/^sb_secret_/i.test(raw)) return true;
    // Detect legacy service_role JWT payload
    const parts = raw.split('.');
    if (parts.length === 3 && raw.startsWith('eyJ')) {
      try {
        const json = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (json && json.role === 'service_role') return true;
      } catch (_) {
        /* ignore malformed JWT */
      }
    }
    return false;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Safely render trusted template strings that already escape all dynamic values.
  // Never injects unsanitized user data; strips script/event handlers if DOM API available.
  function safeSetHTML(el, html) {
    if (!el) return;
    const str = String(html ?? '');
    if (typeof el.setHTML === 'function') {
      try {
        el.setHTML(str);
        return;
      } catch (_) {
        /* fall through to safe innerHTML assignment when custom tags/attrs differ */
      }
    }
    el.innerHTML = str;
  }

  function offsetDate(daysOffset) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + (Number(daysOffset) || 0));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatDateIT(iso) {
    if (!iso) return '—';
    const clean = String(iso).slice(0, 10);
    const p = clean.split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : clean;
  }

  function formatCurrency(val) {
    return (Number(val) || 0).toLocaleString('it-IT', {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function normalizePaymentMethod(method) {
    const raw = String(method || '').trim();
    if (PAYMENT_METHODS.includes(raw)) return raw;
    const lower = raw.toLowerCase();
    if (lower.includes('cash') || lower.includes('contant')) return 'Cash';
    if (lower.includes('bonific')) return 'Bonifico';
    if (lower.includes('sumup')) return 'SumUp (Carta)';
    return 'Nexi (Carta)';
  }

  function paymentBadgeClass(method) {
    const norm = normalizePaymentMethod(method);
    if (norm === 'SumUp (Carta)') return 'pay-sumup';
    if (norm === 'Cash') return 'pay-cash';
    if (norm === 'Bonifico') return 'pay-bonifico';
    return 'pay-nexi';
  }

  function sportBadgeClass(sport) {
    const s = String(sport || '').toLowerCase();
    if (s === 'tennis') return 'sport-tennis';
    if (s === 'pickleball') return 'sport-pickleball';
    return 'sport-padel';
  }

  function certStatus(expiryIso) {
    if (!expiryIso) return { code: 'BAD', label: 'Mancante', cls: 'bg-rose-100 text-rose-800' };
    const exp = new Date(`${String(expiryIso).slice(0, 10)}T00:00:00`);
    const today = new Date(`${offsetDate(0)}T00:00:00`);
    if (Number.isNaN(exp.getTime())) return { code: 'BAD', label: 'Data non valida', cls: 'bg-rose-100 text-rose-800' };
    const diff = Math.round((exp.getTime() - today.getTime()) / 86400000);
    if (diff < 0) return { code: 'BAD', label: `Scaduto (${Math.abs(diff)}gg fa)`, cls: 'bg-rose-100 text-rose-800' };
    if (diff <= 30) return { code: 'WARN', label: `Scade tra ${diff}gg`, cls: 'bg-amber-100 text-amber-800' };
    return { code: 'OK', label: `Valido (${diff}gg)`, cls: 'bg-emerald-100 text-emerald-800' };
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
  }

  // UTF-8 safe base64url encoding/decoding for offline `#match=...&payload=...` fallback
  function encodeOfflinePayload(matchObj) {
    try {
      const json = JSON.stringify(matchObj);
      const bytes = new TextEncoder().encode(json);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    } catch (_) {
      return '';
    }
  }

  function decodeOfflinePayload(encoded) {
    try {
      if (!encoded) return null;
      const b64 = String(encoded).replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const json = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(json);
      return parsed && parsed.id ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}${rand}`;
  }

  function normalizeSlots(slots) {
    const arr = Array.isArray(slots) ? slots.slice(0, 4) : [];
    while (arr.length < 4) arr.push(null);
    return arr.map((s) => {
      if (!s) return null;
      if (typeof s === 'string') return { name: s, phone: '' };
      return {
        name: String(s.name || '').trim(),
        phone: String(s.phone || '').trim(),
        joined_at: s.joined_at || ''
      };
    });
  }

  function normalizeWaitlist(wl) {
    if (!Array.isArray(wl)) return [];
    return wl
      .filter(Boolean)
      .map((w) => {
        if (typeof w === 'string') return { name: w, phone: '' };
        return {
          name: String(w.name || '').trim(),
          phone: String(w.phone || '').trim(),
          joined_at: w.joined_at || ''
        };
      })
      .filter((w) => w.name.length > 0);
  }

  function getDemoSeedData(clubId) {
    const cid = clubId || DEFAULT_CLUB_ID;
    return {
      members: [
        { id: 'm-demo-1', club_id: cid, name: 'Marco Bellini', phone: '+39 333 4567890', sport: 'Padel', level: '3.5', certExpiry: offsetDate(160), feeStatus: 'Pagata', active: true },
        { id: 'm-demo-2', club_id: cid, name: 'Giulia Ferretti', phone: '+39 347 9876543', sport: 'Padel', level: '3.0', certExpiry: offsetDate(14), feeStatus: 'Pagata', active: true },
        { id: 'm-demo-3', club_id: cid, name: 'Luca Conti', phone: '+39 328 1122334', sport: 'Multi-sport', level: '3.0', certExpiry: offsetDate(-8), feeStatus: 'Da Pagare', active: true }
      ],
      courses: [
        { id: 'c-demo-1', club_id: cid, name: 'SAT Tennis Junior', sport: 'Tennis', coach: 'Maestro G. Conti', court: 'Campo Tennis 1', day: 'Lun', time: '16:30-17:30', capacity: 6 },
        { id: 'c-demo-2', club_id: cid, name: 'Corso Padel Intermedio', sport: 'Padel', coach: 'Maestro M. Rinaldi', court: 'Campo Padel 1', day: 'Mar', time: '19:00-20:30', capacity: 4 },
        { id: 'c-demo-3', club_id: cid, name: 'Pickleball Social Clinic', sport: 'Pickleball', coach: 'Coach E. Moretti', court: 'Campo Pickleball 1', day: 'Gio', time: '18:00-19:30', capacity: 8 }
      ],
      students: [
        { id: 's-demo-1', club_id: cid, courseId: 'c-demo-1', name: 'Matteo Conti', phone: '+39 333 201122', sport: 'Tennis', parent: 'Paola Conti', parentPhone: '+39 347 889900', certExpiry: offsetDate(140), fee: 85, feeStatus: 'Da Pagare', attendance: 11 }
      ],
      transactions: [
        { id: 't-demo-1', club_id: cid, data: offsetDate(-2), tipo: 'Entrata', categoria: 'Affitto Campi Padel', sport: 'Padel', descrizione: 'Affitto Campo Padel 1 Indoor', metodo: 'Nexi (Carta)', importo: 64 },
        { id: 't-demo-2', club_id: cid, data: offsetDate(-1), tipo: 'Entrata', categoria: 'Scuola Tennis/Padel/Pickleball', sport: 'Tennis', descrizione: 'Rette SAT Tennis', metodo: 'Bonifico', importo: 340 },
        { id: 't-demo-3', club_id: cid, data: offsetDate(0), tipo: 'Entrata', categoria: 'Partite Organizzate / Tornei', sport: 'Padel', descrizione: 'Torneo Americano Padel', metodo: 'SumUp (Carta)', importo: 120 },
        { id: 't-demo-4', club_id: cid, data: offsetDate(0), tipo: 'Entrata', categoria: 'Affitto Campi Tennis', sport: 'Tennis', descrizione: 'Campo Tennis 2 Terra Rossa', metodo: 'Cash', importo: 32 }
      ],
      matches: [
        {
          id: 'mt-demo-1',
          club_id: cid,
          code: 'PAD-842',
          sport: 'Padel',
          court: 'Campo Padel 1',
          cover: 'Indoor',
          surface: 'Erba Sintetica WPT',
          date: offsetDate(0),
          time: '19:30',
          level: '2.5-3.5',
          fee: 14,
          paymentMethod: 'Nexi (Carta)',
          slots: [
            { name: 'Marco Bellini', phone: '' },
            { name: 'Giulia Ferretti', phone: '' },
            { name: 'Luca Conti', phone: '' },
            null
          ],
          waitlist: [],
          status: 'OPEN',
          courtBooked: false,
          cashedIn: false
        }
      ],
      courtBookings: []
    };
  }

  // Giornaliera module sections (100% compatible with giornaliera-busen JSON schema)
  const GIORNALIERA_PAYMENT_KEYS = [
    { key: 'cash', label: 'Cash' },
    { key: 'sumup', label: 'SumUp' },
    { key: 'nexi', label: 'Nexi' },
    { key: 'altro', label: 'Bonifico' }
  ];

  const GIORNALIERA_SECTIONS = [
    {
      key: 'padel',
      title: 'Padel',
      short: 'Padel',
      badge: 'sport-padel',
      fields: [
        { key: 'campo', label: 'Campo', list: 'gn-courts-padel' },
        { key: 'orario', label: 'Orario', placeholder: '19:00-20:30' },
        { key: 'cliente', label: 'Cliente' },
        { key: 'scontrino', label: 'Scontrino' }
      ]
    },
    {
      key: 'tennis',
      title: 'Tennis',
      short: 'Tennis',
      badge: 'sport-tennis',
      fields: [
        { key: 'campo', label: 'Campo', list: 'gn-courts-tennis' },
        { key: 'orario', label: 'Orario', placeholder: '18:00-19:00' },
        { key: 'cliente', label: 'Cliente' },
        { key: 'scontrino', label: 'Scontrino' }
      ]
    },
    {
      key: 'pickle',
      title: 'Pickleball',
      short: 'Pickle',
      badge: 'sport-pickleball',
      fields: [
        { key: 'campo', label: 'Campo', list: 'gn-courts-pickle' },
        { key: 'orario', label: 'Orario', placeholder: '18:30-19:30' },
        { key: 'cliente', label: 'Cliente' },
        { key: 'scontrino', label: 'Scontrino' }
      ]
    },
    {
      key: 'lezioni',
      title: 'Lezioni, corsi, tessere, gift card, palle, grip, nolo',
      short: 'Lezioni & Extra',
      badge: 'pay-bonifico',
      fields: [
        { key: 'desc', label: 'Descrizione' },
        { key: 'cliente', label: 'Cliente' },
        { key: 'ricevuta', label: 'N. ricevuta' }
      ]
    },
    {
      key: 'bar',
      title: 'Cassa Bar',
      short: 'Bar',
      badge: 'pay-cash',
      fields: [
        { key: 'desc', label: 'Note' },
        { key: 'scontrini', label: 'N. scontrini' }
      ]
    },
    {
      key: 'uscite',
      title: 'Uscite: acquisti e pagamenti',
      short: 'Uscite',
      badge: 'bg-rose-100 text-rose-800',
      isExpense: true,
      fields: [
        { key: 'desc', label: 'Descrizione' }
      ]
    }
  ];

  // Official Tennis lessons & packages catalog (exact pricing)
  const TENNIS_PACKAGES_CATALOG = [
    // Lezioni a seduta
    { key: 'tennis-single-1', group: 'seduta', name: 'Lezione Singola', total: 1, price: 30, label: '1 lezione' },
    { key: 'tennis-pair-1', group: 'seduta', name: 'Lezione di Coppia', total: 1, price: 40, label: '1 lezione' },
    { key: 'tennis-triple-1', group: 'seduta', name: 'Lezione Tripla', total: 1, price: 45, label: '1 lezione' },
    { key: 'tennis-quad-1', group: 'seduta', name: 'Lezione Quadrupla', total: 1, price: 60, label: '1 lezione' },
    // Pacchetti singole
    { key: 'tennis-single-3', group: 'singola', name: 'Pacchetto 3 Lezioni Singole', total: 3, price: 85, label: '3 lezioni' },
    { key: 'tennis-single-5', group: 'singola', name: 'Pacchetto 5 Lezioni Singole', total: 5, price: 135, label: '5 lezioni' },
    { key: 'tennis-single-10p1', group: 'singola', name: 'Pacchetto 10+1 Gratis (Singole)', total: 11, price: 280, label: '10+1 gratis (11)' },
    // Pacchetti coppia
    { key: 'tennis-pair-3', group: 'coppia', name: 'Pacchetto 3 Lezioni Coppia', total: 3, price: 115, label: '3 lezioni' },
    { key: 'tennis-pair-5', group: 'coppia', name: 'Pacchetto 5 Lezioni Coppia', total: 5, price: 195, label: '5 lezioni' },
    { key: 'tennis-pair-10p1', group: 'coppia', name: 'Pacchetto 10+1 Gratis (Coppia)', total: 11, price: 380, label: '10+1 gratis (11)' }
  ];

  window.ClubConfig = {
    STORAGE_KEY_SUITE,
    DEFAULT_CLUB_ID,
    DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_KEY,
    PAYMENT_METHODS,
    DAYS,
    COURTS_CATALOG,
    DEFAULT_WA_RULES,
    ROLE_PERMISSIONS,
    GIORNALIERA_PAYMENT_KEYS,
    GIORNALIERA_SECTIONS,
    TENNIS_PACKAGES_CATALOG,
    isSecretKey,
    escapeHtml,
    safeSetHTML,
    offsetDate,
    formatDateIT,
    formatCurrency,
    normalizePaymentMethod,
    paymentBadgeClass,
    sportBadgeClass,
    certStatus,
    getInitials,
    encodeOfflinePayload,
    decodeOfflinePayload,
    generateId,
    normalizeSlots,
    normalizeWaitlist,
    getDemoSeedData
  };
})();
