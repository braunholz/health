# Health Coach API (Cloudflare) — phase 1

Replaces the Mac (`daily_sync.py`, `sync_watch.py`, `health_inbox.py`, `export_static.py`) and the
FTP/PHP web space (braunholz.com/health/) with one Cloudflare Worker plus one Durable Object per
athlete. Production URL: `https://health-coach-api.post-071.workers.dev` (staging: `https://health-coach-api-staging.post-071.workers.dev`; all data routes need the read key,
see below). **The iOS app and braunholz.com aren't switched yet. The Mac is still the live system.**

## Architecture

```
iOS app / browser ──HTTPS──> Worker (src/index.js)  stateless router + auth, ~1 ms CPU
                                │  idFromName("athlete:<name>")
                                ▼
                     AthleteDO (src/athlete_do.js) — one per athlete
                     ├─ SQLite: the same tables as strava.db (activities, power_efforts,
                     │  activity_streams, activity_metrics, gear, health_metrics, coach_feedback,
                     │  activity_duplicates(+_ignore), activity_excluded, fit_imports, …)
                     ├─ Strava sync (src/strava.js): incremental activities, watts streams →
                     │  power efforts + NP, athlete weight, gear, dedupe
                     ├─ ingest: Apple Health days, coach feedback, sync requests
                     └─ rebuild (src/model/*): port of export_static.py + load_model.py,
                        vo2max.py, workouts_lib.py, dedupe.py → cached outputs
                        (index.html, summary/coach/activities/tracks/power.json, coach_engine.js)
Cron "7 * * * *" ──> each athlete's DO: sync when due, rebuild when the data or the day changed
```

**Why a Durable Object per athlete (SQLite) instead of D1:**
- *CPU.* This decision was made on Workers Free, which allows a Worker 10 ms of CPU per request. A rebuild takes about
  0.6 s of CPU for 4,500 activities, but Durable Objects get 30 s CPU per request/alarm even on Free, so the heavy work
  runs in the DO. The account has been on **Workers Paid** since 2026-11-27 (`limits.cpu_ms = 300000`). The choice still holds for the reasons below.
- *Multi-user isolation.* Each athlete has their own database, so rows need no `athlete_id`. A
  bug can't leak one athlete's rows into another's output. Deleting an account means deleting one object.
- *1:1 port.* The SQL is the same as in Python (DO SQLite has `json_extract` etc.), and so is the schema.
  The migration is a plain copy, and the same model code runs on Node's `node:sqlite` for the parity tests.
- *Serialisation.* Calls to one object run one at a time, so overlapping syncs or rebuilds can't happen.
  This replaces `.sync_watch.lock`.
- *R2 for files and backups.* R2 is enabled (free tier 10 GB). Each environment binds one bucket as `FILES`
  (`health-coach-prod`, `health-coach-staging`): original uploads under `files/<sha1>` (`src/files.js`) and nightly dumps under
  `backups/` (`src/backup.js`). Cached outputs (about 10 MB) and streams stay in the DO's SQLite in 1 MB chunks.

Hidden activities: one rule, `activity_filters.py`. Every reader uses the SQL view `hidden_activities` =
`activity_duplicates` ∪ `activity_excluded`. Ported modules:
- `exclusions.py` → `src/model/exclusions.js`: config `exclude_rules` plus `activity_exclusion_overrides`. The rules
  re-apply before every dedupe and on every build. New athletes start with **no** rule. The seeded default (carried by a migrated config) is
  `[{"sport":"VirtualRide","max_avg_watts":160,"max_best20_watts":200}]`: a virtual ride is excluded only when its average is below
  160 W **and** its best 20 min (power_efforts, else power_mmp, else NP; no power data: not decided) is below 200 W, so the athlete's own indoor
  interval sessions with a low average stay in (B84). A stored config that is exactly the old default (without `max_best20_watts`) is migrated
  to the new one on the next apply. Manual marks and overrides always win. FTP, LTHR calibration, curve and zones skip only duplicates, rule / `not_mine` exclusions and `exclude_metrics` marks.
- `merge_activities.py` → `src/model/merge.js`: `activity_merges`. The parts are shown once under the parent: summed or weighted
  values, a joined track, a concatenated power stream for the workout library, and zone seconds added together. Load is the sum of the parts.
- `dedupe.py` → `src/model/dedupe.js`: FIT-aware pairing, excluded rides never paired, members of one merge group never paired.

Ids: 881 legacy rubitrack/TCX imports have negative ids beyond 2^53. JavaScript (browser,
JavaScriptCore, Workers) can't represent them exactly. `scripts/prepare_db.py` remaps them
deterministically to `-(|id| mod 4503599627370449)`, the same range `fit_import.py` uses, and records the remapping in `id_map`.
Strava ids are untouched.

## Endpoints

All read routes are prefixed with `/k/<READ_KEY>`. The prefix is part of the iOS app's base URL, so
the app needs no header support.

| Route | Auth | Same as |
|---|---|---|
| `GET /k/<key>/` | read key | braunholz.com/health/ (dashboard with data inlined) |
| `GET /k/<key>/app/summary.json`, `coach.json`, `activities.json`, `tracks.json`, `power.json`, `coach_engine.js` | read key | …/health/app/*.json |
| `POST [/k/<key>]/app/health_upload.php` | `X-Upload-Token` | health_upload.php (`{days:[…]}` → `{ok, days, file}`; every day field optional, missing / null / out-of-range values never overwrite; sleep detail fields in `src/model/health_ingest.js`) |
| `POST [/k/<key>]/app/feedback.php` | `X-Upload-Token` | feedback.php (`{entries:[…]}` → `{ok, entries}`), plus types `lthr`/`hrmode` (validated like `load_model.valid_setting`) and `home_location` (B16: `{lat, lon}` rounded to 2 decimals server-side too; no coordinates = cleared; kept out of coach.json; the forecast from Open-Meteo is cached ~3 h in kv `weather` and published as `coach.json` `weather`) |
| `POST [/k/<key>]/app/activity_exclude` (`{id, reason: "not_mine"\|"exclude_metrics"\|null}`), also `/me/app/…` and the cb path | `X-Upload-Token` / session / cb Basic Auth | B83 mark a ride as not yours (out of every number and list), ignore it for FTP / curve / peaks only, or include it again; schedules a rebuild. Marks live in `activity_marks`; summary.json and static data carry `excluded` (what the UI offers "Include again" for), activities.json carries `excl: "metrics"` and the `suspect` hint |
| `POST [/k/<key>]/app/gear_service.php` (`{op:add\|update\|delete,…}`), `GET …/app/gear_service.php` | `X-Upload-Token` | B49 service log per bike (chain, brake pads, …): add / update / delete, list. Gear data in summary.json and the dashboard carry `services` with km since, km remaining and status ok / soon (80 %) / due |
| `POST [/k/<key>]/app/sync_request.php` | `X-Upload-Token` | sync_request.php (`{ok, requested_at}`). Starts a sync about 1 s later instead of within the hour |
| `POST [/k/<key>]/app/import?name=ride.fit` | `X-Upload-Token` | FIT / GPX / TCX (each also `.gz`) / .zip upload (one request, ≤ 95 MB). A small single file is answered with its result directly; anything else becomes a background job |
| `POST …/app/import/start` → `{upload_id}`, `PUT …/app/import/<upload_id>/<n>` (parts in order, ≤ 90 MB each), `POST …/app/import/<upload_id>/finish` | `X-Upload-Token` | chunked upload for archives of any size |
| `GET …/app/import/<job>` | `X-Upload-Token` | job status and per-file results (inserted / kept / failed / skipped, duplicate status) |
| `POST [/k/<key>]/app/export` (also `POST /me/export`), `GET …/app/export/<id>[?status=1]` | `X-Upload-Token`, session, or the cb Basic-Auth path (`/health/cb/app/export`, `X-Pacivo: 1`); never the read key | B50 data export, see §Data export |
| `GET /healthz` | – | |
| `GET\|POST https://<worker>.workers.dev/strava/webhook` | Strava's `verify_token` (GET) / subscription + athlete id (POST) | Strava push subscription, see below. workers.dev host only |
| `GET /polar/callback`, `POST /polar/webhook` (workers.dev host only), `GET\|POST /me/polar/connect`, `POST /me/polar/disconnect` (also `…/app/polar/connect|disconnect` on the upload-token and cb paths) | signed state (callback), HMAC signature (webhook), session / upload token / cb | Polar AccessLink (B40), see §Polar |
| `/admin/status`, `/admin/import`, `/admin/rebuild` (`{now}`), `/admin/sync`, `/admin/recheck` (exclusions + dedupe), `/admin/export[?files=1]` (full SQL dump), `/admin/strava_tokens`, `/admin/strava_app`, `/admin/kv`, `/admin/ingest/*` (athlete endpoints for any athlete), `/admin/wipe` (scratch athletes only) | `Authorization: Bearer <ADMIN_TOKEN>` | `?athlete=<name>` selects another DO |

Outputs are served with `ETag` and `Cache-Control: no-cache` (a 304 on revalidation), and gzip is applied by Cloudflare
(the 6.2 MB page goes over the wire as 2.5 MB). Errors use the PHP shapes `{ok:false,error}` with 400/403/405.
A wrong read key returns 404.

Upload auth is unchanged: the Worker compares SHA-256(`X-Upload-Token`) with `UPLOAD_TOKEN_SHA256`,
exactly like the PHP files, so the app's existing token works.

## Secrets (names only — `wrangler secret put` / `scripts/put_secrets.py`, never in files)

`UPLOAD_TOKEN_SHA256`, `READ_KEY`, `ADMIN_TOKEN`, `TOKEN_ENC_KEY` (AES-GCM key for per-athlete Strava
credentials and tokens in SQLite), `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REFRESH_TOKEN`
(bootstrap only. Each athlete's own app and rotated tokens live encrypted in their DO), and, production only,
`CB_AUTH_SHA256` (login hash for `braunholz.com/health/cb`, see below), and, production only, `STRAVA_VERIFY_TOKEN` (+ optional
`STRAVA_SUBSCRIPTION_ID`) for the Strava push subscription (see below), and `ANTHROPIC_API_KEY` for the coach chat (see "Coach chat"; vars `COACH_CHAT`, `COACH_MODEL`, `COACH_MONTHLY_TOKENS`).
`POLAR_CLIENT_ID`, `POLAR_CLIENT_SECRET`, `POLAR_WEBHOOK_SECRET` for Polar (see §Polar; the feature is off while the first two are unset).
Generated values are stored in `cloud/.secrets/` (mode 600, git-ignored).

Vars in `wrangler.toml`: `TIMEZONE=Europe/Berlin` (the coach's "today"), `SYNC_ENABLED=off`,
`STRAVA_REFRESH=off`. The last two stay off in staging so the Worker never rotates the Mac's
refresh token.

## Coach chat (B75)

The athlete writes or dictates a message; the coach answers in 1-3 plain sentences and may propose plan changes that the athlete confirms with one tap. Nothing changes without that tap. Code: `src/coach_chat.js` (runs in the athlete DO), routes in `src/index.js`, tests `tests/coach_chat.test.mjs` (mocked fetch).

Endpoints (`X-Upload-Token`, optional `/k/<key>` prefix, like `feedback.php`):

- `POST /app/coach_chat` `{message ≤1000, context:{tab:"coach"|"plan", week?, date?}, client_now?, voice?}` → `{ok, msg_id, reply ≤400, proposals:[{id, label, detail, entries:[{id, type, value}]}], followup}`. Errors, always HTTP 200 with `{ok:false, error}`: `chat_off`, `limit`, `unavailable`. A bad request is 400.
- `POST /app/coach_chat/apply` `{msg_id, proposal_ids}` → `{ok, applied, note}`. Writes the entries through the feedback validator, rebuilds and returns the engine's note for the first affected week (`null` for notes or when unavailable). Re-applying is a no-op (`note: null`). Unknown `msg_id`: 404.
- `GET /app/coach_chat?limit=30` → `{ok, messages:[{msg_id, at, role, text, proposals?, applied?}]}` (oldest first, max 100). `DELETE /app/coach_chat` wipes the history.

Entry types: `feel rpe sick well avail event block week_easy long_day hours_week move skip` and the new `note` (`{date, text ≤280}`, stored and exported as context, ignored by the engine). `value` is the feedback entry without `id`/`type`/`created`; `value: null` deletes an open entry (only ids of existing entries). Proposals with any invalid entry are dropped whole; at most 3 per answer.

How it works: the context (today, readiness and form, this week's sessions, next 2 weeks, last 3 activities, open blocks/sickness, last 6 turns) is built from the engine view model (`CoachEngine.model` on the stored `coach.json`, the generated module `assets/coach_engine.mjs`), cached per build, and has no GPS and no names. The system prompt carries the voice, the rules, the entry shapes and the weekday dates of this and next week. One forced tool call (`respond`), `max_tokens` 600, 20 s timeout, one retry on 529.

**Consent (B106):** without a current `ai_coach_anthropic` consent `POST /app/coach_chat` answers **HTTP 428** `{ok:false, error:"consent_required", message}` and nothing goes to Anthropic; the Monday review is skipped (`skipped:no_consent`). The owner's own athlete (not a `u-…` account) that used the chat before consents existed is logged once as version `legacy` and keeps working. See §Consent.

Limits and switches: 60 messages per day, `COACH_MONTHLY_TOKENS` per calendar month (default 2 M, input + output as reported by the API), history kept 90 days (pruned on write), removed by `DELETE` and by the athlete wipe. `COACH_CHAT` must be `on` and secret `ANTHROPIC_API_KEY` set, else `chat_off`; both environments ship `off`. `COACH_MODEL` defaults to `claude-sonnet-5-5` (Haiku 5.5 answered simple questions too weakly). The chat table is SQL migration 7 (`coach_chat`); migration 8 adds the answering `model` per coach row, migration 9 the `kind` (see Weekly review).

Cost per athlete: `GET /admin/coach_usage?athlete=<name>[&months=3]` (admin token) → per month and model: replies, tokens in/out, estimated USD at list prices (`PRICES` in `src/coach_chat.js`; Sonnet 5.5 $2 / $10 per million tokens, about $0.007 per reply at ~2.5 k in / 200 out).

### Weekly review (B21)

On Monday morning the coach writes a short review of last week and the coming one, into the same chat. Code: `src/coach_review.js` (athlete DO), tests `tests/coach_review.test.mjs`.

- **Trigger:** the hourly cron (`tick('cron')`): the first run after 06:00 Europe/Berlin on a Monday, once per week per athlete (kv `review_week` = that Monday), only with `COACH_CHAT=on` and the key set. Skips that are final for the week: no data last week (no activity, health row, feel, RPE or note), monthly token cap reached. A failed model call stores nothing and retries on the next hourly run.
- **Context:** the engine view model of the last Sunday (days Mon-Sun: planned session vs done, status, TSS done vs target, key sessions done/planned), average sleep, HRV and resting HR of the week vs the week before, the athlete's feel / RPE / notes, plus the chat context for the coming week (status, this week, next 2 season weeks, open items). No GPS, no names.
- **Model:** one call through the chat's `callModel` (tool_choice auto) with the `review` tool: `headline` (80), `what_went_well` (max 2), `watch` (max 2), `next_week` (max 3), `proposals` (max 2, same entry types and validation as chat; a proposal with a bad entry is dropped).
- **Storage:** a `coach_chat` row, role `coach`, `kind` = `review` (SQL migration 9, nullable), `text` = the review JSON plus `week` (the Monday reviewed), tokens and model as for answers, so it counts toward usage, cost and the monthly cap. Proposals use the normal `POST /app/coach_chat/apply` with the row's `msg_id` (`r-…`).
- **History:** `GET /app/coach_chat` returns such rows as `{msg_id, at, role:"coach", kind:"review", text (plain text of the review), review:{headline, what_went_well, watch, next_week, week}, proposals?, applied?}`.
- **Test trigger:** `POST /admin/coach_review?athlete=<name>[&now=<ISO time>]` (admin token) → `{ok, status: stored | skipped:<chat_off|limit|no_data> | unavailable, msg_id?, proposals?}`. It ignores the Monday / once-a-week rule (and does not use up the weekly slot), but honours chat switch, cap and no-data.
- **Apps:** iOS renders the row as a compact card in `CoachChatView`, and the Coach tab shows one line "Your week in review" under the hero while the newest review is unread (read state is local, `UserDefaults`). The web chat panel is not on main yet, so there is no web card.

## Website (B55)

Marketing site for Pacivo, English `/` and German `/de/`, plus `/privacy` (DE + EN), `/imprint`, `/terms` (drafts marked "Entwurf – vor Veröffentlichung prüfen lassen", placeholders `[[NAME]]`, `[[ANSCHRIFT]]`, `[[E-MAIL]]`). Source: `site/` (hand-written HTML, `site.css` on top of `design/tokens.css`, inline SVG device frames, no cookies, no external fonts or scripts, strict CSP). Screenshots: see `site/img/README.md`.

- **Build:** `python3 cloud/scripts/sync_assets.py .` bundles `site/` (+ tokens prepended to `site.css`) into `cloud/assets/site_bundle.txt` (JSON, binary images base64); CI fails when it is stale, like `dashboard.html`. Edit `site/`, never the bundle.
- **Serving:** `src/site.js`, called first in `index.js`. Pages only on hosts in the `SITE_HOSTS` var (production `braunholz.com`) and only for `/`, `/de/` (`/de` redirects), `/privacy`, `/imprint`, `/terms`, `/site.css`, `/img/<file>`; everything else falls through unchanged (`/health/cb*` stays Basic-Auth, the AASA route is not touched). Staging has no `SITE_HOSTS` route; the pages are verified by tests and the dry run.
- **Routes (wrangler.toml, production):** exact patterns `braunholz.com/`, `/de`, `/de/`, `/privacy`, `/imprint`, `/terms`, `/site.css`, `braunholz.com/img/*`, `braunholz.com/site/beta*`, next to the existing `braunholz.com/health/cb*`. A pattern without `*` matches that URL only, so the WordPress remains reachable for all other paths. E-mail / MX records are not touched. **The apex DNS record (A/AAAA/CNAME for `braunholz.com`) must be proxied (orange cloud)**, otherwise Workers routes never see the request. A later own domain: add its host to `SITE_HOSTS` and routes for it.
- **Beta sign-up:** `POST /site/beta` (form or JSON: `email`, `consent`, `lang`, honeypot `website`) stores e-mail, consent time, language in `DirectoryDO` table `beta_signups` and sends a double-opt-in mail through `getMailer` (link `GET /site/beta/confirm?t=hb_…`, token stored as hash, 14 days). Honeypot filled: success page, nothing stored. Limits: 10 / h per IP (429), 3 / h per address (same answer, nothing sent). No mailer configured or send failing (today in production: no provider yet): stored as pending (`mail_sent = 0`), answer 202 "will follow"; nothing resends it yet. Unconfirmed rows are deleted after 14 days. List the confirmed addresses with `SELECT email FROM beta_signups WHERE confirmed_at IS NOT NULL` (no admin route yet).
- **Hosting claim:** Durable Objects and R2 are not pinned to an EU jurisdiction, so the texts do NOT promise EU hosting; they promise export, deletion and no selling of data. Add the claim only after a jurisdiction is set.
- Tests: `tests/site.test.mjs`.

## Accounts and sign-in (B36, backend)

New users start on their own: **e-mail code once, then a passkey (WebAuthn) as the default login**. Without a passkey (`POST /auth/email/session` with the registration token) the proven e-mail signs in directly; the next e-mail sign-in can add one. Code: `src/auth/` (`index.js` routes and
sessions, `webauthn.js` verification with WebCrypto only, `directory.js` storage, `mailer.js`). Tests: `tests/auth.test.mjs` (a software
authenticator generates real ES256 / RS256 registrations and assertions). iOS client: see "iOS client" below.

**Storage: one global Durable Object `DirectoryDO` (SQLite), not D1.** No database id to create by hand (the class migration `v2` is enough),
strongly consistent and serialised (one-time codes, attempt counters, single-use challenges and rate limits need atomic read-modify-write),
and off the hot path (athlete data never passes through it). Limit: one instance is one thread, which is fine for thousands of users; shard
by e-mail hash if ever needed. Tables: `accounts(id, email, email_hash UNIQUE, athlete, created_at)`, `credentials(id, account_id, public_key COSE,
alg, sign_count, transports)`, `sessions(token_hash, kind, …)`, `email_codes`, `challenges`, `rate`, and the empty `identities(provider, subject,
account_id)` for Sign in with Apple. Minimal data: the normalised e-mail (hash = SHA-256 with optional `AUTH_PEPPER`), public keys, token hashes. No IPs, no names.
Each account owns the athlete Durable Object `athlete:u-<account id>` (`athleteStub(env, "u-<id>")`). The owner's athlete `default` is untouched
and stays reachable through `READ_KEY` / `X-Upload-Token` as before (legacy requests never start with `hcs_`, so they never call the directory).

| Route | Notes |
|---|---|
| `POST /auth/email/start {email}` | sends a 6-digit code (10 min, max 5 wrong tries) through the mailer; always `{ok:true}`, known or unknown address. 10 / h per IP, 5 / h per address (further requests answer `ok` but send nothing) |
| `POST /auth/email/verify {email, code}` | `{registration_token}` (`hcr_…`, 15 min, single use). Wrong, expired, locked and never-requested all give the same 400 |
| `POST /auth/passkey/register/options` / `…/verify` | `Authorization: Bearer <registration_token>`. Creates the account (or, for an e-mail that already has one, adds a passkey = recovery), returns a login session. Attestation `none`, resident key + user verification required |
| `POST /auth/passkey/login/options` / `…/verify` | discoverable credential (no e-mail, nothing to enumerate); checks origin, rpId hash, challenge (single use, 5 min), UP + UV flags, signature, `userHandle`, and rejects a sign count that does not increase (0 / 0 tolerated) |
| `POST /auth/session/refresh`, `POST /auth/logout`, `DELETE /auth/account`, `GET /me` | refresh rotates the token; delete wipes the athlete DO (`/account/wipe`, only `u-…` names, plus its `backups/` and `exports/` in R2) first. Every deletion screen must point to "Export my data" first (iOS Settings and the web footer already say so), then all directory rows |
| `POST /auth/claim-legacy` | owner migration, one time: needs a session (Bearer) AND the legacy read key in `X-Read-Key` (constant-time compare with `READ_KEY`). Allowed only while no account owns `default` and the caller's own athlete is empty (`/account/empty` in the DO); then the account's athlete becomes `default` (nothing is copied; the empty `u-…` athlete is wiped). 401 no session, 403 wrong key, 409 claimed / account has data, 429 after 5 tries per hour per IP. Logged without keys or e-mail. |
| `POST /auth/apple` | 501. Extension point for Sign in with Apple: verify the identity token, `accountByIdentity` / `linkIdentity`, then issue a normal session |

**App Review account (B107):** with the Worker var `REVIEW_EMAIL` and a 6-digit Worker setting `REVIEW_CODE` (both set, else off) `POST /auth/email/start` for exactly that address sends nothing and `/auth/email/verify` accepts the fixed code (constant-time compare; 10 tries per hour on the address on top of the IP limits). The passkey step is normal; the account's athlete is the fixed `review` (never `u-…`), `DELETE /auth/account` removes only the directory rows (account, passkeys, sessions; no DO wipe, no R2 deletes) so the same address and code sign up again, `/auth/claim-legacy` answers 403, and the log carries only a marker (no address, no code). Seed and texts: `docs/APP_REVIEW.md`, `scripts/seed_review_athlete.py` (admin routes with `?athlete=review`).

**Sessions:** opaque `hcs_<32 random bytes>`, stored as SHA-256 only, returned in the JSON body (app: `Authorization: Bearer`) and as cookie
`hc_session` (`HttpOnly; Secure; SameSite=Lax`). 30 days, sliding (renewed on use, written at most hourly). Athlete-data routes accept a session in addition to the
read key / upload token, either on the normal paths or under `/me/…` (`/me/app/summary.json`, `/me/app/health_upload.php`, `/me/app/import…`; session only, 401 otherwise).
**CSRF:** SameSite=Lax plus an Origin allow-list (`AUTH_ORIGINS`): a cookie session on a state-changing request without an allowed `Origin` is ignored; Bearer needs none. All
`/auth` POSTs with a foreign `Origin` get 403. No CORS headers are sent (web client is same-origin).
**Config:** `AUTH_RP_ID`, `AUTH_ORIGINS` (iOS passkeys use `https://<rpId>`; production `braunholz.com`, staging its workers.dev host, both set in `wrangler.toml`), `MAILER` (`resend` in production and staging since 15 Dec 2026, sender `MAIL_FROM` in `wrangler.toml`; `log` writes the message to the Worker log, refused in production), optional `AUTH_PEPPER`. Without `AUTH_RP_ID` / `AUTH_ORIGINS` `/auth/*` answers 503.
**Mail (`src/auth/mailer.js`):** the `resend` adapter POSTs to `https://api.resend.com/emails` (the API key comes from the Worker secret named `RESEND_API_KEY`; the sender from `MAIL_FROM`); a code mail is plain text plus minimal HTML, English or German by `Accept-Language` (fallback English), no links, images or tracking. Without both values production answers 503 on `email/start`; a provider error answers 503 too (logged without the address).
**Originals in R2:** account athletes (`u-…`) store originals as `files/<athlete>/<sha1>` (`FileStore` scope, set from the `X-Athlete` header the Worker always overwrites in `athleteStub`); the owner's athletes keep `files/<sha1>` (never migrated). `/account/wipe` removes `backups/`, `exports/` and `files/<athlete>/`. The data export reads both key schemes.
**Cron:** `scheduled` visits `ATHLETES` plus a bounded slice of account athletes from the directory (`cronBatch`, rotating cursor per kind `cron` / `backup`, `CRON_ACCOUNTS_PER_TICK`, default 100, max 400). A directory error is logged and never blocks the owner's athletes. With more accounts than one slice, each athlete is reached every `ceil(n / slice)` ticks; raise the var or shard if that gets too slow.
**Apple App Site Association (`src/auth/aasa.js`):** `GET /.well-known/apple-app-site-association` on the `AUTH_RP_ID` host returns `{"webcredentials":{"apps":["<APPLE_TEAM_ID>.<bundle id>", …]}}` (`APPLE_BUNDLE_IDS`, default `com.braunholz.HealthDashboard`), `application/json`, no redirect; 404 on other hosts or while `APPLE_TEAM_ID` is unset. Production routes this exact apex path to the Worker (`wrangler.toml`; the apex DNS record must be proxied). Manual check after deploy: `scripts/smoke_deploy.sh --aasa-url https://<rpId>/.well-known/apple-app-site-association <worker url>` (not in the workflow, it needs the rpId host live). The app also needs the `webcredentials:<rpId>` associated domain.
**iOS client (B36, B105):** `HealthDashboard/HealthDashboard/AccountSession.swift` (Keychain `SessionVault`, `APIAccess`, `AuthClient`,
`PasskeyCeremony`, `AccountSession`), `SignInView.swift` (`RootView` launch gate + flow), `AccountView.swift` (Settings › Account, delete).
1. Launch: no session → Welcome. "Continue with e-mail" → `email/start` → 6-digit code (`oneTimeCode` autofill, auto-submits at 6 digits) →
   `email/verify` → registration token (memory only) → `passkey/register/options` → `ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: AUTH_RP_ID)`
   registration (user verification required, attestation none; challenge and `user.id` are base64url-decoded, the answer is sent as
   PublicKeyCredential JSON with base64url fields) → `passkey/register/verify` → session. "Sign in with passkey" → `login/options` →
   discoverable assertion (no allow list; `userHandle` = the account id bytes) → `login/verify` → session.
2. The session (`token`, issue time, e-mail) lives in the Keychain (`AfterFirstUnlockThisDeviceOnly`, so background Health sync and the morning
   brief work while locked), never in UserDefaults. Rotated through `session/refresh` when older than a day (launch and foreground); a 401 there or
   on `GET /me` signs out locally.
3. Every athlete call uses `https://<API_HOST>/me/app/<file>` + `Authorization: Bearer` (summary/coach/activities/power/tracks/engine, `health_upload.php`,
   `feedback.php`, `sync_request.php`, `gear_service.php`, `activity_exclude`, `coach_chat[/apply]`, `export[/<id>]`). A new account gets 404
   "not built yet" for the outputs: the app treats that as "no data yet" and the Coach tab shows "Connect Apple Health to start".
4. Sign out: `auth/logout`, then local wipe. Delete account (Settings › Account › Delete account): explains what goes, offers "Export my data"
   (the B50 section) on the same screen, needs DELETE typed, calls `DELETE /auth/account`; on success the same local wipe. Local wipe = Keychain item,
   `Caches/health-data`, per-account UserDefaults keys (`LocalData.defaultsKeys`), the App Group container files the widget reads; then Welcome.
5. Release builds contain no read key or upload token (`#if DEBUG` around the legacy path, checked by `scripts/check_ios_release_keys.py`).
   The web dashboard has no sign-in UI yet: `/me/` serves it for a cookie session, but nothing sets that cookie in a browser, so the app hides
   "Open web dashboard" when signed in and the web has no "Delete account" button yet (add both with the web sign-in).

**Known follow-ups:** adding a passkey while signed in; device upload tokens (Phase 2 plan).

## Consent (B106)

Append-only log in the athlete DO (migration 15, table `consents`: kind, granted, version, at, client); the newest row per kind decides. Code `src/consent.js`, tests in `tests/coach_chat.test.mjs`.
- `GET /me/app/consent` → `{ok, version, consents:{health_data, ai_coach_anthropic}}`; each kind is `null` (never asked) or `{granted, version, at, client, current}`; `current` = granted on the present text version (`version` in the answer, `CONSENT_VERSION`) or `legacy`.
- `POST /me/app/consent` `{kind: "health_data"|"ai_coach_anthropic", granted: bool, version?: "YYYY-MM-DD", client?: "ios"|"web"}` → same answer. The server stamps `at`. Withdrawal = a new row with `granted:false`.
- The wording lives in the clients (iOS `ConsentText.swift`, web `CONSENT_VERSION` in `dashboard.html`). Changing it: bump the date in all three places; everybody is asked again. Clients ask when the kind is not `current`.
- `consents.json` is part of the data export; also the cb path (`/app/consent`) for the web dashboard.

## Data export (B50, GDPR Art. 20 / EU Data Act)

Self-service, whole-account export as one ZIP. Code: `src/data_export.js` (ZIP writer, job runner), glue in `athlete_do.js`, routes in `athleteWrite` (`index.js`), tests `tests/data_export.test.mjs`.
- `POST /me/export` (or `/app/export` with the upload token, or the cb path) starts a job in the athlete DO and answers `202 {id, status:"running", progress}`. A running job is returned instead of starting a second one. **2 exports per rolling 24 h** (429 after that). 503 without the R2 bucket.
- `GET …/export/<id>?status=1` is always JSON: `running | done | failed | expired` plus `progress {files_done, files_total}`. Without `status=1` and when `done` it returns the ZIP (`Content-Type: application/zip`, `Content-Disposition: attachment; filename="pacivo-export-<date>.zip"`). Auth is required for both; unknown id 404, expired 410.
- **Work in chunks:** one DO alarm per step (about 48 MB of originals), the R2 multipart upload is resumed between steps (`export_jobs.state` holds parts and ZIP entries, `export_jobs.buf` the not-yet-uploaded tail, under 8 MB). The cron tick also resumes a stuck job. A failure aborts the upload and marks the job `failed`.
- **Storage:** R2 `exports/<athlete>/<id>.zip`. They expire after **7 days**; the hourly cron deletes the object and the row. Account deletion removes `exports/<athlete>/` too.
- **ZIP (STORE only, ZIP 3.1 data descriptors, < 4 GB):** `README.txt` (schema, units), `activities.csv` + `activities.json` (with `strava_raw`), `health_daily.csv`, `feedback.json`, `coach_chat.json`, `settings.json` (incl. sessions per week and the strength profile, B93), `consents.json` (B106), `plan_inputs.json`, `gear.json` (+ service log), `files_index.json`, and `files/<sha8>_<name>` with the original uploads. An original is read from the athlete's SQLite chunks, else from R2 under the per-athlete key `files/<athlete>/<sha1>`, else the legacy global key `files/<sha1>` (the owner's uploads); a missing one stays as an empty entry with `included:false` in `files_index.json`.
- **Never in the export:** tokens, client secrets, keys (`strava_oauth`, `strava_app`, config or JSON keys that look like token / secret / password / api key / client id are dropped at any depth). GPS: only inside the original files; the Strava `map`, `start_latlng`, `end_latlng` fields are removed.
- Clients: iOS Settings "Your data" (`DataExportView.swift`, polls then share sheet) and the web footer link (`webExport()` in `dashboard.html`).

## Private dashboard (braunholz.com/health/cb)

A password-protected entry point to the same dashboard as `/k/<READ_KEY>/`, without the read key ever reaching
the browser. Code: `src/private_dashboard.js`; tests: `tests/private_dashboard.test.mjs`.

- **Route (production only):** `braunholz.com/health/cb*` with `zone_name = "braunholz.com"` in `[env.production]`.
  Nothing else on the zone reaches the Worker; apex and `www` stay proxied to the WordPress at Host Europe.
  Staging has no route. There is deliberately **no `www` route** (one canonical host, smaller attack surface); `www.braunholz.com/health/cb`
  keeps going to WordPress. To enable it later: add a second route and add the host to `CB_HOSTS` in `private_dashboard.js`.
  Because of the trailing `*`, `/health/cbfoo` also reaches the Worker (it answers 401, or 404 once logged in).
- **Auth:** HTTP Basic. The SHA-256 of the decoded `user:password` string is compared in constant time with the secret
  `CB_AUTH_SHA256`. Secret missing: 503 `not configured`. Missing or wrong credentials: 401 with
  `WWW-Authenticate: Basic realm="Pacivo", charset="UTF-8"`.
- **Serving:** `/health/cb` redirects (302) to `/health/cb/`. `/health/cb/<rest>` is answered exactly like `/k/<READ_KEY>/<rest>` for
  the same athlete (`index.html`, `app/summary.json`, `coach.json`, `activities.json`, `tracks.json`, `power.json`, `coach_engine.js`). GET and HEAD only;
  the upload / import endpoints, `/admin` and `/healthz` are not reachable under `/health/cb`. Responses get
  `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`. Every request on the braunholz.com host is handled by this code and
  never falls through to the `/k/` resolver, so encoded paths, `//health/cb`, case variants etc. cannot bypass the login.
- **Writes and PWA:** the page may POST `app/feedback.php`, `app/coach_chat`, `app/coach_chat/apply`, `app/sync_request.php` (and GET `app/coach_chat`) under `/health/cb/`.
  Same Basic Auth, header `X-Pacivo: 1` required, `Origin` must match if sent, body <= 64 kB here (chat 20 kB, feedback 2 MB on top). The Worker forwards them as the
  default athlete via `athleteWrite` in `index.js` (the same code as the token / session path); everything else answers 404 / 405. `manifest.webmanifest`,
  `icon-192.png`, `icon-512.png` (`src/pwa.js`, icons from `scripts/gen_pwa_icons.py`) are served next to `index.html` on `/k/<key>/` and `/health/cb/`.
- **Relative URLs:** the generated `index.html` is self-contained (data is injected; the `/api/...` paths in it are virtual and
  handled in JavaScript, and the only absolute link, `/auth`, sits in a hidden screen). The `app/*.json` files are not fetched by the page, so no
  asset changes were needed. Relative links such as `app/summary.json` resolve under `/health/cb/` and under `/k/<key>/` alike.
- **Brute-force brake:** failed logins (credentials sent but wrong) are counted per `CF-Connecting-IP` in the Cache API. After 10 failures the IP gets
  `429` + `Retry-After: 900` for 15 minutes (the window restarts with each failure); a success resets the counter. The Cache API is per data centre and
  best effort, so this slows guessing but is not a hard limit. Use a long random password.

Set up (the password never goes into a file or the shell history of a shared machine; note the leading space):

```bash
 printf 'user:pass' | sha256sum | cut -d' ' -f1        # lower-case hex; replace user:pass
cd cloud && npx wrangler secret put CB_AUTH_SHA256 --env production     # paste the hex
```

Deploy: the route is created by `wrangler deploy --env production`, so the **Cloudflare API token needs Zone > Workers Routes > Edit
for braunholz.com** (in addition to the Workers permissions it already has), otherwise the deploy fails when it sets the route. Until the secret is set the
URL answers 503. Check: `curl -i https://braunholz.com/health/cb/` gives 401; `curl -u user:pass https://braunholz.com/health/cb/` gives 200.

## Polar AccessLink (B40)

Code: `src/polar.js` (Worker routes + Durable Object side), hooks in `src/athlete_do.js` (`tick`, status, rebuild options) and `src/index.js`; tests: `tests/polar.test.mjs`.
**Off** (routes answer 503 / 404, no pulls, no flag in summary.json) while `POLAR_CLIENT_ID` or `POLAR_CLIENT_SECRET` is unset.

**Setup** (once; nothing here deploys itself)
1. Register a client at <https://admin.polaraccesslink.com> (Polar Flow account). Authorization callback domain / redirect URL:
   `https://health-coach-api.post-071.workers.dev/polar/callback` (staging: its own workers.dev URL, or set the var `POLAR_REDIRECT_URI`). The callback must be on workers.dev; braunholz.com only routes `/health/cb*`.
2. `wrangler secret put POLAR_CLIENT_ID|POLAR_CLIENT_SECRET --env production`.
3. Webhook (optional, the hourly pull works without it): with the client credentials (Basic auth) call
   `POST https://www.polaraccesslink.com/v3/webhooks` with `{"events":["EXERCISE","SLEEP","ACTIVITY_SUMMARY","CONTINUOUS_HEART_RATE"],"url":"https://health-coach-api.post-071.workers.dev/polar/webhook"}`;
   the answer contains `signature_secret_key`: store it as the secret `POLAR_WEBHOOK_SECRET` (before or right after creating the webhook; Polar sends a PING first, which is answered 200 only with a valid signature).
4. Connect: the web page (Settings area at the bottom, `Connect Polar`, shown only when `summary.json` `sync.sources.polar` is true) or `GET /me/polar/connect` with a session. Polar asks for consent and redirects to the callback.

**Flow.** `connect` builds the Polar authorization URL (scope `accesslink.read_all`) with a state signed with a key derived from `TOKEN_ENC_KEY`
(athlete name + 10 min expiry; forged or expired state: 400). The callback exchanges the code (`polarremote.com/v2/oauth2/token`, Basic auth), registers the user
(`POST /v3/users`, 409 = already registered counts as success) and stores `{access_token, user_id}` encrypted (AES-GCM, like Strava's tokens; Polar tokens do not expire and have no refresh).
`disconnect` deregisters (`DELETE /v3/users/<id>`, best effort), forgets the token; imported data stays.

**Pull** (`polarPull`, from the DO tick: queued by the webhook / right after connecting, or when the last pull is over ~50 min old, i.e. the hourly cron; `POST /admin/polar_pull` forces one):
1. Exercises: `POST exercise-transactions` (204 = nothing new) → list → per exercise the summary and `/fit` → `buildActivities` + `storeFit` (the FIT importer; `raw_json.polar.exercise_id`; id is the file hash, so repeats are idempotent), then the usual
   FIT-aware dedupe from the earliest new date: a Strava (or other) copy of the same session is paired by the existing rule and, on a tie, the file copy loses. Committed (`PUT`) only when every exercise was handled (an exercise without a FIT file is skipped and counted).
2. Daily activity: `activity-transactions` the same way.
3. Sleep and Nightly Recharge: `GET /v3/users/sleep` and `/nightly-recharge` (last 28 days, idempotent).
All Polar-supplied URLs must be on `www.polaraccesslink.com` (the token is never sent elsewhere).

**Mapping to `health_metrics`** (date = wake-up date)
| Polar | column |
|---|---|
| activity `active-steps` / `active-calories` | `steps` / `active_kcal` |
| sleep `light_sleep + deep_sleep + rem_sleep` (s) | `sleep_hours` |
| sleep `deep_sleep` / `rem_sleep` / `light_sleep` / `total_interruption_duration` | `sleep_deep_min` / `sleep_rem_min` / `sleep_core_min` (Polar light ~ Apple core) / `sleep_awake_min` |
| sleep start to end | `sleep_inbed_min`, `sleep_onset_min` (negative before midnight), `sleep_wake_min` (clock times as sent, no time zone needed) |
| recharge `heart_rate_variability_avg` (RMSSD, ms) | `hrv_rmssd_ms` (new column, migration 12; Apple's SDNN fields `hrv_ms` / `hrv_night_ms` are never written by Polar, so readiness baselines do not shift; emitted in summary.json health rows, Worker-only in parity.py) |
| recharge `heart_rate_avg` (average heart rate while asleep) | `hr_night_min` (the night HR field; not `resting_hr`) |
| recharge `breathing_rate_avg` | `resp_rate` |
Precedence: **Apple Health first.** `fillHealthDays` never overwrites a value that exists. The only exception is a row Polar alone wrote (`source = 'polar'`), whose values later Polar pulls may refine.
An Apple Health upload afterwards overwrites Polar's values like any other (its upsert is `COALESCE(new, old)`), and then owns the row's `source`. Values go through the same range checks as the Health upload.

**Rate limits and errors** like `strava.js`: 40 calls per pull, `RateLimit-Usage` / `RateLimit-Limit` (15 min, 24 h) kept in kv `polar_rate` and used for `room()`; 429 or an exhausted budget keeps the pull queued for the next tick;
401 (token revoked at Polar) marks the athlete `unauthorized` and stops pulling until the athlete connects again. `/admin/status` gains `polar`: `enabled`, `connected`, `connected_at`, `last_pull`, `last_ok`, `error`, `unauthorized`,
`counts` of the last pull, `rate`, `rate_limited`, `last_event`, `ignored`, `webhook_secret` (never any token). `summary.json` `sync.sources` = `{polar, polar_connected}` (Worker-only, see `scripts/parity.py`).

**Webhook** `POST https://<worker>.workers.dev/polar/webhook`: public, workers.dev host only (404 elsewhere), 503 without `POLAR_WEBHOOK_SECRET`. Body limit 8 KB (413). `Polar-Webhook-Signature` must equal the hex HMAC-SHA256 of the raw body
(constant-time compare, 403 otherwise). `PING` answers 200; any other event answers 200 at once and hands `{event, user_id}` to the athlete's DO via `ctx.waitUntil`. The event is only a hint: a pull is queued only when `user_id` is the connected Polar user; nothing from it is stored.
Like the Strava webhook it is routed to the default athlete (multi-user routing by Polar user id is phase 2).

## Strava push subscription (webhook, B51)

New activities reach the Worker within seconds instead of waiting for the hourly cron. The cron sync stays as the safety net
(an event that is lost, rate-limited or fails is simply found by the next sync). Code: `src/strava_webhook.js` (route, validation,
event handling), hooks in `src/athlete_do.js` (`tick`, `/admin/status`); tests: `tests/strava_webhook.test.mjs`;
subscription script: `scripts/strava_push_subscription.py`.

**Route** `https://health-coach-api.post-071.workers.dev/strava/webhook`: public, on the workers.dev host only (404 on
braunholz.com and any other host, and not available under `/k/<key>/`). Other methods: 405.
- `GET ?hub.mode=subscribe&hub.challenge=X&hub.verify_token=Y`: Strava's validation. `verify_token` is compared in constant time with the secret
  `STRAVA_VERIFY_TOKEN`; right answers `200 {"hub.challenge":"X"}`, wrong or missing token 403, missing mode or challenge 400.
  **Secret not set: 503** (for GET and POST), so the feature is off until it is configured.
- `POST` event `{object_type, object_id, aspect_type, updates, owner_id, subscription_id, event_time}`: body limit 4 KB (413), strict shape check
  (400; only `activity` / `athlete`, `create` / `update` / `delete`, positive integer ids). If `STRAVA_SUBSCRIPTION_ID` is set, events of another
  subscription are ignored (200). Otherwise the Worker answers **200 immediately** and hands the event to the athlete's Durable Object via
  `ctx.waitUntil`; Strava's 2 s limit never depends on the Durable Object or Strava's API.

**What the Durable Object does** (the event body is only a hint; nothing from it is stored):
1. `owner_id` must equal the athlete's Strava id (`config.athlete`, filled by the sync's profile step). Other owners, or an id that is not known
   yet, are ignored with 200 and only counted (`webhook.ignored` in status).
2. `activity` create / update / delete: the id goes into a pending list, an alarm is set 2 s later (events within that window form one batch).
   The alarm (`tick`) fetches `GET /activities/<id>` with the athlete's own token, upserts the row like the sync (DetailedActivity fields such as
   `segment_efforts`, `laps`, `map.polyline` are dropped so rows look like the sync's), fetches the watts stream when the ride has power and no stream yet,
   then runs the same exclusion rules + dedupe pass as the sync. It respects `SYNC_ENABLED` (off: events are only logged as skipped) and the rate
   limiter (`room()`, 429). **Rate limit, error or a missing stream: the activity stays pending** and is retried at the next tick (at the latest the
   hourly cron; 5 failed tries are dropped, the sync still finds it). Repeating an event is harmless (same `event_time` = one log line; the upsert is idempotent).
3. `delete`: the local activity and what derives from it (streams, power efforts, NP, duplicate / exclusion / merge rows) is removed **only if Strava
   answers 404 for that id**, so a forged delete event cannot delete data. Never touches imported (negative id) activities. Safety net for missed
   events: at most every 20 h the sync lists the last 60 days on Strava and removes a stored Strava activity that is no longer listed, again only
   after `GET /activities/{id}` answers 404 (max 20 per run; `sync_log` field `deleted`). Strava API terms ask to honour deletions. The nightly backup keeps older copies.
4. `athlete` update with `updates.authorized = "false"` (deauthorization): the Worker checks with `GET /athlete`. Only when Strava rejects the token
   (401) is it recorded as `webhook.deauthorized` in `/admin/status`, syncing stops (cron and events; `/healthz/<key>` reports a problem) and the
   stored tokens are left as they are. A deauthorization that Strava does not confirm is ignored. Posting new tokens to `/admin/strava_tokens`
   (re-authorization) clears the flag.
5. Rebuild debounce: the first change opens a 60 s window (`REBUILD_DEBOUNCE_MS`); all events inside it share the single rebuild at its end
   (DO alarm, no timer per event). The data itself is stored within seconds; the dashboard files follow within about a minute.

`/admin/status` gains `webhook`: `events` (the last 20, newest first: `at`, `type` as `activity.create`, `id`, `result` such as `stored + stream`,
`updated`, `deleted`, `pending: rate limited`, `skipped: sync off`, `ignored: ...`), `pending`, `rebuild_due_at`, `ignored`, `deauthorized`, and whether the
secrets are configured (never their values).

Forged-event exposure: the athlete id and subscription id are not secret, so anyone can POST a well-formed event. The worst it can do is make the
Worker spend one or two Strava API calls per event (the pending list is capped at 50, the limiter applies). It cannot insert data, delete data or stop syncing.

### Setup (once; Christopher runs these, nothing here deploys itself)

```bash
cd ~/Git/health_agent/cloud                                  # repo checkout with .env (STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET) and cloud/.secrets/

# 1. verify token: random, kept only in cloud/.secrets (mode 600) and as the Worker secret
mkdir -p .secrets && chmod 700 .secrets
(umask 077; python3 -c 'import secrets; print(secrets.token_urlsafe(32), end="")' > .secrets/strava_verify_token)

# 2. Worker secret (production), paste the value of .secrets/strava_verify_token when asked (or: wrangler secret put ... < .secrets/strava_verify_token)
set -a; . ../.env.cloudflare; set +a                          # CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
npx wrangler secret put STRAVA_VERIFY_TOKEN --env production < .secrets/strava_verify_token

# 3. deploy the code (normal release flow: merge, tag, approval; or `npx wrangler deploy --env production`)
curl -s "https://health-coach-api.post-071.workers.dev/strava/webhook?hub.mode=subscribe&hub.challenge=x&hub.verify_token=wrong"   # 403 = deployed and secret set (503 = secret missing)

# 4. create the subscription (Strava calls the callback once and expects the challenge back within 2 s)
python3 scripts/strava_push_subscription.py create

# 5. check
python3 scripts/strava_push_subscription.py view             # id + callback_url
curl -s -H "Authorization: Bearer $(cat .secrets/admin_token)" https://health-coach-api.post-071.workers.dev/admin/status | python3 -m json.tool | grep -A12 '"webhook"'
# then upload / record a short activity: within seconds status shows `activity.create ... stored`, the dashboard follows within ~1 min

# 6. optional hardening: tell the Worker the subscription id that `view` printed (other ids are then ignored)
npx wrangler secret put STRAVA_SUBSCRIPTION_ID --env production
```

The athlete's Strava id must be known to the Worker: it comes from the sync's profile step (every 20 h) or the migrated `config.athlete` row. Until then
events are ignored (`webhook.athlete_id_known: false` in status); run `POST /admin/sync` once if so.

### Rollback

```bash
python3 scripts/strava_push_subscription.py delete          # stop Strava from sending events (the hourly cron carries on as before)
npx wrangler secret delete STRAVA_VERIFY_TOKEN --env production   # optional: the route answers 503 again
```
Deleting the subscription is enough to stop all webhook traffic; no data migration is involved (webhook state lives in `kv` keys `webhook_*`
and `strava_deauth`; no schema change). Redeploying the previous version leaves those keys unused. Create the subscription again later with `create`.
Strava allows one subscription per API application: if `create` says one exists, `view` shows it and `delete` removes it.

## Environments and deploy (current)

Two wrangler environments, `production` and `staging`, deployed by GitHub Actions (`.github/workflows/deploy.yml`). Names, URLs, secrets,
rollback, backups and migrations are in **docs/DEVELOPMENT.md**. The manual commands below remain valid, but add `--env production|staging`
(e.g. `npx wrangler deploy --env staging`).

## Deploy (manual, legacy notes)

```bash
cd cloud && npm ci
set -a; . ../path/.env.cloudflare; set +a           # CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
python3 scripts/sync_assets.py ../src               # dashboard.html, coach_engine.js, geojson, JS shim
npx wrangler deploy
python3 scripts/put_secrets.py ../src               # once / after a token change
python3 scripts/prepare_db.py ../src/strava.db ../work.db ../src/data/track_countries.json   # last arg optional (local cache)
python3 scripts/migrate.py [--mirror] ../work.db https://health-coach-api.post-071.workers.dev ../src/cache/whatsonzwift_sitemap.xml
```

Parity test (same DB copy, same instant):
```bash
(cd ../src && cp ../work.db strava.db && TZ=Europe/Berlin python3 export_static.py --local)   # never without --local
# copy app_export/* to ref/ and extract window._STATIC from health_export.html to ref/static.json
python3 scripts/fetch_outputs.py <url> ../out_worker <ref exported_at>
python3 scripts/parity.py ../ref ../out_worker
TZ=Europe/Berlin node scripts/coach_plan.mjs ../out_worker/coach_engine.js ../out_worker/coach.json <date>
node scripts/local_build.mjs <copy of work.db> ../out_local <now>   # same model on node:sqlite
```

Whenever `dashboard.html`, `coach_engine.js` or `export_static.py`'s JS shim changes: run `sync_assets.py`, then deploy.
When load_model / export_static / vo2max / workouts_lib / dedupe logic changes, port the change to
`src/model/*` and re-run the parity test.

## Monitoring

The GitHub Actions uptime monitor (`.github/workflows/monitor.yml`, every 30 minutes) was removed to cut Actions load. Monitoring now lives in the Worker itself:

- The Worker's own crons (`7 * * * *` sync and rebuild, `37 2 * * *` nightly backup, in both environments) run inside Cloudflare. A failed run appears in Workers Logs and invocation errors (search for `backup FAILED`).
- `GET /healthz` and `GET /healthz/<HEALTH_KEY>` still answer (see `docs/DEVELOPMENT.md`, section 7), but nothing polls them any more. The Worker does not alert on staleness by itself.

Follow-up (not built yet): point an external uptime monitor (UptimeRobot or Better Stack free plan) at `/healthz/<HEALTH_KEY>` on both Workers, or add a scheduled self-check that sends an alert. The `HEALTH_KEY_PRODUCTION` / `HEALTH_KEY_STAGING` GitHub secrets are no longer used.

## Cost (Workers Paid since 2026-11-27)

**$5/month base plan, no add-ons.** Included per month:
- 10M Worker requests and 30M CPU-ms.
- Durable Objects: 1M requests, 400k GB-s, and SQLite storage of 25 billion rows read, 50M rows written and 5 GB-month.

Our use is a small fraction of that:
- A rebuild reads about 149k rows. Even 30 rebuilds/day is about 135M rows/month, roughly 0.5 % of the included reads.
- Storage is 40 MB.
- Expected bill: $5/month flat.

What changed with Paid:
- `limits.cpu_ms = 300000` gives a 5-minute CPU ceiling per request/alarm. That's headroom for big imports. A rebuild needs about 1 s.
- There's no rows-read anxiety, so the hourly cron can stay hourly.
- Bulk imports could use **Queues** (included: 1M operations/month). I kept DO alarms, which process 25 files or 60 MB per run and re-arm.
  They keep one athlete's work serialised next to its data and need no extra binding. Queues become worth it if many
  athletes import at once.
- The Free-plan constraints in the earlier notes (10 ms Worker CPU, 5M rows/day) no longer apply.

Not enabled (would need Christopher's OK):
- R2: free up to 10 GB, but it has to be switched on in the dashboard.
- Paid add-ons.

## Cutover checklist

The orchestrator prepares, Christopher executes. Commands assume `cd ~/Git/health_agent`, plus the cloud folder (`cloud/`) with
`.secrets/` and `.env.cloudflare` loaded.

**0. Backup first (Mac)**
```bash
cp strava.db strava.db.before-cloud-cutover
cp tokens.json tokens.json.before-cloud-cutover
```

**1. Christopher stops the Mac job himself.** It's the only thing that refreshes the Strava token.
```bash
launchctl unload ~/Library/LaunchAgents/com.braunholz.healthcoach.sync.plist
launchctl list | grep healthcoach || echo "stopped"
```

**2. Final data copy.** It mirrors every table, including exclusions and merges.
```bash
python3 cloud/scripts/prepare_db.py strava.db /tmp/work.db data/track_countries.json   # last arg optional (local cache)
python3 cloud/scripts/migrate.py --mirror /tmp/work.db https://health-coach-api.post-071.workers.dev cache/whatsonzwift_sitemap.xml
```

**3. Hand over Strava.** The tokens are piped from tokens.json and never printed.
```bash
python3 - <<'PY'
import json, urllib.request, pathlib
env = dict(l.split("=", 1) for l in pathlib.Path(".env").read_text().splitlines() if "=" in l and not l.startswith("#"))
t = json.loads(pathlib.Path("tokens.json").read_text())[env["STRAVA_CLIENT_ID"].strip()]
adm = pathlib.Path("cloud/.secrets/admin_token").read_text().strip()
req = urllib.request.Request("https://health-coach-api.post-071.workers.dev/admin/strava_tokens", method="POST",
      data=json.dumps({k: t[k] for k in ("access_token", "refresh_token", "expires_at")}).encode(),
      headers={"Authorization": "Bearer " + adm, "Content-Type": "application/json"})
print(urllib.request.urlopen(req).read().decode())
PY
```
Then, in `cloud/wrangler.toml`, set `SYNC_ENABLED = "on"` and `STRAVA_REFRESH = "on"`, and deploy:
```bash
cd cloud && npx wrangler deploy
```
Check with `curl -X POST -H "Authorization: Bearer $(cat .secrets/admin_token)" …/admin/sync`, then `…/admin/status`.

**4. iPhone app (no new build needed).** Settings → data URL =
`https://health-coach-api.post-071.workers.dev/k/<READ_KEY>/app/`. The read key is in `cloud/.secrets/read_key`.
Downloads use base + file name, and uploads use base + `health_upload.php` / `feedback.php` / `sync_request.php`, so everything moves together.
For the next build:
- `DataStore.defaultURL` → the Worker URL.
- `SettingsView` web link → the Worker page.
- Drop the `braunholz.com` ATS exception.
- Re-enable `ServerSync` (the cloud now syncs within about a minute) and shorten its 65-minute poll to about 2 minutes.
- Reword the "your Mac …" texts.
- Optionally add a "Share FIT file" action that uses `/app/import`.

**5. Website.** Replace braunholz.com/health/index.html with a redirect to `…/k/<READ_KEY>/` (meta refresh or `.htaccess`
`Redirect 302`). Afterwards delete the public `app/*.json` and the PHP files there.

**6. Map tiles.** OpenStreetMap standard tiles (`map_key` is empty; no CARTO, no key). **Before a broad public launch,
move the map to an OSM-based host such as OpenFreeMap**, because OSM's tile usage policy doesn't allow heavy use.

## Rollback

The Worker never writes to the Mac or the FTP space.
1. In wrangler.toml set `SYNC_ENABLED/STRAVA_REFRESH = "off"`, then deploy.
2. Take a full backup of the cloud data:
   `python3 cloud/scripts/export_backup.py https://health-coach-api.post-071.workers.dev /tmp/cloud_export.db`
   This is the full SQL dump from `/admin/export`; `--files` adds the uploaded originals.
3. Bring the cloud-only data back:
   `python3 cloud/scripts/merge_back.py /tmp/cloud_export.db strava.db` (dry run), then add `--apply`.
   This copies health days, feedback, FIT imports, merges, overrides and exclude rules. Strava rows re-sync on the Mac.
4. Set the app URL back to `http://braunholz.com/health/app/`, restore the website index, and run
   `launchctl load ~/Library/LaunchAgents/com.braunholz.healthcoach.sync.plist`.
5. If the Worker rotated the Strava refresh token, the Mac's tokens.json is stale. Re-authorize once via strava_server.py.

## FIT import and bulk archives (B44)

- `src/fit/decode.js` and `src/fit/activity.js` port fit_import.py's decoder and mapping. They were checked against the 13 public
  sample files from `tests/fetch_fit_samples.sh` (python-fitparse test data): rows, raw JSON, watts streams, NP and efforts
  are identical to Python's `build_activities`, and so are the error messages for corrupt or non-activity files. Run `node tools/fit_golden_js.mjs`
  against `tools/fit_golden.py`.
- Storage and dedupe are the same as fit_import.store/reconcile: negative stable ids, `fit_imports`, a truncated copy never replaces a
  complete one, and the FIT-aware dedupe runs from the earliest imported date. Original files are kept (SQLite chunks, or R2 once bound).
- Archives are handled in `src/importer.js` and `src/zip.js`:
  - The ZIP reader works by random access, with ZIP64, stored and deflate entries, so no archive has to be in memory at once.
  - Nested ZIPs are queued as their own files. `.fit`, `.gpx`, `.tcx` and their `.gz` entries are imported.
  - A Strava export's `activities.csv` is read first and supplies name, type, description, commute, gear and the Strava id (for FIT, GPX and TCX alike).
  - GPX and TCX (also `.gz`): `src/track/xml.js` (streaming tag tokenizer, no dependency, 1 MB slices), `src/track/parse.js` (GPX 1.0/1.1 `trk/trkseg/trkpt`
    with `hr`, `cad`, `power`/`watts`/`PowerInWatts`, `atemp`, `speed`; TCX `Activity/Lap/Trackpoint` with `Position`, `AltitudeMeters`,
    `DistanceMeters`, `HeartRateBpm`, `Cadence`, TPX `Watts`/`Speed`/`RunCadence`) and `src/track/activity.js` (maps a track to the same
    record the FIT path produces, stored by the same `storeFit`). One activity per `trk` / `Activity`; id = `stableId("gpx|tcx:<sha1 of the unzipped file>")`, so re-importing is idempotent.
    - Moving time: seconds with speed >= 0.5 m/s (logged speed, else displacement over about +-3 s, so GPS jitter at a standstill does not count),
      power > 0 or cadence > 0 (bikes). Gaps longer than 30 s (5x the sampling interval for sparse files) are pauses. TCX lap `TotalTimeSeconds` caps it.
    - Distance: TCX lap totals, else trackpoint `DistanceMeters`, else GPS (moving steps only). Elevation gain: 5-point moving average, then 2 m hysteresis.
    - Power: NP and best efforts from the 1 s series; values above 3000 W, HR outside 25-250 and cadence above 250 are dropped as sensor glitches.
      `device_watts` is true for power from a file unless the ride is virtual (sport VirtualRide/VirtualRun, Zwift/MyWhoosh/Rouvy... creator or name,
      Watopia coordinates, or Strava `Virtual Ride`): Zwift's power in a Strava GPX is simulated and must not count as a power meter.
    - Sport: `activities.csv` type, else GPX `<type>` / TCX `Sport`, else a guess (power or >= 16 km/h average -> Ride, otherwise Workout; flagged in `file_import.warnings`).
    - Time zone: files carry UTC only, so `start_date_local` uses Europe/Berlin like a FIT file without `local_timestamp`.
  - `activities.csv` (Strava export) overrides name, activity type (a Virtual type also sets `trainer`), description, commute and gear for GPX/TCX **and** FIT files.
    Gear is matched by name to an existing `gear` row (`raw_json.gear_id`); an unknown name is kept as `gear_name` only, no gear is created.
  - Duplicates: GPX/TCX rows have `raw_json.source` `gpx`/`tcx` and count as file copies in `dedupe` (`dedupe.py` and `model/dedupe.js`), like FIT: when a Strava row or another
    device recorded the same session, the weaker copy is hidden by the usual rule and, on a tie, the file copy loses. Nothing is deleted.
  - Results per file: `inserted` / `kept` (a truncated file never overwrites a complete one) / `failed` / `skipped` (route or waypoints without timestamps, unusable tracks of a multi-track file).
  - Tests: `node --no-warnings --test cloud/tests/*.test.mjs` (fixtures in `cloud/tests/fixtures/track/`, generator included; public samples via `bash tests/fetch_track_samples.sh`).
- Remaining B44 work:
  - Optionally match a CSV row's Strava id to an existing Strava activity directly, instead of by time overlap.
  - Add a progress UI in the app.

## Strava API terms

Each athlete sees only their own data. No Strava data goes to an LLM: the coach is the deterministic
`coach_engine.js`. Keep the future LLM gateway strictly separate from Strava-sourced fields.

## Phase 2 plan

### Multi-user onboarding (Sign in with Apple, own Strava app per user)

**Data model**
- A new D1 database `accounts` holds the global directory: `users(id, apple_sub UNIQUE, email, created_at,
  status)`, `sessions(token_hash PK, user_id, device, created_at, expires_at, last_seen)`,
  `devices(id, user_id, upload_token_hash, name, created_at, revoked_at)`, `athletes(user_id, do_name,
  strava_athlete_id UNIQUE, created_at)` and `audit(…)`. Each athlete's data stays in their own `AthleteDO`
  (`idFromName("athlete:<user_id>")`).
- In the athlete's DO, encrypted with `TOKEN_ENC_KEY` (AES-GCM, key name as AAD), already implemented:
  `kv.strava_app` = their own `client_id` / `client_secret`, and `kv.strava_oauth` = access / refresh token / expiry.
- Code changes are limited to the two resolvers in `src/index.js`. `athleteForUpload` becomes a lookup of the device token in D1, and
  `athleteForRead` becomes a session-cookie or bearer lookup. The `/k/<READ_KEY>` prefix stays for the current single-user app.

**Endpoints**
- `POST /auth/apple` verifies the Apple identity token (JWKS, `aud` = bundle id, nonce) and returns a session token (opaque,
  hashed in D1, 30-day sliding expiry). Passkey/email later go through `/auth/passkey/*` (WebAuthn).
- `POST /me/strava/app {client_id, client_secret}` stores the user's own Strava application (encrypted).
- `GET /me/strava/connect` returns the authorize URL for *their* client_id (state = signed nonce + user id, PKCE-like),
  with redirect `https://<worker>/strava/callback`. The athlete enters our Worker host as the
  *Authorization Callback Domain* in their Strava API settings.
- `GET /strava/callback` exchanges the code with their app's secret, stores the tokens and the athlete id,
  starts the backfill and redirects to `healthcoach://connected` (ASWebAuthenticationSession).
- Backfill runs from DO alarms in chunks that respect *their app's* quota (100 req/15 min, 1000/day).
  Each 15-minute window takes 200 activities per page plus up to about 80 streams, so a typical history needs roughly 1–2 days.
- `POST /me/devices` issues a per-device upload token. The app sends it as `X-Upload-Token`, which keeps the ingest
  endpoints unchanged. The legacy shared token stays mapped to Christopher only.
- `GET /me/app/*.json`, `POST /me/health`, `POST /me/feedback` and `POST /me/sync` take a bearer session token. The
  `/app/*.php` aliases stay for old builds.
- `DELETE /me` (delete account) deletes the DO storage and the D1 rows and deauthorizes at Strava.
- Strava deauthorization arrives as a webhook event with `"authorized": "false"`. The handler deletes the tokens and stops syncing. Data
  deletion on request follows Strava's terms.

**Webhooks vs. polling (Strava subscriptions are per application, so one per user app)**
- *Push:* during onboarding, call `POST /push_subscriptions` with the user's client_id/secret and the callback
  `https://<worker>/strava/webhook/<user_id>` (verify token per user). New activities arrive within seconds.
  It uses zero quota when idle, but needs a public callback, one subscription per app, re-creation if the user rotates
  their secret, and handling of the validation GET. Events carry only ids, so each one still costs 1–2 API calls.
- *Hourly polling (today's cron):* simple and robust, with no subscription state. It costs 24+ calls/day per athlete
  (well inside 1000/day) and adds up to an hour of latency, which the app's "sync now" request hides.
- Recommendation: push as the primary path, plus a daily poll as a safety net. Fall back to hourly polling if the
  subscription can't be created.

**iOS changes**
- A Sign in with Apple screen and a Keychain session.
- A "Connect Strava" flow: a short guide to creating a Strava API app (callback domain = Worker host), a form for
  client id/secret, then ASWebAuthenticationSession.
- Account-scoped base URL (`/me/…`), per-device upload token, HealthKit upload tied to the account, account
  deletion, and TestFlight first (a family member as the first tester, with their own Strava app and Apple Health).

**Security**
- Sessions and device tokens are stored only as hashes. Strava credentials are encrypted with AES-GCM.
- Rate-limit `/auth/*` and the ingest endpoints (Workers rate-limiting binding).
- Strict CORS. No athlete data under guessable URLs. Per-user webhook verify tokens.
- Audit log for admin access. Key rotation for `TOKEN_ENC_KEY` uses a key id in the box (`v`) and re-encryption on read.
- Move `/admin/*` behind Cloudflare Access.

**Strava capacity**
- With bring-your-own-app, every app serves exactly one athlete, so athlete capacity 1 is never exceeded and no review is needed.
- Christopher's own data stays in his own app.

### Other phase-2 items
- **Sources:** the FIT upload is done (phase 1b). GPX/TCX import is done (B44). Wahoo/Garmin APIs feed the same tables. Apple Health workouts/HR samples come from the app.
- **LLM gateway:** a separate Worker route with per-user quotas, fed only with non-Strava data or user-written text
  (Strava terms).
- **Efficiency:** per-activity derived cache (cuts rows read and CPU about 10×), so the 7 PMC ranges are computed once.
