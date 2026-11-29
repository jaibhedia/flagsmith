# PRD: GhostTraffic

**One-liner:** A/B test a landing page with 400 AI personas when you don't have traffic yet. It runs as a real Flagsmith Experiment, and every visitor says *why* it clicked or left.

**Hackathon:** Toggle Wars (WeMakeDevs × Flagsmith). The deadline is **20:00 IST, 29 Nov 2026**, and late submissions are not accepted.
**Tracks:** 01 Test Something Real ($2,000) and 02 AI Agents & Feature Flags ($1,000). One project can enter both.
**Submission needs:** a public GitHub repo, a README (setup steps plus how Flagsmith is used), and a short demo video.

---

## 0. Instructions for Claude Code

- Speed over polish. Build all P0 items, pass the acceptance checks (section 11), and only then start P1.
- Use a single Node 20+ package with TypeScript, run via `tsx`. Vite serves the page. Skip databases, auth, extra frameworks, and tests beyond section 11.
- Don't use top-level `await` in browser code; wrap it in `async function main()`.
- Don't invent Flagsmith APIs beyond those used here. If something is unclear, check `--help` or docs.flagsmith.com, or ask me.
- Commit after each milestone with a clear message.

---

## 1. The experiment (pre-registered: commit this before the full run)

- **Product:** Push Ninja (https://pushninja.fun), a live real-time arcade tournament game with players in 90+ countries. It already has a guest mode, so people can play without logging in or connecting a wallet.
- **Question:** should the landing page lead with prizes, or with "no wallet needed"?
- **Flag:** `hero_copy`, a multivariate string flag.
  - **Control `win_crypto` (A):** headline "Win crypto in real-time arcade tournaments." Subheadline "Compete live against players in 90+ countries."
  - **Variant `no_wallet` (B):** headline "Free arcade battles. No wallet needed." Subheadline "Play as a guest in seconds. Connect a wallet only if you want prizes."
  - *(Human: edit the copy so it matches the game's real offer.)*
  - **Only the headline and subheadline differ.** Everything else on the page is identical.
- **Primary metric:** `play_clicked` (the visitor clicks Play).
- **Guardrail (P1):** `prizes_clicked` (the visitor clicks "See this week's prizes"). It checks that B doesn't reduce interest in prizes.
- **Hypothesis:** B raises the Play-click rate compared with A, and the gain is biggest among personas who have never used crypto.
- **Decision rule:** roll B out to 100% if Flagsmith shows B ahead on `play_clicked` with significance. Otherwise keep A. If Flagsmith results are still lagging at the deadline, use the local report's two-proportion z-test (p < 0.05) and say so.
- **Sample:** 400 personas, about 200 per arm. That detects roughly a 15-point gap (30% → 45%) at 80% power and α = 0.05.
- **Limitation:** AI personas are not real players. This is the check you run *before* real users arrive, on the same flag that will serve them. Say this in the README and in the first 20 seconds of the video.

---

## 2. Architecture

```
Playwright (one browser context per persona)
  └─ opens /?persona=ghost_<runId>_<i>
       └─ page: flagsmith.identify(id) → getExperimentFlag('hero_copy')   ← exposure
                renders A or B
  └─ runner reads the visible text → LLM (persona card + page text; it is never told about the test)
       └─ {action: play | prizes | leave, reason}
  └─ runner clicks #play / #prizes → page fires trackEvent(...)           ← conversion
  └─ window.__ghost.flush() → close context

Flagsmith Experimentation = assignment, exposures, metrics, results (source of truth)
Local report             = rates, CI, p-value, segments, reasons (the "why")
```

---

## 3. Repo layout

```
ghosttraffic/
  PRD.md  README.md  package.json  .env.example  .gitignore  vite.config.ts
  index.html                 # landing page (Vite root)
  src/web/main.ts            # Flagsmith init/identify, render, events
  src/web/copy.ts            # variant copy
  src/web/style.css
  src/runner/personas.ts     # seeded persona generator
  src/runner/decide.ts       # LLM call + JSON validation
  src/runner/run.ts          # Playwright loop, live log, JSONL output
  src/runner/report.ts       # stats + reason themes → out/report-<runId>.md
  src/runner/ship.ts         # P1: approval-gated rollout helper
  out/                       # gitignored (except the final report you copy into README)
```

**Dependencies:** `@flagsmith/flagsmith@^12.4.0` (required for experiments), `@anthropic-ai/sdk`, `playwright`, `p-limit`, `picocolors`, `dotenv`.
**Dev dependencies:** `vite`, `typescript`, `tsx`.
**Setup:** run `npx playwright install chromium`.

**Scripts:**
```json
"dev":    "vite",
"pilot":  "tsx src/runner/run.ts --dry --n 20",
"smoke":  "tsx src/runner/run.ts --n 5 --seed 7",
"full":   "tsx src/runner/run.ts --n 400",
"report": "tsx src/runner/report.ts",
"ship":   "tsx src/runner/ship.ts"
```

**.env.example:**
```
VITE_FLAGSMITH_ENV_KEY=        # client-side environment key
ANTHROPIC_API_KEY=
LLM_MODEL=claude-haiku-5-5
BASE_URL=http://localhost:5173
```

---

## 4. Landing page (`index.html` + `src/web/main.ts`), P0

- Read `persona` and `dry` from the query string.
- **Identity:** use `persona` if present. Otherwise use a guest ID kept in localStorage under `gt_gid`, formatted `guest_<crypto.randomUUID()>`.
- **`dry=1`:** pick the variant locally at random. Make no Flagsmith calls and send no events. This is for the pilot run.
- **Otherwise:**
  ```ts
  import flagsmith from '@flagsmith/flagsmith';
  await flagsmith.init({ environmentID: import.meta.env.VITE_FLAGSMITH_ENV_KEY, enableEvents: true });
  await flagsmith.identify(identity);                    // MUST come first: exposures without an identity are skipped
  const flag = flagsmith.getExperimentFlag('hero_copy'); // records the exposure
  const variant = flag?.value === 'no_wallet' ? 'no_wallet' : 'win_crypto';
  ```
- Render **only** the served variant into the DOM. No hidden copy of the other variant may exist, because the runner reads the visible text.
- **Shared content (identical in both versions):**
  - "Push Ninja" logo text
  - the hero (headline + subheadline)
  - `#play` button, labelled "Play now"
  - `#prizes` link, labelled "See this week's prizes"
  - 3 feature bullets: "Real-time multiplayer", "Runs in your browser, nothing to install", "Live tournaments" (human can edit)
  - footer
- **`#play` click:** call `flagsmith.trackEvent('play_clicked')`, then `await flagsmith.flushEvents()`. In persona mode, show "Loading match…" and stay on the page. For a real visitor, redirect to https://pushninja.fun.
- **`#prizes` click (P1):** call `trackEvent('prizes_clicked')`, flush, then behave the same as `#play`.
- **Expose this for the runner:** `window.__ghost = { ready: true, variant, flush: () => flagsmith.flushEvents() }`. In dry mode, `flush` resolves immediately.
- **Style:** dark arcade look, mobile-first, 15 minutes max.

---

## 5. Personas (`src/runner/personas.ts`), P0

Generation is deterministic from a seed (default 42; smoke uses 7 so it doesn't duplicate the full run). Fields:

- `id`: `ghost_<runId>_<i>`
- `name`: a common first name for the country
- `age`: 18–45 (adults only)
- `city`
- `country`: weighted as India 25, Brazil 10, USA 10, Indonesia 8, Philippines 8, Nigeria 7, Vietnam 6, Turkey 5, Mexico 5, Germany 4, UK 4, Pakistan 4, Egypt 4
- `device`: Android 60, iOS 20, Desktop 20
- `gamerType`: casual mobile 40, competitive/esports 20, web3 gamer 15, lapsed gamer 15, student killing time 10
- `crypto`: never used 50, heard of it 25, owns a wallet 20, active trader 5. Web3 gamers always get "owns a wallet" or "active trader".
- `context`: one of commuting, short break at work/class, evening free time, bored in a queue
- `traits`: 1–2 from impatient, skeptical of "win money" ads, competitive, frugal, privacy-conscious, loves leaderboards

---

## 6. Decision call (`src/runner/decide.ts`), P0

- **Model:** `LLM_MODEL` (default `claude-haiku-5-5`) via `@anthropic-ai/sdk`. Keep the provider swappable.
- **Settings:** temperature 0.7, max_tokens 120.
- **System prompt.** It is **blind**: never mention A/B tests, variants or experiments.
  > You are role-playing the person described below. You just tapped a link and landed on this web page. Decide what you would honestly do in the first 10 seconds. Be realistic: plenty of people leave quickly, and you are not trying to be agreeable.
- **User message:** the persona card, then `PAGE TEXT:`, then the visible page text.
- **Output:** JSON only, in the form `{"action":"play"|"prizes"|"leave","reason":"<first person, max 20 words>"}`.
- **Validation:** validate the JSON and retry once if it's bad. If the retry fails too, mark the persona `skipped` and leave it out of the local stats.
- **Note:** a skipped persona still counts in Flagsmith as an exposure without a conversion. Keep skips near zero and report the skip count.

---

## 7. Runner (`src/runner/run.ts`), P0

- **Args:** `--n` (400), `--concurrency` (10), `--base-url` (env `BASE_URL`), `--dry`, `--seed`, `--run-id` (default: a timestamp).
- **One browser, many contexts.** For each persona, using p-limit for concurrency:
  1. Open a new context and go to `${base}/?persona=${id}`, adding `&dry=1` when `--dry` is set.
  2. Wait for `window.__ghost?.ready` (10 s timeout).
  3. Read `document.body.innerText` and `__ghost.variant`.
  4. Call `decide()`.
  5. If the action is play or prizes, click `#play` or `#prizes`.
  6. Run `await page.evaluate(() => window.__ghost.flush())`.
  7. Close the context.
- **Output:** append one line per persona to `out/decisions-<runId>.jsonl` as `{runId, personaId, persona, variant, action, reason, ms, skipped}`.
- **Live log, one coloured line per persona. This is the demo shot:**
  `[B] Priya, 24, Bengaluru · Android · never used crypto → PLAY  "No wallet, no risk. I'll try one round."`
- **Running tally every 25 personas:** `A 31/100 (31%) | B 47/100 (47%)`.
- **Don't change the copy or the prompt between the smoke and full runs.**

---

## 8. Report (`src/runner/report.ts`), P0

- Use the latest decisions file (or `--run-id`).
- **Per variant:**
  - n and play count
  - play rate with a 95% Wilson CI
  - absolute and relative lift (B vs A)
  - two-proportion z-test p-value
  - prizes rate (P1)
  - skip count
- **Segment table:** play rate by `crypto` level for each variant. This tests the "biggest gain among never-used-crypto" part of the hypothesis.
- **The why:** one LLM call per variant × action that groups the reasons into the top 3 themes with counts, plus 3 verbatim quotes per variant.
- **Output:** print a compact console table and write `out/report-<runId>.md`. The human pastes it into the README.

---

## 9. Rollout: P0 by hand, P1 via `ship.ts`

- **P0 (human):** in the Flagsmith dashboard, end the experiment and roll the winner out to 100% on the same `hero_copy` flag. Then open the page with a fresh persona ID to show that everyone now gets the winner.
- **P1 (strengthens the Track 02 entry):** `npm run ship` reads the latest report and prints the recommendation plus evidence in 8 lines or fewer. Then it asks `Roll out <winner> to 100%? (y/N)`.
  - Only on `y` does it apply the change with the Flagsmith CLI. Check `flagsmith flag update --help` first; the likely command is `flagsmith flag update hero_copy --value <winner>`.
  - The flag is locked while the experiment runs, so the experiment must be ended first. Never change anything without the `y`.

---

## 10. Human setup in Flagsmith (do this while Claude Code builds)

1. Create a project with a Production environment.
2. Go to Environment Settings → Warehouse → Flagsmith → Enable. Click "Send your first event" to check it works.
3. Create the feature `hero_copy` as multivariate: control `win_crypto`, variant `no_wallet`.
4. Create the metrics `play_clicked` (and `prizes_clicked`). Event names are case-sensitive and must match the code exactly; mismatches are ignored without any error.
5. Create an experiment on `hero_copy` with a 50/50 split and `play_clicked` as the primary metric, then start it.
6. Copy the client-side environment key into `.env` as `VITE_FLAGSMITH_ENV_KEY`.
7. If you can't see Experiments, ask in the Flagsmith Discord right away.

---

## 11. Acceptance checks

- [ ] `/?persona=x1` renders one variant. Reloading with `x1` gives the same variant, and 20 different IDs split roughly 50/50.
- [ ] `npm run pilot` finishes 20 decisions with the live log and makes zero Flagsmith network calls.
- [ ] `npm run smoke`: the Flagsmith Exposures panel shows the 5 personas and `play_clicked` events arrive. Allow a few minutes; Flagsmith sends events in batches and they can take minutes to show up.
- [ ] `npm run full`: at least 390 valid decisions in under 15 minutes.
- [ ] `npm run report` prints the stats, segments, themes and quotes, and writes the .md file.
- [ ] The README covers what it is, setup steps, how Flagsmith is used (flag, identities, exposures, metrics, rollout), the pre-registered hypothesis, results, limitations and the video link.

---

## 12. Timeline (IST). Hard stop at 19:50.

| Time | Who | What |
|---|---|---|
| 17:15–17:35 | Claude Code | Scaffold + landing page |
| 17:15–17:35 | Human | Flagsmith setup (section 10) |
| 17:35–18:15 | Claude Code | Personas, decide, runner, live log |
| 18:15 | | Pilot (dry, 20), then fix |
| 18:25 | | Smoke (5 real), confirm in Flagsmith |
| 18:30 | Human | Commit the pre-registered hypothesis to the README; push the public repo (`gh repo create ghosttraffic --public --source . --push`) |
| 18:35–18:50 | | Full run (400) |
| 18:50–19:05 | | Report; wait for Flagsmith; roll out the winner |
| 19:05–19:40 | Human | README results + record the video |
| 19:40–19:50 | Human | Submit to Tracks 01 + 02 |

---

## 13. Demo video (about 3 minutes)

1. **0:00–0:20:** "Push Ninja has players in 90+ countries but barely any daily users. You can't A/B test without traffic, so I built the traffic." State the limitation here.
2. **0:20–0:45:** The hypothesis and the two versions side by side.
3. **0:45–1:10:** The code path: `identify` → `getExperimentFlag` → `trackEvent`.
4. **1:10–1:50:** The live run, with the persona log scrolling and Flagsmith exposures filling up.
5. **1:50–2:30:** Results: the Flagsmith results page, the local report, the crypto-segment split and the top reasons.
6. **2:30–3:00:** The winner rolled out to 100% on the same flag (plus the `npm run ship` approval if it's built).
