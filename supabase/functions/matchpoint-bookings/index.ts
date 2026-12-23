// Supabase Edge Function: matchpoint-bookings
// Reads daily bookings from MatchPoint API safely server-side (X-Api-Token in Supabase Secrets).
// Verifies authenticated Supabase JWT and checks public.profiles role IN ('admin', 'staff').

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

const DEFAULT_HOST = 'busentennispadel-it.matchpoint.com.es';
const DEFAULT_CLUB_ID = 'circolo-busen';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 64;
const MAX_PAGES = 3;
const PAGE_LIMIT = 500;

const BUSEN_MARKER_RE = /\s*\[BUSEN-SYNC-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]/gi;
const BUSEN_SYNC_TEST_RE = /\[BUSEN-SYNC-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]/i;
const PREFIX_RE = /^(?:Prenotazione|Lezione):\s*/i;
const LESSON_TYPE_RE = /clase|lezione|escuela|corso/i;
const BLOCK_DESC_RE = /chius[ioa]|blocc|manutenz|riservat/i;
const MAINTENANCE_TYPE_RE = /mantenim|manutenz/i;
const MAINTENANCE_DESC_RE = /\b(?:manutenz\w*|mantenim\w*)\b/i;
const CLUB_TYPE_RE = /^reserva_club$/i;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const cache = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function sanitizeHost(raw?: string | null): string {
  const trimmed = String(raw || DEFAULT_HOST).trim();
  if (!trimmed) return DEFAULT_HOST;
  const host = trimmed.replace(/^https?:\/\//i, '').split('/')[0];
  return /^[a-z0-9.-]+$/i.test(host) ? host : DEFAULT_HOST;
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

function round2(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function isExcludedBooking(raw: Record<string, unknown>): boolean {
  const type = String(pick(raw, 'type', 'Type') || '').trim();
  const rawDesc = String(pick(raw, 'description', 'Description') || '');
  const cleanDesc = cleanText(rawDesc);
  if (MAINTENANCE_TYPE_RE.test(type) || MAINTENANCE_DESC_RE.test(cleanDesc)) return true;
  if (CLUB_TYPE_RE.test(type) && !BUSEN_SYNC_TEST_RE.test(rawDesc)) return true;
  return false;
}

function detectSection(opts: {
  resourceName: string;
  type: string;
  description: string;
  coach: unknown;
  sport: string;
}): 'padel' | 'tennis' | 'pickle' | 'lezioni' {
  const hasCoach =
    (opts.coach && typeof opts.coach === 'object' && Object.keys(opts.coach as object).length > 0) ||
    (typeof opts.coach === 'string' && opts.coach.trim().length > 0);
  if (hasCoach || LESSON_TYPE_RE.test(opts.type) || /^lezione:/i.test(opts.description.trim())) {
    return 'lezioni';
  }
  const haystack = `${opts.resourceName} ${opts.sport}`;
  if (/padel/i.test(haystack)) return 'padel';
  if (/tennis|tenis/i.test(haystack)) return 'tennis';
  if (/pickle|typti/i.test(haystack)) return 'pickle';
  return 'padel';
}

function normalizeBooking(raw: Record<string, unknown>) {
  const idVal = pick(raw, 'id', 'Id');
  const id = idVal !== undefined ? String(idVal) : '';
  const date = String(pick(raw, 'date', 'Date') || '');
  const startTime = String(pick(raw, 'startTime', 'StartTime') || '').trim();
  const endTime = String(pick(raw, 'endTime', 'EndTime') || '').trim();
  const orario = startTime && endTime ? `${startTime}-${endTime}` : startTime || '';
  const campo = String(pick(raw, 'resourceName', 'ResourceName') || '').trim();
  const type = String(pick(raw, 'type', 'Type') || '').trim();
  const rawDescription = String(pick(raw, 'description', 'Description') || '');
  const description = cleanText(rawDescription);
  const locator = cleanText(String(pick(raw, 'locator', 'Locator') || ''));
  const coach = pick(raw, 'coach', 'Coach') as Record<string, unknown> | null;
  const coachName = coach && typeof coach === 'object' ? cleanText(pick(coach, 'name', 'Name')) : '';
  const billed = Boolean(pick(raw, 'billed', 'Billed'));
  const matchObj = pick(raw, 'match', 'Match') as Record<string, unknown> | null;
  const sport = matchObj && typeof matchObj === 'object' ? String(pick(matchObj, 'sport', 'Sport') || '') : '';

  const section = detectSection({ resourceName: campo, type, description: rawDescription, coach, sport });

  const rawParticipants = pick(raw, 'participants', 'Participants');
  const participants = Array.isArray(rawParticipants)
    ? rawParticipants.map((p) => {
        const rec = (p || {}) as Record<string, unknown>;
        return {
          name: cleanText(pick(rec, 'name', 'Name')),
          totalAmount: round2(pick(rec, 'totalAmount', 'TotalAmount') || 0),
          owesMoney: Boolean(pick(rec, 'owesMoney', 'OwesMoney')),
          paid: Boolean(pick(rec, 'paid', 'Paid')),
        };
      })
    : [];

  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const p of participants) {
    if (!p.name) continue;
    const key = p.name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      uniqueNames.push(p.name);
    }
  }
  const cliente = uniqueNames.join(', ') || description || locator || 'Prenotazione MatchPoint';

  const rawPayments = pick(raw, 'payments', 'Payments');
  const paymentsList = Array.isArray(rawPayments) ? rawPayments : [];
  const totalAmount = round2(participants.reduce((a, p) => a + p.totalAmount, 0));
  const paidAmount = round2(
    paymentsList.reduce((a, p) => a + (Number(pick(p as Record<string, unknown>, 'amount', 'Amount')) || 0), 0)
  );
  const unpaidAmount = round2(
    participants.reduce((a, p) => a + (p.owesMoney || !p.paid ? p.totalAmount : 0), 0)
  );
  const allPaidMp = billed || (participants.length > 0 && participants.every((p) => p.paid));

  const lighting = pick(raw, 'lighting', 'Lighting') as Record<string, unknown> | null;
  const hasLighting = Boolean(lighting && pick(lighting, 'hasLighting', 'HasLighting'));
  const lightingAmount = lighting ? round2(pick(lighting, 'amount', 'Amount') || 0) : 0;
  const isBlock = participants.length === 0 && totalAmount === 0 && BLOCK_DESC_RE.test(description);

  return {
    id,
    date,
    startTime,
    endTime,
    orario,
    campo,
    section,
    type,
    description,
    coachName,
    participants,
    cliente,
    totalAmount,
    paidAmount,
    unpaidAmount,
    allPaidMp,
    hasLighting,
    lightingAmount,
    isBlock,
  };
}

function getCached(key: string) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key: string, value: Record<string, unknown>) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  let date = '';
  let refresh = false;
  if (req.method === 'GET') {
    const url = new URL(req.url);
    date = url.searchParams.get('date') || '';
    refresh = url.searchParams.get('refresh') === '1';
  } else {
    try {
      const body = await req.json();
      date = String(body?.date || '');
      refresh = Boolean(body?.refresh);
    } catch {
      return json({ ok: false, error: 'Payload JSON non valido.' }, 400);
    }
  }

  if (!DATE_RE.test(date)) {
    return json({ ok: false, error: 'Data non valida (atteso YYYY-MM-DD).' }, 400);
  }

  // Verify authenticated user JWT + staff/admin role
  const authHeader = req.headers.get('authorization') || '';
  const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!jwt) {
    return json({ ok: false, error: 'Sessione mancante. Effettua il login.' }, 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const sb = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });

  const { data: userData, error: userErr } = await sb.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return json({ ok: false, error: 'Sessione non valida o scaduta.' }, 401);
  }

  const { data: profile } = await sb
    .from('profiles')
    .select('role, club_id')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (!profile || !['admin', 'staff'].includes(profile.role) || profile.club_id !== DEFAULT_CLUB_ID) {
    return json({ ok: false, error: 'Accesso riservato a Direzione e Segreteria.' }, 403);
  }

  const token = (Deno.env.get('MATCHPOINT_API_TOKEN') || '').trim();
  if (!token) {
    return json(
      { ok: false, error: 'Secret MATCHPOINT_API_TOKEN non ancora configurato su Supabase.' },
      503
    );
  }
  const host = sanitizeHost(Deno.env.get('MATCHPOINT_API_HOST'));

  if (!refresh) {
    const hit = getCached(date);
    if (hit) return json({ ...hit, cached: true });
  }

  try {
    const rawItems: Record<string, unknown>[] = [];
    let offset = 0;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const qs = new URLSearchParams({
        dateFrom: date,
        dateTo: date,
        canceled: 'no',
        limit: String(PAGE_LIMIT),
        offset: String(offset),
      });
      const upstream = await fetch(`https://${host}/api/query/bookings?${qs.toString()}`, {
        method: 'GET',
        headers: {
          'X-Api-Token': token,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (upstream.status === 401) {
        return json({ ok: false, error: 'Token MatchPoint non autorizzato.' }, 502);
      }
      if (upstream.status === 429) {
        return json({ ok: false, error: 'Limite giornaliero MatchPoint raggiunto (500/giorno).' }, 429);
      }
      if (!upstream.ok) {
        return json({ ok: false, error: `Errore MatchPoint (HTTP ${upstream.status}).` }, 502);
      }

      const payload = (await upstream.json()) as Record<string, unknown>;
      if (pick(payload, 'ok', 'Ok') === false) {
        return json({ ok: false, error: 'Risposta non valida da MatchPoint.' }, 502);
      }

      const items = pick(payload, 'data', 'Data', 'items', 'Items');
      if (!Array.isArray(items)) {
        return json({ ok: false, error: 'Formato prenotazioni MatchPoint non riconosciuto.' }, 502);
      }

      rawItems.push(...(items as Record<string, unknown>[]));
      const hasMore = Boolean(pick(payload, 'hasMore', 'HasMore'));
      const returnedLimit = Number(pick(payload, 'limit', 'Limit')) || PAGE_LIMIT;
      if (!hasMore || items.length === 0) break;
      offset += returnedLimit;
    }

    const bookings = rawItems
      .filter((item) => !/cancel/i.test(String(pick(item, 'status', 'Status') || '')))
      .filter((item) => !isExcludedBooking(item))
      .map(normalizeBooking)
      .sort((a, b) => (a.startTime !== b.startTime ? a.startTime.localeCompare(b.startTime) : a.campo.localeCompare(b.campo)));

    const result = {
      ok: true,
      date,
      fetchedAt: new Date().toISOString(),
      cached: false,
      bookings,
    };
    setCached(date, result);
    return json(result);
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return json(
      {
        ok: false,
        error: isTimeout
          ? 'MatchPoint non ha risposto in tempo. Riprova.'
          : 'Impossibile contattare MatchPoint in questo momento.',
      },
      502
    );
  }
});
