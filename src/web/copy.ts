export type Variant = 'win_crypto' | 'no_wallet';

/**
 * The only thing that differs between the two versions of the page.
 * Keys are the values of the `hero_copy` flag in Flagsmith.
 * Freeze this before the smoke run: it is part of the pre-registration.
 */
export const COPY: Record<Variant, { headline: string; subheadline: string }> = {
  // A: control
  win_crypto: {
    headline: 'Win crypto in real-time arcade tournaments.',
    subheadline: 'Compete live against players in 90+ countries.',
  },
  // B: variant
  no_wallet: {
    headline: 'Free arcade battles. No wallet needed.',
    subheadline: 'Play as a guest in seconds. Connect a wallet only if you want prizes.',
  },
};
