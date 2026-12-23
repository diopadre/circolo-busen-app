// Supabase Edge Function: notify-coaches
// Sends automated Telegram Bot + WhatsApp Business Cloud API notifications for:
//   1. reminder_2h     -> private lessons/packages starting in ~2h (100-140 min, Europe/Rome)
//   2. evening_report  -> 22:00 Europe/Rome summary of tomorrow's courts & private lessons (NO school courses)
//   3. test            -> immediate test message to verify configured channels

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

const DEFAULT_CLUB_ID = 'circolo-busen';
const DEFAULT_HOST = 'busentennispadel-it.matchpoint.com.es';
const BUSEN_MARKER_RE = /\s*\[BUSEN-SYNC-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]/gi;
const BUSEN_SYNC_TEST_RE = /\[BUSEN-SYNC-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]/i;
const PREFIX_RE = /^(?:Prenotazione|Lezione):\s*/i;
const LESSON_TYPE_RE = /clase|lezione|escuela|corso/i;
const GROUP_COURSE_RE = /\b(?:sat|scuola|corso|gruppo|school|clinic|agonistic)\b/i;
const MAINTENANCE_TYPE_RE = /mantenim|manutenz/i;
const MAINTENANCE_DESC_RE = /\b(?:manutenz\w*|mantenim\w*)\b/i;
const CLUB_TYPE_RE = /^reserva_club$/i;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function pick(obj: Record<string, unknown> | null | undefined, ...keys: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function cleanText(val: unknown): string {
  if (typeof val !== 'string') return '';
  return val.replace(BUSEN_MARKER_RE, '').replace(PREFIX_RE, '').replace(/\s+/g, ' ').trim();
}

function sanitizeHost(raw?: string | null): string {
  const host = String(raw || DEFAULT_HOST).trim().replace(/^https?:\/\//i, '').split('/')[0];
  return /^[a-z0-9.-]+$/i.test(host) ? host : DEFAULT_HOST;
}

// Exact current date/hour/minute in Europe/Rome
function getRomeNow(addDays = 0) {
  const base = new Date(Date.now() + addDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(base);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute);
  return {
    iso: `${map.year}-${map.month}-${map.day}`,
    it: `${map.day}/${map.month}/${map.year}`,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

function parseTimeToMinutes(hhmm: string): number | null {
  const m = String(hhmm || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

interface MpBooking {
  id: string;
  startTime: string;
  endTime: string;
  orario: string;
  campo: string;
  sport: 'Padel' | 'Tennis' | 'Pickleball';
  isPrivateLesson: boolean;
  coachName: string;
  cliente: string;
  description: string;
}

async function fetchMatchpointDay(isoDate: string): Promise<MpBooking[]> {
  const token = (Deno.env.get('MATCHPOINT_API_TOKEN') || '').trim();
  if (!token) throw new Error('MATCHPOINT_API_TOKEN non configurato.');
  const host = sanitizeHost(Deno.env.get('MATCHPOINT_API_HOST'));
  const qs = new URLSearchParams({
    dateFrom: isoDate,
    dateTo: isoDate,
    canceled: 'no',
    limit: '500',
    offset: '0',
  });
  const res = await fetch(`https://${host}/api/query/bookings?${qs.toString()}`, {
    method: 'GET',
    headers: { 'X-Api-Token': token, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`MatchPoint HTTP ${res.status}`);
  const payload = (await res.json()) as Record<string, unknown>;
  const items = pick(payload, 'data', 'Data', 'items', 'Items');
  if (!Array.isArray(items)) return [];

  const result: MpBooking[] = [];
  for (const rawItem of items) {
    const raw = (rawItem || {}) as Record<string, unknown>;
    if (/cancel/i.test(String(pick(raw, 'status', 'Status') || ''))) continue;
    const type = String(pick(raw, 'type', 'Type') || '').trim();
    const rawDesc = String(pick(raw, 'description', 'Description') || '');
    const cleanDesc = cleanText(rawDesc);
    if (MAINTENANCE_TYPE_RE.test(type) || MAINTENANCE_DESC_RE.test(cleanDesc)) continue;
    if (CLUB_TYPE_RE.test(type) && !BUSEN_SYNC_TEST_RE.test(rawDesc)) continue;

    const campo = String(pick(raw, 'resourceName', 'ResourceName') || '').trim();
    const startTime = String(pick(raw, 'startTime', 'StartTime') || '').trim();
    const endTime = String(pick(raw, 'endTime', 'EndTime') || '').trim();
    const orario = startTime && endTime ? `${startTime}-${endTime}` : startTime;
    const coach = pick(raw, 'coach', 'Coach') as Record<string, unknown> | null;
    const coachName = coach && typeof coach === 'object' ? cleanText(pick(coach, 'name', 'Name')) : '';
    const matchObj = pick(raw, 'match', 'Match') as Record<string, unknown> | null;
    const sportRaw = `${campo} ${matchObj && typeof matchObj === 'object' ? String(pick(matchObj, 'sport', 'Sport') || '') : ''}`;
    const sport: 'Padel' | 'Tennis' | 'Pickleball' = /tennis|tenis/i.test(sportRaw)
      ? 'Tennis'
      : /pickle|typti/i.test(sportRaw)
        ? 'Pickleball'
        : 'Padel';

    const hasCoach = Boolean(coachName) || (coach && typeof coach === 'object' && Object.keys(coach).length > 0);
    const isLessonLike = hasCoach || LESSON_TYPE_RE.test(type) || /^lezione:/i.test(rawDesc.trim());
    const isGroupCourse = GROUP_COURSE_RE.test(`${type} ${cleanDesc}`);
    const isPrivateLesson = isLessonLike && !isGroupCourse;

    const rawParticipants = pick(raw, 'participants', 'Participants');
    const names = Array.isArray(rawParticipants)
      ? rawParticipants
          .map((p) => cleanText(pick((p || {}) as Record<string, unknown>, 'name', 'Name')))
          .filter(Boolean)
      : [];
    const cliente = [...new Set(names)].join(', ') || cleanDesc || 'Cliente';

    result.push({
      id: String(pick(raw, 'id', 'Id') || `${campo}-${startTime}`),
      startTime,
      endTime,
      orario,
      campo,
      sport,
      isPrivateLesson,
      coachName,
      cliente,
      description: cleanDesc,
    });
  }
  return result.sort((a, b) => a.startTime.localeCompare(b.startTime) || a.campo.localeCompare(b.campo));
}

function matchesCoach(lesson: MpBooking, keywordsRaw: string): boolean {
  const kw = String(keywordsRaw || '').trim().toLowerCase();
  if (!kw || kw === '*') return true;
  const hay = `${lesson.coachName} ${lesson.description} ${lesson.cliente}`.toLowerCase();
  return kw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((k) => hay.includes(k));
}

async function sendTelegram(chatId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const token = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN non configurato' };
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return { ok: false, error: `Telegram HTTP ${res.status}` };
  return { ok: true };
}

async function sendWhatsApp(phone: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const token = (Deno.env.get('WHATSAPP_ACCESS_TOKEN') || '').trim();
  const phoneId = (Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') || '').trim();
  if (!token || !phoneId) return { ok: false, error: 'Credenziali WhatsApp Business non configurate' };
  const to = String(phone || '').replace(/\D/g, '');
  if (!to) return { ok: false, error: 'Numero WhatsApp vuoto' };
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text },
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    return { ok: false, error: `WhatsApp HTTP ${res.status}: ${errTxt.slice(0, 120)}` };
  }
  return { ok: true };
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, '');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const cronSecret = (Deno.env.get('NOTIFY_CRON_SECRET') || '').trim();

  // Auth: cron secret header OR authenticated admin JWT
  const headerCron = (req.headers.get('x-cron-secret') || '').trim();
  let authorized = Boolean(cronSecret && headerCron && headerCron === cronSecret);

  if (!authorized) {
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    if (!jwt) return json({ ok: false, error: 'Non autorizzato.' }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    const { data: u } = await userClient.auth.getUser(jwt);
    if (!u?.user) return json({ ok: false, error: 'Sessione non valida.' }, 401);
    const adminCheck = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const { data: prof } = await adminCheck
      .from('profiles')
      .select('role, club_id')
      .eq('id', u.user.id)
      .maybeSingle();
    if (!prof || prof.role !== 'admin' || prof.club_id !== DEFAULT_CLUB_ID) {
      return json({ ok: false, error: 'Solo Admin può inviare notifiche manuali.' }, 403);
    }
    authorized = true;
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const mode = String(body.mode || 'evening_report');
  const scheduled = Boolean(body.scheduled);

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { data: prefs } = await db
    .from('coach_notification_prefs')
    .select('*')
    .eq('club_id', DEFAULT_CLUB_ID)
    .eq('active', true);

  const recipients = Array.isArray(prefs) ? prefs : [];
  if (!recipients.length) return json({ ok: true, sent: 0, note: 'Nessun destinatario attivo.' });

  const alreadySent = async (key: string): Promise<boolean> => {
    const { data } = await db.from('sent_notifications').select('dedupe_key').eq('dedupe_key', key).maybeSingle();
    return Boolean(data);
  };
  const markSent = async (key: string, channel: string, recipient: string) => {
    await db.from('sent_notifications').upsert({
      dedupe_key: key,
      club_id: DEFAULT_CLUB_ID,
      channel,
      recipient,
    });
  };

  const results: Record<string, unknown>[] = [];

  if (mode === 'test') {
    const nowRome = getRomeNow(0);
    const msg = `🎾 <b>Circolo Busen — Test Notifiche</b>\nConnessione attiva! (${nowRome.it} ore ${String(nowRome.hour).padStart(2, '0')}:${String(nowRome.minute).padStart(2, '0')})`;
    for (const r of recipients) {
      if (r.telegram_chat_id) {
        const res = await sendTelegram(r.telegram_chat_id, msg);
        results.push({ to: r.coach_name, channel: 'telegram', ...res });
      }
      if (r.whatsapp_phone) {
        const res = await sendWhatsApp(r.whatsapp_phone, stripHtml(msg));
        results.push({ to: r.coach_name, channel: 'whatsapp', ...res });
      }
    }
    return json({ ok: true, mode, results });
  }

  if (mode === 'evening_report') {
    const nowRome = getRomeNow(0);
    // Scheduled cron runs at 20:00 & 21:00 UTC; send strictly at 22:00 Europe/Rome year-round
    if (scheduled && nowRome.hour !== 22) {
      return json({ ok: true, skipped: true, reason: `Ora Roma attuale: ${nowRome.hour}:00 (atteso 22:00)` });
    }
    const tomorrow = getRomeNow(1);
    const bookings = await fetchMatchpointDay(tomorrow.iso);
    const privateLessons = bookings.filter((b) => b.isPrivateLesson);

    const bySport = { Padel: 0, Tennis: 0, Pickleball: 0 };
    bookings.forEach((b) => { bySport[b.sport] += 1; });

    for (const r of recipients) {
      if (!r.notify_evening_report) continue;
      const myLessons = privateLessons.filter((l) => matchesCoach(l, r.match_keywords));
      const lines = myLessons.length
        ? myLessons.map((l) => `• <b>${l.orario}</b> · ${l.campo} — ${l.cliente}${l.coachName ? ` (${l.coachName})` : ''}`)
        : ['• Nessuna lezione privata in programma.'];

      const msg = [
        `🌙 <b>Report Serale Circolo Busen — Domani ${tomorrow.it}</b>`,
        `📊 Campi prenotati: <b>${bookings.length}</b> (Padel ${bySport.Padel} · Tennis ${bySport.Tennis} · Pickleball ${bySport.Pickleball})`,
        '',
        `🎾 <b>Lezioni Private / Pacchetti (${myLessons.length}):</b>`,
        ...lines,
      ].join('\n');

      if (r.telegram_chat_id) {
        const key = `evening:${tomorrow.iso}:${r.id}:telegram`;
        if (!scheduled || !(await alreadySent(key))) {
          const res = await sendTelegram(r.telegram_chat_id, msg);
          if (res.ok) await markSent(key, 'telegram', r.coach_name);
          results.push({ to: r.coach_name, channel: 'telegram', ...res });
        }
      }
      if (r.whatsapp_phone) {
        const key = `evening:${tomorrow.iso}:${r.id}:whatsapp`;
        if (!scheduled || !(await alreadySent(key))) {
          const res = await sendWhatsApp(r.whatsapp_phone, stripHtml(msg));
          if (res.ok) await markSent(key, 'whatsapp', r.coach_name);
          results.push({ to: r.coach_name, channel: 'whatsapp', ...res });
        }
      }
    }
    return json({ ok: true, mode, date: tomorrow.iso, totalBookings: bookings.length, privateLessons: privateLessons.length, results });
  }

  if (mode === 'reminder_2h') {
    const today = getRomeNow(0);
    const bookings = await fetchMatchpointDay(today.iso);
    const privateLessons = bookings.filter((b) => b.isPrivateLesson);

    for (const lesson of privateLessons) {
      const startMin = parseTimeToMinutes(lesson.startTime);
      if (startMin === null) continue;
      const diff = startMin - today.minutesOfDay;
      // Window: 100 to 140 minutes before lesson start (covers 15-min cron cleanly)
      if (diff < 100 || diff > 140) continue;

      const msg = [
        `⏰ <b>Promemoria Lezione tra ~2 ore</b>`,
        `🕒 <b>${lesson.orario}</b> · ${lesson.campo}`,
        `👤 ${lesson.cliente}${lesson.coachName ? `\n🎾 Maestro: ${lesson.coachName}` : ''}`,
      ].join('\n');

      for (const r of recipients) {
        if (!r.notify_2h_before || !matchesCoach(lesson, r.match_keywords)) continue;
        if (r.telegram_chat_id) {
          const key = `2h:${today.iso}:${lesson.id}:${r.id}:telegram`;
          if (!(await alreadySent(key))) {
            const res = await sendTelegram(r.telegram_chat_id, msg);
            if (res.ok) await markSent(key, 'telegram', r.coach_name);
            results.push({ to: r.coach_name, channel: 'telegram', lesson: lesson.id, ...res });
          }
        }
        if (r.whatsapp_phone) {
          const key = `2h:${today.iso}:${lesson.id}:${r.id}:whatsapp`;
          if (!(await alreadySent(key))) {
            const res = await sendWhatsApp(r.whatsapp_phone, stripHtml(msg));
            if (res.ok) await markSent(key, 'whatsapp', r.coach_name);
            results.push({ to: r.coach_name, channel: 'whatsapp', lesson: lesson.id, ...res });
          }
        }
      }
    }
    return json({ ok: true, mode, date: today.iso, checkedLessons: privateLessons.length, results });
  }

  return json({ ok: false, error: `Modalità non supportata: ${mode}` }, 400);
});
