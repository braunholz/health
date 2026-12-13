# Privacy: what Pacivo stores (stub)

Short and factual; the legal text (controller, retention, rights wording) is still to be written. What exists today:

| Data | Where | Why |
|---|---|---|
| Activities (Strava API / webhook, FIT, GPX, TCX uploads): summary values and the Strava JSON | athlete Durable Object (SQLite) | training load, plan |
| Run best efforts (5k, 10k, half, marathon: name, distance, times; inside the Strava JSON of runs, B85) | athlete DO (part of the activity's Strava JSON) | run threshold pace; exported with the activity |
| Original uploaded files (incl. GPS tracks) | SQLite chunks or R2 `files/` | re-reading, bulk import |
| Apple Health days: HRV, resting HR, sleep, steps, VO2max, weight, overnight vitals | athlete DO | recovery, load |
| Coach feedback and settings: feel, availability, plan inputs, LTHR, mode, home location (rounded to about 1 km) | athlete DO | the plan |
| Strength profile (B92): where you train (home / gym), gym membership and gym days, equipment at home (incl. heaviest dumbbell and kettlebell weights), session length, focus, experience with weights, exercises or body areas to skip, preferred days; sessions per week | athlete DO (as coach feedback), Mac path: `strava.db` table `coach_feedback` | strength, core and mobility sessions; exported in feedback.json and settings.json |
| Coach chat messages, proposals, token counts | athlete DO, pruned after 90 days | coach chat; text goes to Anthropic only when the user switched Claude on |
| Gear and service log | athlete DO | service reminders |
| Strava OAuth tokens and app credentials | athlete DO, encrypted (AES-GCM) | sync; never exported, never logged |
| Account: normalised e-mail (hash), passkey public keys, session token hashes | DirectoryDO | sign-in; no IPs, no names |
| Nightly backup of the athlete database | R2 `backups/`, newest 30 | recovery |
| Data exports the user asked for | R2 `exports/`, deleted after 7 days | portability |

**Access and portability (Art. 15, 20; EU Data Act):** Settings > Your data > "Export my data" (iOS) or the footer link (web): one ZIP of everything above except secrets, in CSV / JSON plus the original files. Details: `cloud/README.md` section "Data export".
**Erasure (Art. 17):** deleting the account wipes the athlete database, `backups/` and `exports/`. Offer the export first.
