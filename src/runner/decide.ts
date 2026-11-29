import type { Variant } from '../web/copy';
import { complete, parseJson } from './llm';
import { personaCard, type Persona } from './personas';

export type Action = 'play' | 'prizes' | 'leave';
export const ACTIONS: readonly Action[] = ['play', 'prizes', 'leave'];

export interface Decision {
  action: Action;
  reason: string;
}

/** One line of out/decisions-<runId>.jsonl */
export interface Row {
  runId: string;
  personaId: string;
  persona: Persona;
  variant: Variant | null;
  action: Action | null;
  reason: string | null;
  ms: number;
  skipped: boolean;
  model: string;
  /** Pilot data: the page assigned the variant, Flagsmith was not involved. */
  dry: boolean;
  /** Flagsmith accepted this visitor's exposure and, if they clicked, the click. Null in dry mode. */
  delivered: boolean | null;
  /** Why the persona was skipped. */
  error?: string;
}

// Blind by design: nothing here may hint that the page has another version.
const SYSTEM = `You are role-playing the person described below. You just tapped a link and landed on this web page. Decide what you would honestly do in the first 10 seconds. Be realistic: plenty of people leave quickly, and you are not trying to be agreeable.

Your options:
- "play": tap the "Play now" button
- "prizes": tap "See this week's prizes"
- "leave": close the page

Answer in English with JSON only, in this form:
{"action":"play"|"prizes"|"leave","reason":"<first person, max 20 words>"}`;

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...ACTIONS] },
    reason: { type: 'string', description: 'First person, max 20 words' },
  },
  required: ['action', 'reason'],
  additionalProperties: false,
};

function validate(value: unknown): Decision | null {
  if (typeof value !== 'object' || value === null) return null;
  const { action, reason } = value as Record<string, unknown>;
  if (!ACTIONS.includes(action as Action) || typeof reason !== 'string') return null;
  const text = reason.replace(/\s+/g, ' ').trim();
  return text ? { action: action as Action, reason: text } : null;
}

/** Null means the reply was unusable twice in a row: the persona is skipped. */
export async function decide(persona: Persona, pageText: string): Promise<Decision | null> {
  const user = `${personaCard(persona)}\n\nPAGE TEXT:\n${pageText.trim()}`;
  // The retry gets a longer cap in case the first reply was cut off.
  for (const maxTokens of [120, 400]) {
    const reply = await complete({ system: SYSTEM, user, maxTokens, schema: SCHEMA, think: false });
    const decision = validate(parseJson(reply));
    if (decision) return decision;
  }
  return null;
}
