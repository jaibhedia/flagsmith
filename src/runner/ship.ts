import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { config } from 'dotenv';
import pc from 'picocolors';
import type { Summary } from './report';

config({ quiet: true });

const FLAG = 'hero_copy';
const VARIATION = 'no_wallet';
const PROBES = 20;

const stopWith = (message: string): never => {
  console.error(pc.red(message));
  process.exit(1);
};

function latestReport(): Summary {
  const reports = (existsSync('out') ? readdirSync('out') : [])
    .filter((f) => /^report-.+\.json$/.test(f))
    .sort((a, b) => statSync(`out/${b}`).mtimeMs - statSync(`out/${a}`).mtimeMs)
    .map((f) => JSON.parse(readFileSync(`out/${f}`, 'utf8')) as Summary);
  const report = reports.find((r) => !r.dry && r.valid >= 100);
  return report ?? stopWith('No report of a full run in out/. Run "npm run full" and "npm run report" first. Pilot and smoke runs cannot ship.');
}

/**
 * Asks Flagsmith what brand-new visitors are served, with the same request the page's SDK makes.
 * Transient identities are not stored and no exposure is recorded.
 */
async function whatVisitorsGet(envKey: string): Promise<{ counts: Map<string, number>; experimentRunning: boolean }> {
  const base = (process.env.FLAGSMITH_SDK_API_URL?.trim() || 'https://edge.api.flagsmith.com').replace(/\/+$/, '');
  const counts = new Map<string, number>();
  let experimentRunning = false;
  await Promise.all(
    Array.from({ length: PROBES }, async (_, i) => {
      const res = await fetch(`${base}/api/v1/identities/?identifier=ship_${Date.now()}_${i}&transient=true`, {
        headers: { 'X-Environment-Key': envKey },
      });
      if (!res.ok) throw new Error(`Flagsmith answered HTTP ${res.status}. Is VITE_FLAGSMITH_ENV_KEY correct?`);
      const body = (await res.json()) as {
        flags: { enabled: boolean; feature_state_value: unknown; feature: { name: string }; metadata?: { experiment?: unknown } }[];
      };
      const flag = body.flags.find((f) => f.feature.name === FLAG);
      if (!flag) throw new Error(`This environment has no "${FLAG}" flag.`);
      if (flag.metadata?.experiment) experimentRunning = true;
      // Same rule as the page: anything but an enabled no_wallet is the control.
      const shown = flag.enabled && flag.feature_state_value === VARIATION ? VARIATION : 'win_crypto';
      counts.set(shown, (counts.get(shown) ?? 0) + 1);
    }),
  );
  return { counts, experimentRunning };
}

const list = (counts: Map<string, number>) => [...counts].map(([v, n]) => `${v} ${n}/${PROBES}`).join(', ');

/** The Flagsmith CLI v2: the installed one if there is one, otherwise the official npm package. */
function cli(): [string, string[]] {
  const found = spawnSync('flagsmith', ['--version'], { encoding: 'utf8' });
  if (!found.error && /\bv?[2-9]\d*\./.test(found.stdout)) return ['flagsmith', []];
  return ['npx', ['--yes', '@flagsmith/cli@2']];
}

async function main() {
  const r = latestReport();
  const envKey = process.env.VITE_FLAGSMITH_ENV_KEY?.trim() || stopWith('VITE_FLAGSMITH_ENV_KEY is missing from .env.');
  const now = await whatVisitorsGet(envKey).catch((e: Error) => stopWith(e.message));

  const pct = (v: number) => `${(100 * v).toFixed(1)}%`;
  const { win_crypto: a, no_wallet: b } = r.rates;
  console.log(
    [
      pc.bold(`Recommendation: ${r.winner === VARIATION ? 'roll out' : 'keep'} ${r.winner}`) +
        pc.dim(`  (run ${r.runId}, ${r.valid} AI personas, ${r.skipped} skipped)`),
      `  Play rate A win_crypto  ${pct(a.rate)}  (${a.plays}/${a.n}, 95% CI ${pct(a.low)} to ${pct(a.high)})`,
      `  Play rate B no_wallet   ${pct(b.rate)}  (${b.plays}/${b.n}, 95% CI ${pct(b.low)} to ${pct(b.high)})`,
      `  Difference ${r.liftPoints >= 0 ? '+' : '−'}${Math.abs(r.liftPoints).toFixed(1)} points, z-test p ${r.p < 0.001 ? '< 0.001' : `= ${r.p.toFixed(3)}`}: ${r.significant ? 'significant' : 'not significant'}`,
      r.topReason ? `  Main reason people played it: ${r.topReason}` : '  Reasons: see the report',
      `  Being served now: ${list(now.counts)}`,
      pc.dim('  AI personas are not real players. Check that Flagsmith’s own results agree before answering.'),
    ].join('\n'),
  );

  if (now.experimentRunning) {
    stopWith(`\nThe experiment on ${FLAG} is still running, so the flag is locked.\nEnd it in the Flagsmith dashboard, then run "npm run ship" again. Nothing was changed.`);
  }
  if (now.counts.get(r.winner) === PROBES) {
    console.log(pc.green(`\nEvery new visitor already gets ${r.winner}. Nothing to change.`));
    return;
  }
  // The approval has to come from a person at a keyboard: piping "y" in, or an agent running this, is refused.
  if (!process.stdin.isTTY) stopWith('\nThis needs a person to answer in a terminal. Nothing was changed.');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nRoll out ${r.winner} to 100%? (y/N) `);
  rl.close();
  if (answer.trim().toLowerCase() !== 'y') {
    console.log('Nothing was changed.');
    return;
  }

  const [command, prefix] = cli();
  const weight = r.winner === VARIATION ? 100 : 0;
  const args = ['flag', 'update', FLAG, '--weight', `${VARIATION}=${weight}`, '--environment', envKey];
  console.log(pc.dim(`$ flagsmith ${args.slice(0, -1).join(' ')} <environment key>`));
  spawnSync(command, [...prefix, ...args], { stdio: 'inherit' });

  // The npm build of the CLI exits 0 even when it fails, so believe the flag and not the exit code.
  for (let tries = 0; tries < 20; tries++) {
    const { counts } = await whatVisitorsGet(envKey);
    if (counts.get(r.winner) === PROBES) {
      console.log(pc.green(`\nDone. ${PROBES} of ${PROBES} brand-new visitors now get ${r.winner}.`));
      return;
    }
    if (tries === 0) console.log(pc.dim('Waiting for Flagsmith to serve the change…'));
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  const { counts } = await whatVisitorsGet(envKey);
  stopWith(
    `\nThe rollout did not take effect. New visitors get: ${list(counts)}.\n` +
      'Read the CLI output above. If it says you are not logged in or no project is set, run "npx @flagsmith/cli@2 init" once and try again.',
  );
}

main().catch((e) => {
  console.error(pc.red((e instanceof Error && e.message) || String(e)));
  process.exit(1);
});
