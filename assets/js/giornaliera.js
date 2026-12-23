/* ClubManager Pro Suite v2.0 — Native Giornaliera Module (100% compatible with giornaliera-busen) */
(function () {
  'use strict';

  const C = window.ClubConfig;
  const DA = window.DataAdapter;
  const esc = C.escapeHtml;
  const LOCAL_KEY = 'circolo_busen_giornate_v1';
  const PAY_META = C.GIORNALIERA_PAYMENT_KEYS;
  const PAY_KEYS = PAY_META.map((p) => p.key);
  const SECTIONS = C.GIORNALIERA_SECTIONS;

  let activeDate = C.offsetDate(0);
  let activeCloudConfig = null;
  let dayData = emptyDay();
  let saveTimer = null;
  let initialized = false;
  let openState = {};
  let knownDays = [];
  let mpBookings = [];
  let mpFilter = 'all';
  let mpLoading = false;
  let mpError = '';
  let mpFetchedAt = '';

  function emptyDay() {
    return {
      padel: [],
      tennis: [],
      pickle: [],
      lezioni: [],
      bar: [],
      uscite: [],
      cassa: { trovata: '', portato: '' },
      note: '',
      mpPrepaid: {}
    };
  }

  function normalizeDay(raw) {
    const base = emptyDay();
    if (!raw || typeof raw !== 'object') return base;
    SECTIONS.forEach((sec) => {
      base[sec.key] = Array.isArray(raw[sec.key])
        ? raw[sec.key].map((r) => ({ ...(r || {}) }))
        : [];
    });
    base.cassa = {
      trovata: raw.cassa?.trovata ?? '',
      portato: raw.cassa?.portato ?? ''
    };
    base.note = raw.note ?? '';
    base.mpPrepaid = raw.mpPrepaid && typeof raw.mpPrepaid === 'object' ? { ...raw.mpPrepaid } : {};
    return base;
  }

  function num(val) {
    const parsed = parseFloat(String(val ?? '').replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function sumSectionPay(rows, payKey) {
    return (rows || []).reduce((acc, r) => acc + num(r?.[payKey]), 0);
  }

  function rowTotal(row) {
    return PAY_KEYS.reduce((acc, k) => acc + num(row?.[k]), 0);
  }

  function calcTotals(data) {
    const incomeKeys = SECTIONS.filter((s) => !s.isExpense).map((s) => s.key);
    const by = {};
    PAY_KEYS.forEach((pk) => {
      by[pk] = incomeKeys.reduce((acc, sk) => acc + sumSectionPay(data[sk], pk), 0);
    });
    const tot = PAY_KEYS.reduce((acc, pk) => acc + by[pk], 0);
    const usc = PAY_KEYS.reduce((acc, pk) => acc + sumSectionPay(data.uscite, pk), 0);
    const cont = by.cash - sumSectionPay(data.uscite, 'cash');
    const trovata = num(data.cassa?.trovata);
    const portato = num(data.cassa?.portato);
    const totale = cont + trovata;
    const lasciato = totale - portato;
    return { by, tot, usc, cont, totale, lasciato };
  }

  function shiftIso(iso, deltaDays) {
    const parts = String(iso || C.offsetDate(0)).split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays, 12));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function readLocalMap() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeLocalDay(iso, data) {
    try {
      const map = readLocalMap();
      map[iso] = data;
      localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
    } catch (_) {
      /* ignore quota errors */
    }
  }

  function setSaveBadge(text, tone) {
    const el = document.getElementById('gn-save-badge');
    if (!el) return;
    const cls =
      tone === 'saving'
        ? 'bg-amber-100 text-amber-800 border-amber-200'
        : tone === 'cloud'
          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
          : tone === 'warn'
            ? 'bg-rose-100 text-rose-800 border-rose-200'
            : 'bg-slate-100 text-slate-700 border-slate-200';
    el.className = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold border ${cls}`;
    el.textContent = text;
  }

  function computeDefaultOpen(data) {
    const next = {};
    SECTIONS.forEach((sec) => {
      next[sec.key] = Array.isArray(data[sec.key]) && data[sec.key].length > 0;
    });
    if (!Object.values(next).some(Boolean)) {
      next.padel = true;
      next.bar = true;
    }
    return next;
  }

  function scheduleSave() {
    writeLocalDay(activeDate, dayData);
    setSaveBadge('Salvataggio...', 'saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (DA.isSupabaseMode(activeCloudConfig)) {
        const res = await DA.saveGiornata(activeCloudConfig, activeDate, dayData);
        if (res.ok) {
          setSaveBadge('Salvato su Supabase', 'cloud');
          if (!knownDays.includes(activeDate)) {
            knownDays = [activeDate, ...knownDays].sort().reverse();
            renderHistorySelect();
          }
          return;
        }
        setSaveBadge('Locale (crea tabella giornate)', 'warn');
        return;
      }
      setSaveBadge('Salvato in locale', 'local');
      if (!knownDays.includes(activeDate)) {
        knownDays = [activeDate, ...knownDays].sort().reverse();
        renderHistorySelect();
      }
    }, 600);
  }

  async function refreshHistoryList() {
    const localDates = Object.keys(readLocalMap());
    let cloudDates = [];
    if (DA.isSupabaseMode(activeCloudConfig)) {
      const res = await DA.listGiornate(activeCloudConfig);
      if (res.ok && Array.isArray(res.data)) {
        cloudDates = res.data.map((r) => r.date).filter(Boolean);
      }
    }
    knownDays = Array.from(new Set([activeDate, ...cloudDates, ...localDates])).sort().reverse();
    renderHistorySelect();
  }

  function renderHistorySelect() {
    const sel = document.getElementById('gn-history');
    if (!sel) return;
    sel.innerHTML = knownDays
      .map((d) => `<option value="${esc(d)}" ${d === activeDate ? 'selected' : ''}>${esc(C.formatDateIT(d))}</option>`)
      .join('');
  }

  async function loadDate(iso) {
    activeDate = iso || C.offsetDate(0);
    const dateInput = document.getElementById('gn-date');
    if (dateInput) dateInput.value = activeDate;
    const printDate = document.getElementById('gn-print-date');
    if (printDate) printDate.textContent = C.formatDateIT(activeDate);

    setSaveBadge('Caricamento...', 'saving');
    const localMap = readLocalMap();
    let loaded = localMap[activeDate] ? normalizeDay(localMap[activeDate]) : null;
    let sourceTone = 'local';
    let sourceText = 'Locale';

    if (DA.isSupabaseMode(activeCloudConfig)) {
      const res = await DA.fetchGiornata(activeCloudConfig, activeDate);
      if (res.ok) {
        loaded = res.data?.data ? normalizeDay(res.data.data) : (loaded || emptyDay());
        writeLocalDay(activeDate, loaded);
        sourceTone = 'cloud';
        sourceText = res.data ? 'Sincronizzato (Supabase)' : 'Nuova giornata (Supabase)';
      } else {
        sourceTone = 'warn';
        sourceText = 'Locale (tabella giornate assente)';
      }
    }

    dayData = loaded || emptyDay();
    openState = computeDefaultOpen(dayData);
    setSaveBadge(sourceText, sourceTone);
    render();
    renderHistorySelect();
    loadMatchpoint(false);
  }

  // ==================== MATCHPOINT INTEGRATION ====================
  function normStr(v) {
    return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function bookingKey(b) {
    if (b?.id) return String(b.id);
    return `${b?.section || ''}|${normStr(b?.campo)}|${normStr(b?.orario)}|${normStr(b?.cliente)}`;
  }

  function findBookingRow(b) {
    const rows = Array.isArray(dayData[b.section]) ? dayData[b.section] : [];
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i] || {};
      if (r.mpId && String(r.mpId) === String(b.id)) {
        return { index: i, paidTotal: rowTotal(r) };
      }
      if (b.section !== 'lezioni') {
        const sameCampo = normStr(r.campo) === normStr(b.campo);
        const sameOrario = normStr(r.orario) === normStr(b.orario);
        const sameCliente = Boolean(normStr(b.cliente)) && normStr(r.cliente) === normStr(b.cliente);
        if (sameCampo && sameOrario && sameCliente) {
          return { index: i, paidTotal: rowTotal(r) };
        }
      }
    }
    return null;
  }

  function bookingToRow(b) {
    if (b.section === 'lezioni') {
      const label = b.coachName ? `Lezione (${b.coachName})` : (b.description || 'Lezione');
      return {
        desc: [label, b.campo, b.orario].filter(Boolean).join(' · '),
        cliente: b.cliente,
        ricevuta: '',
        mpId: b.id
      };
    }
    return {
      campo: b.campo,
      orario: b.orario,
      cliente: b.cliente,
      scontrino: '',
      mpId: b.id
    };
  }

  async function loadMatchpoint(refresh) {
    mpLoading = true;
    mpError = '';
    renderMatchpointPanel();
    const res = await DA.fetchMatchpointBookings(activeCloudConfig, activeDate, refresh);
    mpLoading = false;
    if (!res.ok) {
      mpBookings = [];
      mpError = res.error || 'MatchPoint non disponibile.';
      mpFetchedAt = '';
    } else {
      mpBookings = res.bookings || [];
      mpFetchedAt = res.fetchedAt || '';
    }
    renderMatchpointPanel();
  }

  function renderMatchpointPanel() {
    const listEl = document.getElementById('gn-mp-list');
    const countEl = document.getElementById('gn-mp-count');
    const metaEl = document.getElementById('gn-mp-meta');
    if (!listEl) return;

    const filtered = mpBookings.filter((b) => mpFilter === 'all' || b.section === mpFilter);
    if (countEl) countEl.textContent = String(mpBookings.length);
    if (metaEl) {
      if (mpLoading) metaEl.textContent = 'Aggiornamento...';
      else if (mpFetchedAt) {
        try {
          metaEl.textContent = `Agg. ${new Date(mpFetchedAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
        } catch (_) {
          metaEl.textContent = 'Live';
        }
      } else metaEl.textContent = '—';
    }

    document.querySelectorAll('[data-mp-filter]').forEach((btn) => {
      const active = btn.dataset.mpFilter === mpFilter;
      btn.className = active
        ? 'px-3 py-1.5 rounded-lg text-[11px] font-bold bg-[#0F2540] text-white cursor-pointer whitespace-nowrap'
        : 'px-3 py-1.5 rounded-lg text-[11px] font-bold bg-white border border-slate-200 text-slate-600 cursor-pointer whitespace-nowrap';
    });

    if (mpLoading) {
      listEl.innerHTML = `<p class="text-xs text-slate-500 py-4 text-center">Lettura prenotazioni da MatchPoint in corso...</p>`;
      return;
    }
    if (mpError) {
      listEl.innerHTML = `
        <div class="rounded-xl p-3.5 bg-[#F6F3EC] border border-slate-200/80 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <span>${esc(mpError)}</span>
          <span class="font-mono-code text-[10px] text-slate-500">Edge Function: matchpoint-bookings</span>
        </div>`;
      return;
    }
    if (!filtered.length) {
      listEl.innerHTML = `<p class="text-xs text-slate-400 py-4 text-center">Nessuna prenotazione MatchPoint per questa data${mpFilter !== 'all' ? ' / filtro' : ''}.</p>`;
      return;
    }

    listEl.innerHTML = filtered.map((b) => {
      const existing = findBookingRow(b);
      const isPrepaid = Boolean(dayData.mpPrepaid?.[bookingKey(b)]);
      const secMeta = SECTIONS.find((s) => s.key === b.section) || SECTIONS[0];
      const badgeCls = secMeta.badge;
      return `
        <div class="p-3 rounded-xl border ${existing ? 'bg-emerald-50/60 border-emerald-200' : isPrepaid ? 'bg-slate-50 border-slate-200' : 'bg-white border-slate-200/80'} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${badgeCls}">${esc(secMeta.short)}</span>
              <strong class="text-[#0F2540]">${esc(b.orario || '—')}</strong>
              <span class="text-slate-600">· ${esc(b.campo)}</span>
              ${b.allPaidMp ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">Pagata MP</span>` : ''}
              ${b.totalAmount > 0 ? `<span class="font-mono-code font-bold text-[#0F2540]">${esc(C.formatCurrency(b.totalAmount))}</span>` : ''}
            </div>
            <p class="text-slate-600 truncate">${esc(b.cliente)}</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            ${existing
              ? `<span class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold text-[11px]">✓ Inserita${existing.paidTotal > 0 ? ` (${esc(C.formatCurrency(existing.paidTotal))})` : ''}</span>`
              : `<button type="button" data-mp-import="${esc(b.id)}" class="btn-primary !min-h-8 !px-3 !py-1 !text-[11px]">+ Porta in ${esc(secMeta.short)}</button>`}
            <button type="button" data-mp-prepaid="${esc(b.id)}" class="btn-ghost !min-h-8 !px-2.5 !py-1 !text-[11px]">${isPrepaid ? 'Rimuovi prepag.' : 'Prepagata'}</button>
          </div>
        </div>`;
    }).join('');
  }

  function renderKpis() {
    const t = calcTotals(dayData);
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set('gn-kpi-tot', C.formatCurrency(t.tot));
    set('gn-kpi-cash', C.formatCurrency(t.by.cash));
    set('gn-kpi-sumup', C.formatCurrency(t.by.sumup));
    set('gn-kpi-nexi', C.formatCurrency(t.by.nexi));
    set('gn-kpi-altro', C.formatCurrency(t.by.altro));
    set('gn-kpi-usc', C.formatCurrency(t.usc));
    set('gn-cassa-cont', C.formatCurrency(t.cont));
    set('gn-cassa-totale', C.formatCurrency(t.totale));
    set('gn-cassa-lasciato', C.formatCurrency(t.lasciato));
  }

  function renderSections() {
    const container = document.getElementById('gn-sections');
    if (!container) return;

    container.innerHTML = SECTIONS.map((sec) => {
      const rows = dayData[sec.key] || [];
      const secTotal = rows.reduce((acc, r) => acc + rowTotal(r), 0);
      const isOpen = Boolean(openState[sec.key]);
      const colCount = sec.fields.length + PAY_META.length + 2;

      return `
        <details class="club-card overflow-hidden gn-section-card" data-gn-sec="${esc(sec.key)}" ${isOpen ? 'open' : ''}>
          <summary class="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none bg-[#F6F3EC]/55 hover:bg-[#F6F3EC] list-none">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${sec.badge}">${esc(sec.short)}</span>
              <span class="text-sm font-extrabold text-[#0F2540] truncate">${esc(sec.title)}</span>
              <span class="text-[11px] font-mono-code text-slate-500">(${rows.length})</span>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <span class="font-mono-code text-sm font-extrabold ${sec.isExpense ? 'text-rose-700' : 'text-[#0F2540]'}" data-gn-sectot="${esc(sec.key)}">${sec.isExpense && secTotal > 0 ? '-' : ''}${esc(C.formatCurrency(secTotal))}</span>
              <button type="button" data-gn-add="${esc(sec.key)}" class="${sec.isExpense ? 'px-3 py-1.5 rounded-lg bg-rose-700 text-white text-[11px] font-bold cursor-pointer' : 'btn-primary !min-h-8 !px-3 !py-1 !text-[11px]'}">+ Riga</button>
            </div>
          </summary>

          <div class="table-wrapper border-t border-slate-200/70">
            <table class="club-table responsive-stack-table">
              <thead>
                <tr>
                  ${sec.fields.map((f) => `<th>${esc(f.label)}</th>`).join('')}
                  ${PAY_META.map((p) => `<th class="text-right">${esc(p.label)} €</th>`).join('')}
                  <th class="text-right">Totale</th>
                  <th class="text-right no-print">Az.</th>
                </tr>
              </thead>
              <tbody>
                ${rows.length
                  ? rows.map((row, idx) => `
                      <tr>
                        ${sec.fields.map((f, fi) => {
                          const inputHtml = `<input type="text" data-gn-field="${esc(f.key)}" data-gn-sec="${esc(sec.key)}" data-gn-idx="${idx}" value="${esc(row[f.key] ?? '')}" ${f.list ? `list="${esc(f.list)}"` : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} class="club-input !min-h-9 !py-1.5 !px-2.5 !text-xs">`;
                          if (fi === 0) return `<th class="!min-w-[140px]">${inputHtml}</th>`;
                          return `<td data-label="${esc(f.label)}" class="!min-w-[115px]">${inputHtml}</td>`;
                        }).join('')}
                        ${PAY_META.map((p) => `
                          <td data-label="${esc(p.label)} €" class="!min-w-[92px]">
                            <input type="text" inputmode="decimal" data-gn-field="${esc(p.key)}" data-gn-sec="${esc(sec.key)}" data-gn-idx="${idx}" value="${esc(row[p.key] ?? '')}" placeholder="0" class="club-input !min-h-9 !py-1.5 !px-2 !text-xs font-mono-code text-right">
                          </td>`).join('')}
                        <td data-label="Totale" class="text-right font-mono-code font-extrabold ${sec.isExpense ? 'text-rose-700' : 'text-emerald-700'} whitespace-nowrap" data-gn-rowtot="${esc(sec.key)}-${idx}">${esc(C.formatCurrency(rowTotal(row)))}</td>
                        <td data-actions="true" class="text-right no-print">
                          <button type="button" data-gn-del="${esc(sec.key)}" data-gn-idx="${idx}" aria-label="Elimina riga" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-xs font-bold cursor-pointer">×</button>
                        </td>
                      </tr>`).join('')
                  : `<tr><td colspan="${colCount}" class="text-center py-5 text-xs text-slate-400">Nessuna voce registrata per ${esc(sec.short)}. Clicca <strong>+ Riga</strong> per iniziare.</td></tr>`}
              </tbody>
            </table>
          </div>
        </details>`;
    }).join('');
  }

  function renderCassaInputs() {
    const tEl = document.getElementById('gn-cassa-trovata');
    const pEl = document.getElementById('gn-cassa-portato');
    const nEl = document.getElementById('gn-note');
    if (tEl && document.activeElement !== tEl) tEl.value = dayData.cassa?.trovata ?? '';
    if (pEl && document.activeElement !== pEl) pEl.value = dayData.cassa?.portato ?? '';
    if (nEl && document.activeElement !== nEl) nEl.value = dayData.note ?? '';
  }

  function render() {
    renderSections();
    renderCassaInputs();
    renderKpis();
    renderMatchpointPanel();
  }

  function exportCsv() {
    const t = calcTotals(dayData);
    const lines = [
      ['Giornata', activeDate],
      ['Totale Incassi', t.tot.toFixed(2).replace('.', ',')],
      ['Totale Uscite', t.usc.toFixed(2).replace('.', ',')],
      ['Contanti Giornata', t.cont.toFixed(2).replace('.', ',')],
      ['Cassa Trovata', num(dayData.cassa?.trovata).toFixed(2).replace('.', ',')],
      ['Cassa Portata Via', num(dayData.cassa?.portato).toFixed(2).replace('.', ',')],
      ['Cassa Lasciata', t.lasciato.toFixed(2).replace('.', ',')],
      [],
      ['Sezione', 'Dettaglio 1', 'Dettaglio 2', 'Dettaglio 3', 'Dettaglio 4', 'Cash', 'SumUp', 'Nexi', 'Bonifico', 'Totale']
    ];
    SECTIONS.forEach((sec) => {
      (dayData[sec.key] || []).forEach((r) => {
        const d = [0, 1, 2, 3].map((i) => String(sec.fields[i] ? (r[sec.fields[i].key] ?? '') : '').replace(/;/g, ','));
        const pays = PAY_KEYS.map((k) => num(r[k]).toFixed(2).replace('.', ','));
        lines.push([sec.short, ...d, ...pays, rowTotal(r).toFixed(2).replace('.', ',')]);
      });
    });
    const blob = new Blob(['\uFEFF' + lines.map((l) => l.join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `giornaliera_${activeDate}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function mapPaymentToGnKey(method) {
    const norm = C.normalizePaymentMethod(method);
    if (norm === 'Cash') return 'cash';
    if (norm === 'SumUp (Carta)') return 'sumup';
    if (norm === 'Bonifico') return 'altro';
    return 'nexi';
  }

  function mapTxToGnSection(tx) {
    if (tx.tipo === 'Uscita') return 'uscite';
    const cat = String(tx.categoria || '').toLowerCase();
    const desc = String(tx.descrizione || '').toLowerCase();
    const sport = String(tx.sport || '').toLowerCase();
    if (/scuol|lezion|pacchett|retta|tesser|gift|palle|grip|nolo/.test(`${cat} ${desc}`)) return 'lezioni';
    if (/bar|caff|bistrot/.test(`${cat} ${desc}`)) return 'bar';
    if (sport.includes('tennis') || desc.includes('tennis')) return 'tennis';
    if (sport.includes('pickle') || desc.includes('pickle')) return 'pickle';
    return 'padel';
  }

  async function importFromPrimaNota() {
    const btn = document.getElementById('gn-import-pn');
    if (btn) btn.disabled = true;
    try {
      let txs = [];
      if (DA.isSupabaseMode(activeCloudConfig)) {
        const res = await DA.fetchTransactions(activeCloudConfig);
        if (res.ok && Array.isArray(res.data)) {
          txs = res.data;
        }
      }
      if (!txs.length) {
        try {
          const raw = localStorage.getItem(C.STORAGE_KEY_SUITE);
          const parsed = raw ? JSON.parse(raw) : null;
          if (Array.isArray(parsed?.transactions)) txs = parsed.transactions;
        } catch (_) {
          /* ignore */
        }
      }

      const dayTxs = txs.filter((t) => String(t.data || '').slice(0, 10) === activeDate);
      if (!dayTxs.length) {
        setSaveBadge(`Nessun movimento Prima Nota per il ${C.formatDateIT(activeDate)}`, 'local');
        return;
      }

      // Collect existing txIds across all sections to prevent any duplicate imports
      const existingIds = new Set();
      SECTIONS.forEach((sec) => {
        (dayData[sec.key] || []).forEach((r) => {
          if (r?.txId) existingIds.add(String(r.txId));
        });
      });

      let added = 0;
      let skipped = 0;
      dayTxs.forEach((tx) => {
        if (existingIds.has(String(tx.id))) {
          skipped += 1;
          return;
        }
        const secKey = mapTxToGnSection(tx);
        const payKey = mapPaymentToGnKey(tx.metodo);
        const amt = (Number(tx.importo) || 0).toFixed(2).replace('.', ',');
        const label = String(tx.descrizione || tx.categoria || 'Movimento Prima Nota').trim();

        let row;
        if (secKey === 'uscite') {
          row = { desc: label, [payKey]: amt, txId: tx.id };
        } else if (secKey === 'lezioni') {
          row = { desc: label, cliente: '', ricevuta: 'Prima Nota', [payKey]: amt, txId: tx.id };
        } else if (secKey === 'bar') {
          row = { desc: label, scontrini: '', [payKey]: amt, txId: tx.id };
        } else {
          row = { campo: tx.sport || '', orario: '', cliente: label, scontrino: 'Prima Nota', [payKey]: amt, txId: tx.id };
        }

        if (!Array.isArray(dayData[secKey])) dayData[secKey] = [];
        dayData[secKey].push(row);
        existingIds.add(String(tx.id));
        openState[secKey] = true;
        added += 1;
      });

      if (added > 0) {
        render();
        scheduleSave();
        setSaveBadge(`Importati ${added} da Prima Nota${skipped ? ` (${skipped} già presenti)` : ''}`, 'cloud');
      } else {
        setSaveBadge(`Prima Nota già allineata (${skipped} già presenti)`, 'cloud');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function bindEvents() {
    if (initialized) return;
    initialized = true;

    document.getElementById('gn-prev-day')?.addEventListener('click', () => loadDate(shiftIso(activeDate, -1)));
    document.getElementById('gn-next-day')?.addEventListener('click', () => loadDate(shiftIso(activeDate, 1)));
    document.getElementById('gn-today')?.addEventListener('click', () => loadDate(C.offsetDate(0)));
    document.getElementById('gn-date')?.addEventListener('change', (e) => {
      if (e.target.value) loadDate(e.target.value);
    });
    document.getElementById('gn-history')?.addEventListener('change', (e) => {
      if (e.target.value) loadDate(e.target.value);
    });
    document.getElementById('gn-import-pn')?.addEventListener('click', importFromPrimaNota);
    document.getElementById('gn-export-csv')?.addEventListener('click', exportCsv);
    document.getElementById('gn-print')?.addEventListener('click', () => window.print());

    // MatchPoint panel events
    document.getElementById('gn-mp-refresh')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      loadMatchpoint(true);
    });
    document.getElementById('gn-mp-filters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mp-filter]');
      if (!btn) return;
      mpFilter = btn.dataset.mpFilter || 'all';
      renderMatchpointPanel();
    });
    document.getElementById('gn-mp-list')?.addEventListener('click', (e) => {
      const impBtn = e.target.closest('[data-mp-import]');
      if (impBtn) {
        const b = mpBookings.find((x) => String(x.id) === String(impBtn.dataset.mpImport));
        if (!b || findBookingRow(b)) return;
        if (!Array.isArray(dayData[b.section])) dayData[b.section] = [];
        dayData[b.section].push(bookingToRow(b));
        openState[b.section] = true;
        render();
        scheduleSave();
        return;
      }
      const ppBtn = e.target.closest('[data-mp-prepaid]');
      if (ppBtn) {
        const b = mpBookings.find((x) => String(x.id) === String(ppBtn.dataset.mpPrepaid));
        if (!b) return;
        const key = bookingKey(b);
        if (!dayData.mpPrepaid || typeof dayData.mpPrepaid !== 'object') dayData.mpPrepaid = {};
        if (dayData.mpPrepaid[key]) delete dayData.mpPrepaid[key];
        else dayData.mpPrepaid[key] = true;
        renderMatchpointPanel();
        scheduleSave();
      }
    });

    // Cassa & note inputs
    document.getElementById('gn-cassa-trovata')?.addEventListener('input', (e) => {
      dayData.cassa.trovata = e.target.value;
      renderKpis();
      scheduleSave();
    });
    document.getElementById('gn-cassa-portato')?.addEventListener('input', (e) => {
      dayData.cassa.portato = e.target.value;
      renderKpis();
      scheduleSave();
    });
    document.getElementById('gn-note')?.addEventListener('input', (e) => {
      dayData.note = e.target.value;
      scheduleSave();
    });

    // Event delegation inside sections container
    const secBox = document.getElementById('gn-sections');
    if (secBox) {
      secBox.addEventListener('click', (e) => {
        const addBtn = e.target.closest('[data-gn-add]');
        if (addBtn) {
          e.preventDefault();
          e.stopPropagation();
          const key = addBtn.dataset.gnAdd;
          if (!Array.isArray(dayData[key])) dayData[key] = [];
          dayData[key].push({});
          openState[key] = true;
          render();
          scheduleSave();
          return;
        }
        const delBtn = e.target.closest('[data-gn-del]');
        if (delBtn) {
          const key = delBtn.dataset.gnDel;
          const idx = Number(delBtn.dataset.gnIdx);
          if (Array.isArray(dayData[key])) {
            dayData[key].splice(idx, 1);
            render();
            scheduleSave();
          }
        }
      });

      secBox.addEventListener('toggle', (e) => {
        const details = e.target;
        if (details?.dataset?.gnSec) {
          openState[details.dataset.gnSec] = details.open;
        }
      }, true);

      secBox.addEventListener('input', (e) => {
        const inp = e.target;
        const secKey = inp?.dataset?.gnSec;
        const field = inp?.dataset?.gnField;
        const idx = Number(inp?.dataset?.gnIdx);
        if (!secKey || !field || !Number.isInteger(idx)) return;
        if (!dayData[secKey]?.[idx]) return;
        dayData[secKey][idx][field] = inp.value;

        // Live update row & section totals without re-rendering (keeps input focus smooth!)
        const rt = document.querySelector(`[data-gn-rowtot="${secKey}-${idx}"]`);
        if (rt) rt.textContent = C.formatCurrency(rowTotal(dayData[secKey][idx]));
        const st = document.querySelector(`[data-gn-sectot="${secKey}"]`);
        if (st) {
          const isExp = secKey === 'uscite';
          const tot = dayData[secKey].reduce((acc, r) => acc + rowTotal(r), 0);
          st.textContent = `${isExp && tot > 0 ? '-' : ''}${C.formatCurrency(tot)}`;
        }
        renderKpis();
        scheduleSave();
      });
    }
  }

  async function onShow(cloudConfig) {
    activeCloudConfig = cloudConfig;
    bindEvents();
    await loadDate(activeDate);
    await refreshHistoryList();
  }

  window.GiornalieraModule = {
    onShow,
    calcTotals
  };
})();
