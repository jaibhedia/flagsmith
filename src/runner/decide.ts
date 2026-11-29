import Anthropic from '@anthropic-ai/sdk';
import type { Variant } from '../web/copy';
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

/** Something every persona would hit too (bad key, wrong model): stop the run instead of burning exposures. */
export class FatalError extends Error {}

export const llmModel = (): string => process.env.LLM_MODEL?.trim() || 'claude-haiku-5-5';

let client: Anthropic | undefined;

function getClient(): Anthropic {
  // A blank ANTHROPIC_API_KEY= line in .env must not shadow other credentials.
  if (!process.env.ANTHROPIC_API_KEY?.trim()) delete process.env.ANTHROPIC_API_KEY;
  // Ten personas decide at once, so ride out rate limits instead of losing a visitor to a 429.
  client ??= new Anthropic({ maxRetries: 8 });
  return client;
}

interface Request {
  system: string;
  user: string;
  maxTokens: number;
  schema: Record<string, unknown>;
  /** Off for snap decisions, on for grouping reasons into themes. */
  think: boolean;
}

/** The only function that knows which LLM provider is in use. Returns the raw reply text. */
export async function complete(req: Request): Promise<string> {
  try {
    // Haiku 5.5 thinks by default and thinking counts toward max_tokens, so a short cap would be spent
    // before any JSON: turn it off. Larger models refuse that, so they get room to think instead.
    const noThinking = !req.think && /haiku/.test(llmModel());
    const body = {
      model: llmModel(),
      max_tokens: req.think || noThinking ? req.maxTokens : 4000,
      system: req.system,
      messages: [{ role: 'user' as const, content: req.user }],
      output_config: { format: { type: 'json_schema' as const, schema: req.schema } },
      ...(noThinking ? { thinking: { type: 'disabled' as const } } : {}),
      // No temperature: the current Claude API rejects sampling parameters.
    };
    const res = await getClient().messages.create(body, { timeout: req.think ? 180_000 : 30_000 });
    if (res.stop_reason === 'refusal') return '';
    return res.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof Anthropic.APIError) {
      const { status } = e;
      // Network trouble, rate limits and server errors were already retried by the SDK: lose one persona.
      if (status === undefined || status === 408 || status === 409 || status === 429 || status >= 500) throw e;
      throw new FatalError(`Claude API rejected the request: ${message}`);
    }
    // Raised before anything was sent.
    if (/authentication method/i.test(message)) {
      throw new FatalError('No Claude API credentials found. Put ANTHROPIC_API_KEY in .env.');
    }
    throw new FatalError(`Claude API could not be called: ${message}`);
  }
}

/** Parses the model's JSON, tolerating text around it. Null if there is none. */
export function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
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
