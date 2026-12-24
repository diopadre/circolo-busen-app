/* ClubManager Pro Suite v2.0 — Supabase DataAdapter (Auth + Full CRUD + Atomic RPC + Realtime) */
(function () {
  'use strict';

  const C = window.ClubConfig;

  let sbClient = null;
  let sbClientKey = '';
  let realtimeChannel = null;
  let pollTimer = null;
  let currentRealtimeStatus = 'offline'; // 'live' | 'polling' | 'offline'

  function getConfig(cloudConfig) {
    return {
      provider: cloudConfig?.provider || 'supabase',
      clubId: String(cloudConfig?.clubId || C.DEFAULT_CLUB_ID).trim() || C.DEFAULT_CLUB_ID,
      supabaseUrl: String(cloudConfig?.supabaseUrl || C.DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, ''),
      supabaseKey: String(cloudConfig?.supabaseAnonKey || C.DEFAULT_SUPABASE_KEY).trim(),
      realtime: cloudConfig?.realtime !== false
    };
  }

  function isSupabaseMode(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    return (
      cfg.provider === 'supabase' &&
      Boolean(cfg.supabaseUrl) &&
      Boolean(cfg.supabaseKey) &&
      !C.isSecretKey(cfg.supabaseKey) &&
      typeof window.supabase !== 'undefined' &&
      typeof window.supabase.createClient === 'function'
    );
  }

  function getClient(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    if (C.isSecretKey(cfg.supabaseKey)) {
      throw new Error('Chiave segreta (sb_secret / service_role) bloccata nel frontend per sicurezza. Usa solo la Publishable Key.');
    }
    if (!isSupabaseMode(cfg)) return null;
    const signature = `${cfg.supabaseUrl}::${cfg.supabaseKey}`;
    if (!sbClient || sbClientKey !== signature) {
      sbClient = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storageKey: 'circolo_busen_sb_auth'
        },
        realtime: {
          params: { eventsPerSecond: 5 }
        }
      });
      sbClientKey = signature;
    }
    return sbClient;
  }

  function resetClient() {
    teardownRealtime();
    sbClient = null;
    sbClientKey = '';
  }

  // ==================== ROW MAPPERS (Exact verified live schema) ====================
  function mapMatchFromDb(row) {
    const slots = C.normalizeSlots(row.slots);
    const filled = slots.filter(Boolean).length;
    const status = row.status === 'CLOSED' || filled >= 4 ? 'CLOSED' : 'OPEN';
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      code: row.code || 'MAT-000',
      sport: row.sport || 'Padel',
      court: row.court || 'Campo Padel 1',
      cover: row.cover || 'Indoor',
      surface: row.surface || '',
      date: row.match_date || C.offsetDate(0),
      time: row.match_time || '19:30',
      level: row.level || 'Open',
      fee: Number(row.fee) || 0,
      paymentMethod: C.normalizePaymentMethod(row.payment_method),
      slots,
      waitlist: C.normalizeWaitlist(row.waitlist),
      status,
      courtBooked: Boolean(row.court_booked || status === 'CLOSED'),
      cashedIn: Boolean(row.cashed_in),
      updated_at: row.updated_at || ''
    };
  }

  function mapMatchToDb(m, clubId) {
    const slots = C.normalizeSlots(m.slots);
    const filled = slots.filter(Boolean).length;
    const status = m.status === 'CLOSED' || filled >= 4 ? 'CLOSED' : 'OPEN';
    return {
      id: m.id,
      club_id: m.club_id || clubId || C.DEFAULT_CLUB_ID,
      code: m.code,
      sport: m.sport,
      court: m.court,
      cover: m.cover,
      surface: m.surface || '',
      match_date: m.date,
      match_time: m.time,
      level: m.level,
      fee: Number(m.fee) || 0,
      payment_method: C.normalizePaymentMethod(m.paymentMethod),
      slots,
      waitlist: C.normalizeWaitlist(m.waitlist),
      status,
      court_booked: Boolean(m.courtBooked || status === 'CLOSED'),
      cashed_in: Boolean(m.cashedIn),
      updated_at: new Date().toISOString()
    };
  }

  function mapBookingFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      court: row.court,
      date: row.booking_date,
      slotLabel: row.slot_label || '',
      sourceType: row.source_type || 'manual',
      sourceId: row.source_id || '',
      created_at: row.created_at || ''
    };
  }

  function mapBookingToDb(b, clubId) {
    return {
      id: b.id,
      club_id: b.club_id || clubId || C.DEFAULT_CLUB_ID,
      court: b.court,
      booking_date: b.date,
      slot_label: b.slotLabel || '',
      source_type: b.sourceType || 'maintenance',
      source_id: b.sourceId || b.id
    };
  }

  function mapMemberFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      name: row.name || '',
      phone: row.phone || '',
      email: row.email || '',
      age: row.age || '',
      gender: row.gender || '',
      sport: row.sport || 'Padel',
      level: row.level || '',
      preferredSide: row.preferred_side || '',
      preferredSlot: row.preferred_slot || '',
      matchesPlayed: Number(row.matches_played) || 0,
      topPartners: Array.isArray(row.top_partners) ? row.top_partners : [],
      certExpiry: row.cert_expiry || '',
      feeStatus: row.fee_status || 'Da Pagare',
      active: row.active !== false
    };
  }

  function mapMemberToDb(m, clubId) {
    return {
      id: m.id,
      club_id: m.club_id || clubId || C.DEFAULT_CLUB_ID,
      name: m.name,
      phone: m.phone || '',
      email: m.email || '',
      age: String(m.age ?? '').trim(),
      gender: String(m.gender ?? '').trim(),
      sport: m.sport || 'Padel',
      level: m.level || '',
      preferred_side: String(m.preferredSide ?? '').trim(),
      preferred_slot: String(m.preferredSlot ?? '').trim(),
      matches_played: Number(m.matchesPlayed) || 0,
      top_partners: Array.isArray(m.topPartners) ? m.topPartners : [],
      cert_expiry: m.certExpiry || null,
      fee_status: m.feeStatus || 'Da Pagare',
      active: m.active !== false
    };
  }

  function mapCourseFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      name: row.name || '',
      sport: row.sport || 'Padel',
      coach: row.coach || '',
      court: row.court || 'Campo Padel 1',
      day: row.day_of_week || 'Lun',
      time: row.time_range || '',
      capacity: Number(row.capacity) || 4
    };
  }

  function mapCourseToDb(c, clubId) {
    return {
      id: c.id,
      club_id: c.club_id || clubId || C.DEFAULT_CLUB_ID,
      name: c.name,
      sport: c.sport,
      coach: c.coach || '',
      court: c.court,
      day_of_week: c.day,
      time_range: c.time,
      capacity: Number(c.capacity) || 4
    };
  }

  function mapStudentFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      courseId: row.course_id || '',
      name: row.name || '',
      phone: row.phone || '',
      sport: row.sport || 'Padel',
      parent: row.parent_name || '',
      parentPhone: row.parent_phone || '',
      certExpiry: row.cert_expiry || '',
      fee: Number(row.fee) || 0,
      feeStatus: row.fee_status || 'Da Pagare',
      attendance: Number(row.attendance) || 0
    };
  }

  function mapStudentToDb(s, clubId) {
    return {
      id: s.id,
      club_id: s.club_id || clubId || C.DEFAULT_CLUB_ID,
      course_id: s.courseId || null,
      name: s.name,
      phone: s.phone || '',
      sport: s.sport || 'Padel',
      parent_name: s.parent || '',
      parent_phone: s.parentPhone || '',
      cert_expiry: s.certExpiry || null,
      fee: Number(s.fee) || 0,
      fee_status: s.feeStatus || 'Da Pagare',
      attendance: Number(s.attendance) || 0
    };
  }

  function mapTxFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      data: row.tx_date || C.offsetDate(0),
      tipo: row.tipo === 'Uscita' ? 'Uscita' : 'Entrata',
      categoria: row.categoria || 'Altro',
      sport: row.sport || 'Generale / Circolo',
      descrizione: row.descrizione || '',
      metodo: C.normalizePaymentMethod(row.metodo),
      importo: Number(row.importo) || 0,
      created_at: row.created_at || ''
    };
  }

  function mapTxToDb(t, clubId) {
    return {
      id: t.id,
      club_id: t.club_id || clubId || C.DEFAULT_CLUB_ID,
      tx_date: t.data || C.offsetDate(0),
      tipo: t.tipo === 'Uscita' ? 'Uscita' : 'Entrata',
      categoria: t.categoria || 'Altro',
      sport: t.sport || 'Generale / Circolo',
      descrizione: t.descrizione || '',
      metodo: C.normalizePaymentMethod(t.metodo),
      importo: Number(t.importo) || 0
    };
  }

  // ==================== AUTH (Supabase Auth Email + Password) ====================
  async function getSession(cloudConfig) {
    const client = getClient(cloudConfig);
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) return null;
    return data?.session || null;
  }

  async function fetchUserProfile(cloudConfig, user) {
    if (!user) return null;
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    // Trust app_metadata (server-controlled), NEVER user_metadata for RBAC
    const appMetaRole = C.ROLE_PERMISSIONS[user.app_metadata?.role] ? user.app_metadata.role : null;
    let role = appMetaRole || 'player';
    let fullName = user.email ? user.email.split('@')[0] : 'Utente';
    let clubId = cfg.clubId;

    if (client) {
      try {
        const { data, error } = await client
          .from('profiles')
          .select('id, club_id, full_name, role')
          .eq('id', user.id)
          .maybeSingle();
        if (!error && data) {
          if (C.ROLE_PERMISSIONS[data.role]) role = data.role;
          if (data.full_name) fullName = data.full_name;
          if (data.club_id) clubId = data.club_id;
        }
      } catch (_) {
        /* keep safe default */
      }
    }

    return {
      userId: user.id,
      email: user.email || '',
      name: fullName,
      role,
      club_id: clubId
    };
  }

  async function signIn(cloudConfig, email, password) {
    const client = getClient(cloudConfig);
    if (!client) return { ok: false, error: 'Supabase non configurato.' };
    const { data, error } = await client.auth.signInWithPassword({
      email: String(email || '').trim(),
      password: String(password || '')
    });
    if (error) return { ok: false, error: translateAuthError(error.message) };
    const profile = await fetchUserProfile(cloudConfig, data.user);
    return { ok: true, session: data.session, profile };
  }

  async function signUp(cloudConfig, email, password, fullName, clubId) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, error: 'Supabase non configurato.' };
    const cleanEmail = String(email || '').trim();
    const cleanName = String(fullName || '').trim() || cleanEmail.split('@')[0];
    const targetClub = String(clubId || cfg.clubId).trim() || C.DEFAULT_CLUB_ID;

    const { data, error } = await client.auth.signUp({
      email: cleanEmail,
      password: String(password || ''),
      options: {
        data: { full_name: cleanName }
      }
    });
    if (error) return { ok: false, error: translateAuthError(error.message) };

    // If session returned immediately (email confirmation disabled), create non-privileged profile row
    if (data.session && data.user) {
      try {
        await client.from('profiles').upsert({
          id: data.user.id,
          club_id: targetClub,
          full_name: cleanName,
          role: 'player'
        }, { onConflict: 'id' });
      } catch (_) {
        /* RLS may restrict profile creation to SQL trigger/admin */
      }
      const profile = await fetchUserProfile(cfg, data.user);
      return { ok: true, needsConfirmation: false, session: data.session, profile };
    }

    return { ok: true, needsConfirmation: true, user: data.user };
  }

  async function resetPassword(cloudConfig, email) {
    const client = getClient(cloudConfig);
    if (!client) return { ok: false, error: 'Supabase non configurato.' };
    const redirectTo = window.location.origin + window.location.pathname;
    const { error } = await client.auth.resetPasswordForEmail(String(email || '').trim(), { redirectTo });
    if (error) return { ok: false, error: translateAuthError(error.message) };
    return { ok: true };
  }

  async function signOut(cloudConfig) {
    const client = getClient(cloudConfig);
    if (!client) return;
    await client.auth.signOut();
  }

  function onAuthStateChange(cloudConfig, callback) {
    const client = getClient(cloudConfig);
    if (!client) return () => {};
    const { data } = client.auth.onAuthStateChange((event, session) => {
      callback(event, session);
    });
    return () => data?.subscription?.unsubscribe?.();
  }

  function translateAuthError(msg) {
    const m = String(msg || '').toLowerCase();
    if (m.includes('invalid login credentials')) return 'Email o password non corretti.';
    if (m.includes('email not confirmed')) return 'Conferma prima l\'indirizzo email dalla casella di posta.';
    if (m.includes('user already registered')) return 'Esiste già un account con questa email. Prova ad accedere.';
    if (m.includes('password should be at least')) return 'La password deve avere almeno 6 caratteri.';
    if (m.includes('rate limit') || m.includes('too many requests')) return 'Troppi tentativi ravvicinati. Attendi un minuto.';
    return msg || 'Errore di autenticazione.';
  }

  // ==================== CONNECTION TEST ====================
  async function testConnection(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    if (C.isSecretKey(cfg.supabaseKey)) {
      return { ok: false, message: 'Rifiutata: chiave segreta rilevata! Usa solo sb_publishable_...' };
    }
    if (!isSupabaseMode(cfg)) {
      return { ok: true, message: 'Modalità locale (offline) attiva.' };
    }
    try {
      const client = getClient(cfg);
      const { data, error } = await client
        .from('courts')
        .select('id')
        .eq('club_id', cfg.clubId);
      if (error) return { ok: false, message: `Errore Supabase: ${error.message}` };
      return {
        ok: true,
        message: `Connesso a Supabase (${cfg.clubId}) · ${(data || []).length} campi rilevati.`
      };
    } catch (e) {
      return { ok: false, message: `Errore di rete: ${e.message}` };
    }
  }

  // ==================== CRUD OPERATIONS ====================
  async function fetchMatches(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('matches')
      .select('id,club_id,code,sport,court,cover,surface,match_date,match_time,level,fee,payment_method,slots,waitlist,status,court_booked,cashed_in,updated_at')
      .eq('club_id', cfg.clubId)
      .order('match_date', { ascending: true })
      .order('match_time', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapMatchFromDb) };
  }

  async function fetchMatchById(cloudConfig, matchId, clubIdOverride) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client || !matchId) return { ok: false, data: null };
    const clubId = clubIdOverride || cfg.clubId;
    const { data, error } = await client
      .from('matches')
      .select('id,club_id,code,sport,court,cover,surface,match_date,match_time,level,fee,payment_method,slots,waitlist,status,court_booked,cashed_in,updated_at')
      .eq('club_id', clubId)
      .eq('id', matchId)
      .maybeSingle();
    if (error) return { ok: false, error: error.message, data: null };
    return { ok: true, data: data ? mapMatchFromDb(data) : null };
  }

  async function upsertMatch(cloudConfig, match) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const payload = mapMatchToDb(match, cfg.clubId);
    const { data, error } = await client
      .from('matches')
      .upsert(payload, { onConflict: 'id' })
      .select()
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: data ? mapMatchFromDb(data) : match };
  }

  async function deleteMatch(cloudConfig, matchId) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('matches').delete().eq('id', matchId).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    await deleteCourtBookingBySource(cfg, 'match', matchId);
    return { ok: true };
  }

  // Ensures a single idempotent court_bookings row exists when a match reaches 4/4
  async function ensureMatchCourtBooking(cloudConfig, match) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client || !match || !match.courtBooked) return { ok: true };
    const { data: existing } = await client
      .from('court_bookings')
      .select('id')
      .eq('club_id', match.club_id || cfg.clubId)
      .eq('source_type', 'match')
      .eq('source_id', match.id)
      .limit(1);
    if (Array.isArray(existing) && existing.length > 0) {
      return { ok: true, alreadyExists: true };
    }
    const booking = {
      id: `bk_match_${match.id}`,
      club_id: match.club_id || cfg.clubId,
      court: match.court,
      booking_date: match.date,
      slot_label: `${match.time} · ${match.code} (4/4)`,
      source_type: 'match',
      source_id: match.id
    };
    const { error } = await client.from('court_bookings').upsert(booking, { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true, created: true };
  }

  async function joinMatchAtomic(cloudConfig, match, playerName, playerPhone) {
    const cfg = getConfig(cloudConfig);
    const cleanName = String(playerName || '').trim();
    const cleanPhone = String(playerPhone || '').trim();
    if (!cleanName) return { ok: false, error: 'Inserisci il tuo nome.' };
    if (!match) return { ok: false, error: 'Partita non trovata.' };

    const client = getClient(cfg);
    if (client) {
      const targetClub = match.club_id || cfg.clubId;
      const { data, error } = await client.rpc('join_match_atomic', {
        p_club_id: targetClub,
        p_match_id: match.id,
        p_player_name: cleanName,
        p_player_phone: cleanPhone
      });

      if (!error && data) {
        if (data.ok === false) {
          const code = data.error || 'JOIN_FAILED';
          if (code === 'DUPLICATE_PLAYER') {
            return { ok: false, error: 'Sei già iscritto a questa partita!' };
          }
          if (code === 'MATCH_NOT_FOUND') {
            return { ok: false, error: 'Partita non trovata su cloud.' };
          }
          return { ok: false, error: `Errore iscrizione: ${code}` };
        }
        // Fetch fresh match state after atomic join
        const freshRes = await fetchMatchById(cfg, match.id, targetClub);
        const freshMatch = freshRes.data || match;
        const justClosed =
          Boolean(data.just_closed || data.justClosed) ||
          (match.status !== 'CLOSED' && freshMatch.status === 'CLOSED');
        if (freshMatch.status === 'CLOSED' || freshMatch.courtBooked) {
          await ensureMatchCourtBooking(cfg, freshMatch);
        }
        return {
          ok: true,
          queue: data.queue || (data.waitlisted ? 'waitlist' : 'slot'),
          justClosed,
          match: freshMatch,
          raw: data
        };
      }
      // If RPC genuinely failed with an error, return it instead of silently desyncing in Supabase mode
      if (error) {
        return { ok: false, error: `Impossibile completare l'iscrizione: ${error.message}` };
      }
    }

    // Local/Offline atomic simulation (with anti-duplicate, 4/4 auto-lock, 5th+ waitlist)
    const lower = cleanName.toLowerCase();
    const inSlots = C.normalizeSlots(match.slots).some((s) => s && s.name.toLowerCase() === lower);
    const inWait = C.normalizeWaitlist(match.waitlist).some((w) => w.name.toLowerCase() === lower);
    if (inSlots || inWait) {
      return { ok: false, error: 'Sei già iscritto a questa partita!' };
    }

    const updated = {
      ...match,
      slots: C.normalizeSlots(match.slots),
      waitlist: C.normalizeWaitlist(match.waitlist)
    };
    const wasOpen = updated.status !== 'CLOSED';
    const emptyIdx = updated.slots.findIndex((s) => !s);
    let queue = 'slot';
    if (emptyIdx !== -1) {
      updated.slots[emptyIdx] = { name: cleanName, phone: cleanPhone, joined_at: new Date().toISOString() };
      const filled = updated.slots.filter(Boolean).length;
      updated.status = filled >= 4 ? 'CLOSED' : 'OPEN';
      updated.courtBooked = filled >= 4;
    } else {
      queue = 'waitlist';
      updated.waitlist.push({ name: cleanName, phone: cleanPhone, joined_at: new Date().toISOString() });
    }
    return {
      ok: true,
      local: true,
      queue,
      justClosed: wasOpen && updated.status === 'CLOSED',
      match: updated
    };
  }

  async function fetchCourtBookings(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('court_bookings')
      .select('id,club_id,court,booking_date,slot_label,source_type,source_id,created_at')
      .eq('club_id', cfg.clubId)
      .order('booking_date', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapBookingFromDb) };
  }

  async function upsertCourtBooking(cloudConfig, booking) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('court_bookings')
      .upsert(mapBookingToDb(booking, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deleteCourtBooking(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('court_bookings').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deleteCourtBookingBySource(cloudConfig, sourceType, sourceId) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('court_bookings')
      .delete()
      .eq('club_id', cfg.clubId)
      .eq('source_type', sourceType)
      .eq('source_id', sourceId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function fetchMembers(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('members')
      .select('id,club_id,name,phone,email,age,gender,sport,level,preferred_side,preferred_slot,matches_played,top_partners,cert_expiry,fee_status,active,created_at')
      .eq('club_id', cfg.clubId)
      .order('name', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapMemberFromDb) };
  }

  async function upsertMember(cloudConfig, member) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('members')
      .upsert(mapMemberToDb(member, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function upsertMembersBatch(cloudConfig, members) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true, count: (members || []).length };
    const list = Array.isArray(members) ? members : [];
    const CHUNK = 100;
    for (let i = 0; i < list.length; i += CHUNK) {
      const slice = list.slice(i, i + CHUNK).map((m) => mapMemberToDb(m, cfg.clubId));
      const { error } = await client.from('members').upsert(slice, { onConflict: 'id' });
      if (error) return { ok: false, error: error.message, inserted: i };
    }
    return { ok: true, count: list.length };
  }

  async function deleteMember(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('members').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function fetchCourses(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('school_courses')
      .select('id,club_id,name,sport,coach,court,day_of_week,time_range,capacity')
      .eq('club_id', cfg.clubId)
      .order('time_range', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapCourseFromDb) };
  }

  async function upsertCourse(cloudConfig, course) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('school_courses')
      .upsert(mapCourseToDb(course, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deleteCourse(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('school_courses').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function fetchStudents(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('school_students')
      .select('id,club_id,course_id,name,phone,sport,parent_name,parent_phone,cert_expiry,fee,fee_status,attendance')
      .eq('club_id', cfg.clubId)
      .order('name', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapStudentFromDb) };
  }

  async function upsertStudent(cloudConfig, student) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('school_students')
      .upsert(mapStudentToDb(student, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deleteStudent(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('school_students').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function fetchTransactions(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('transactions')
      .select('id,club_id,tx_date,tipo,categoria,sport,descrizione,metodo,importo,created_at')
      .eq('club_id', cfg.clubId)
      .order('tx_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapTxFromDb) };
  }

  async function upsertTransaction(cloudConfig, tx) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('transactions')
      .upsert(mapTxToDb(tx, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deleteTransaction(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('transactions').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  function mapPackageFromDb(row) {
    return {
      id: row.id,
      club_id: row.club_id || C.DEFAULT_CLUB_ID,
      clientName: row.client_name || '',
      clientPhone: row.client_phone || '',
      sport: row.sport || 'Tennis',
      packageKey: row.package_key || '',
      packageName: row.package_name || '',
      totalLessons: Math.max(1, Number(row.total_lessons) || 1),
      usedLessons: Math.max(0, Number(row.used_lessons) || 0),
      price: Number(row.price) || 0,
      paymentMethod: C.normalizePaymentMethod(row.payment_method),
      coach: row.coach || '',
      purchasedAt: row.purchased_at || C.offsetDate(0),
      history: Array.isArray(row.history) ? row.history : [],
      notes: row.notes || ''
    };
  }

  function mapPackageToDb(p, clubId) {
    return {
      id: p.id,
      club_id: p.club_id || clubId || C.DEFAULT_CLUB_ID,
      client_name: p.clientName,
      client_phone: p.clientPhone || '',
      sport: p.sport || 'Tennis',
      package_key: p.packageKey || 'custom',
      package_name: p.packageName,
      total_lessons: Math.max(1, Number(p.totalLessons) || 1),
      used_lessons: Math.max(0, Number(p.usedLessons) || 0),
      price: Number(p.price) || 0,
      payment_method: C.normalizePaymentMethod(p.paymentMethod),
      coach: p.coach || '',
      purchased_at: p.purchasedAt || C.offsetDate(0),
      history: Array.isArray(p.history) ? p.history : [],
      notes: p.notes || ''
    };
  }

  async function fetchPackages(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('school_packages')
      .select('id,club_id,client_name,client_phone,sport,package_key,package_name,total_lessons,used_lessons,price,payment_method,coach,purchased_at,history,notes,created_at')
      .eq('club_id', cfg.clubId)
      .order('created_at', { ascending: false });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: (data || []).map(mapPackageFromDb) };
  }

  async function upsertPackage(cloudConfig, pkg) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client
      .from('school_packages')
      .upsert(mapPackageToDb(pkg, cfg.clubId), { onConflict: 'id' });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function deletePackage(cloudConfig, id) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    const { error } = await client.from('school_packages').delete().eq('id', id).eq('club_id', cfg.clubId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function pullAll(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    if (!isSupabaseMode(cfg)) return { ok: false, reason: 'local' };
    const results = await Promise.allSettled([
      fetchMatches(cfg),
      fetchCourtBookings(cfg),
      fetchMembers(cfg),
      fetchCourses(cfg),
      fetchStudents(cfg),
      fetchTransactions(cfg),
      fetchPackages(cfg)
    ]);

    const errors = [];
    const pick = (idx, label) => {
      const r = results[idx];
      if (r.status === 'fulfilled' && r.value.ok) return r.value.data;
      errors.push(`${label}: ${r.status === 'fulfilled' ? r.value.error : r.reason?.message}`);
      return null;
    };

    return {
      ok: errors.length < 7,
      errors,
      matches: pick(0, 'matches'),
      courtBookings: pick(1, 'court_bookings'),
      members: pick(2, 'members'),
      courses: pick(3, 'school_courses'),
      students: pick(4, 'school_students'),
      transactions: pick(5, 'transactions'),
      packages: pick(6, 'school_packages')
    };
  }

  // ==================== REALTIME + POLLING FALLBACK ====================
  function teardownRealtime() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (realtimeChannel && sbClient) {
      try {
        sbClient.removeChannel(realtimeChannel);
      } catch (_) {
        /* ignore */
      }
    }
    realtimeChannel = null;
    currentRealtimeStatus = 'offline';
  }

  function startPollingFallback(onUpdate, onStatusChange) {
    if (pollTimer) return;
    currentRealtimeStatus = 'polling';
    onStatusChange?.('polling');
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        onUpdate('poll');
      }
    }, 15000);
  }

  function subscribeRealtime(cloudConfig, onUpdate, onStatusChange) {
    teardownRealtime();
    const cfg = getConfig(cloudConfig);
    if (!isSupabaseMode(cfg)) {
      currentRealtimeStatus = 'offline';
      onStatusChange?.('offline');
      return;
    }
    if (!cfg.realtime) {
      startPollingFallback(onUpdate, onStatusChange);
      return;
    }
    const client = getClient(cfg);
    if (!client) {
      onStatusChange?.('offline');
      return;
    }

    const filter = `club_id=eq.${cfg.clubId}`;
    realtimeChannel = client
      .channel(`circolo-${cfg.clubId}-${Date.now().toString(36)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches', filter }, () => {
        onUpdate('matches');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'court_bookings', filter }, () => {
        onUpdate('court_bookings');
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          currentRealtimeStatus = 'live';
          onStatusChange?.('live');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          startPollingFallback(onUpdate, onStatusChange);
        }
      });
  }

  function getRealtimeStatus() {
    return currentRealtimeStatus;
  }

  // ==================== GIORNALIERA (public.giornate) ====================
  async function fetchGiornata(cloudConfig, isoDate) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, reason: 'local', data: null };
    try {
      const { data, error } = await client
        .from('giornate')
        .select('date, data, updated_at')
        .eq('date', isoDate)
        .maybeSingle();
      if (error) return { ok: false, error: error.message, data: null };
      return { ok: true, data: data || null };
    } catch (e) {
      return { ok: false, error: e.message, data: null };
    }
  }

  async function saveGiornata(cloudConfig, isoDate, dataObj) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: true, local: true };
    try {
      const { error } = await client
        .from('giornate')
        .upsert(
          {
            date: isoDate,
            data: dataObj || {},
            updated_at: new Date().toISOString()
          },
          { onConflict: 'date' }
        );
      if (error) return { ok: false, error: error.message };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async function listGiornate(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, reason: 'local', data: [] };
    try {
      const { data, error } = await client
        .from('giornate')
        .select('date, updated_at')
        .order('date', { ascending: false })
        .limit(90);
      if (error) return { ok: false, error: error.message, data: [] };
      return { ok: true, data: data || [] };
    } catch (e) {
      return { ok: false, error: e.message, data: [] };
    }
  }

  // ==================== MATCHPOINT (Supabase Edge Function) ====================
  async function fetchMatchpointBookings(cloudConfig, isoDate, refresh) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) {
      return {
        ok: false,
        reason: 'local',
        error: 'Collega Supabase per leggere le prenotazioni da MatchPoint.',
        bookings: []
      };
    }
    try {
      const { data, error } = await client.functions.invoke('matchpoint-bookings', {
        body: { date: isoDate, refresh: Boolean(refresh) }
      });
      if (error) {
        const msg = String(error.message || '');
        if (/not found|404|failed to send/i.test(msg)) {
          return {
            ok: false,
            error: 'Edge Function "matchpoint-bookings" non ancora deployata su Supabase.',
            bookings: []
          };
        }
        return { ok: false, error: msg || 'Errore chiamata MatchPoint.', bookings: [] };
      }
      if (!data || data.ok === false) {
        return { ok: false, error: data?.error || 'Risposta MatchPoint non valida.', bookings: [] };
      }
      return {
        ok: true,
        bookings: Array.isArray(data.bookings) ? data.bookings : [],
        fetchedAt: data.fetchedAt || '',
        cached: Boolean(data.cached)
      };
    } catch (e) {
      return { ok: false, error: e.message || 'Errore di rete MatchPoint.', bookings: [] };
    }
  }

  // ==================== COACH NOTIFICATIONS (Telegram + WhatsApp Business) ====================
  async function fetchNotificationPrefs(cloudConfig) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, data: [] };
    const { data, error } = await client
      .from('coach_notification_prefs')
      .select('id,club_id,coach_name,match_keywords,telegram_chat_id,whatsapp_phone,notify_2h_before,notify_evening_report,active')
      .eq('club_id', cfg.clubId)
      .order('id', { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] };
    return { ok: true, data: data || [] };
  }

  async function saveNotificationPref(cloudConfig, pref) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, error: 'Supabase non connesso.' };
    const { error } = await client
      .from('coach_notification_prefs')
      .upsert(
        {
          id: pref.id,
          club_id: cfg.clubId,
          coach_name: pref.coach_name,
          match_keywords: pref.match_keywords || '',
          telegram_chat_id: String(pref.telegram_chat_id || '').trim(),
          whatsapp_phone: String(pref.whatsapp_phone || '').trim(),
          notify_2h_before: Boolean(pref.notify_2h_before),
          notify_evening_report: Boolean(pref.notify_evening_report),
          active: pref.active !== false,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'id' }
      );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  async function triggerCoachNotifications(cloudConfig, mode) {
    const cfg = getConfig(cloudConfig);
    const client = getClient(cfg);
    if (!client) return { ok: false, error: 'Supabase non connesso.' };
    const { data, error } = await client.functions.invoke('notify-coaches', {
      body: { mode, scheduled: false }
    });
    if (error) return { ok: false, error: error.message || 'Errore Edge Function notify-coaches.' };
    return data || { ok: false, error: 'Risposta vuota.' };
  }

  window.DataAdapter = {
    getConfig,
    isSupabaseMode,
    getClient,
    resetClient,
    getSession,
    fetchUserProfile,
    signIn,
    signUp,
    resetPassword,
    signOut,
    onAuthStateChange,
    testConnection,
    fetchMatches,
    fetchMatchById,
    upsertMatch,
    deleteMatch,
    ensureMatchCourtBooking,
    joinMatchAtomic,
    fetchCourtBookings,
    upsertCourtBooking,
    deleteCourtBooking,
    deleteCourtBookingBySource,
    fetchMembers,
    upsertMember,
    upsertMembersBatch,
    deleteMember,
    fetchCourses,
    upsertCourse,
    deleteCourse,
    fetchStudents,
    upsertStudent,
    deleteStudent,
    fetchTransactions,
    upsertTransaction,
    deleteTransaction,
    fetchPackages,
    upsertPackage,
    deletePackage,
    fetchGiornata,
    saveGiornata,
    listGiornate,
    fetchMatchpointBookings,
    fetchNotificationPrefs,
    saveNotificationPref,
    triggerCoachNotifications,
    pullAll,
    subscribeRealtime,
    teardownRealtime,
    getRealtimeStatus
  };
})();
