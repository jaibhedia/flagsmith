import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import pc from 'picocolors';
import type { Variant } from '../web/copy';
import { ACTIONS, type Action, type Row } from './decide';
import { complete, FatalError, parseJson } from './llm';
import { CRYPTO_LEVELS, cryptoPhrase } from './personas';

config({ quiet: true });

type Done = Row & { variant: Variant; action: Action; reason: string };

const VARIANTS: Variant[] = ['win_crypto', 'no_wallet'];
const NAME: Record<Variant, string> = { win_crypto: 'A win_crypto', no_wallet: 'B no_wallet' };
const DID: Record<Action, string> = { play: 'clicked Play', prizes: 'clicked Prizes', leave: 'left' };
const Z95 = 1.959964;

/** What ship.ts reads. */
export interface Summary {
  runId: string;
  dry: boolean;
  valid: number;
  skipped: number;
  rates: Record<Variant, { n: number; plays: number; rate: number; low: number; high: number }>;
  liftPoints: number;
  liftRelative: number | null;
  p: number;
  significant: boolean;
  winner: Variant;
  topReason: string | null;
}

// ---------- statistics ----------

/** Complementary error function (Numerical Recipes, error below 1.2e-7). */
function erfc(x: number): number {
  const t = 1 / (1 + 0.5 * Math.abs(x));
  const poly = [1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807, -1.13520398, 1.48851587, -0.82215223, 0.17087277];
  const r = t * Math.exp(-x * x - 1.26551223 + t * poly.reduceRight((sum, c) => c + t * sum, 0));
  return x >= 0 ? r : 2 - r;
}

const twoSided = (z: number) => erfc(Math.abs(z) / Math.SQRT2);

function wilson(x: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const p = x / n;
  const z2 = Z95 ** 2;
  const mid = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z95 / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/** Pooled two-proportion z-test, two-sided. */
function zTest(x1: number, n1: number, x2: number, n2: number): number {
  if (!n1 || !n2) return 1;
  const pooled = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  return se === 0 ? 1 : twoSided((x2 / n2 - x1 / n1) / se);
}

// ---------- formatting ----------

const pct = (v: number) => `${(100 * v).toFixed(1)}%`;
const signed = (v: number, digits = 1) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;
const pText = (p: number) => (p < 0.001 ? '< 0.001' : `= ${p.toFixed(3)}`);
const ratio = (x: number, n: number) => (n ? `${x}/${n} (${pct(x / n)})` : '0/0');
const mdTable = (head: string[], rows: string[][]) =>
  [head, head.map((_, i) => (i ? '---:' : '---')), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const textTable = (rows: string[][]) => {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  return rows.map((r) => r.map((cell, c) => (c ? cell.padStart(widths[c]!) : cell.padEnd(widths[c]!))).join('   '));
};

// ---------- input ----------

function pickFile(runId: string | undefined): string {
  if (runId) {
    const file = `out/decisions-${runId}.jsonl`;
    if (!existsSync(file)) throw new FatalError(`${file} does not exist.`);
    return file;
  }
  const files = (existsSync('out') ? readdirSync('out') : [])
    .filter((f) => /^decisions-.+\.jsonl$/.test(f))
    .map((f) => ({ path: `out/${f}`, time: statSync(`out/${f}`).mtimeMs }))
    .sort((a, b) => b.time - a.time)
    .map((f) => f.path);
  if (!files.length) throw new FatalError('No decisions found in out/. Run the personas first: npm run pilot, npm run smoke or npm run full.');
  // A pilot that happens to be newer must not replace the real run.
  const isDry = (path: string) => (JSON.parse(readFileSync(path, 'utf8').split('\n')[0] || '{}') as Partial<Row>).dry === true;
  return files.find((f) => !isDry(f)) ?? files[0]!;
}

function load(file: string): Row[] {
  const latest = new Map<string, Row>(); // a resumed persona has several lines; the last one counts
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line) as Row;
    latest.set(row.personaId, row);
  }
  return [...latest.values()];
}

// ---------- the why ----------

interface Theme {
  label: string;
  rows: Done[];
}

const THEME_SCHEMA = {
  type: 'object',
  properties: {
    themes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, members: { type: 'array', items: { type: 'integer' } } },
        required: ['label', 'members'],
        additionalProperties: false,
      },
    },
  },
  required: ['themes'],
  additionalProperties: false,
};

const THEME_SYSTEM = `You sort short reasons people gave for what they did on a web page.
Find the 3 most common themes. Give each a plain label of at most 8 words, and list the numbers of the reasons that belong to it. A reason belongs to one theme at most. Leave out reasons that fit none.
Answer with JSON only: {"themes":[{"label":"...","members":[1,2,3]}]}`;

/** The model sorts, the code counts: every count below is a number of real rows. */
async function findThemes(rows: Done[], action: Action): Promise<Theme[]> {
  const user = `These people ${DID[action]}. Their reasons:\n${rows.map((r, i) => `${i + 1}. ${r.reason}`).join('\n')}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = parseJson(await complete({ system: THEME_SYSTEM, user, maxTokens: 16_000, schema: THEME_SCHEMA, think: true }));
    const list = (reply as { themes?: unknown } | null)?.themes;
    if (!Array.isArray(list)) continue;
    const taken = new Set<number>();
    const themes: Theme[] = [];
    for (const item of list as { label?: unknown; members?: unknown }[]) {
      if (typeof item?.label !== 'string' || !Array.isArray(item.members)) continue;
      const members = (item.members as unknown[]).filter((m): m is number => {
        if (!Number.isInteger(m) || (m as number) < 1 || (m as number) > rows.length || taken.has(m as number)) return false;
        taken.add(m as number);
        return true;
      });
      if (members.length) themes.push({ label: item.label.trim(), rows: members.map((m) => rows[m - 1]!) });
    }
    if (themes.length) return themes.sort((a, b) => b.rows.length - a.rows.length).slice(0, 3);
  }
  throw new Error('the model did not return usable themes');
}

type Themes = Record<Variant, Partial<Record<Action, Theme[]>>>;

/** Three verbatim quotes: one per action where possible, from the most common theme. */
function pickQuotes(rows: Done[], themes: Partial<Record<Action, Theme[]>>): Done[] {
  const best = (pool: Done[], used: Done[]) =>
    pool
      .filter((r) => !used.some((u) => u.reason === r.reason))
      .sort((a, b) => b.reason.length - a.reason.length)[0];
  const picked: Done[] = [];
  for (const action of ACTIONS) {
    const quote = best(themes[action]?.[0]?.rows ?? rows.filter((r) => r.action === action), picked);
    if (quote) picked.push(quote);
  }
  for (let next = best(rows, picked); picked.length < 3 && next; next = best(rows, picked)) picked.push(next);
  return picked.slice(0, 3);
}

// ---------- report ----------

async function main() {
  const { values } = parseArgs({ options: { 'run-id': { type: 'string' } } });
  const file = pickFile(values['run-id']);
  const all = load(file);
  const valid = all.filter((r): r is Done => !r.skipped && !!r.variant && !!r.action && !!r.reason);
  if (!valid.length) throw new FatalError(`${file} has no valid decisions.`);
  const runId = all[0]!.runId;
  const dry = all[0]!.dry;
  const of = (v: Variant, rows = valid) => rows.filter((r) => r.variant === v);
  const acted = (rows: Done[], action: Action) => rows.filter((r) => r.action === action).length;

  const stat = (v: Variant, rows = valid) => {
    const mine = of(v, rows);
    const plays = acted(mine, 'play');
    const prizes = acted(mine, 'prizes');
    const [low, high] = wilson(plays, mine.length);
    return { n: mine.length, plays, prizes, rate: mine.length ? plays / mine.length : 0, low, high };
  };
  const A = stat('win_crypto');
  const B = stat('no_wallet');
  const skippedIn = (v: Variant | null) => all.filter((r) => r.skipped && r.variant === v).length;
  const skipped = all.filter((r) => r.skipped).length;
  const undelivered = all.filter((r) => !r.skipped && r.delivered === false).length;

  const lift = B.rate - A.rate;
  const relative = A.rate > 0 ? lift / A.rate : null;
  const p = zTest(A.plays, A.n, B.plays, B.n);
  const significant = p < 0.05;
  const winner: Variant = significant && lift > 0 ? 'no_wallet' : 'win_crypto';
  const pPrizes = zTest(A.prizes, A.n, B.prizes, B.n);
  const split = [A.n + skippedIn('win_crypto'), B.n + skippedIn('no_wallet')] as const;
  const pSplit = twoSided((split[0] - split[1]) / Math.sqrt(split[0] + split[1]));
  const liftText = `${signed(100 * lift)} points${relative === null ? '' : ` (${signed(100 * relative)}% relative)`}`;

  // Segments: is the gain biggest among people who have never used crypto?
  const segments = CRYPTO_LEVELS.map((level) => {
    const rows = valid.filter((r) => r.persona.crypto === level);
    return { level, a: stat('win_crypto', rows), b: stat('no_wallet', rows) };
  });
  const comparable = segments.filter((s) => s.a.n && s.b.n);
  const biggest = [...comparable].sort((x, y) => y.b.rate - y.a.rate - (x.b.rate - x.a.rate))[0];
  const never = valid.filter((r) => r.persona.crypto === 'never used');
  const others = valid.filter((r) => r.persona.crypto !== 'never used');
  const gap = (rows: Done[]) => {
    const a = stat('win_crypto', rows);
    const b = stat('no_wallet', rows);
    const variance = (s: typeof a) => (s.n ? (s.rate * (1 - s.rate)) / s.n : 0);
    return { lift: b.rate - a.rate, variance: variance(a) + variance(b), ok: a.n > 0 && b.n > 0 };
  };
  const gNever = gap(never);
  const gOthers = gap(others);
  const seDiff = Math.sqrt(gNever.variance + gOthers.variance);
  const pInteraction = gNever.ok && gOthers.ok && seDiff > 0 ? twoSided((gNever.lift - gOthers.lift) / seDiff) : null;
  const segmentVerdict = [
    biggest
      ? `Biggest gain for B: ${cryptoPhrase(biggest.level)} (${signed(100 * (biggest.b.rate - biggest.a.rate))} points).`
      : 'Not enough data per segment.',
    pInteraction === null
      ? ''
      : `Never used crypto ${signed(100 * gNever.lift)} points vs everyone else ${signed(100 * gOthers.lift)} points (difference: p ${pText(pInteraction)}).`,
  ]
    .filter(Boolean)
    .join(' ');

  // The why.
  const themes: Themes = { win_crypto: {}, no_wallet: {} };
  let themeProblem: string | null = null;
  await Promise.all(
    VARIANTS.flatMap((v) =>
      ACTIONS.map(async (action) => {
        const rows = of(v).filter((r) => r.action === action);
        if (!rows.length) return;
        try {
          themes[v][action] = await findThemes(rows, action);
        } catch (e) {
          themeProblem = e instanceof Error ? e.message : String(e);
        }
      }),
    ),
  );
  const quotes = { win_crypto: pickQuotes(of('win_crypto'), themes.win_crypto), no_wallet: pickQuotes(of('no_wallet'), themes.no_wallet) };

  const verdict = significant
    ? lift > 0
      ? 'B is ahead and significant: roll out `no_wallet`.'
      : 'A is ahead and significant: keep `win_crypto`.'
    : 'No significant difference: keep `win_crypto`.';
  const warning = dry
    ? 'PILOT DATA. The page assigned variants at random and Flagsmith was not involved. Not a result.'
    : valid.length < 100
      ? `SMOKE-SIZED SAMPLE (${valid.length} personas). Not a result.`
      : null;

  const mainHead = ['Version', 'n', 'Plays', 'Play rate', '95% CI', 'Prizes', 'Skipped'];
  const mainRows = ([['win_crypto', A], ['no_wallet', B]] as const).map(([v, s]) => [
    NAME[v],
    String(s.n),
    String(s.plays),
    pct(s.rate),
    `${pct(s.low)} to ${pct(s.high)}`,
    ratio(s.prizes, s.n),
    String(skippedIn(v)),
  ]);
  const segHead = ['Crypto experience', 'A plays', 'B plays', 'Gain for B'];
  const segRows = segments.map(({ level, a, b }) => [
    cryptoPhrase(level),
    ratio(a.plays, a.n),
    ratio(b.plays, b.n),
    a.n && b.n ? `${signed(100 * (b.rate - a.rate))} pts` : 'n/a',
  ]);
  const quoteBy = (r: Done) =>
    `${r.persona.name}, ${r.persona.age}, ${r.persona.city}, ${cryptoPhrase(r.persona.crypto)} (${DID[r.action]})`;

  // ---------- markdown ----------
  const md: string[] = [];
  if (warning) md.push(`> **${warning}**`, '');
  md.push(
    `**${verdict}**`,
    '',
    `Play rate: A ${pct(A.rate)}, B ${pct(B.rate)}. Difference ${liftText}, two-proportion z-test p ${pText(p)}.`,
    '',
    mdTable(mainHead, mainRows),
    '',
    `Run \`${runId}\`: ${valid.length} valid decisions from ${all.length} personas, ${skipped} skipped, model \`${all[0]!.model}\`. ` +
      `Traffic split ${split[0]} to ${split[1]} (sample ratio check p ${pText(pSplit)}${pSplit < 0.01 ? ', **mismatch: do not act on this**' : ''}). ` +
      `Guardrail \`prizes_clicked\`: A ${pct(A.n ? A.prizes / A.n : 0)}, B ${pct(B.n ? B.prizes / B.n : 0)} (p ${pText(pPrizes)}).`,
  );
  if (!dry) {
    md.push('', 'This is the local analysis. The pre-registered rule goes by Flagsmith’s own result; this z-test decides only if Flagsmith is still processing.');
  }
  if (skipped && !dry) md.push('', `Skipped personas that had already loaded the page still count in Flagsmith as exposures without a conversion.`);
  if (undelivered) md.push('', `${undelivered} visits have events Flagsmith did not acknowledge.`);
  md.push('', '#### By crypto experience', '', mdTable(segHead, segRows), '', segmentVerdict, '', '#### Why they did it', '');
  if (themeProblem) md.push(`Some themes are missing: ${themeProblem}`, '');
  for (const v of VARIANTS) {
    md.push(`**${NAME[v]}**`, '');
    for (const action of ACTIONS) {
      const total = of(v).filter((r) => r.action === action).length;
      const list = themes[v][action];
      if (!total || !list) continue;
      md.push(`- ${total} ${DID[action]}: ${list.map((t) => `${t.label} (${t.rows.length})`).join('; ')}`);
    }
    md.push('', ...quotes[v].flatMap((q) => [`> "${q.reason}" ${quoteBy(q)}`, '>']).slice(0, -1), '');
  }
  const mdFile = `out/report-${runId}.md`;
  writeFileSync(mdFile, `${md.join('\n').trim()}\n`);

  const summary: Summary = {
    runId,
    dry,
    valid: valid.length,
    skipped,
    rates: {
      win_crypto: { n: A.n, plays: A.plays, rate: A.rate, low: A.low, high: A.high },
      no_wallet: { n: B.n, plays: B.plays, rate: B.rate, low: B.low, high: B.high },
    },
    liftPoints: 100 * lift,
    liftRelative: relative,
    p,
    significant,
    winner,
    topReason: themes[winner].play?.[0]?.label ?? null,
  };
  writeFileSync(`out/report-${runId}.json`, `${JSON.stringify(summary, null, 2)}\n`);

  // ---------- console ----------
  const out = console.log;
  out(`${pc.bold('GhostTraffic report')} ${pc.dim(`${file} · ${valid.length} valid, ${skipped} skipped, ${undelivered} undelivered`)}`);
  if (warning) out(pc.yellow(warning));
  out('');
  const [head, rowA, rowB] = textTable([mainHead, ...mainRows]) as [string, string, string];
  out(`${pc.dim(head)}\n${pc.cyan(rowA)}\n${pc.magenta(rowB)}`);
  out(`\nB vs A  ${pc.bold(liftText)}   p ${pText(p)}   ${pc.dim(`split ${split[0]}/${split[1]}, SRM p ${pText(pSplit)}; prizes p ${pText(pPrizes)}`)}`);
  if (pSplit < 0.01) out(pc.red('Sample ratio mismatch: do not act on these numbers.'));
  const segLines = textTable([segHead, ...segRows]);
  out(`\n${pc.dim(segLines[0]!)}\n${segLines.slice(1).join('\n')}\n${segmentVerdict}`);
  for (const v of VARIANTS) {
    const colour = v === 'win_crypto' ? pc.cyan : pc.magenta;
    out(`\n${colour(pc.bold(NAME[v]))}`);
    for (const action of ACTIONS) {
      for (const t of themes[v][action] ?? []) out(`  ${DID[action].padEnd(14)} ${String(t.rows.length).padStart(3)}  ${t.label}`);
    }
    for (const q of quotes[v]) out(pc.dim(`  "${q.reason}" ${quoteBy(q)}`));
  }
  if (themeProblem) out(pc.yellow(`\nSome themes are missing: ${themeProblem}`));
  out(`\n${pc.bold(verdict.replace(/`/g, ''))}`);
  if (!dry) out(pc.dim('Flagsmith is the source of truth: confirm on the experiment page (Refresh results) before acting.'));
  out(pc.dim(`Written: ${mdFile}`));
}

main().catch((e) => {
  console.error(pc.red(e instanceof FatalError ? e.message : (e instanceof Error && e.stack) || String(e)));
  process.exit(1);
});
