import Anthropic from '@anthropic-ai/sdk';

/** Something every persona would hit too (bad key, wrong model, quota gone): stop instead of burning exposures. */
export class FatalError extends Error {}

export interface LlmRequest {
  system: string;
  user: string;
  maxTokens: number;
  schema: Record<string, unknown>;
  /** Off for snap decisions, on for grouping reasons into themes. */
  think: boolean;
}

interface Provider {
  name: string;
  keyEnv: string;
  model: string;
  /** Requests per minute to stay under. 0 = no pacing. LLM_RPM overrides it. */
  rpm: number;
  /** OpenAI-compatible chat endpoint. Without one, the Anthropic SDK is used. */
  url?: string;
  /** Model settings that differ between providers. */
  settings?: (req: LlmRequest) => Record<string, unknown>;
}

/** The first one with a key in .env is used. */
const PROVIDERS: Provider[] = [
  { name: 'Anthropic', keyEnv: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', rpm: 0 },
  {
    name: 'Mistral',
    keyEnv: 'MISTRAL_API_KEY',
    model: 'mistral-small-latest',
    rpm: 50,
    url: 'https://api.mistral.ai/v1/chat/completions',
    settings: (req) => ({ temperature: req.think ? 0.2 : 0.7, max_tokens: req.maxTokens }),
  },
  {
    name: 'Gemini',
    keyEnv: 'GEMINI_API_KEY',
    model: 'gemini-3.5-flash-lite',
    rpm: 14,
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    // Gemini 3 always thinks a little and that counts toward max_tokens, so leave room for it.
    settings: (req) => ({
      temperature: 0.7,
      max_tokens: Math.max(req.maxTokens, 1500),
      reasoning_effort: req.think ? 'low' : 'minimal',
    }),
  },
];

const env = (name: string) => process.env[name]?.trim() || '';

function provider(): Provider {
  // Any other OpenAI-compatible service: LLM_BASE_URL + LLM_API_KEY + LLM_MODEL.
  const base = env('LLM_BASE_URL');
  if (base) {
    return {
      name: new URL(base).hostname,
      keyEnv: 'LLM_API_KEY',
      model: '',
      rpm: 0,
      url: `${base.replace(/\/+$/, '')}/chat/completions`,
      settings: (req) => ({ temperature: 0.7, max_tokens: req.maxTokens }),
    };
  }
  const found = PROVIDERS.find((p) => env(p.keyEnv));
  if (!found) throw new FatalError('No AI key in .env. Fill in one of GEMINI_API_KEY, MISTRAL_API_KEY or ANTHROPIC_API_KEY.');
  return found;
}

export function llmModel(): string {
  const p = provider();
  const wanted = env('LLM_MODEL');
  // A claude-* name left over in .env makes no sense to another provider.
  const usable = wanted && (p.name === 'Anthropic' || !wanted.startsWith('claude'));
  const model = usable ? wanted : p.model;
  if (!model) throw new FatalError('Set LLM_MODEL in .env to go with LLM_BASE_URL.');
  return model;
}

/** `Gemini gemini-3.5-flash-lite` */
export const llmLabel = (): string => `${provider().name} ${llmModel()}`;

/** Requests per minute, 0 when unlimited. */
export const llmRpm = (): number => Number(env('LLM_RPM')) || provider().rpm;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- pacing: one queue shared by every persona ----------

let nextSlot = 0;
let blockedUntil = 0;

async function waitForTurn(): Promise<void> {
  const rpm = llmRpm();
  if (rpm > 0) {
    const at = Math.max(Date.now(), nextSlot);
    nextSlot = at + 60_000 / rpm;
    await sleep(at - Date.now());
  }
  while (Date.now() < blockedUntil) await sleep(blockedUntil - Date.now() + Math.random() * 500);
}

// ---------- OpenAI-compatible providers ----------

let schemaSupported = true;

const retryAfterMs = (res: Response, body: string): number => {
  const header = Number(res.headers.get('retry-after'));
  if (header > 0) return header * 1000;
  const inBody = /retry(?:Delay"?:\s*"| in )([\d.]+)s/i.exec(body);
  return inBody ? Number(inBody[1]) * 1000 : 0;
};

async function chat(p: Provider, req: LlmRequest): Promise<string> {
  let lastProblem = '';
  for (let attempt = 0; attempt < 10; attempt++) {
    await waitForTurn();
    let res: Response;
    let body: string;
    try {
      res = await fetch(p.url!, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env(p.keyEnv)}` },
        body: JSON.stringify({
          model: llmModel(),
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
          ...p.settings!(req),
          response_format: schemaSupported
            ? { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: req.schema } }
            : { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(req.think ? 180_000 : 60_000),
      });
      body = await res.text();
    } catch (e) {
      lastProblem = e instanceof Error ? e.message : String(e);
      await sleep(Math.min(1000 * 2 ** attempt, 15_000));
      continue;
    }

    if (res.ok) {
      const reply = JSON.parse(body) as { choices?: { message?: { content?: unknown } }[] };
      const content = reply.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
      // Some providers return a list of parts.
      return Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('') : '';
    }

    lastProblem = `${p.name} HTTP ${res.status}: ${body.replace(/\s+/g, ' ').slice(0, 300)}`;
    if (res.status === 429) {
      if (/per ?day|daily|\bRPD\b|\bTPD\b/i.test(body)) {
        throw new FatalError(`The free daily quota for ${llmModel()} is used up. ${lastProblem}`);
      }
      // Hold everyone back, not just this persona, or the others keep hitting the limit.
      blockedUntil = Math.max(blockedUntil, Date.now() + Math.min(retryAfterMs(res, body) || 4000 * (attempt + 1), 65_000));
    } else if (res.status === 408 || res.status >= 500) {
      await sleep(Math.min(1000 * 2 ** attempt, 15_000));
    } else if (res.status === 400 && schemaSupported && /schema|response_format/i.test(body)) {
      schemaSupported = false; // fall back to plain JSON mode; the reply is validated anyway
    } else {
      throw new FatalError(`${p.name} rejected the request. ${lastProblem}`);
    }
  }
  throw new Error(`gave up after 10 attempts. ${lastProblem}`);
}

// ---------- Anthropic ----------

let client: Anthropic | undefined;

async function claude(req: LlmRequest): Promise<string> {
  await waitForTurn();
  // Ten personas decide at once, so ride out rate limits instead of losing a visitor to a 429.
  client ??= new Anthropic({ maxRetries: 8 });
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
    const res = await client.messages.create(body, { timeout: req.think ? 180_000 : 30_000 });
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
    throw new FatalError(`Claude API could not be called: ${message}`);
  }
}

/** Sends one prompt to whichever provider is configured and returns the raw reply text. */
export async function complete(req: LlmRequest): Promise<string> {
  const p = provider();
  return p.url ? chat(p, req) : claude(req);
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
