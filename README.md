# ClubManager Pro Suite v2.0 — Circolo Busen (`circolo-busen`)

Web App gestionale multisportiva (**Tennis, Padel, Pickleball**) collegata a **Supabase** (Auth, Database, RPC atomico `join_match_atomic`, Realtime) e pronta per **GitHub Pages**, **Netlify** e **Vercel**.

## Struttura del Progetto
```
.
├── index.html                    # Entrypoint produzione (Vista Giocatore, Auth, Gestionale)
├── manifest.webmanifest          # PWA manifest (Aggiungi a Home su iOS/Android)
├── assets/
│   ├── icon.svg                  # Emblem vector Circolo Busen
│   ├── styles.css                # Design system editoriale + tabelle responsive + dialog nativi
│   └── js/
│       ├── config.js             # 7 campi, 4 metodi di pagamento, RBAC, helper sicurezza
│       ├── supabase-adapter.js   # SDK @supabase/supabase-js@2.49.4, Auth, CRUD, Realtime + polling
│       └── app.js                # Controller unico e deduplicato
├── supabase_hardening.sql        # Script SQL idempotente (RPC 4/4, Realtime, RLS, promozione Admin)
├── netlify.toml                  # Config deploy Netlify
└── vercel.json                   # Config deploy Vercel
```

## Vincoli di Dominio Rispettati
- **7 Campi esatti:**
  1. `Campo Tennis 1` — Tennis · Scoperto · Terra Rossa
  2. `Campo Tennis 2` — Tennis · Scoperto · Terra Rossa
  3. `Campo Pickleball 1` — Pickleball · Scoperto · Cemento Resinato
  4. `Campo Pickleball 2` — Pickleball · Scoperto · Cemento Resinato
  5. `Campo Padel 1` — Padel · Indoor · Erba Sintetica WPT
  6. `Campo Padel 2` — Padel · Indoor · Erba Sintetica WPT
  7. `Campo Padel 3` — Padel · Scoperto · Erba Sintetica WPT
- **4 Modalità di pagamento ufficiali:** `Nexi (Carta)`, `SumUp (Carta)`, `Cash`, `Bonifico`.
- **Chiave frontend:** usa esclusivamente `sb_publishable_...` (il client blocca automaticamente qualsiasi chiave `sb_secret_` o `service_role`).

## Primo Avvio (2 minuti)
1. Apri l'app live e vai su **Primo Accesso** per registrare la tua email.
2. Apri **Supabase Dashboard → SQL Editor**, incolla ed esegui `supabase_hardening.sql` sostituendo `TUA_EMAIL_QUI@ESEMPIO.IT` nel blocco finale per promuovere il tuo account ad `admin`.
3. Torna sull'app ed entra con Email e Password!

## Attivazione MatchPoint Live (Supabase Edge Function)
Il pannello **Prenotazioni MatchPoint** nella scheda **Giornaliera** legge le prenotazioni del giorno tramite la Edge Function `supabase/functions/matchpoint-bookings/index.ts` (così il token API non finisce mai nel browser):

```bash
supabase login
supabase link --project-ref vwyzmaahenncymkyodec
supabase secrets set MATCHPOINT_API_TOKEN="IL_TUO_TOKEN_MATCHPOINT"
supabase secrets set MATCHPOINT_API_HOST="busentennispadel-it.matchpoint.com.es"
supabase functions deploy matchpoint-bookings
```

## Link Breve Partita WhatsApp
- **Online (Supabase):** `https://<DOMINIO>/?club=circolo-busen&match=<MATCH_ID>`
  - Apre direttamente la **Vista Giocatore** (senza login, senza menu segreteria o dati dei soci).
  - Al **4° giocatore** chiude la partita (`CLOSED`), blocca il campo in `court_bookings` e mostra **Copia Conferma 4/4 per WhatsApp**.
  - Dal **5° giocatore** inserisce automaticamente in **Lista d'Attesa**.
- **Offline (fallback):** `#match=<ID>&club=circolo-busen&payload=...`
