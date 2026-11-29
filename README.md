# GhostTraffic

A/B test a landing page with AI personas when you don't have traffic yet. It runs as a real [Flagsmith Experiment](https://docs.flagsmith.com/experimentation/), and every visitor says *why* it clicked or left.

> **Read this first.** AI personas are not real players. GhostTraffic is the check you run *before* real users arrive, on the same flag that will serve them. It can tell you which version to start with and what people may object to. It cannot tell you your real conversion rate.

Built for Toggle Wars (WeMakeDevs × Flagsmith), tracks 01 *Test Something Real* and 02 *AI Agents & Feature Flags*.

**Demo video:** _link goes here_

## The problem

[Push Ninja](https://pushninja.fun) is a live arcade game with players in 90+ countries but few daily users. At that volume an A/B test on the landing page would take months. So GhostTraffic brings the traffic: 200 made-up people, each with an age, a city, a device, a level of crypto experience and a mood, open this repository's landing page in a real browser, read what is on it, and decide to play, look at the prizes, or leave. It is a new page written in the game's style; it isn't the live page on pushninja.fun.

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

`npm run ship` reads the report and Flagsmith's own result (through the CLI), applies the pre-registered rule, and prints the recommendation and the evidence. Then it asks `Roll out <winner> to 100%? (y/N)`.

- Only `y`, typed by a person in a terminal, changes the flag. Piped input is refused.
- It refuses while the experiment is still running, and refuses pilot or smoke data. If Flagsmith has no result yet, it stops instead of deciding; the local z-test is used only with `npm run ship -- --use-local-test`.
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

Run `full200`: 200 AI personas, seed 42, `gemini-3.5-flash-lite`, 29 Nov 2026, 19:03 to 19:17 IST. 200 valid, 0 skipped, 0 undelivered. Flagsmith's numbers are from 19:17 IST, after every visit and before the experiment was ended.

**By the pre-registered rule, start with B (`no_wallet`), but only just.** Flagsmith gives B a 96.0% chance to beat A on `play_clicked`. The rule asks for at least 95%.

| | Flagsmith (source of truth, includes the 5 smoke-test visitors) | Local report (the 200-persona run only) |
| --- | --- | --- |
| A `win_crypto` | 36 of 95 played (37.9%) | 36 of 92 (39.1%) |
| B `no_wallet` | 58 of 110 played (52.7%) | 57 of 108 (52.8%) |
| Difference | lift +39% (95% interval −5% to +83%) | +13.6 points (+34.9%), z-test p = 0.054 |
| Chance that B beats A | **96.0%** | not computed |
| Guardrail `prizes_clicked` | 2 of 95 vs 4 of 110 (too few for a result) | 2 of 92 vs 3 of 108, p = 0.785 |
| Visitors | 205 enrolled, 0 excluded | 92 vs 108 (sample ratio check p = 0.258) |

The two totals reconcile exactly: Flagsmith has 95 and 110 because it also counts the 5 smoke-test visitors.

**How far to trust it.** Weak evidence, not a proven win:

- The two tests land on opposite sides of their lines. Flagsmith's 96.0% is a one-sided chance; the local test is two-sided and gives p = 0.054, just above 0.05. Flagsmith's own interval for the lift includes zero. Both describe the same small edge: by Flagsmith's model, about a 4% chance that A is as good or better.
- The pre-registered segment claim is not supported. The gain was +19.2 points for personas who never used crypto and +9.2 for everyone else, but the difference between them isn't significant (p = 0.473). The biggest gain was among people who had only heard of crypto (+20.3).
- **Why people left.** The model grouped the reasons separately for each version, so the theme counts in the report below can't be compared between the two. Checked by keyword in the raw answers after the run (exploratory): 48 of 54 leavers on A mention crypto or a wallet, against 22 of 48 on B, as you'd expect when A's headline says "win crypto". Words like scam, sketchy or suspicious came up in 32 of 54 and 24 of 48, so the new headline didn't solve the trust problem.
- These are AI personas. See the limitations below before using any number here.

**Rolled out.** The experiment was ended with the control kept at 19:45 IST. A person then typed `y` in `npm run ship`, and B went to 100%. Flagsmith served it to 20 of 20 brand-new visitors. The first attempt had aborted because the script didn't pass on the CLI's own confirmation; that is fixed in commit [b94d264](https://github.com/jaibhedia/flagsmith/commit/b94d264).

**What changed after we saw this.** Before the run, `ship` took its recommendation from the local z-test. The pre-registered rule says Flagsmith's result decides and the z-test is only a fallback while Flagsmith is processing. Since the two disagreed, we fixed `ship` to follow the rule as written (commit [a31291d](https://github.com/jaibhedia/flagsmith/commit/a31291d)). The rule, the data and the analysis were not changed. Flagsmith's experiment page still says the original plan of 400 personas; it was cut to 200 before the run started, as the pre-registration says.

<details>
<summary>The full local report for run <code>full200</code>, with the reasons people gave</summary>

The local report uses a two-sided z-test, so its headline says "no significant difference". The pre-registered rule goes by Flagsmith's result above.

**No significant difference: keep `win_crypto`.**

Play rate: A 39.1%, B 52.8%. Difference +13.6 points (+34.9% relative), two-proportion z-test p = 0.054.

| Version | n | Plays | Play rate | 95% CI | Prizes | Skipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A win_crypto | 92 | 36 | 39.1% | 29.8% to 49.3% | 2/92 (2.2%) | 0 |
| B no_wallet | 108 | 57 | 52.8% | 43.4% to 61.9% | 3/108 (2.8%) | 0 |

Run `full200`: 200 valid decisions from 200 personas, 0 skipped, model `gemini-3.5-flash-lite`. Traffic split 92 to 108 (sample ratio check p = 0.258). Guardrail `prizes_clicked`: A 2.2%, B 2.8% (p = 0.785).

This is the local analysis. The pre-registered rule goes by Flagsmith’s own result; this z-test decides only if Flagsmith is still processing.

#### By crypto experience

| Crypto experience | A plays | B plays | Gain for B |
| --- | ---: | ---: | ---: |
| never used crypto | 18/45 (40.0%) | 29/49 (59.2%) | +19.2 pts |
| heard of crypto | 9/21 (42.9%) | 12/19 (63.2%) | +20.3 pts |
| owns a crypto wallet | 6/17 (35.3%) | 10/28 (35.7%) | +0.4 pts |
| active crypto trader | 3/9 (33.3%) | 6/12 (50.0%) | +16.7 pts |

Biggest gain for B: heard of crypto (+20.3 points). Never used crypto +19.2 points vs everyone else +9.2 points (difference: p = 0.473).

#### Why they did it

**A win_crypto**

- 36 clicked Play: Love leaderboards and competitive tournaments (14); Competitive and want to play immediately (12); Bored waiting in a queue (8)
- 2 clicked Prizes: Check prizes before trusting (2)
- 54 left: Suspicious crypto scam ads (18); No time during break or commute (16); Privacy and data concerns (13)

> "I love leaderboards and competing against people worldwide, so I want to jump right into the arcade tournament." João, 25, Recife, heard of crypto (clicked Play)
>
> "I trade crypto actively, so I want to check the actual prize pool before trusting this." Ayesha, 27, Faisalabad, active crypto trader (clicked Prizes)
>
> "Looks like another sketchy get-rich-quick ad. I am not falling for this crypto nonsense." Rahul, 35, Hyderabad, never used crypto (left)

**B no_wallet**

- 57 clicked Play: Short break or waiting and wants instant play (19); No crypto wallet or downloads required (16); Loves leaderboards and competitive arcade battles (16)
- 3 clicked Prizes: Check leaderboard rewards and prizes (3)
- 48 left: Distrust of sketchy scam and crypto ads (28); Privacy concerns on browser games (11); Too busy working or commuting (5)

> "I am on a short work break, love competing, and it lets me jump straight into arcade battles without any crypto hassle." Ashley, 27, Chicago, never used crypto (clicked Play)
>
> "I am skeptical of ads, but I want to check the leaderboard prizes before playing." Ngozi, 38, Ibadan, owns a crypto wallet (clicked Prizes)
>
> "I am very skeptical of random win-money ads and don't trust browser games asking about wallets." Yasmin, 42, Alexandria, owns a crypto wallet (left)

</details>

## Limitations

- **Personas are not players.** A language model guesses what a person would do. Treat the direction and the reasons as hypotheses for real users, and the absolute rates as meaningless.
- **They read, they don't look.** The model gets the page's visible text. Layout, colour, load time and art play no part.
- **One model, one prompt.** All 200 decisions share the biases of one model. Different people here means different persona cards, so the sample is less independent than 200 humans, and p-values are optimistic.
- **One action each.** A persona plays, opens the prizes or leaves. A version that gets more people to play leaves fewer to click prizes, so read the guardrail with that in mind.
- **Persona traits shape the answer.** The generator (set in the plan, before the run) gives some personas the trait `skeptical of "win money" ads`, which goes against A's headline. 58 personas have it, 25 on A and 33 on B, and 1 and 6 of them played. Without them the gap is similar (A 35 of 67, 52%; B 51 of 75, 68%), so this trait doesn't explain it. But traits matter more than the headline: personas who are "competitive" or "love leaderboards" played about 80% of the time on both versions. Looking at the data after the run (exploratory, not pre-registered), B's gain came from everyone else (A 2 of 49, B 18 of 59). Nothing here adjusts for that.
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
