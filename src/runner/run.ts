import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import pLimit from 'p-limit';
import pc from 'picocolors';
import { chromium, devices, type Browser } from 'playwright';
import type { Variant } from '../web/copy';
import { decide, type Decision, type Row } from './decide';
import { FatalError, llmLabel, llmModel, llmRpm } from './llm';
import { logLabel, makePersonas, type Device, type Persona } from './personas';

config({ quiet: true });

const EXPOSURE = '$flag_exposure';
const CLICK_EVENT = { play: 'play_clicked', prizes: 'prizes_clicked' } as const;
const MAX_CONSECUTIVE_SKIPS = 8;
const DEVICE: Record<Device, string> = { Android: 'Pixel 7', iOS: 'iPhone 14', Desktop: 'Desktop Chrome' };

const NOT_ENROLLED = `Flagsmith served hero_copy, but this persona is not enrolled in a running experiment, so nothing would be recorded. Check in the dashboard:
  - the experiment on hero_copy is started (not a draft, not ended)
  - its Rollout is 100%
  - VITE_FLAGSMITH_ENV_KEY belongs to the same environment (restart "npm run dev" after editing .env)`;

const NO_KEY = `The variation served has no key, and Flagsmith drops exposures without one. Give the no_wallet variation a key in the dashboard, then recreate the experiment.`;

interface Options {
  n: number;
  concurrency: number;
  baseUrl: string;
  dry: boolean;
  seed: number;
  runId: string;
}

function readOptions(): Options {
  const { values } = parseArgs({
    options: {
      n: { type: 'string', default: '400' },
      concurrency: { type: 'string', default: '10' },
      'base-url': { type: 'string' },
      dry: { type: 'boolean', default: false },
      seed: { type: 'string', default: '42' },
      'run-id': { type: 'string' },
    },
  });
  const whole = (flag: string, text: string, min: number) => {
    const value = Number(text);
    if (!Number.isInteger(value) || value < min) throw new FatalError(`--${flag} must be a whole number, ${min} or more`);
    return value;
  };
  const now = new Date();
  const two = (v: number) => String(v).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}` +
    `-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const runId = values['run-id'] ?? (values.dry ? `dry-${stamp}` : stamp);
  if (!/^[\w-]+$/.test(runId)) throw new FatalError('--run-id may only contain letters, digits, "_" and "-"');
  const baseUrl = values['base-url'] ?? (process.env.BASE_URL?.trim() || 'http://localhost:5173');
  return {
    n: whole('n', values.n, 1),
    concurrency: whole('concurrency', values.concurrency, 1),
    baseUrl: baseUrl.replace(/\/+$/, ''),
    dry: values.dry,
    seed: whole('seed', values.seed, 0),
    runId,
  };
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What Flagsmith's servers acknowledged, counted from the browser's own network traffic. */
const network = { calls: 0, accepted: new Map<string, number>(), refused: new Map<number, number>() };

async function visit(browser: Browser, persona: Persona, opts: Options): Promise<Row> {
  const started = Date.now();
  const row: Row = {
    runId: opts.runId,
    personaId: persona.id,
    persona,
    variant: null,
    action: null,
    reason: null,
    ms: 0,
    skipped: true,
    model: llmModel(),
    dry: opts.dry,
    delivered: opts.dry ? null : false,
  };
  const context = await browser.newContext({ ...devices[DEVICE[persona.device]] });
  try {
    const page = await context.newPage();
    const accepted = new Set<string>();
    page.on('request', (req) => {
      if (new URL(req.url()).hostname.includes('flagsmith')) network.calls++;
    });
    page.on('response', (res) => {
      const req = res.request();
      if (req.method() !== 'POST' || !/\/v1\/events\/?$/.test(new URL(req.url()).pathname)) return;
      if (!res.ok()) {
        network.refused.set(res.status(), (network.refused.get(res.status()) ?? 0) + 1);
        return;
      }
      const body = req.postDataJSON() as { events?: { event: string }[] } | null;
      for (const { event } of body?.events ?? []) {
        accepted.add(event);
        network.accepted.set(event, (network.accepted.get(event) ?? 0) + 1);
      }
    });

    await page.goto(`${opts.baseUrl}/?persona=${persona.id}${opts.dry ? '&dry=1' : ''}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(() => window.__ghost?.ready === true, null, { timeout: 10_000 });
    const seen = await page.evaluate(() => ({
      text: document.body.innerText,
      variant: window.__ghost!.variant,
      enrolled: window.__ghost!.enrolled,
      variantKey: window.__ghost!.variantKey,
      error: window.__ghost!.error,
    }));
    if (!opts.dry) {
      if (seen.error) throw new Error(seen.error);
      if (!seen.enrolled) throw new FatalError(NOT_ENROLLED);
      if (!seen.variantKey) throw new FatalError(NO_KEY);
    }
    row.variant = seen.variant;

    let decision: Decision | null = null;
    try {
      decision = await decide(persona, seen.text);
      if (!decision) row.error = 'the model gave an unusable answer twice';
    } catch (e) {
      if (e instanceof FatalError) throw e;
      row.error = messageOf(e);
    }

    const expected: string[] = opts.dry ? [] : [EXPOSURE];
    if (decision && decision.action !== 'leave') {
      await page.click(`#${decision.action}`);
      if (!opts.dry) expected.push(CLICK_EVENT[decision.action]);
    }

    // flushEvents() resolves even when the request failed, so check what Flagsmith actually accepted.
    // Events that hit a network error stay buffered, which makes flushing again the right retry.
    for (let tries = 0; tries < 3; tries++) {
      await page.evaluate(() => window.__ghost!.flush());
      if (expected.every((event) => accepted.has(event))) break;
      await sleep(400);
    }
    if (!opts.dry) row.delivered = expected.every((event) => accepted.has(event));

    if (decision) {
      row.action = decision.action;
      row.reason = decision.reason;
      row.skipped = false;
    }
  } catch (e) {
    if (e instanceof FatalError) throw e;
    row.error = messageOf(e).split('\n')[0];
  } finally {
    await context.close().catch(() => {});
  }
  row.ms = Date.now() - started;
  return row;
}

const tag = (v: Variant | null) =>
  v === 'win_crypto' ? pc.cyan('[A]') : v === 'no_wallet' ? pc.magenta('[B]') : pc.dim('[?]');

function printRow(row: Row) {
  const who = `${tag(row.variant)} ${logLabel(row.persona)} ${pc.dim('→')}`;
  if (row.skipped) console.log(`${who} ${pc.yellow('SKIPPED')} ${pc.dim(row.error ?? '')}`);
  else {
    const label = { play: pc.bold(pc.green('PLAY')), prizes: pc.bold(pc.yellow('PRIZES')), leave: pc.red('LEAVE') };
    console.log(`${who} ${label[row.action!]}  ${pc.italic(`"${row.reason}"`)}`);
  }
  if (row.delivered === false && !row.skipped) console.log(pc.yellow('    ! Flagsmith did not acknowledge every event from this visit'));
}

const tally = { win_crypto: { n: 0, plays: 0 }, no_wallet: { n: 0, plays: 0 } };

function tallyLine(): string {
  const side = (label: string, { n, plays }: { n: number; plays: number }) =>
    `${label} ${plays}/${n} (${n ? Math.round((100 * plays) / n) : 0}%)`;
  return `${pc.cyan(side('A', tally.win_crypto))} | ${pc.magenta(side('B', tally.no_wallet))}`;
}

function count(row: Row) {
  if (row.skipped || !row.variant) return;
  tally[row.variant].n++;
  if (row.action === 'play') tally[row.variant].plays++;
}

async function main() {
  const opts = readOptions();
  const file = `out/decisions-${opts.runId}.jsonl`;
  mkdirSync('out', { recursive: true });

  // Same --run-id again = resume. Finished visits are kept; skipped ones, and ones Flagsmith never
  // acknowledged, are repeated (same identity, so same variant) and the report uses the latest line.
  const personas = makePersonas(opts.n, opts.seed, opts.runId);
  const previous: Row[] = existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row)
    : [];
  const byId = new Map(personas.map((p) => [p.id, JSON.stringify(p)]));
  const done = new Map<string, Row>();
  for (const row of previous) {
    if (row.dry !== opts.dry || byId.get(row.personaId) !== JSON.stringify(row.persona)) {
      throw new FatalError(`${file} was made with a different --n, --seed or --dry. Use another --run-id.`);
    }
    if (row.skipped || row.delivered === false) done.delete(row.personaId);
    else done.set(row.personaId, row);
  }
  done.forEach(count);
  const todo = personas.filter((p) => !done.has(p.id));

  console.log(
    pc.bold('GhostTraffic') +
      pc.dim(` run ${opts.runId} · ${todo.length} personas · seed ${opts.seed} · ${llmLabel()} · `) +
      (opts.dry ? pc.yellow('dry run, Flagsmith not involved') : pc.green('live on Flagsmith')) +
      (done.size ? pc.dim(` · resuming, ${done.size} already done`) : ''),
  );
  if (!todo.length) return console.log('Nothing left to do.');
  if (llmRpm()) console.log(pc.dim(`Paced at ${llmRpm()} decisions a minute: about ${Math.ceil(todo.length / llmRpm())} min.`));

  // Check the page and the model before anyone is exposed to the experiment.
  await fetch(opts.baseUrl).catch(() => {
    throw new FatalError(`Nothing is answering at ${opts.baseUrl}. Start the page first, in another terminal: npm run dev`);
  });
  const reply = await decide(todo[0]!, 'This page is loading.').catch((e) => {
    throw e instanceof FatalError ? e : new FatalError(`The AI is not answering: ${messageOf(e)}`);
  });
  if (!reply) throw new FatalError(`${llmModel()} is reachable but did not return usable JSON.`);

  const browser = await chromium.launch({ handleSIGINT: false });
  const startedAt = Date.now();
  let stop: string | null = null;
  let finished = 0;
  let skips = 0;
  let undelivered = 0;
  let skipStreak = 0;
  let undeliveredStreak = 0;

  process.on('SIGINT', () => {
    if (stop) process.exit(130);
    stop = 'Stopped by you. Finishing the visits already open (Ctrl+C again to quit now).';
    console.log(pc.yellow(`\n${stop}`));
  });

  const step = async (persona: Persona) => {
    if (stop) return;
    let row: Row;
    try {
      row = await visit(browser, persona, opts);
    } catch (e) {
      stop ??= messageOf(e);
      return;
    }
    appendFileSync(file, `${JSON.stringify(row)}\n`);
    printRow(row);
    count(row);
    skips += row.skipped ? 1 : 0;
    undelivered += row.delivered === false && !row.skipped ? 1 : 0;
    skipStreak = row.skipped ? skipStreak + 1 : 0;
    undeliveredStreak = row.delivered === false ? undeliveredStreak + 1 : 0;
    if (++finished % 25 === 0) console.log(`\n  ${pc.bold(`${finished}/${todo.length}`)}   ${tallyLine()}\n`);

    const statuses = [...network.refused.keys()].join(', ');
    if (finished === 1 && row.skipped) stop ??= `The first visit failed: ${row.error}`;
    else if (finished === 1 && row.delivered === false) {
      stop ??= `Flagsmith did not accept the first visit's events${statuses ? ` (HTTP ${statuses})` : ''}. Is the Flagsmith warehouse enabled for this environment?`;
    } else if (skipStreak >= MAX_CONSECUTIVE_SKIPS) {
      stop ??= `${skipStreak} personas in a row were skipped. Last reason: ${row.error}`;
    } else if (undeliveredStreak >= MAX_CONSECUTIVE_SKIPS) {
      stop ??= `Flagsmith stopped accepting events${statuses ? ` (HTTP ${statuses})` : ''}.`;
    }
  };

  // The first persona goes alone. If Flagsmith isn't recording, one visit finds out instead of 400.
  await step(todo[0]!);
  const limit = pLimit(opts.concurrency);
  await Promise.all(todo.slice(1).map((persona) => limit(() => step(persona))));
  await browser.close().catch(() => {});

  console.log(`\n${pc.bold('Result so far')}   ${tallyLine()}   ${pc.dim(`(plays / valid visits)`)}`);
  console.log(
    `${finished - skips} valid, ${skips} skipped, ${undelivered} undelivered, in ${Math.round((Date.now() - startedAt) / 1000)}s  ${pc.dim(file)}`,
  );
  if (opts.dry) {
    console.log(`Flagsmith network calls: ${network.calls === 0 ? pc.green('0') : pc.red(String(network.calls))}`);
    if (network.calls) process.exitCode = 1;
  } else {
    const accepted = [...network.accepted].map(([event, n]) => `${event} ${n}`).join(', ');
    console.log(`Accepted by Flagsmith: ${accepted || 'nothing'}`);
  }
  if (stop) {
    console.error(`\n${pc.red('Run stopped.')} ${stop}`);
    const flags = `--n ${opts.n} --seed ${opts.seed} --run-id ${opts.runId}${opts.dry ? ' --dry' : ''}`;
    console.error(pc.dim(`Resume with: npx tsx src/runner/run.ts ${flags}`));
    process.exitCode = 1;
  } else {
    console.log(pc.dim(`Next: npm run report -- --run-id ${opts.runId}`));
  }
}

main().catch((e) => {
  console.error(pc.red(e instanceof FatalError ? e.message : (e instanceof Error && e.stack) || String(e)));
  process.exit(1);
});
