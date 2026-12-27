# Development, environments and releases

Working product name: **Pacivo** (not final). Code, Worker and bundle names are unchanged for now (`health-coach-api`,
`com.braunholz.HealthDashboard`).

## 1. Environments

| | production | staging | dev (iOS Debug) |
|---|---|---|---|
| Worker | `health-coach-api` | `health-coach-api-staging` | – |
| URL | https://health-coach-api.post-071.workers.dev | https://health-coach-api-staging.post-071.workers.dev | uses staging |
| Data | Christopher's real data (mirror of strava.db) | **synthetic athlete only** (`scripts/synth_data.py`) | none of its own |
| Durable Objects | `ATHLETE` / `AthleteDO` (own namespace, script-scoped) | own namespace, no overlap | – |
| R2 bucket (binding `FILES`) | `health-coach-prod` | `health-coach-staging` | – |
| Strava | `SYNC_ENABLED=off` until the cutover | never (`off`, no Strava secrets) | – |
| Deploy | merge to `main` (automatic, after CI) or tag `v*` | push to `main` (automatic) | – |
| Wrangler | `--env production` | `--env staging` | – |

`cloud/wrangler.toml` defines both environments; wrangler does not inherit bindings or vars into `[env.*]`, so each lists
its own. The top-level name is a dummy on purpose: a bare `wrangler deploy` without `--env` creates an empty Worker and
cannot touch production.

R2 bucket layout: `files/<sha1>` (original FIT/ZIP uploads) and `backups/<athlete>/<YYYY-MM-DD>.sql.gz` (nightly dumps).
Cost: still the $5 Workers Paid base plan. R2's free tier (10 GB, 1M writes, 10M reads per month) covers our volume. No other add-ons.

The braunholz.com FTP site and the Mac sync job are **not** affected by any of this. The cutover is a separate step
(`cloud/README.md`, "Cutover checklist").

## 2. Branch, pull request and release flow

1. Nobody commits to `main`. Every change, by Christopher or an agent, goes through a **pull request** from a branch.
2. **CI must be green** (`.github/workflows/ci.yml`): Python tests and export smoke run, coach-engine golden test, Worker tests
   and config check, iOS build.
3. **Merging.** PRs from the orchestrating Claude session carry the marker `<!-- automerge -->` in their body; the
   **merge bot** (`.github/workflows/merge-bot.yml`) merges such a PR when CI succeeded for exactly its head commit and
   GitHub reports it cleanly mergeable. Christopher's own PRs (no marker) and drafts are never touched. Sub-agents never
   merge. Why a bot: auto-merge, rulesets and environment approvals need GitHub Pro for a private repo.
4. **Deploy.** After a merge (by the bot or by hand) `deploy.yml` runs CI again, deploys **staging**, then
   **production** automatically: there is no approval step on GitHub Free. With the optional `ADMIN_TOKEN` secret the
   workflow then rebuilds the outputs (`/admin/sync`). A tag `v*` from a Mac still deploys production too:
   ```bash
   git checkout main && git pull
   git tag -a v1.0.0 -m "release notes in one line" && git push origin v1.0.0
   ```
   The workflow checks `/healthz` for `"env":"production"` after deploying; a bad release is rolled back with
   *Actions → Deploy → Run workflow → rollback*.
5. App releases (TestFlight / App Store) are a separate step (see section 8 and "TestFlight from GitHub").

## 3. One-time setup (only Christopher can do this)

### 3.1 GitHub repository secrets for deploys
GitHub repo -> **Settings -> Secrets and variables -> Actions -> New repository secret**:
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare dashboard -> Workers & Pages -> right column "Account ID" (the same value as in `.env.cloudflare`).
- `CLOUDFLARE_API_TOKEN`: Cloudflare dashboard -> My Profile -> API Tokens -> **Create Token** -> template **Edit Cloudflare Workers**,
  Account Resources: only this account. Check that the token also has *Workers R2 Storage: Edit* (needed to deploy the R2 binding). Copy the
  token once and paste it into GitHub. Do not reuse the founder-VM token.

Until these exist the staging deploy step prints a warning and skips; nothing fails.

### 3.2 TestFlight from GitHub (B38)
Workflow `.github/workflows/testflight.yml`, manual only: Actions -> **TestFlight** -> Run workflow (optional test notes). It archives the
Release build on macos-26 / Xcode 26, signs it with cloud-managed signing through the App Store Connect API key and uploads it; build
number = run number, version = `MARKETING_VERSION`. It reads `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8` (whole .p8 file) from the repository settings. The key
needs the Admin role, or App Manager with "Access to Cloud Managed Distribution Certificate". The build appears in App Store Connect ->
TestFlight after Apple's processing (about 10-30 min); export compliance is answered by `ITSAppUsesNonExemptEncryption = false`.

### 3.2 GitHub Environment `production` with a required reviewer
**Settings -> Environments -> New environment -> `production`** -> tick **Required reviewers** -> add yourself -> *Save protection rules*.
(Optional: *Deployment branches and tags* -> only tags matching `v*`.) Also create an environment named `staging` (no rules).
Note: required reviewers on a private repo need a GitHub plan that supports environment protection; on a public repo it is free.

### 3.3 Recommended branch protection
**Settings -> Branches -> Add rule** for `main`: require a pull request, require status checks `Python tests + export smoke (synthetic DB)`,
`Coach engine regression (golden)`, `Worker tests + config check`; block force pushes.

### 3.4 Xcode (once)
See section 8.

## 4. Secrets (names only; values never in git, logs, PRs or chat)

Worker secrets, set per environment with `wrangler secret put NAME --env <env>` (own value per environment, never reuse production values in staging):

| Name | Used for | production | staging |
|---|---|---|---|
| `UPLOAD_TOKEN_SHA256` | sha256 of the app's `X-Upload-Token` | yes (existing) | yes (own token) |
| `READ_KEY` | `/k/<READ_KEY>/...` read prefix | yes | yes |
| `ADMIN_TOKEN` | `/admin/*` bearer | yes | yes |
| `TOKEN_ENC_KEY` | AES-GCM key for Strava credentials in the DO | yes | yes |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REFRESH_TOKEN` | Strava bootstrap | yes | **no** |
| `STRAVA_VERIFY_TOKEN` | Strava push subscription: validation token for `/strava/webhook` (503 until set) | yes | no |
| `STRAVA_SUBSCRIPTION_ID` | optional hardening: events of other subscription ids are ignored | optional | no |
| `POLAR_CLIENT_ID`, `POLAR_CLIENT_SECRET` | Polar AccessLink app (B40); the whole Polar feature is off while either is unset | when Polar goes live | optional (own Polar test app) |
| `POLAR_WEBHOOK_SECRET` | Polar webhook `signature_secret_key` (`/polar/webhook`: 503 until set); optional var `POLAR_REDIRECT_URI` overrides the OAuth callback URL | with Polar | no |
| `HEALTH_KEY` | optional: deep health check path key | optional | yes |
| `ANTHROPIC_API_KEY` | coach chat (B75): Anthropic Messages API key; without it the chat answers `chat_off` | when chat goes live | optional (own key) |
| `AUTH_RP_ID` | accounts: WebAuthn relying-party id. Vars in `wrangler.toml`: production `braunholz.com` (bound for good: changing it orphans every passkey), staging `health-coach-api-staging.post-071.workers.dev` (iOS Debug). `/auth/*` answers 503 while unset | set | set |
| `AUTH_ORIGINS` | accounts: allowed origins (`https://<rpId>`); also the CSRF allow-list | set | set |
| `MAILER` | e-mail code delivery: `log` (Worker log, staging only; refused in production), `resend` (Resend API; production var in `wrangler.toml`) | set | `resend` (set in `wrangler.toml`; `log` still possible for local tests) |
| `RESEND_API_KEY` (secret), `MAIL_FROM` (var or secret, e.g. `Pacivo <login@braunholz.com>`, address on the verified Resend domain) | `resend` adapter; until both exist `/auth/email/start` answers 503 in production | when sign-up opens | no |
| `APPLE_TEAM_ID`, `APPLE_BUNDLE_IDS` | not secrets, vars in `wrangler.toml`: served as `/.well-known/apple-app-site-association` on the `AUTH_RP_ID` host of each environment (production apex: release id; staging workers.dev host: release + `.dev`; passkeys on iOS); 404 while unset. Bundle ids: release `com.braunholz.HealthDashboard`, Debug `.dev` | set (team id from the Xcode project) | set |
| `CRON_ACCOUNTS_PER_TICK` | optional var: account athletes visited per cron tick (default 100, max 400) | optional | optional |
| `AUTH_PEPPER` | optional: salt for the e-mail lookup hash (changing it orphans accounts, set once) | optional | optional |

Coach chat vars in `wrangler.toml` (not secrets): `COACH_CHAT` (`on`/`off`, committed as `off` in both environments; flip it only after the key is set), `COACH_MODEL` (optional, default `claude-sonnet-5-5`; production sets it explicitly), `COACH_MONTHLY_TOKENS` (optional, default 2000000). See `cloud/README.md` §Coach chat.

GitHub secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `HEALTH_KEY_PRODUCTION`, `HEALTH_KEY_STAGING`.

Local files (git-ignored): `.env` (Mac job, `HEALTH_UPLOAD_TOKEN`, FTP, Strava), `.env.cloudflare`, `cloud/.secrets/`, `cloud/.dev.vars` (local `wrangler dev`),
`HealthDashboard/Config/Local.xcconfig` (staging key and token for the Debug app only). The iOS app has no `Secrets.swift` any more (B36): Release builds carry no key.
The staging secrets were generated on the founder's VM and live in `~/work/agents/b47/secrets-staging/` (files `read_key`, `upload_token`, `admin_token`, ...), mode 600.

## 5. Local setup

```bash
git clone https://github.com/braunholz/health && cd health
pip install -r requirements.txt
(cd cloud && npm ci)

# tests (same as CI)
bash tests/fetch_fit_samples.sh && python3 tests/test_fit_import.py     # FIT import
TZ=Europe/Berlin node tests/test_coach_engine.mjs                          # coach engine golden
TZ=Europe/Berlin node tests/test_workout_export.mjs                        # workout files (FIT / zwo / mrc)
TZ=Europe/Berlin node tests/test_coach_season.mjs                          # season plan + plan inputs (B59)
bash tests/fetch_track_samples.sh && node --no-warnings --test cloud/tests/*.test.mjs   # schema migrations + GPX/TCX import
scripts/ci_smoke.sh                                                        # synthetic DB: export_static.py --local + Worker model parity
```

Careful: `tests/test_fit_import.py` copies `./strava.db` if it exists; never leave a synthetic `strava.db` in the repo root.
`export_static.py` always needs `--local` outside production; never run it without it from a dev checkout (it would upload by FTP).
`scripts/ci_smoke.sh` runs in a scratch copy, so it cannot touch the real database or the track-country cache.

Local Worker with local DO + R2 (no Cloudflare account needed):
```bash
cd cloud
printf 'ADMIN_TOKEN=a\nREAD_KEY=b\nUPLOAD_TOKEN_SHA256=%s\nHEALTH_KEY=c\nTOKEN_ENC_KEY=%s\n' "$(printf test | sha256sum | cut -d' ' -f1)" "$(openssl rand -base64 32)" > .dev.vars
npx wrangler dev --env staging --test-scheduled --port 8799
python3 ../scripts/synth_data.py /tmp/s.db && python3 scripts/prepare_db.py /tmp/s.db /tmp/w.db
ADMIN_TOKEN=a python3 scripts/migrate.py /tmp/w.db http://localhost:8799
curl localhost:8799/k/b/app/coach.json | head -c 200
curl "localhost:8799/cdn-cgi/handler/scheduled?cron=37+2+*+*+*"        # runs the nightly backup into the local R2
```

Seeding the real staging Worker: the same `synth_data.py` -> `prepare_db.py` -> `migrate.py <staging URL>` with `ADMIN_TOKEN` from the environment.
Regenerating the coach-engine fixture (only when the coach.json format changes):
`python3 scripts/synth_data.py strava.db --end 2026-11-20` in a scratch copy, `export_static.py --local`, copy `app_export/coach.json` to
`tests/fixtures/coach.json`, then `TZ=Europe/Berlin node tests/test_coach_engine.mjs --update`.

Whenever `dashboard.html`, `coach_engine.js` or the JS shim in `export_static.py` change: `python3 cloud/scripts/sync_assets.py .` and commit `cloud/assets/` (CI fails otherwise).

## 6. Deploy, rollback, restore

Normal path: PR -> merge (staging) -> tag (production). Manual deploy from a machine with credentials:
```bash
cd cloud && npm ci
set -a; . ../.env.cloudflare; set +a
npx wrangler deploy --env staging            # or --env production (only for a release, normally done by the workflow)
npx wrangler deployments list --env production    # versions, newest first, with the release message
```

**The deploy gate (B87).** No human approval: the merge bot merges, `deploy.yml` deploys staging, and production only follows when the staging
"Smoke test" step passes (`production` needs `staging` success). Both jobs run `scripts/smoke_deploy.sh --env <env> --commit $GITHUB_SHA <url>`
(`--help`, `--dry-run` work offline). It uses public routes only and retries up to 6 times with a growing pause (new Worker versions need seconds to propagate):
- `/healthz` is 200, `ok:true`, `env` is the expected environment, answer under 4 s;
- `/version` (public, `{engine, api_compat, commit}`) reports the repo's `ENGINE_VERSION` (read from `coach_engine.js`) and the commit just deployed
  (the Worker is deployed with `--var COMMIT:<sha>`), so a stale deploy or an old version still being live fails the gate;
- an unknown route is 404, `/admin/status` without a token is 403, `/app/summary.json` without the read key is 404 (the guards are on);
- production only: `braunholz.com/health/cb/` without credentials is 401 (the zone route reaches the Worker and Basic Auth is on).
Optional: with the environment variable `SMOKE_READ_KEY` (a GitHub secret holding that Worker's READ_KEY, passed to the step) it also loads
`/k/<key>/app/coach.json` and the dashboard page. Not wired by default.
Not checkable without secrets: that the dashboard and `coach.json` render real data, athlete DO health (`/healthz/<HEALTH_KEY>`), Strava, uploads and sign-in.
If the staging credentials are missing the staging step skips with a warning (and so does its smoke test); production then deploys without a gate.
A failing **production** smoke test rolls production back automatically (`wrangler rollback`, step "Roll production back (smoke test failed)"; code only), then fails the run.
To add a human gate later (GitHub Team/Enterprise or a public repo): section 3.2 (required reviewer on `production`). Then the merge bot's deploys wait for the
reviewer; staging still deploys first and the smoke test keeps running. Not enabled now on purpose.

**Rollback of code** (a bad release):
- GitHub: *Actions -> Deploy -> Run workflow -> tick "rollback"* , or
- CLI: `npx wrangler rollback --env production` (previous version) or `npx wrangler rollback <version-id> --env production --message "why"`.
- Or fix forward: revert the PR on `main`, tag a new `v*`.

A rollback restores the Worker **code and config only**. Durable Object data and SQL schema stay as they are. That is safe because schema
migrations are additive (section 9): an older Worker ignores columns and tables it does not know, and `migrate.js` leaves a database that
a newer Worker already upgraded untouched.

**Restore data** (corruption, wrong import):
1. Every night a gzip'd SQL dump per athlete goes to R2: `npx wrangler r2 object get health-coach-prod/backups/default/<date>.sql.gz --remote --file b.sql.gz`.
2. Check it: `gunzip -c b.sql.gz | sqlite3 check.db "select count(*) from activities"` (or Python `sqlite3`). The dump was verified to restore to identical row counts.
3. Bring rows back with `cloud/scripts/merge_back.py` (dry run first, then `--apply`; copies health days, feedback, FIT imports, merges, exclusions) or re-import
   whole tables through `cloud/scripts/migrate.py --mirror` from a database built from the dump.
   `/admin/export` takes a fresh full dump on demand.
Before the b47 production deploy a full export was saved on the founder VM (`~/work/agents/b47/prod-backup/pre-b47-export.sql`).

## 7. Backups and monitoring

- **Nightly backup** (cron `37 2 * * *` UTC): each athlete's full dump -> `backups/<athlete>/<date>.sql.gz` in the environment's R2 bucket; the newest **30** are kept.
  Without a bound bucket the job logs `backup: skipped ...` and does nothing. Run one by hand: `POST /admin/backup` (admin token). Failures are logged
  (`backup FAILED`), recorded in table `backup_log` and make the cron invocation fail.
- **Original uploads** (FIT / ZIP) are stored in R2 under `files/<sha1>` (`src/files.js`). `POST /admin/files_r2?step=status|copy|free` moves files that an
  older version kept in the Durable Object into R2: `copy` copies, verifies (size and SHA-1) and switches reads to R2; `free` deletes the SQLite chunks only after re-verifying. Production had no stored originals when R2 was switched on, so there was nothing to move.
- **Workers Logs / observability** is enabled (`[observability] enabled = true`): Cloudflare dashboard -> Workers & Pages -> the Worker -> **Logs**.
  Search for `backup FAILED`, `schema`, or status `5xx`.
- **Liveness**: `GET /healthz` (public, no data): `{"ok":true,"service":"health-coach-api","env":"production"}`.
- **Deep check**: `GET /healthz/<HEALTH_KEY>` returns 503 with `problems` when the outputs were not rebuilt for 36 h, no Strava sync for 3 h (only when
  `SYNC_ENABLED=on`), the last sync or backup failed, or no backup for 36 h (only when R2 is bound). It contains no athlete data, only ages.
  Set it up once: `openssl rand -hex 16 | npx wrangler secret put HEALTH_KEY --env production`.
- **Alerts**: the GitHub Actions monitor (`monitor.yml`) was removed to cut Actions load; nothing polls `/healthz` any more (see `cloud/README.md`, Monitoring).
  Follow-up: an external service such as UptimeRobot / Better Stack free plan, HTTP(S) monitor on `/healthz` or keyword monitor on the deep URL, e-mail contact.
  Cloudflare has no built-in alert for a failed cron run that we know of; the deep check covers it. Also add a billing/usage notification in the Cloudflare
  dashboard (Notifications) so a cost surprise is visible.

## 8. iOS: Debug (dev) and Release (prod)

`HealthDashboard/Config/Debug.xcconfig` and `Release.xcconfig` are attached to the app target (the project-level settings are untouched).

| | Debug (Run from Xcode) | Release (Archive / TestFlight / App Store) |
|---|---|---|
| Bundle id | `com.braunholz.HealthDashboard.dev` | `com.braunholz.HealthDashboard` (unchanged) |
| Name | Pacivo Dev | Pacivo |
| Accounts (`API_HOST`, `AUTH_RP_ID`) | staging Worker `health-coach-api-staging.post-071.workers.dev` | production Worker `health-coach-api.post-071.workers.dev` |
| Athlete data | signed-in account (`/me/app/…`, Bearer), or the legacy data address (owner / dev mode) | signed-in account only |
| Legacy data address / upload token | `.../k/$(STAGING_READ_KEY)/app/` and `DEV_UPLOAD_TOKEN` from `Local.xcconfig`; Settings → Advanced → "Data address (developer)" | **none** (no read key, no upload token in the binary) |
| Apple Health upload | **never** (the dev app runs on the same phone and reads the same Health data) | yes, to the account |

**Data access (B36).** Every athlete call goes through `APIAccess` (`AccountSession.swift`): signed in → `https://<API_HOST>/me/app/<file>` with
`Authorization: Bearer hcs_…` (token in the Keychain, rotated after a day via `/auth/session/refresh`). Without a session a Release build has
no data address at all and shows the sign-in flow. The legacy code path (read key in the URL, `X-Upload-Token`) is compiled only under
`#if DEBUG`; a Debug build enters it from the Welcome screen ("Developer: use the data address of this build") or by saving an address
under Settings → Advanced, and Settings → Account → "Sign in with an account instead" leaves it.
`scripts/check_ios_release_keys.py` (CI job "secrets") fails when `Release.xcconfig` could pass a key into the bundle, when `Secrets.swift`
is back in the project, or when Swift code uses the legacy credentials outside `#if DEBUG`.

Mechanism: xcconfig -> `Info.plist` keys `HCAPIHost`, `HCAuthRPID`, `HCEnvironment`, `HCDataBaseURL` / `HCUploadTokenOverride` (Debug only,
emptied in Release after the `Local.xcconfig` include), `CFBundleDisplayName` -> `AppConfig`. The entitlement
`com.apple.developer.associated-domains` = `webcredentials:$(AUTH_RP_ID)`, so Debug and Release use different passkey domains.
The entitlement lives only in `HealthDashboardPasskeys.entitlements`, chosen by the build setting `APP_ENTITLEMENTS` (default since 16 Dec 2026: `HealthDashboardPasskeys.entitlements`, the owner is enrolled; on a free personal team set `APP_ENTITLEMENTS = HealthDashboard.entitlements` in `Local.xcconfig`, which drops passkey sign-in).

**Passkeys need, per environment:** the Worker's `AUTH_RP_ID` equal to the app's `AUTH_RP_ID`, `AUTH_ORIGINS` containing `https://<AUTH_RP_ID>`,
and `https://<AUTH_RP_ID>/.well-known/apple-app-site-association` listing `<TEAMID>.com.braunholz.HealthDashboard` (prod) or `….dev` (staging)
under `webcredentials.apps`. Passkeys are bound to the rpId for good: production uses braunholz.com (decided 15 Dec 2026).

**Owner migration (keep the existing data after the switch to sessions):** sign in on the app (Release or Debug), then Settings > Advanced > Link my existing data and paste the old data address once (the key is not stored). It calls `POST /auth/claim-legacy` with the session and the Debug read key; one time, only while the account is empty and `default` has no account (`cloud/README.md` §Accounts). Afterwards the session serves the old athlete `default`. Note: such an account cannot be deleted through `DELETE /auth/account` (the wipe refuses `default`).

**Christopher: what to do and check in Xcode**
1. `cp HealthDashboard/Config/Local.xcconfig.example HealthDashboard/Config/Local.xcconfig` and enter the staging `STAGING_READ_KEY` and `DEV_UPLOAD_TOKEN`
   (from `~/work/agents/b47/secrets-staging/read_key` and `upload_token`). It is git-ignored. `PROD_READ_KEY` is gone: delete it from an old `Local.xcconfig`.
2. Project -> target HealthDashboard -> **Info** tab: *Configurations* shows Debug and Release based on `Debug` / `Release` xcconfig.
   **Build Settings** -> search "bundle identifier": Debug `...HealthDashboard.dev`, Release `...HealthDashboard`. If Xcode shows a bold (overridden) value, delete the override.
3. **Signing & Capabilities**: Automatic signing with your team for both configurations. Both App IDs need **HealthKit** and **Associated Domains**
   (Xcode adds them on the first run with the entitlements file).
4. Run Debug on the phone: "Pacivo Dev" next to the real one, the Welcome screen; sign up with an e-mail (staging writes the code to the Worker log:
   `wrangler tail --env staging`), create the passkey, and the Coach tab shows "Connect Apple Health to start". Or use the developer entry to see the synthetic athlete.
5. Release: the owner's data lives in the athlete `default`, which no account owns yet: link it to your account on the server before you
   switch your phone to a Release build that has no key (see cloud/README.md §Accounts, "Known follow-ups").

CI builds Debug on a macOS runner (no placeholder files needed any more; blocking).

## 9. Durable Object SQLite schema migrations

`cloud/src/schema.js` + `cloud/src/migrate.js`. Every athlete Durable Object calls `migrate()` when it wakes (constructor, before any request).
- Versions 1-3 are the **baseline** (idempotent `CREATE ... IF NOT EXISTS` DDL plus old fix-ups). Everything after is an entry in `MIGRATIONS`
  (`{version, name, up:[sql]}`), applied once and in order, inside a transaction, and recorded in table `schema_migrations(version, name, applied_at)`.
  `kv.schema_version` is kept in step for older code and `/admin/status`. The common case (up to date) writes nothing.
- Adding a migration: append the next number to `MIGRATIONS`, write additive SQL, add a test in `cloud/tests/migrations.test.mjs` if it moves data, run
  `node --test cloud/tests/*.test.mjs` (it checks "fresh database equals upgraded database"). If the new tables are also needed by `DDL`, keep both consistent.
- **Backward-compatibility rules** (a rollback or a staggered deploy must keep working):
  1. Only additive changes: new tables, new nullable columns, new indexes. No `DROP`, `DELETE`, `RENAME`, no type change (the test rejects them).
  2. Never edit or reorder a shipped migration. Fix mistakes with a new one.
  3. Code must tolerate the old shape for one release: read new columns defensively, keep writing old columns.
  4. Remove a column only in two steps over two releases (stop using it, then drop it in a later migration after review by Christopher).
  5. A database written by a newer Worker than the running one is left alone (`newer: true`).
- Class migrations in `wrangler.toml` (`[[env.*.migrations]]`, Durable Object class tags) are a different thing and only change when a DO class is added, renamed or removed.

## 10. Coach engine versioning

`coach_engine.js` exports `engineVersion` (`ENGINE_VERSION`) and `apiCompat` (`API_COMPAT`).
- Bump `ENGINE_VERSION` on every behaviour change (rules, wording, numbers) and update the golden file on purpose
  (`TZ=Europe/Berlin node tests/test_coach_engine.mjs --update`, review the diff in the PR).
- Bump `API_COMPAT` only when the contract breaks: `coach.json` fields the engine needs, or the shape of the model it returns (`CoachModels.swift`).
  Additive, optional fields (like `trends`, engine v3) are not a break: older apps ignore them, a newer engine tolerates an older `coach.json`.
- The iOS app (`CoachEngineRunner.supportedAPICompat`, now `1...1`) runs a downloaded engine only if its `apiCompat` is supported; otherwise it keeps the
  bundled engine (`DataStore.rebuildCoach` falls back automatically). An engine without the marker counts as API 1. When you raise `API_COMPAT`, ship the new
  app (with the matching `supportedAPICompat` and the new bundled engine) **before** deploying the Worker that serves the new engine.

## 11. Data rules

- Real data (strava.db, Apple Health, FIT files, feedback) exists only in **production**, on the owner's Mac and in the production R2 bucket / Durable Object.
- Staging, CI, tests, screenshots, PRs and logs use **synthetic data** only (`scripts/synth_data.py`, seeded, deterministic) or public sample files.
- Never copy a production export or backup into staging or into a branch. GDPR data minimisation applies; if a bug needs real data to reproduce, Christopher decides case by case and the data is deleted afterwards.
- A dev iOS build never uploads Apple Health data.
- No secret values in git, issues, PRs, logs or chat. Names only.

## 12. Health trends (B45)

`CoachEngine.trends(coach, day)` in `coach_engine.js` (also `model.trends`, engine v3): slow changes in HRV, resting HR, sleep, weight and VO2max.
One computation for both front ends: the iOS Health tab ("Trends", `TrendsSection` in `HealthView.swift`, decoded as `CoachTrends`) and the web Health tab
(`renderHealthTrends` in `dashboard.html`). Tapping a card scrolls to the existing chart.
- **Input**: `coach.json` `health[]` now covers 420 days (readiness needs ~70, trends 90, plus the same 28 days a year ago) and carries optional `vo2` and `weight`
  next to `hrv`, `rhr`, `sleep`, `steps` (`export_static.py` and `cloud/src/model/export.js` build it identically; the app adds this phone's own days in `DataStore.injectHealth`).
- **Comparisons** (windows end today and are nested): 7-day vs 28-day mean, 28-day vs 90-day mean, current 28 days vs the same 28 days one year ago. HRV on ln scale.
  Baseline band = the 3 months before this week, mean +/- 0.5 SD (as the readiness' normal range).
- **Significance** (single days never count): a change is real only if it is at least the largest of 0.5 x personal day-to-day SD (smallest worthwhile change),
  2.5 x the standard error of the difference, and a per-metric floor (3% HRV, 1 bpm, 0.25 h, 0.3 kg, 0.5 ml/kg/min). Daily values are clipped to mean +/- 3 SD first.
  Too few readings give "Not enough data yet"; no reading for 10 days (weight 30, VO2max 60) gives "No recent ... readings". A metric never measured has no card.
- **Early warning**: two or more of HRV, resting HR and sleep moving the wrong way (and none moving the right way in the other window). The coach reacts conservatively:
  only a build week becomes a maintain week (never stronger, not when readiness already did it), evaluated on Monday like the readiness check, with a "Trend warning" line in
  the plan explanation and an entry in `plan.changes`. Texts describe patterns ("often goes with accumulated fatigue, stress or illness"), never a diagnosis.
- **Tests**: `TZ=Europe/Berlin node tests/test_health_trends.mjs` (synthetic flat, noisy-flat over 200 seeds, slow rise, combined drift, missing, little and stale data, last year, plan effect), also in CI.

### Readiness confidence and HRV method (engine v5, B10)

`_readiness` in `coach_engine.js`. Output keys added to `model.readiness`: `confidence` (high | medium | low | none), `confidenceNote` (why not high), `strain`, `hrvMethod` (overnight | spot).
- **Input**: `coach.json` `health[]` rows carry, only on nights that have a value, `hrvn` (hrv_night_ms), `hrmin` (hr_night_min), `core`/`deep`/`rem`/`awake` (sleep stage minutes),
  `hrday` (hr_day_bpm, average 08:00-20:00 outside workouts), `kcal` (active_kcal), `resp`, `temp` (wrist_temp_c; the engine derives the deviation from the median of the previous 30 days). `COACH_NIGHT_KEYS` in `export_static.py` and `cloud/src/model/export.js`
  are the same table; the app adds this phone's own nights in `DataStore.injectHealth`.
- **HRV**: overnight HRV is used when it has a baseline (20+ nights in days d-67..d-8) and 4+ readings this week; otherwise Apple's spot samples (old behaviour). The two scales are never mixed.
  Same ln-scale logic as before (7-day mean vs mean +/- SD of the baseline; levels unchanged). Heart rate: lowest overnight HR (20+ baseline nights) replaces resting HR, same thresholds.
- **Strain signals** (only when the night has them, personal baseline): breathing rate +1 /min vs 67-day mean, wrist temperature +0.5 C vs previous-30-day median, deep+REM share 8 points
  below usual or awake share 5 points above. Never red. One signal alone is a note (level `n`, no level change); two or more count as one amber.
- **Confidence** starts high and drops for: spot HRV only (max medium), fewer than 5 (medium) / 4 (low) HRV readings this week, spot readings scattering a lot (SD of ln > 0.3),
  a baseline under 30 days, no HRV reading for last night. Fewer than 20 baseline days: no readiness (`hasData` false) with the number of days in the summary.
- **Plan reactions**: low confidence softens them. Red acts as amber (main set cut by a third instead of moving the key session), amber only adds a note, and the Monday week-type
  downgrade is skipped. Medium and high react as before. How the athlete says they feel still counts.
- **Tests**: `TZ=Europe/Berlin node tests/test_coach_readiness.mjs` (also in CI), plus the coach.json keys in `cloud/tests/health_ingest.test.mjs`.
- **Score 0-100 and glance block** (engine v8, UX PR 1, additive): `readiness.score`, `raw`, `band` (g/a/r), `bandLabel`, `approx` (low confidence),
  `contributors[] {key, label, value, detail, normal, level, score, weight, penalty?, lo, hi, unit, status, action}` (B92, engine 38: `lo`/`hi` numeric usual range, null = open end, hours for sleep; `status` good / amber / red / note; `action` one plain line), `action` (hero line) and `history[14] {date, score, band}`; `glance.week {pct, plannedPct, done,
  target, expected, keyDone, keyPlanned}` and `glance.form {tsb, zone, label, ctl, ctlDelta7}`. `_readinessScore` reads the raw numbers `_readiness` keeps in `inputs`
  (not in the model). Phase 1: `level` drives the plan and the score is clamped into its band. `CoachEngine.readiness(c, day)` returns level + score for one day
  without the plan. Method: docs/METHODOLOGY.md. Tests: `TZ=Europe/Berlin node tests/test_coach_readiness_score.mjs` (also in CI).

## 13. Planned vs done: compliance scoring (B07)

The coach plans structured sessions; since engine v5 it also scores how each ride went against them (`compliance` in the model; `_compRun`, `_compScore` in `coach_engine.js`).
- **What was planned** is what the plan said that morning: for each of the last 10 days the engine re-runs `model(c', day)` with only the activities and load known then, so targets include the
  coach's own reactions. Cost: about 10 extra plan runs per model call (about 12 ms each in Node).
- **Matching**: a training ride (bike, 20 min or more) is scored against the session planned for its day. A key session of the day before that nobody rode, or the next day's key session, is
  taken instead (flag `moved`) when the ride shows that work (intervals in the stream; with summary data only: hard work within 60-125% of the planned length). Rest days, races, openers,
  FTP tests and runs are not scored. A planned key session with no ride on its day, the day after or a re-planned day is reported as missed (never used to change targets).
- **Data**: `coach.json` activities of the last 15 days with real power carry `ps`, the 1 Hz watts stream as 30 s averages (whole watts, half up). `export_static.py` and
  `cloud/src/model/export.js` build it identically (`watts30`; shared vectors `tests/fixtures/watts30.json`), so there is no Worker-only field. The Worker has no HR stream (only
  `watts_json` is stored), so heart-rate rides are scored from duration and average HR, not time in zone.
- **Scoring** (see the comment above `COMP_DAYS`): key sessions: work intervals = runs at 88% of the target power or more (gaps up to 60 s tolerated) lasting at least 65% of the planned
  minutes; score = 75% interval quality (97% of target = full, 80% = none, times the share of the planned duration) + 25% time in the target range. Endurance / long / recovery: duration plus an
  intensity cap (75% / 55% FTP, +5%); too hard when more than 20% (long rides 30%) of the ride is above it. Status: completed, partly, missed (no interval found / no ride), too hard.
- **Reaction** (key sessions only, `_compReact`): the last two rides of a family (VO2, threshold + sweet spot) not completed and below 97% of target: targets 2% lower; last one not completed: same
  targets (a raise from an "easy" rating is cancelled); nailed with a stream (score 90+): note that targets stay (raises still come from the rating). A too-hard easy ride puts a reminder of the
  cap on the next easy session. In heart-rate mode only the notes apply.
- **Display**: iOS Coach (day card, recent sessions, session detail: `ComplianceRow`) and the web Coach tab (day cards and session list).
- **Tests**: `TZ=Europe/Berlin node tests/test_coach_compliance.mjs` (nailed, faded, cut short, drops tolerated, too hard on an easy day, HR-only, moved, missed, no plan, reaction),
  `python3 tests/test_watts30.py`, `cloud/tests/watts30.test.mjs`; all in CI.


## 14. How it works page (B23)

`docs/METHODOLOGY.md` is the source of truth for how every number is made (method, constants, data, limits, validation).
`scripts/sync_methodology.py` renders it into the web "How it works" tab (the `how-page` section between the METHODOLOGY markers in `dashboard.html`)
and into `HealthDashboard/HealthDashboard/HowItWorks.swift` (Settings > How it works; generated, do not edit).
After changing the markdown or a constant it describes, run `python3 scripts/sync_methodology.py`, then `python3 cloud/scripts/sync_assets.py .` and commit both.
`scripts/ci_smoke.sh` fails when either output is out of date (`--check`). Add the new file to the Xcode project only once; the script keeps its contents current.

### Plain-language terms (engine v15, B65)

Setting `terms` (`expert` default | `plain`), a feedback entry like `hrmode` (engine `_prefs`; Python `valid_setting`, Worker `validSetting` and `FB_TYPES`; the PHP receiver has no settings). `model()`, `seasonWeek()` and `raceDay()` pass their output through `_plainify` (term map `_PLAIN_RULES`) in plain mode only, so expert output is byte-identical. `CoachEngine.plain(str)` exposes the map for the apps: `Terms.t` (Terms.swift) and `Tm()` plus a DOM pass (dashboard.html). Add new jargon to `_PLAIN_RULES`, `Terms.swift` and the glossary in METHODOLOGY. `tests/test_coach_terms.mjs` walks every string.

### Short copy for the Coach tab's first screen (engine v8, UX 2)

Additive fields (API_COMPAT stays 1), next to the long texts that the detail sheets keep. Limits are characters and are enforced by `tests/test_coach_copy.mjs` (about 120 synthetic scenarios, in CI).
- `todayCard {headline <= 40, reason <= 90, chips[] <= 40 (max 4), next {weekday, title <= 40, sub <= 60}}`. It is `todayCard`, not `today`, because `model.today` is the ISO date that the apps decode as a String.
  `plan.days[].sess.why` is the same one-sentence reason (cause, then action) for every planned day; `todayCard.reason` is today's.
- `insights[] {key mix|strain|trends|ftp|missed, level r|a, title <= 28, text <= 90, route}`: red before amber, at most 3. `route` names the detail sheet:
  `readiness`, `form`, `week`, `fuel`, `workouts`, `trends`, `ftp` or `day:<date>`.
- `compliance.short <= 60`, `ftpInfo.short` (+ `shortNote`) `<= 40`, `weeks[].chips[]` (findings that need attention; a finding that the week before already showed is left out), `phase.short <= 40`.
- Compliance status `tooeasy` (label "Too easy", level `a`): a key session was ridden, but without the work. `missed` now only means that nothing was ridden.
- Copy rules: "40 min" and never "40′" in new strings, no nested brackets, no jargon in headlines, no medical claims. The test also scans the plan's sentences for nested brackets.

## 15. Workout files (B06)

`coach_engine.js` turns a planned session (`sess` of a plan day: `code`, `minutes`, `struct` with reps / durations / `lo`, `hi`, `p`) into steps and writes them as files. One implementation
for web and iOS; the engine's model output is unchanged (`ENGINE_VERSION` stays 6; the API is additive: `CoachEngine.workout` and `CoachEngine.workoutExportJSON`).
- `_wkPlan(sess, opts)`: warm-up, work / recovery blocks (`repeat`), cool-down. VO2 / threshold / sweet spot use `struct` (the same reps and minutes as the description); endurance and long rides are
  warm-up 5 min + steady + cool-down 5 min; openers (`OPEN`) and pre-race openers (`PRE`) have their short efforts as repeat blocks; the FTP test has an open 20 min step. `reduced` (amber readiness) cuts
  the reps to two thirds like the engine's main set. The plan's total always equals `sess.minutes` (tested for every session the engine plans, both modes).
  `opts`: `ftp`, `mode` (`power` | `hr`), `lthr` (from the model), `date`, `reduced`. Without an FTP the file is heart-rate based.
- `_wkFit`: FIT workout file (protocol 2.0, profile 2132): `file_id` (type 5 workout, manufacturer 255), `workout` (cycling, name, `num_valid_steps`), `workout_step`s. Time steps are `duration_type 0`
  with milliseconds; intervals are a repeat step (`duration_type 6`, `duration_value` = index of the first step of the block, `target_value` = number of repetitions) after the block's steps.
  Power targets are custom ranges (`target_type 4`, `target_value 0`, low / high = watts + 1000), heart-rate targets are bpm + 100 (`target_type 1`); `target_type 2` is open. Intensity: warm-up 2,
  active 0, recovery 4, cool-down 3. Strings have fixed field sizes (name 32, notes 64, workout name 40, null padded, cut on a UTF-8 character boundary). Header and file CRC as in the FIT SDK.
- `_wkZwo` (power relative to FTP; repeat blocks of two steps become `IntervalsT`), `_wkMrc` (minutes, % FTP; ramps for warm-up / cool-down), `_wkExport` (all formats; FIT as base64 so it crosses
  JavaScriptCore as a string; the code uses no `TextEncoder`, `btoa` or `Buffer`).
- Web: `dashboard.html` `downloadWorkout(date, kind)` and `_workoutLinks` (day cards from today on). iOS: `Workouts.swift` (`WorkoutExporter`, `WorkoutFile`) runs the downloaded engine, falls back to the bundled one
  when the download predates this feature; `CoachSheets.swift` `WorkoutExportBox` has the share links (FIT, .zwo, .mrc).
- `cloud/src/fit/decode.js` and `fit_import.py` now also decode `workout_step` (message 27) and `workout.num_valid_steps`, which is how the tests read the files back.
- Tests: `TZ=Europe/Berlin node tests/test_workout_export.mjs` (threshold 3 x 12, VO2 5 x 4, endurance 2 h, HR mode, reduced, FTP test, openers, every session of the engine plan, CRCs, UTF-8), in CI.
- Not done: pushing workouts to Wahoo / Garmin calendars through their APIs (partner access needed); the iOS share sheet cannot be compiled or tried here (CI builds it).

## 16. Design tokens (visual direction "Golden Hour v2", V1)

- `design/tokens.json` is the only place for colours (light/dark, with a role: surface, text, graphic, decorative), the type scale, radii, spacing, strokes, sizes and motion durations.
- `python3 scripts/gen_tokens.py` writes `HealthDashboard/HealthDashboard/Tokens.swift` (`Tokens.Colors.*` via `Color(light:dark:)`, `Tokens.Fonts.*` with tabular digits for numbers, `Tokens.Radius/Spacing/Stroke/Size/Motion`) and `design/tokens.css` (`--pv-*` custom properties for `:root`, `[data-theme="dark"]` and `prefers-color-scheme`). Never edit the generated files; `--check` fails when they are out of date.
- `python3 scripts/check_contrast.py` fails when a text token is below 4.5:1 or a graphic token below 3:1 on its surfaces (defaults in `contrastDefaults`, per-token `on` lists), in light and dark. Both run in CI (engine job) and in `scripts/ci_smoke.sh`.
- Not switched on yet: `Palette.source` in `Theme.swift` is `.legacy`; V2 sets it to `.goldenHour` (tint, levels, track, card surface/radius/padding, button radius then read `Tokens`). `dashboard.html` does not include `tokens.css` yet: the page is served as one self-contained file, so V2 inlines the variables when it switches the web over.

### 16.1 Liquid Glass: navigation layer only (iOS 26, web)

- **Glass** only on what floats above content: system tab and navigation bars, the "Message your coach" bar, map controls, bottom action rows in sheets, sheet chrome. **Content stays Golden Hour**: cards, rings, charts and the buttons inside cards keep paper, hairlines and no fills or shadows. Never glass on glass.
- **iOS**: deployment target stays 17. All glass goes through the helpers in `Theme.swift` (`floatingGlass(in:interactive:fallback:)`, `floatingButtonStyle(prominent:)` with `.glassProminent` only for the one primary action, `sheetSurface()`, `floatingBarBackground()`, `minimizingTabBar()`), each behind `if #available(iOS 26, *)` with today's look as the fallback. Set no `toolbarBackground`, UIAppearance or opaque backgrounds on tab and navigation bars, and no `presentationBackground` on iOS 26 (it hides the sheet glass). Text on glass uses semantic colours (`.primary`, `.secondary`, `Palette.*Text`); Reduce Transparency and Increase Contrast are handled by the system.
- **Web** (`dashboard.html`, block "Liquid Glass"): the header with the tab strip and the floating chat bar use `color-mix(card, --pv-glass-tint)` + `backdrop-filter: blur() saturate()` and a 0.5 px highlight; solid card without `backdrop-filter` support and with `prefers-reduced-transparency: reduce` or `prefers-contrast: more`. `scripts/check_contrast.py` checks every text token on the glass tint (`GLASS_TINT` = `--pv-glass-tint`).
- **CI** builds iOS on `macos-26` with Xcode 26 selected explicitly (the glass APIs need the iOS 26 SDK); the step fails with a clear error when the image has no Xcode 26.
- Headless Chrome (screenshots here) does not draw `backdrop-filter` on `position: sticky`; screenshot scripts set the bars to `position: fixed` for the shot only.

## 17. Season plan (B59, engine v12)

Engine and data only; the Plan tab (app + web) comes in a later PR. Additive: `API_COMPAT` stays 1, the model without plan inputs is unchanged except the new `season` block.

**`model.season`** (absent in the compliance re-runs, `c._noComp`):
- `from`, `to` (Monday of this week, Sunday of the last week), `horizonWeeks` (12 to 26), `basis` `race` | `default`, `race` (the last A/B race ahead, same shape as `events[]`) or null,
  `recent {weekTss, weekHours, weeks}` (average of the last 4 finished weeks), `notes[]` (plain sentences for the tab), `inputs` (what the user set, for the edit sheets:
  `longDay` 1–7 | null, `hoursDefault`, `hoursWeeks[] {monday, hours}`, `blocks[] {id, from, to, days, reason}`, `easyWeeks[]`, `moves[] {id, from, to}`, `skips[]`; current and future only).
- `weeks[]`: `monday`, `sunday`, `label` ("7 Dec"), `short` (<= 40, e.g. "Build · 9 h 45 · 2 key", "Race · Gravel Epic", "Holiday · no training"), `index`, `current` (week 0), `projected`,
  `phase` `base|build|peak|taper|race|recovery` | null (no A race), `phaseLabel`, `weekType` `build|maintain|recovery|peak|taper|break` (`break` = every day blocked), `typeLabel`
  ("Re-entry week", "Race week", …), `reason` (the week-type sentence of the plan, no markdown), `targetTss`, `plannedTss` (incl. usual commuting; week 0 = `plan.expected`), `plannedHours`
  (riding; week 0 includes what is done), `vsRecent` (planned ÷ recent weekly TSS), `keySessions[] {date, weekday, code, name, minutes, done}`, `longRide {date, weekday, minutes}` | null,
  `races[] {id, name, priority, date, weekday, sport}`, `race` (the main one) | null, `recovery`, projected end-of-week `ctl`, `tsb`, `acwr`, `dCtl`, `notes[]` (<= 160 each: your inputs and
  what the engine did with them), `userAdjusted {easy, reentry, blockedDays, hours, hoursCut, longDay, moved, moveRejected, skipped, any}`.
- `months[] {month 'YYYY-MM', label, short <= 40, weeks[] (mondays), plannedTss, plannedHours, targetTss, phases[], races[], recoveryWeeks, keySessions, blockedDays}`; a week belongs to the
  month of its Thursday.

**`CoachEngine.seasonWeek(c, monday, todayIso)`** (and `seasonWeekJSON(json, monday, todayIso)` for JavaScriptCore): runs the model and returns `{monday, week, days[]}` for the week holding `monday`,
or null outside the season. `days[]`: `date`, `label`, `weekday`, `status`, `sess {code, name, zone, zi, key, race, minutes, dur, tss, desc, pw, hr, struct, short}` | null, `done[]`, `extra {code, name, minutes}`
(core / strength / mobility), `adj` (the day's notes), `off` (block or skip text) | null, `cap`, `ill`, `eventRole`, `event`. Week 0's days are the Coach tab's days.

**How the projection works** (`_season` in `coach_engine.js`): week 0 is the `_coachPlan` result of the Coach tab. A load series is built from the real days before today and then, day by day,
the planned TSS of each session plus the usual commuting (`commuteWk / 7`, none on blocked days), with the same CTL / ATL constants. Each later week runs `_coachPlan` on its Monday with that series,
the weeks before it (a planned build week counts as a build week for the 3:1 rhythm) and a copy of the input without health data, weather, FTP info and compliance history (`c._proj` also skips
the trends). Cost: about 5 ms per week (node), so 12–26 weeks add roughly 60–150 ms to `model()`.

**Projection-only rules** (`c._proj`, see METHODOLOGY.md "Season plan"): an open illness ends on `c._wellBy` (next Monday; `_feedback`), build while TSB > −20 and ACWR ≤ 1.5,
a ramp guard on build / peak targets (next Monday's ACWR over the days you could train ≤ 1.25, floor 7 × CTL; `rampCapped`), the up-fit of endurance / long rides (fEnd ≤ 1.5, fLong ≤ 1.25),
and the target of weeks with race-fixed, blocked or skipped days held to what is planned (`fit.raceHeld`). Everywhere (Coach tab too): the down-fit to ≤ 105% of the target (`fit.down`),
and ill days ('neck' / 'body') count like blocked days in the ACWR. Week 1 after an illness is labelled "Re-entry week" (`user.illReentry`).

**Plan inputs (feedback types)**, newest per `id` wins, the same `id` with `value: null` deletes; cleaned by the Worker (`planFields` in `cloud/src/athlete_do.js`), the Mac inbox
(`load_model.clean_plan` via `health_inbox.py`) and `health_receiver/feedback.php` with the same rules (parity test: `cloud/tests/plan_feedback.test.mjs`), and validated again by the engine (`_planInputs`):
- `block {from, to, reason holiday|travel|illness|other}` (1–60 days; `date` = `to`), `week_easy {monday}` (`date` = monday), `long_day {weekday 1–7 | null}`,
  `hours_week {monday?, hours 0–40 | null}` (quarter hours; `date` = monday when given), `move {from, to}` (`date` = the later day), `skip {date}`.
- The coach export keeps `long_day` and `hours_week` regardless of age (like `pattern`); the others follow the 90-day window by `date`, which is the last day the entry matters.
- In the engine: blocked and skipped days have no time (`FB.cap` = 0, so the existing "no time" logic plans around them, with their own notes); a block scales the week's target by the days left;
  after a block of 7+ days (3+ when ill) the next week is a re-entry week (build / peak → maintain, one key session, no VO2max); the ACWR of the week-type decision uses only non-blocked days when 3+
  of the last 28 were blocked; `week_easy` turns build / maintain / peak into recovery (not taper / race); `long_day` re-lays the week template (`_tmpl`); `hours_week` fits the week after the endurance
  scaling (steps in METHODOLOGY.md) and lowers the target to what is planned; `move` swaps after key placement (`moveWhy` lists the checks). All of these also apply to the Coach tab's week.

**For the UI PR**: read `model.season` (weeks, months, notes, inputs); call `seasonWeek` when a week is tapped; write inputs as feedback entries of the types above (ids: one per block / move / skip;
`long_day` and the default `hours_week` can use a fixed id); show `notes[]` of a week where an input was adjusted; `CoachModels.swift` needs optional `season` (older engines omit it).


## 18. iOS performance

What made the app feel slow, and what changed (perf/ios-responsiveness):
- **Engine**: every model, season-week and workout-file call built a new JSContext and evaluated the ~280 KB engine. `CoachEngineHost` (`CoachEngine.swift`) keeps one evaluated context per engine source (downloaded + bundled), on one serial queue off the main thread. Fallback (downloaded → bundled) and errors are unchanged. `bundledSource` is read once.
- **Rebuilds**: `DataStore.rebuildCoach()` skips the engine and the `coach` publish when its input (engine source, coach JSON with local Health days and feedback, today) is unchanged. Before, every foreground ran the engine twice and redrew the whole Coach tab (plus a widget reload). `injectHealth` / `FeedbackStore.inject` (MB-sized JSON) and the summary/activities decode run off the main thread, also at launch.
- **Redraw scope**: CoachView no longer observes `HealthSync` (sync progress redrew the tab); map tracks live in `DataStore.trackState`. Fmt's ISO/relative formatters are cached.
- **Charts**: stable point ids (no `UUID()` per redraw), derived series (buckets, 7-day averages, PMC dates) computed once per input, not per tap. Series are ≤ 400 points per line (1 year of days), so no downsampling.
- **Tap highlights**: `chartTapSelection` snaps the picked value to a plotted point (`snapTo:`); highlights use `ChartHighlight` (`Palette.chartSelection`, 1.5 pt) and callouts stay inside the chart. Card hairlines don't hit-test.
- Coach tiles and rings are already `Button`s (no double-tap wait); nothing to change there.

Measure (Debug build, Instruments → os_signpost instrument, subsystem = bundle id, category `perf`; the same names also log to the console):
`Present sheet` (tap → sheet visible; target < 50 ms), `Evaluate engine` (once per engine source per launch), `Engine modelJSON`, `Decode CoachModel`, `Rebuild coach` (whole rebuild incl. injection), `Decode cache` / `Decode download`, `Workout files`. Release builds compile `Perf` to nothing. Check the Time Profiler main thread while switching tabs and pulling to refresh: no JSContext or JSONSerialization frames should appear there.

## 19. Localisation (B26)

Languages: English (source) and German. Coach chat replies and METHODOLOGY (and its web/iOS "How it works" copy) stay English.

**Engine texts (step 2).** `model(c, today, opts)`, `seasonWeek(c, monday, today, opts)`, `raceDay` and `power(P, opts)` take `lang: 'en'|'de'` (default `en`; JSON entry points take an options JSON as last argument). German is one post-pass over the finished output (`_deify`, section `// ── German (B26)` in `coach_engine.js`), built like the plain-terms layer: English output is never touched, so ENGINE_VERSION stays. The phrase table `_DE_T` maps whole sentences with tokens for numbers, weekdays, months, event names and priorities; unknown pieces stay English and show up in `CoachEngine.de.missing()`. **New engine text needs its German entry in the table in the same change**; `tests/test_coach_de.mjs` walks every string in de mode (fixture, race, gravel and more) and fails on English leftovers or a changed English output. Dates and weekdays are localised, decimals use a comma. `terms: plain` in German uses `_PLAIN_DE_RULES` (Trainingslast, Fitness, Frische ...); `Terms.swift` `rulesDE` is the same list. iOS passes the language via `CoachEngineHost.optionsJSON` (preferred localisation), the web passes `lang: LANG`.

**iOS.** `HealthDashboard/HealthDashboard/Localizable.xcstrings` (app) and `HealthDashboardWidget/Localizable.xcstrings` (widget), `HealthDashboardWatch/` and `HealthDashboardWatchWidget/Localizable.xcstrings` (watch, B113); `InfoPlist.xcstrings` holds the permission texts. The key is the English text, so SwiftUI literals (`Text("Save")`, `Button`, `Label`, `navigationTitle`, `.accessibilityLabel`) are picked up with no code change. To add a string: write the literal in code, add an entry with a `de` value to the catalog by hand. Build-time string extraction is off (`SWIFT_EMIT_LOC_STRINGS = NO`), so local Xcode builds leave the catalogs unchanged and `git pull` is never blocked by them; a missing entry simply shows the English key. Don't commit catalog changes made by Xcode (auto-generated comments, `en` entries in state `new`): `git checkout -- '*.xcstrings'`. Shared schemes live in `xcshareddata/xcschemes`. A string with a value goes in as a format key (`"Week of %@"`, `%lld` for integers) and is built in code with `String(localized: "Week of \(label)")`. Literals handed through a `String` parameter (`SectionHeader(title:)`, `StatTile`, `ChartCard`, `MessageStateView`, `CalloutRow`) are looked up by `L(_:)` in `Theme.swift`; use it for any new helper that shows a `String` parameter. Dates and numbers use `.formatted()` and `NumberFormatter` (current locale); the `en_US_POSIX` formatters are parsers only. Not localised yet: strings with several interpolations, anything from the engine or server.

**German style.** Du-form, short, plain, sentence case, no anglicism where a plain word exists (keep FTP, TSS, CTL, HRV). Durations stay "40 min" / "1 h 05" (rule 9).

**Web.** `dashboard.html`: `I18N_DE` (English text to German) and `t(s)`. `applyI18n` translates the static markup once at load (exact text match, plus `aria-label`, `placeholder`, `title`); text built in JS calls `t()` itself. Language: `localStorage.hcLang` (`de` / `en`), else `navigator.language`; the toggle is in "Settings in use" and reloads the page. After editing: `python3 cloud/scripts/sync_assets.py .`.

## 20. Morning brief (B14 v2, engine v26)

One notification a day, sent when last night's data is on the phone instead of at a fixed time. No APNs (no paid enrollment): everything runs on the device.

- **Content: the engine.** `model.brief` = `{ title, lines[] (≤ 4), adjusted, reason?, fresh, lastHealth }` (section `// ── Morning brief (B14 v2)` in `coach_engine.js`, tests `tests/test_coach_brief.mjs`). Title "Ready 72 · Threshold 3×12 min" (race day "Race day: <name>", "Rest day"); lines: readiness with its main driver, sleep vs need (+ debt ≥ 0.5 h), the session's target and duration, and "Adjusted: … · <cause>" only when today's session was changed (readiness swap or cut, feeling off, illness, hours). It reads the plan after the readiness reaction, so nothing is re-decided here. Last night missing → "No sleep data from last night yet"; newest health day before yesterday → "No health data since …" and no readiness or sleep line. German via `_DE_T` (generated block above `DE_TABLE>>`), plain terms and power / HR mode via the usual passes.
- **Trigger: `BriefTrigger.swift`.** `HKObserverQuery` on sleep analysis, HRV and resting HR, set up in `AppDelegate.didFinishLaunching` (also on background launches) with `enableBackgroundDelivery(.immediate)` while the brief is on. On a wake between 03:00 and "At the latest": night complete? (a sleep sample ended today, the last ≥ 20 min ago, some time asleep) → `HealthSync.refreshLocal()` (last 3 days into `localDays`, no upload) → `DataStore.rebuildCoach()` on device (local days are injected, no server round trip; the Worker also rebuilds 5 s after an upload, but the phone does not wait) → `MorningBrief.publish` → upload. 25 s deadline inside a UIKit background task; the HealthKit completion handler is always called.
- **Window: `MorningBrief` (`BriefScheduler.swift`).** Settings "Not before" (default 06:00) and "At the latest" (default 08:00; the old single `briefMinutes` time is migrated into it). Fresh brief before "not before" → queued for that time (newer data replaces its text); between the two → sent at once; after the deadline → nothing (the fallback went out). One request id per day (`brief-yyyy-MM-dd`), so the fresh brief replaces that day's fallback; `briefSentDay` dedupes. Fallbacks for the next 3 days at "At the latest" with what is known. `BGAppRefreshTask` from an hour before "not before" is an extra chance (reads Health, downloads the export, sends).
- **iOS limits (be honest with users).** Health data is encrypted while the iPhone is locked: reads fail, so most mornings the brief comes right after the first unlock (or the fallback fires). iOS may delay or skip wakes (Low Power Mode, Background App Refresh off, app force-quit from the app switcher, rarely used app). Background delivery cannot be tested in the Simulator.
- **Entitlement.** `com.apple.developer.healthkit.background-delivery` in `HealthDashboard.entitlements` (required since iOS 15; without it `enableBackgroundDelivery` fails with "authorization denied" and only the fallback and background refresh remain). In Xcode: target HealthDashboard → Signing & Capabilities → HealthKit → tick **Background Delivery** (matches the entitlement; do it for the Debug `.dev` App ID too). It is part of the HealthKit capability, but whether a free (personal team) profile carries it is not documented: if signing fails with "provisioning profile doesn't include the …background-delivery entitlement", remove the key and the brief falls back to the BGAppRefreshTask and the fixed fallback.

## 21. Apple Watch app (B113)

A companion for a glance: today, the session's steps, the week, a quick answer, one complication. The iPhone is the source of everything on it.

| Target | Bundle id (Debug: `.dev` after `HealthDashboard`) | Contents |
|---|---|---|
| `HealthDashboardWatch` (watchOS 10, embedded in the iOS app under `Watch/`) | `com.braunholz.HealthDashboard.watchkitapp` | `HealthDashboard/HealthDashboardWatch/`, plus `WatchSnapshot.swift` and `Tokens.swift` from the app folder |
| `HealthDashboardWatchWidget` (extension of the watch app) | `com.braunholz.HealthDashboard.watchkitapp.widget` | `HealthDashboard/HealthDashboardWatchWidget/`, plus the two shared files and `WatchTheme.swift` |

- **Out.** `DataStore.coach` changes → `WatchBridge.publish` → `WatchSnapshotBuilder` (engine calls off the main thread) → `updateApplicationContext` (only the newest counts, delivered when the watch is in reach). Nothing is built without a paired watch that has the app. The time-of-day lines (B110) are worked out ahead until noon tomorrow, because the watch does not run the engine.
- **Staleness.** The snapshot covers Monday to Sunday of the model's week. A snapshot from an earlier day still shows today's planned session and its age, but no readiness; a day outside the week shows "Plan is out of date". So on Monday the watch needs the iPhone app to have run once.
- **In.** Feel (`feel`, 2–5) and the effort of the last key session of 3 days (`rpe`, 1–5) through `transferUserInfo` (queued by the system). The phone records them with `FeedbackStore` like its own answers (same ids, same upload); a newer answer on the phone wins. Tags, "I'm sick" and notes stay on the phone.
- **Sign-out / account deletion.** `LocalData.wipe()` posts `accountDataWiped` → `clear` replaces the application context, the watch deletes its copy and cancels queued answers. A random tag per signed-in account (`owner`) keeps a late answer of a previous account out of the next one. A watch out of reach clears itself when it is back.
- **Cache.** `watch.json` in the App Group on the watch (same group id as on the phone, but App Group containers are per device), read by the complication. No token, key, address or position: `scripts/check_ios_release_keys.py` checks the sources, the Info.plists and the file list of both targets.
- **Colours.** `Tokens.swift` as is; `WatchTheme.swift` supplies `Color(light:dark:)` with the dark value (watchOS has no light appearance).
- **Apple's Workout app.** "Apple Watch" next to the FIT button (`AppleWorkoutButton`) opens the system's `workoutPreview` (iOS 17), whose own button sends the workout. Steps come from the engine's profile blocks (the same steps as the FIT file): warm-up, repeats, cool-down, time goals, alerts for the power, heart-rate or pace range. Not mapped: bricks (one sport per workout), notes, cadence; ramps become a range. Power alerts on the bike need a power meter paired with the watch.
- **CI.** The iOS scheme builds both watch targets. `ci.yml` checks that the watchOS platform is there (else downloads it) and afterwards that the watch app and complication are inside the built app, with matching ids and versions.

**Christopher: once, before the first signed build**
1. Developer portal (or let Xcode's automatic signing do it: select each new target → Signing & Capabilities → your team): App IDs `com.braunholz.HealthDashboard.watchkitapp`, `….watchkitapp.widget` and the same two with `HealthDashboard.dev`, each with the capability **App Groups** and the existing group `group.com.braunholz.HealthDashboard` (`….dev` for Debug). No HealthKit, no Associated Domains.
2. Register the watch's UDID for development builds (Xcode does it when the watch is connected through the iPhone; Developer Mode on the watch must be on).
3. App Store Connect: an app with a watch app needs Apple Watch screenshots before review.
