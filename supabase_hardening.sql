-- ============================================================================
-- ClubManager Pro Suite v2.0 — Circolo Busen (circolo-busen)
-- Hardening SQL Idempotente: Atomic Match Join + Auto Court Lock + Realtime + RLS
-- Da eseguire una sola volta nel Supabase SQL Editor del progetto vwyzmaahenncymkyodec
-- ============================================================================

-- 1. FUNZIONE HELPER SICURA PER LEGGERE IL RUOLO DA public.profiles
--    (Mai usare user_metadata per autorizzazione: è modificabile dall'utente!)
CREATE OR REPLACE FUNCTION public.current_user_role(p_club_id text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = (SELECT auth.uid())
    AND p.club_id = p_club_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_user_role(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role(text) TO authenticated;

-- 2. TRIGGER AUTOMATICO PROFILO ALLA REGISTRAZIONE (ruolo sicuro di default: 'player')
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, club_id, full_name, role)
  VALUES (
    NEW.id,
    'circolo-busen',
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(NEW.email, '@', 1)),
    'player'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 3. RPC ATOMICO join_match_atomic (FOR UPDATE, anti-duplicato, lock 4/4, waitlist 5°+)
DROP FUNCTION IF EXISTS public.join_match_atomic(text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.join_match_atomic(
  p_club_id text,
  p_match_id text,
  p_player_name text,
  p_player_phone text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match       public.matches%ROWTYPE;
  v_clean_name  text := trim(COALESCE(p_player_name, ''));
  v_clean_phone text := trim(COALESCE(p_player_phone, ''));
  v_slots       jsonb;
  v_waitlist    jsonb;
  v_i           integer;
  v_empty_idx   integer := -1;
  v_filled      integer := 0;
  v_was_open    boolean;
  v_entry       jsonb;
BEGIN
  IF v_clean_name = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID_NAME');
  END IF;

  -- Lock riga partita per evitare race condition quando due giocatori cliccano insieme
  SELECT * INTO v_match
  FROM public.matches
  WHERE id = p_match_id
    AND club_id = p_club_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'MATCH_NOT_FOUND');
  END IF;

  v_slots := COALESCE(v_match.slots, '[null,null,null,null]'::jsonb);
  WHILE jsonb_array_length(v_slots) < 4 LOOP
    v_slots := v_slots || '[null]'::jsonb;
  END LOOP;
  v_waitlist := COALESCE(v_match.waitlist, '[]'::jsonb);
  v_was_open := (COALESCE(v_match.status, 'OPEN') <> 'CLOSED');

  -- Anti-duplicato case-insensitive su slots (1..4)
  FOR v_i IN 0..3 LOOP
    IF jsonb_typeof(v_slots -> v_i) = 'object' THEN
      IF lower(trim(COALESCE(v_slots -> v_i ->> 'name', ''))) = lower(v_clean_name) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'DUPLICATE_PLAYER');
      END IF;
    ELSIF v_empty_idx = -1 THEN
      v_empty_idx := v_i;
    END IF;
  END LOOP;

  -- Anti-duplicato case-insensitive su waitlist
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_waitlist) AS w
    WHERE lower(trim(COALESCE(w ->> 'name', ''))) = lower(v_clean_name)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DUPLICATE_PLAYER');
  END IF;

  v_entry := jsonb_build_object(
    'name', v_clean_name,
    'phone', v_clean_phone,
    'joined_at', to_jsonb(now())
  );

  IF v_empty_idx >= 0 THEN
    v_slots := jsonb_set(v_slots, ARRAY[v_empty_idx::text], v_entry, false);

    -- Conta slot pieni
    SELECT count(*) INTO v_filled
    FROM jsonb_array_elements(v_slots) AS s
    WHERE jsonb_typeof(s) = 'object';

    UPDATE public.matches
    SET
      slots = v_slots,
      status = CASE WHEN v_filled >= 4 THEN 'CLOSED' ELSE 'OPEN' END,
      court_booked = (v_filled >= 4),
      updated_at = now()
    WHERE id = v_match.id
      AND club_id = v_match.club_id;

    -- Blocco automatico idempotente in court_bookings al 4° giocatore
    IF v_filled >= 4 THEN
      INSERT INTO public.court_bookings (id, club_id, court, booking_date, slot_label, source_type, source_id)
      VALUES (
        'bk_match_' || v_match.id,
        v_match.club_id,
        v_match.court,
        v_match.match_date,
        v_match.match_time || ' · ' || v_match.code || ' (4/4)',
        'match',
        v_match.id
      )
      ON CONFLICT (id) DO NOTHING;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'queue', 'slot',
      'slot_index', v_empty_idx,
      'filled', v_filled,
      'just_closed', (v_was_open AND v_filled >= 4),
      'status', CASE WHEN v_filled >= 4 THEN 'CLOSED' ELSE 'OPEN' END
    );
  ELSE
    v_waitlist := v_waitlist || jsonb_build_array(v_entry);

    UPDATE public.matches
    SET
      waitlist = v_waitlist,
      updated_at = now()
    WHERE id = v_match.id
      AND club_id = v_match.club_id;

    RETURN jsonb_build_object(
      'ok', true,
      'queue', 'waitlist',
      'waitlist_position', jsonb_array_length(v_waitlist),
      'just_closed', false,
      'status', 'CLOSED'
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.join_match_atomic(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_match_atomic(text, text, text, text) TO anon, authenticated;

-- 4. INDICI PERFORMANCE
CREATE INDEX IF NOT EXISTS idx_matches_club_date ON public.matches (club_id, match_date, match_time);
CREATE INDEX IF NOT EXISTS idx_bookings_club_date ON public.court_bookings (club_id, booking_date);
CREATE INDEX IF NOT EXISTS idx_bookings_source ON public.court_bookings (club_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_members_club_name ON public.members (club_id, name);
CREATE INDEX IF NOT EXISTS idx_transactions_club_date ON public.transactions (club_id, tx_date DESC);

-- 5. SUPABASE REALTIME (idempotente) su matches e court_bookings
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'matches'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.matches;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'court_bookings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.court_bookings;
  END IF;
END;
$$;

-- 6. RLS SICURE (usa TO anon / TO authenticated + (SELECT auth.uid()), MAI auth.role())
ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.court_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;

-- Pulizia policy pregresse per rendere lo script idempotente
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('clubs','courts','profiles','matches','court_bookings','members','school_courses','school_students','transactions')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END;
$$;

-- clubs & courts: lettura pubblica, scrittura solo admin
CREATE POLICY "clubs_public_read" ON public.clubs FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "courts_public_read" ON public.courts FOR SELECT TO anon, authenticated USING (true);

-- profiles: ogni utente legge il proprio profilo (admin legge tutti quelli del club)
CREATE POLICY "profiles_select_self_or_admin" ON public.profiles FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()) OR public.current_user_role(club_id) = 'admin');
CREATE POLICY "profiles_insert_self" ON public.profiles FOR INSERT TO authenticated
  WITH CHECK (id = (SELECT auth.uid()) AND role = 'player');
CREATE POLICY "profiles_update_admin" ON public.profiles FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) = 'admin')
  WITH CHECK (public.current_user_role(club_id) = 'admin');

-- matches: lettura pubblica per link WhatsApp; gestione a staff/admin/coach autenticati
-- (I giocatori pubblici si iscrivono SOLO tramite RPC atomico join_match_atomic)
CREATE POLICY "matches_public_read" ON public.matches FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "matches_staff_insert" ON public.matches FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "matches_staff_update" ON public.matches FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "matches_admin_delete" ON public.matches FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));

-- court_bookings: lettura pubblica stato occupazione; modifica solo admin/staff
CREATE POLICY "bookings_public_read" ON public.court_bookings FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "bookings_staff_write" ON public.court_bookings FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "bookings_staff_update" ON public.court_bookings FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "bookings_staff_delete" ON public.court_bookings FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));

-- members: campi anagrafica estesi per import rubrica Excel/CSV e affinità MatchPoint
ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS email text DEFAULT '',
  ADD COLUMN IF NOT EXISTS age text DEFAULT '',
  ADD COLUMN IF NOT EXISTS gender text DEFAULT '',
  ADD COLUMN IF NOT EXISTS preferred_side text DEFAULT '',
  ADD COLUMN IF NOT EXISTS preferred_slot text DEFAULT '',
  ADD COLUMN IF NOT EXISTS matches_played integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS top_partners jsonb DEFAULT '[]'::jsonb;

-- members: dati sensibili solo admin/staff autenticati (mai anon!)
CREATE POLICY "members_staff_select" ON public.members FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "members_staff_insert" ON public.members FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "members_staff_update" ON public.members FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "members_staff_delete" ON public.members FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));

-- school_courses & school_students: admin/staff/coach autenticati
CREATE POLICY "courses_team_select" ON public.school_courses FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "courses_team_insert" ON public.school_courses FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "courses_team_update" ON public.school_courses FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "courses_team_delete" ON public.school_courses FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));

CREATE POLICY "students_team_select" ON public.school_students FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "students_team_insert" ON public.school_students FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "students_team_update" ON public.school_students FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "students_team_delete" ON public.school_students FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));

-- transactions (Prima Nota): SOLO admin/staff autenticati
CREATE POLICY "tx_staff_select" ON public.transactions FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "tx_staff_insert" ON public.transactions FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "tx_staff_update" ON public.transactions FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff'));
CREATE POLICY "tx_staff_delete" ON public.transactions FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff'));

-- giornate (Modulo Giornaliera — 100% compatibile con giornaliera-busen): SOLO admin/staff autenticati
CREATE TABLE IF NOT EXISTS public.giornate (
  date date PRIMARY KEY,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.giornate ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "solo utenti loggati" ON public.giornate;
DROP POLICY IF EXISTS "giornate_staff_all" ON public.giornate;
CREATE POLICY "giornate_staff_all" ON public.giornate FOR ALL TO authenticated
  USING (public.current_user_role('circolo-busen') IN ('admin', 'staff'))
  WITH CHECK (public.current_user_role('circolo-busen') IN ('admin', 'staff'));

-- school_packages (Lezioni & Pacchetti Tennis con tracciamento residuo): admin/staff/coach autenticati
CREATE TABLE IF NOT EXISTS public.school_packages (
  id text PRIMARY KEY,
  club_id text NOT NULL DEFAULT 'circolo-busen',
  client_name text NOT NULL,
  client_phone text DEFAULT '',
  sport text NOT NULL DEFAULT 'Tennis',
  package_key text NOT NULL,
  package_name text NOT NULL,
  total_lessons integer NOT NULL CHECK (total_lessons > 0),
  used_lessons integer NOT NULL DEFAULT 0 CHECK (used_lessons >= 0),
  price numeric(10,2) NOT NULL DEFAULT 0,
  payment_method text NOT NULL DEFAULT 'Nexi (Carta)',
  coach text DEFAULT '',
  purchased_at date NOT NULL DEFAULT current_date,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text DEFAULT '',
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_school_packages_club ON public.school_packages (club_id, created_at DESC);
ALTER TABLE public.school_packages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "packages_team_select" ON public.school_packages;
DROP POLICY IF EXISTS "packages_team_insert" ON public.school_packages;
DROP POLICY IF EXISTS "packages_team_update" ON public.school_packages;
DROP POLICY IF EXISTS "packages_team_delete" ON public.school_packages;
CREATE POLICY "packages_team_select" ON public.school_packages FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "packages_team_insert" ON public.school_packages FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "packages_team_update" ON public.school_packages FOR UPDATE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'))
  WITH CHECK (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));
CREATE POLICY "packages_team_delete" ON public.school_packages FOR DELETE TO authenticated
  USING (public.current_user_role(club_id) IN ('admin', 'staff', 'coach'));

-- coach_notification_prefs & sent_notifications (Notifiche Telegram + WhatsApp Business)
CREATE TABLE IF NOT EXISTS public.coach_notification_prefs (
  id text PRIMARY KEY,
  club_id text NOT NULL DEFAULT 'circolo-busen',
  coach_name text NOT NULL,
  match_keywords text NOT NULL DEFAULT '',
  telegram_chat_id text DEFAULT '',
  whatsapp_phone text DEFAULT '',
  notify_2h_before boolean NOT NULL DEFAULT true,
  notify_evening_report boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.sent_notifications (
  dedupe_key text PRIMARY KEY,
  club_id text NOT NULL DEFAULT 'circolo-busen',
  channel text NOT NULL,
  recipient text NOT NULL,
  sent_at timestamptz DEFAULT now()
);
ALTER TABLE public.coach_notification_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sent_notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "notif_prefs_admin_all" ON public.coach_notification_prefs;
CREATE POLICY "notif_prefs_admin_all" ON public.coach_notification_prefs FOR ALL TO authenticated
  USING (public.current_user_role(club_id) = 'admin')
  WITH CHECK (public.current_user_role(club_id) = 'admin');
DROP POLICY IF EXISTS "sent_notif_admin_select" ON public.sent_notifications;
CREATE POLICY "sent_notif_admin_select" ON public.sent_notifications FOR SELECT TO authenticated
  USING (public.current_user_role(club_id) = 'admin');
INSERT INTO public.coach_notification_prefs (id, club_id, coach_name, match_keywords, telegram_chat_id, whatsapp_phone, notify_2h_before, notify_evening_report, active)
VALUES
  ('coach_andrea_del_pace', 'circolo-busen', 'Andrea Del Pace', 'del pace,andrea del pace', '', '', true, true, true),
  ('coach_andrea_sodano', 'circolo-busen', 'Andrea Sodano', 'sodano,andrea sodano', '', '', true, true, true),
  ('admin_direzione', 'circolo-busen', 'Direzione (Tutti)', '*', '', '', false, true, true)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 7. PROMUOVI IL TUO ACCOUNT ADMIN (sostituisci la tua email e lancia da SQL Editor!)
-- ============================================================================
/*
UPDATE public.profiles p
SET role = 'admin', club_id = 'circolo-busen'
FROM auth.users u
WHERE p.id = u.id
  AND lower(u.email) = lower('TUA_EMAIL_QUI@ESEMPIO.IT');

-- Per aggiungere segreteria o maestri in futuro:
-- SET role = 'staff'  (segreteria)
-- SET role = 'coach'  (maestri)
*/
