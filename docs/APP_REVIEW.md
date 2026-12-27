# App Store review kit (B107)

Ready-to-paste texts for App Store Connect, the demo account and a pre-submission checklist. Facts come from the repo (Info.plist, `docs/PRIVACY.md`, `cloud/README.md` §Accounts); where a value is a placeholder it says so. Guidelines in play: 1.4.1 (health information), 2.1 (demo account, live backend), 4.8 (login services), 5.1.1 (privacy, account deletion), 5.1.2 (data use), 5.1.3 (health data), 5.1.2(i) / 5.1.1 (AI: third-party data sharing needs consent).

## 1. Demo account for the reviewer

Sign-in is an e-mail code, then a passkey. A reviewer cannot read mail sent to our address, so one fixed address has a fixed code:

| Item | Value |
|---|---|
| Address | `REVIEW_EMAIL`, a Worker variable (suggested `appreview@braunholz.com`; the address needs no mailbox) |
| Code | `REVIEW_CODE`, 6 digits, stored in Cloudflare as a Worker setting (`wrangler secret put REVIEW_CODE --env production`). Never in the repo, a PR, chat or logs. Paste it into the review notes in App Store Connect only |
| Behaviour | `/auth/email/start` for that address sends nothing; `/auth/email/verify` accepts the fixed code (constant-time compare). Both settings must exist, else the feature is off. Normal rate limits apply (start 10 / h per IP, verify 30 / h per IP, 10 tries / h on the address) |
| Athlete | fixed synthetic athlete `review` (never `u-…`), kept apart from real users |
| Deletion | `DELETE /auth/account` works like a normal deletion for the reviewer (account, passkeys and sessions go) but does not wipe the shared synthetic athlete `review`; signing in again with the same address and code creates a fresh account on the same demo data. `/auth/claim-legacy` answers 403 |

Set up per environment: `wrangler secret put REVIEW_CODE [--env production]` and `wrangler secret put REVIEW_EMAIL [--env production]` (or a var). Rotate the code after each approved review by putting a new value.

**Seeding the demo data** (synthetic only; `scripts/seed_review_athlete.py`):

```
ADMIN_TOKEN=... python3 scripts/seed_review_athlete.py https://health-coach-api.<subdomain>.workers.dev   # the Worker host (braunholz.com only routes /health/cb*, the site and AASA)
```

The credential is the Worker's `ADMIN_TOKEN` (env var, else `cloud/.secrets/admin_token`); only the admin routes can address `?athlete=review`. The script builds 16 weeks of rides and runs (`scripts/synth_data.py`), uploads them through `/admin/import`, Apple Health days (HRV, resting HR, sleep with stages, steps, weight, VO2max) through `/admin/ingest/health`, an A race (gravel, about 10 weeks out), a strength profile and the sport / focus settings through `/admin/ingest/feedback`, then rebuilds. Every run replaces the athlete's data (dates move to today), so it is idempotent. Re-run it on the same Worker the app build points to (production for a Release build) right before each submission and again if the review drags on for more than about two weeks. There is no automatic weekly shift. `--dry-run` builds the data and prints counts without any request.

## 2. Review notes (paste into "Notes")

```
Pacivo is a training coach for endurance athletes. It needs an account (e-mail code, then a passkey), so here is a demo account with ready-made synthetic data.

SIGN IN
1. Launch the app, tap "Continue with e-mail".
2. E-mail: <REVIEW_EMAIL>
3. The app asks for a 6-digit code. This demo address sends no mail. Enter: <REVIEW_CODE>
4. Create a passkey when iOS asks (Face ID / Touch ID / passcode, iCloud Keychain on). It is created on your device; later sign-ins use "Sign in with passkey".
The account shows 16 weeks of synthetic rides, runs, sleep and recovery data and a gravel A race about 10 weeks out. No real person's data is involved. The backend is live for the whole review.

APPLE HEALTH
Health access is read-only (no writes). It is optional: Pacivo reads HRV, resting heart rate, sleep and sleep stages, respiratory rate, blood oxygen, wrist temperature, heart rate, steps, VO2 max and body weight to compute training readiness and recovery. If you decline, the demo data still works. Data is uploaded to our server only for the signed-in user, is never used for advertising and is never shared with third parties.
Morning brief: if the user turns it on, HealthKit background delivery wakes the app when the night's sleep data arrives and it posts one local notification with today's session. Nothing leaves the device for this.

COACH CHAT (AI)
The optional coach chat sends the user's message and a short training summary to Anthropic (Claude) only after the user has explicitly switched it on in Settings and agreed to the consent screen. It can be switched off again at any time. Without consent nothing is sent.

STRAVA / POLAR
Connecting Strava or Polar is optional and uses their official OAuth. The demo works without them.

ACCOUNT AND DATA
Settings > Account: sign out, "Export my data" (ZIP) and "Delete account" (typed DELETE). Deletion can be tested on the demo account: it removes the account and its passkey; to continue, sign in again with the same e-mail and code (steps above) and create a new passkey. The demo data stays.

NO PURCHASES
There are no in-app purchases or subscriptions and no ads. Pacivo gives training guidance, not medical advice; the Health screens say so and suggest talking to a doctor.
Contact: <support@braunholz.com>, <review contact phone>
```

Fill `<REVIEW_EMAIL>`, `<REVIEW_CODE>` (App Store Connect "Sign-in information" fields can carry them too), contact name and phone in App Store Connect only.

## 3. App Privacy ("nutrition label") answers

Tracking: **No** (no tracking domains, no ads, no data broker; no third-party SDKs). Data is collected and linked to the user's account; none of it is used for tracking.

| Data type (App Store Connect) | What | Linked | Purposes |
|---|---|---|---|
| Health and fitness > Health | HRV, resting HR, sleep and stages, respiratory rate, blood oxygen, wrist temperature, VO2 max, weight | Yes | App functionality |
| Health and fitness > Fitness | activities (Strava, FIT / GPX / TCX), heart rate, steps, power, training load | Yes | App functionality |
| Contact info > Email address | sign-in address (hash stored; Resend sends the code) | Yes | App functionality |
| Location > Precise location | GPS tracks inside imported activities (stored with the activity) | Yes | App functionality |
| Location > Coarse location | optional home position rounded to about 1 km, for the forecast | Yes | App functionality |
| User content > Other user content | coach chat messages, notes, plan feedback, strength profile | Yes | App functionality |
| Identifiers > User ID | account id | Yes | App functionality |

Not collected: name, phone, contacts, photos, browsing history, purchases, diagnostics or usage analytics, advertising data. Declare that chat text and a training summary are processed by Anthropic (a processor) only after consent. Keep this table in step with `docs/PRIVACY.md`: anything new that stores user data changes both.

## 4. Age rating questionnaire

| Question | Answer |
|---|---|
| Medical or wellness topics | Yes: fitness, sleep and recovery guidance (infrequent / mild; no treatment or diagnosis) |
| Chatbot / AI assistant | Yes (coach chat, off until the user consents) |
| User-generated content / sharing with other users | No (nothing is visible to other users) |
| Messaging or chat between users | No |
| Unrestricted web access | No (links open the privacy, terms and support pages) |
| Violence, sexual content, nudity, profanity, horror, drugs / alcohol, gambling, loot boxes, contests | None |
| Parental controls / age assurance | No |

Expected result: 13+ (the questionnaire computes it; do not lower it by hand). Health and training copy stays free of medical claims (CLAUDE.md rule 9).

## 5. Store texts

**Name** Pacivo  **Subtitle (30)** EN: Training plan from your data / DE: Trainingsplan aus deinen Daten

**Description (EN)**

```
Pacivo is a training coach for endurance athletes, cycling first and running too. It reads your rides and runs (Strava, FIT, GPX, TCX) and, if you allow it, your Apple Health data such as sleep, heart rate variability and resting heart rate. From that it builds a plan that fits your week, your fitness and your next goal.

- A plan for the day and the season, with a gravel, road or running race as your goal
- Fitness, form and fatigue from your own power and heart rate
- Power profile and FTP estimate from your rides
- Morning brief with today's session, once your night's sleep data is in
- Strength, core and mobility sessions that match your equipment
- Optional coach chat to talk through your week (only after you agree to it)
- Export or delete all your data in the app

Pacivo gives training guidance, not medical advice. Talk to a doctor before you start or change a training programme.
```

**Beschreibung (DE)**

```
Pacivo ist ein Trainingscoach für Ausdauersportler, zuerst Radfahren, dazu Laufen. Die App liest deine Fahrten und Läufe (Strava, FIT, GPX, TCX) und, wenn du es erlaubst, deine Apple-Health-Daten wie Schlaf, Herzfrequenzvariabilität und Ruhepuls. Daraus entsteht ein Plan, der zu deiner Woche, deiner Form und deinem nächsten Ziel passt.

- Plan für den Tag und die Saison, mit einem Gravel-, Straßen- oder Laufrennen als Ziel
- Fitness, Form und Ermüdung aus deiner eigenen Leistung und Herzfrequenz
- Leistungsprofil und FTP-Schätzung aus deinen Fahrten
- Morgenbrief mit der Einheit des Tages, sobald die Schlafdaten der Nacht da sind
- Kraft-, Rumpf- und Mobilitätseinheiten passend zu deinem Equipment
- Optionaler Coach-Chat, um deine Woche zu besprechen (nur nach deiner Zustimmung)
- Alle Daten in der App exportieren oder löschen

Pacivo gibt Trainingshinweise, keine medizinische Beratung. Sprich mit einer Ärztin oder einem Arzt, bevor du ein Training beginnst oder änderst.
```

**Promotional text (170)** EN: A plan that follows your data: rides, sleep and recovery decide today's session. / DE: Ein Plan, der deinen Daten folgt: Fahrten, Schlaf und Erholung bestimmen die Einheit des Tages.

**Keywords (100 chars, EN)** `cycling,gravel,training plan,FTP,power,coach,running,recovery,HRV,sleep,endurance,watts,Strava`
**Schlüsselwörter (DE)** `Radsport,Gravel,Trainingsplan,FTP,Watt,Coach,Laufen,Erholung,HRV,Schlaf,Ausdauer,Strava`

Do not put competitor names or "medical", "diagnose", "cure" in text, keywords or screenshots. Strava: show "Compatible with Strava" / "Powered by Strava" per their brand guidelines where Strava data appears.

**URLs** Support: `https://braunholz.com/` plus a visible contact (`support@braunholz.com`; a dedicated support page is a to-do). Marketing: `https://braunholz.com/`. Privacy policy: `https://braunholz.com/privacy`. Terms (EULA field, optional): `https://braunholz.com/terms`. Imprint: `https://braunholz.com/imprint`. Category: Health & Fitness (secondary Sports).

## 6. Pre-submission checklist

- [ ] Resend live in production: `RESEND_API_KEY`, `MAIL_FROM`, sender domain verified (SPF, DKIM); a real code mail arrives for a normal address
- [ ] `https://braunholz.com/.well-known/apple-app-site-association` reachable, 200 JSON, no redirect, `webcredentials` lists `<Team ID>.com.braunholz.HealthDashboard` (`APPLE_TEAM_ID` set; `scripts/smoke_deploy.sh --aasa-url …`)
- [ ] Associated Domains (`webcredentials:braunholz.com`) enabled for the App ID in the developer portal and in the Release entitlements; HealthKit (and background delivery) capability on
- [ ] Release build points at production, carries no read key or upload token (`scripts/check_ios_release_keys.py`)
- [ ] `REVIEW_EMAIL` and `REVIEW_CODE` set on production; sign-in tested end to end on a real device with a fresh passkey
- [ ] Demo seeded: `scripts/seed_review_athlete.py` against production the same day; Coach, Fitness, Health and Plan tabs show data
- [ ] Review notes pasted with the real address and code; contact phone and e-mail filled
- [ ] Privacy policy and terms live with the `[[placeholders]]` replaced (controller, address, retention); privacy URL in App Store Connect; nutrition label matches section 3 and `docs/PRIVACY.md`
- [ ] Coach chat consent screen reachable and off by default (nothing sent to Anthropic before consent)
- [ ] Account deletion and "Export my data" present on the account screen (5.1.1(v)); doctor reminder and no-medical-claims copy checked (1.4.1)
- [ ] Sign in with Apple not required (4.8 applies to third-party or social sign-in; Pacivo has its own e-mail + passkey login, Strava is a data connection, not a login)
- [ ] Trader status (EU DSA) declared in App Store Connect: address, phone and e-mail are shown publicly in the EU storefronts (use a business address, not a private one)
- [ ] Export compliance: `ITSAppUsesNonExemptEncryption` is false (B104); privacy manifests for app and widget present, watch app and complication included
- [ ] Apple Watch screenshots uploaded (the build contains a watch app, B113)
- [ ] Age rating computed from section 4; screenshots show only synthetic data; no real health data anywhere (CLAUDE.md rule 8)
- [ ] Production smoke test green (`scripts/smoke_deploy.sh`); Worker stays live until the review ends
