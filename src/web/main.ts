import flagsmith from '@flagsmith/flagsmith';
import { COPY, type Variant } from './copy';

const FLAG = 'hero_copy';
const GAME_URL = 'https://pushninja.fun';
const GUEST_KEY = 'gt_gid';

/** What the runner reads from the page. */
export interface Ghost {
  ready: true;
  variant: Variant;
  flush: () => Promise<void>;
  /** True when Flagsmith enrolled this identity, which is when the SDK records an exposure. */
  enrolled: boolean;
  /** The variation key Flagsmith attributes the exposure to. Missing key = exposure not counted. */
  variantKey: string | null;
  error: string | null;
}

declare global {
  interface Window {
    __ghost?: Ghost;
  }
}

const isVariant = (v: unknown): v is Variant => v === 'win_crypto' || v === 'no_wallet';

function guestId(): string {
  const fresh = `guest_${crypto.randomUUID()}`;
  try {
    const saved = localStorage.getItem(GUEST_KEY);
    if (saved) return saved;
    localStorage.setItem(GUEST_KEY, fresh);
  } catch {
    // Storage blocked: this visit still works, it just isn't remembered.
  }
  return fresh;
}

/** The SDK rejects with Errors, API response bodies or raw network events. */
function describe(e: unknown): string {
  // A wrong environment key comes back as an empty 404.
  if (e instanceof Error && /API Response: 40[134]|\[object Object\]/.test(e.message)) {
    return 'the Flagsmith API refused the request. Is VITE_FLAGSMITH_ENV_KEY correct?';
  }
  if (e instanceof Error) return e.message;
  if (e instanceof Event) return 'network error, could not reach the Flagsmith API';
  if (typeof e === 'object' && e !== null && 'detail' in e) return String(e.detail);
  return typeof e === 'string' ? e : JSON.stringify(e);
}

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

async function main() {
  const params = new URLSearchParams(location.search);
  const persona = params.get('persona');
  const dry = params.get('dry') === '1';
  const simulated = dry || persona !== null;

  let variant: Variant = 'win_crypto';
  let enrolled = false;
  let variantKey: string | null = null;
  let error: string | null = null;
  let flush: () => Promise<void> = () => Promise.resolve();
  let track: (event: string) => void = () => {};

  if (dry) {
    // Pilot and previews: no Flagsmith calls, no events. `&variant=` picks a side for screenshots.
    const forced = params.get('variant');
    variant = isVariant(forced) ? forced : Math.random() < 0.5 ? 'win_crypto' : 'no_wallet';
  } else {
    try {
      await flagsmith.init({
        environmentID: import.meta.env.VITE_FLAGSMITH_ENV_KEY,
        enableEvents: true,
      });
      await flagsmith.identify(persona ?? guestId()); // MUST come first: exposures without an identity are skipped
      const flag = flagsmith.getExperimentFlag(FLAG); // records the exposure
      // Switching the flag off in Flagsmith is the kill switch: everyone gets the control.
      variant = flag?.enabled && flag.value === 'no_wallet' ? 'no_wallet' : 'win_crypto';
      enrolled = flag?.experiment?.inExperiment === true;
      variantKey = flag?.variant ?? null;
      flush = () => flagsmith.flushEvents();
      track = (event) => flagsmith.trackEvent(event);
      if (!flag) error = `Flagsmith returned no "${FLAG}" flag for this environment`;
      else if (!flag.enabled) error = `"${FLAG}" is switched off in this environment`;
    } catch (e) {
      // A real visitor still gets a working page (the control); the runner sees the reason and stops.
      error = `Flagsmith failed: ${describe(e)}`;
    }
  }

  el('headline').textContent = COPY[variant].headline;
  el('subheadline').textContent = COPY[variant].subheadline;

  let busy = false;
  const go = async (event: string, message: string) => {
    if (busy) return;
    busy = true;
    track(event);
    if (simulated) {
      await flush();
      el('status').textContent = message;
      busy = false;
      return;
    }
    // Never hold a real player hostage to analytics.
    await Promise.race([flush(), new Promise((resolve) => setTimeout(resolve, 1500))]);
    location.href = GAME_URL;
  };

  el('play').addEventListener('click', () => void go('play_clicked', 'Loading match…'));
  el('prizes').addEventListener('click', (e) => {
    e.preventDefault();
    void go('prizes_clicked', 'Loading prizes…');
  });

  window.__ghost = { ready: true, variant, flush, enrolled, variantKey, error };
}

void main();
