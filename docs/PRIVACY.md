# Privacy: what Pacivo stores (stub)

Short and factual; the legal text (controller, retention, rights wording) is still to be written. What exists today:

| Data | Where | Why |
|---|---|---|
| Activities (Strava API / webhook, FIT, GPX, TCX uploads): summary values and the Strava JSON | athlete Durable Object (SQLite) | training load, plan |
| Run best efforts (5k, 10k, half, marathon: name, distance, times; inside the Strava JSON of runs, B85) | athlete DO (part of the activity's Strava JSON) | run threshold pace; exported with the activity |
| Original uploaded files (incl. GPS tracks) | SQLite chunks or R2 `files/<sha1>` (owner) / `files/<athlete>/<sha1>` (accounts) | re-reading, bulk import |
| Apple Health days: HRV, resting HR, sleep, steps, VO2max, weight, overnight vitals | athlete DO | recovery, load |
| Coach feedback and settings: feel, availability, plan inputs, LTHR, mode, home location (rounded to about 1 km) | athlete DO | the plan |
| Strength profile (B93): where you train (home / gym), gym membership and gym days, equipment at home (incl. heaviest dumbbell and kettlebell weights), session length, focus, experience with weights, exercises or body areas to skip, preferred days; sessions per week | athlete DO (as coach feedback), Mac path: `strava.db` table `coach_feedback` | strength, core and mobility sessions; exported in feedback.json and settings.json |
| Coach chat messages, proposals, token counts | athlete DO, pruned after 90 days | coach chat; text goes to Anthropic only after the user agreed in the consent sheet (see below) |
| Consents (B106): Apple Health data, AI coach by Anthropic: granted or withdrawn, text version, time, app or web (append-only log) | athlete DO table `consents` | proof of consent (GDPR Art. 7); exported in consents.json |
| Apple Watch copy (B113): this week's sessions with steps and targets, today's readiness word and score, the coach's lines for the time of day, today's feel answer, whether you reported being sick, name and rating of the last key session. No GPS, e-mail, token or raw health values | the user's own watch, sent by the iPhone through Apple's WatchConnectivity (not through Pacivo's server); replaced by every new snapshot, deleted on sign-out and account deletion once the watch is in reach | watch app and complication; answers given on the watch go back to the iPhone and are stored as coach feedback |
| Planned session sent to Apple's Workout app (B113): name, steps, targets | Apple's Workout app on the user's watch, only when the user sends it from the preview; Pacivo cannot take it back on sign-out | riding the session with Apple's Workout app |
| Gear and service log | athlete DO | service reminders |
| Strava OAuth tokens and app credentials | athlete DO, encrypted (AES-GCM) | sync; never exported, never logged |
| Account: normalised e-mail (hash), passkey public keys, session token hashes | DirectoryDO | sign-in; no IPs, no names |
| Sign-in e-mail: the address and the 6-digit code, sent once per request; nothing else, no links, no tracking | Resend (processor, sends the mail for the Worker); the code itself is stored only as a hash in the DirectoryDO and expires after 10 minutes | sign-in; list Resend as a processor in the privacy text (DPA, EU data location to be checked) |
| Nightly backup of the athlete database | R2 `backups/`, newest 30 | recovery |
| Data exports the user asked for | R2 `exports/`, deleted after 7 days | portability |

**Access and portability (Art. 15, 20; EU Data Act):** Settings > Your data > "Export my data" (iOS) or the footer link (web): one ZIP of everything above except secrets, in CSV / JSON plus the original files. Details: `cloud/README.md` section "Data export".
**Erasure (Art. 17):** deleting the account wipes the athlete database, `backups/`, `exports/` and the original files under `files/<athlete>/`. Offer the export first.

**Third-party AI (App Review 5.1.2(i)):** the coach chat and the Monday review send to Anthropic (Claude API) the message and a short, server-built training summary: plan, load, readiness and sleep figures, recent sessions. No GPS, no names, no e-mail. Purpose: writing the coach's reply only. Anthropic does not use API inputs to train its models and keeps them for a limited time under its own policy (re-check the wording against Anthropic's commercial terms before release). The app and the web page show this before the first message and record the consent (`ai_coach_anthropic`); the Worker refuses the call (428) without it. Withdrawing = switch Claude off in Settings > Coach chat (recorded).
**Health data (GDPR Art. 9(2)(a)):** before Apple Health is read, a sheet explains what is read (HRV, resting heart rate, sleep, steps, VO2max, weight, overnight vitals), that it is stored on Pacivo's server (Cloudflare, EU), why (recovery and plan), that it is never sold or used for ads, and that it can be withdrawn (sync stops; the account and its data can be deleted). Recorded as `health_data`.
