# GhostTraffic

A/B test a landing page with AI personas when you don't have traffic yet. It runs as a real [Flagsmith Experiment](https://docs.flagsmith.com/experimentation/), and every visitor says *why* it clicked or left.

> **Read this first.** AI personas are not real players. GhostTraffic is the check you run *before* real users arrive, on the same flag that will serve them. It can tell you which version to start with and what people may object to. It cannot tell you your real conversion rate.

Built for Toggle Wars (WeMakeDevs × Flagsmith), tracks 01 *Test Something Real* and 02 *AI Agents & Feature Flags*.

**Demo video:** _link goes here_

## The problem

[Push Ninja](https://pushninja.fun) is a live arcade game with players in 90+ countries but few daily users. At that volume an A/B test on the landing page would take months. So GhostTraffic brings the traffic: 200 made-up people, each with an age, a city, a device, a level of crypto experience and a mood, open the real page in a real browser, read what is on it, and decide to play, look at the prizes, or leave.

## How it works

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
Local report             = rates, confidence intervals, segments, reasons (the "why")
```

The model is blind. It sees one person and one page, and nothing in its prompt mentions a test, a variant or another version.

## Pre-registered experiment

Committed to this repository before the full run.

| | |
| --- | --- |
| **Question** | Should the landing page lead with prizes, or with "no wallet needed"? |
| **Flag** | `hero_copy`, a multivariate string flag, in the Production environment. Flagsmith experiment 3006, 100% rollout, 50/50 split. |
| **A, control** `win_crypto` | **Win crypto in real-time arcade tournaments.** Compete live against players in 90+ countries. |
| **B, variation** `no_wallet` | **Free arcade battles. No wallet needed.** Play as a guest in seconds. Connect a wallet only if you want prizes. |
| **What differs** | The headline and subheadline. Everything else on the page is identical. |
| **Primary metric** | `play_clicked`: the visitor clicks Play |
| **Guardrail** | `prizes_clicked`: the visitor clicks "See this week's prizes". Checks that B doesn't reduce interest in prizes. |
| **Hypothesis** | B raises the Play-click rate compared with A, and the gain is biggest among personas who have never used crypto. |
| **Decision rule** | Roll B out to 100% if Flagsmith shows B ahead on `play_clicked` with significance (at least a 95% chance to beat control). Otherwise keep A. If Flagsmith is still processing at the deadline, use the local two-proportion z-test (p < 0.05) and say so. |
| **Sample** | 200 personas, seed 42, about 100 per arm. Detects roughly a 19-point gap (30% to 49%) at 80% power and α = 0.05. (The plan said 400; cut to 200 before the run started, because the free AI tier allows about 14 decisions a minute and the deadline was close.) |
| **Model** | `gemini-3.5-flash-lite` on the Gemini API's free tier, temperature 0.7, minimal thinking, up to 1,500 output tokens, one retry if the reply is unusable. (The plan named `claude-haiku-5-5`; it was switched before any data was collected.) |
| **Excluded** | Personas whose decision failed twice are skipped, left out of the local numbers, and counted in the report. |
| **Before the full run** | A 20-persona pilot with no Flagsmith calls, and a 5-persona smoke test (seed 7) on the live experiment at 18:26 IST. Neither changed the copy or the prompt. |

## How Flagsmith is used

- **Flag.** One multivariate flag, `hero_copy`, decides the copy. The page renders only the version it was served; the other one never reaches the DOM. Switching the flag off sends everyone back to the control. ([main.ts](src/web/main.ts))
- **Identities.** Every persona has its own identifier, `ghost_<runId>_<i>`, passed to `flagsmith.identify()` before the flag is read. Real visitors get a `guest_<uuid>` kept in localStorage. Flagsmith's deterministic bucketing means the same persona always sees the same version.
- **Exposures.** `getExperimentFlag('hero_copy')` reads the variation and records the exposure in one call.
- **Metrics.** `trackEvent('play_clicked')` is the primary metric and `trackEvent('prizes_clicked')` is the guardrail, both as Occurrence metrics.
- **Results.** Flagsmith's experiment page is the source of truth. The local report adds what it can't know: who these people were and why they did it.
- **Rollout.** The experiment is ended in the dashboard and the winner goes to 100% on the same flag, by hand or with `npm run ship`.

### Making sure the data is real

The SDK is designed never to break a page, so it skips and drops events silently. An experiment can look like it ran while recording nothing. GhostTraffic checks instead of hoping ([run.ts](src/runner/run.ts)):

- The first persona goes alone. If Flagsmith didn't enroll it, or didn't acknowledge its events, the run stops after one visit instead of wasting all of them.
- `flushEvents()` resolves even when the request fails, so the runner watches the network and counts only events Flagsmith answered with a 2xx.
- A run that stops can be resumed with the same `--run-id`. Finished personas are not repeated.

### An agent that can recommend but not ship

`npm run ship` reads the report and prints its recommendation and the evidence. Then it asks `Roll out <winner> to 100%? (y/N)`.

- Only `y`, typed by a person in a terminal, changes the flag. Piped input is refused.
- It refuses while the experiment is still running, and refuses pilot or smoke data.
- It applies the change with the Flagsmith CLI, then asks Flagsmith what 20 brand-new visitors are served and reports success only if all 20 get the winner. (The npm build of the CLI exits 0 even when it fails.)

## Run it yourself

You need Node 20.19+ (or 22.12+), a Flagsmith Cloud account and one AI key. [Gemini](https://aistudio.google.com/apikey) and [Mistral](https://console.mistral.ai/api-keys) have free ones; Anthropic works too.

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

**1. Set up Flagsmith**

1. Create a project with a Production environment.
2. Environment Settings → Warehouse → Flagsmith → Enable, then "Send your first event". The first event can take a while to process, so do this early.
3. Create the feature `hero_copy` with the value `win_crypto`. Add one variation with the value `no_wallet` **and the key `no_wallet`**. A variation without a key records no exposures. Switch the feature **on**.
4. Create the metrics `play_clicked` and `prizes_clicked` (Occurrence, higher is better). The event names are case-sensitive.
5. Create an experiment on `hero_copy`: **Rollout 100%**, Split evenly, `play_clicked` as the primary metric. It starts when you create it.

**2. Fill in `.env`**

```
VITE_FLAGSMITH_ENV_KEY=   # client-side environment key
GEMINI_API_KEY=           # or MISTRAL_API_KEY, or ANTHROPIC_API_KEY
```

**3. Run**

```bash
npm run dev       # the landing page, keep it running in its own terminal

npm run pilot     # 20 personas, variants picked locally, no Flagsmith calls
npm run smoke     # 5 real personas: check they appear in Flagsmith's Exposures panel
npm run full      # 400 personas (this experiment: npm run full -- --n 200)
npm run report    # stats, segments, themes and quotes → out/report-<runId>.md
npm run ship      # approval-gated rollout, after you end the experiment
```

`npm run ship` needs the CLI bound to your project once: `npx @flagsmith/cli@2 init`.

To look at either version without touching the experiment, open `http://localhost:5173/?dry=1&variant=win_crypto` or `...&variant=no_wallet`. Any other visit while the experiment runs is a real exposure and counts.

## Results

_Not run yet. Paste `out/report-<runId>.md` here after the full run, next to the Flagsmith results._

Flagsmith's totals include the 5 smoke personas, which the local report does not.

## Limitations

- **Personas are not players.** A language model guesses what a person would do. Treat the direction and the reasons as hypotheses for real users, and the absolute rates as meaningless.
- **They read, they don't look.** The model gets the page's visible text. Layout, colour, load time and art play no part.
- **One model, one prompt.** All 200 decisions share the biases of one model. Different people here means different persona cards, so the sample is less independent than 200 humans, and p-values are optimistic.
- **One action each.** A persona plays, opens the prizes or leaves. A version that gets more people to play leaves fewer to click prizes, so read the guardrail with that in mind.
- **Segments are small.** The pre-registered comparison is never-used-crypto against everyone else. Finer splits are descriptive only.

## What's where

| File | |
| --- | --- |
| [index.html](index.html), [src/web/](src/web/) | The landing page, its two versions of copy, and the Flagsmith calls |
| [src/runner/personas.ts](src/runner/personas.ts) | Seeded persona generator |
| [src/runner/decide.ts](src/runner/decide.ts) | The blind decision: prompt, validation, one retry |
| [src/runner/llm.ts](src/runner/llm.ts) | Gemini, Mistral, Anthropic or any OpenAI-compatible API, paced to free-tier limits |
| [src/runner/run.ts](src/runner/run.ts) | Playwright loop, live log, delivery checks, resume |
| [src/runner/report.ts](src/runner/report.ts) | Wilson intervals, z-test, segments, reason themes |
| [src/runner/ship.ts](src/runner/ship.ts) | Approval-gated rollout |
| [PRD.md](PRD.md) | The plan this was built from |
