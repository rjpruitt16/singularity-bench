import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const models = {
  openai: 'openai/gpt-5.6-luna',
  anthropic: 'anthropic/claude-sonnet-5.6',
  google: 'google/gemini-3.8-flash',
  xai: 'x-ai/grok-4.7',
  deepseek: 'deepseek/deepseek-v4.1-flash',
  opus: 'anthropic/claude-opus-5.6',
  neon: 'google/gemini-4-neon',
  haiku: 'anthropic/claude-haiku-5.5',
  glm: 'z-ai/glm-5.4',
} as const;

const api = 'https://openrouter.ai/api/v1';
const unitsPerDollar = 1_000_000_000;
const monthlyLimit = 5 * unitsPerDollar;
const completionTimeout = 90_000;
const unbilledStatuses = new Set([400, 401, 402, 403, 404, 413, 422, 429]);

type PriceFields = Record<string, unknown>;
type WireUsage = {
  cost?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};
type Usage = {
  model: string;
  status: string;
  cost: number | null;
  reserved: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
};

function price(value: unknown): number {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('OpenRouter did not provide bounded pricing');
  }
  return value;
}

function maximumPrice(rows: PriceFields[], ...keys: string[]): number {
  return Math.max(0, ...rows.flatMap(row => keys.map(key => price(row[key] ?? 0))));
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class AI {
  readonly #db: DatabaseSync;
  readonly #month: string;
  readonly #key: string;
  readonly #inflight = new Map<string, Promise<string>>();

  constructor(db: DatabaseSync, month: string, key: string) {
    this.#db = db;
    this.#month = month;
    this.#key = key;
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_calls (
        id INTEGER PRIMARY KEY,
        month TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        model TEXT NOT NULL,
        started INTEGER NOT NULL,
        status TEXT NOT NULL,
        reserved INTEGER NOT NULL,
        cost REAL,
        charged INTEGER,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        total_tokens INTEGER,
        result TEXT
      );
      CREATE INDEX IF NOT EXISTS ai_calls_lookup ON ai_calls(month, request_hash);
    `);
  }

  get cost(): number {
    const row = this.#db.prepare(
      'SELECT COALESCE(SUM(cost), 0) AS cost FROM ai_calls WHERE month = ?',
    ).get(this.#month);
    return Number(row?.cost);
  }

  usage(): Usage[] {
    return this.#db.prepare(`
      SELECT model, status, cost, reserved / 1000000000.0 AS reserved,
             prompt_tokens, completion_tokens, total_tokens
      FROM ai_calls WHERE month = ? ORDER BY id
    `).all(this.#month) as Usage[];
  }

  async ask(model: string, task: string, data: unknown, maxTokens: number): Promise<any> {
    if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
      throw new Error('maxTokens must be a positive safe integer');
    }
    const modelId = models[model as keyof typeof models] ?? model;
    if (typeof modelId !== 'string' || !/^[\w.-]+\/[\w.:-]+$/.test(modelId)) {
      throw new Error('Expected a full OpenRouter model ID or known model alias');
    }
    const request = {
      model: modelId,
      messages: [
        { role: 'system', content: 'Return only valid JSON, with no Markdown or surrounding text.' },
        { role: 'user', content: JSON.stringify({ task, data }) },
      ],
      max_tokens: maxTokens,
    };
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const cached = this.#cached(hash);
    if (cached !== undefined) return JSON.parse(cached);

    let pending = this.#inflight.get(hash);
    if (!pending) {
      pending = this.#request(hash, request);
      this.#inflight.set(hash, pending);
    }
    try {
      return JSON.parse(await pending);
    } finally {
      this.#inflight.delete(hash);
    }
  }

  #cached(hash: string): string | undefined {
    const row = this.#db.prepare(`
      SELECT result FROM ai_calls WHERE month = ? AND request_hash = ?
      AND result IS NOT NULL ORDER BY id LIMIT 1
    `).get(this.#month, hash);
    return row?.result as string | undefined;
  }

  async #request(hash: string, request: {
    model: string;
    messages: { role: string; content: string }[];
    max_tokens: number;
  }): Promise<string> {
    const catalog = await fetch(`${api}/models`, { signal: AbortSignal.timeout(10_000) });
    if (!catalog.ok) throw new Error(`OpenRouter pricing lookup failed (HTTP ${catalog.status})`);
    const { data } = await catalog.json() as {
      data?: { id: string; supported_parameters?: string[]; pricing?: PriceFields }[];
    };
    const model = data?.find(entry => entry.id === request.model);
    const pricing = model?.pricing;
    if (!model || !pricing) throw new Error(`OpenRouter pricing unavailable for ${request.model}`);
    const prompt = price(pricing.prompt);
    const completion = price(pricing.completion);
    const rows: PriceFields[] = [
      pricing,
      ...(pricing.overrides as PriceFields[] | undefined ?? []),
    ];
    const inputRate = maximumPrice(rows, 'prompt', 'input_cache_read', 'input_cache_write',
      'input_cache_write_1h', 'input_cache_write_extended', 'input_cache_write_12h');
    const outputRate = maximumPrice(rows, 'completion');
    const reasoningRate = maximumPrice(rows, 'internal_reasoning');
    const requestRate = maximumPrice(rows, 'request');

    // Byte count bounds ordinary text tokenization. Allow extra room for provider framing.
    const inputTokens = Buffer.byteLength(JSON.stringify(request.messages)) + 1024;
    // Reserve reasoning separately even when a provider counts it inside max_tokens.
    const outputTokens = request.max_tokens + 1024;
    const reserved = Math.ceil(unitsPerDollar * (
      inputTokens * inputRate + outputTokens * (outputRate + reasoningRate) + requestRate
    ));
    const cached = this.#cached(hash);
    if (cached !== undefined) return cached;
    if (!Number.isSafeInteger(reserved) || reserved > monthlyLimit) {
      throw new Error('OpenRouter request exceeds the $5 monthly budget');
    }

    // Admission and reservation are a single SQLite write, including across connections.
    const now = Date.now();
    const reservation = this.#db.prepare(`
      INSERT INTO ai_calls (month, request_hash, model, started, status, reserved)
      SELECT ?, ?, ?, ?, 'pending', ?
      WHERE ? + (SELECT COALESCE(SUM(COALESCE(charged, reserved)), 0)
                 FROM ai_calls WHERE month = ?) <= ?
        AND NOT EXISTS (SELECT 1 FROM ai_calls WHERE month = ? AND request_hash = ?
                        AND (result IS NOT NULL OR (status = 'pending' AND started > ?)))
    `).run(this.#month, hash, request.model, now, reserved, reserved, this.#month, monthlyLimit,
      this.#month, hash, now - completionTimeout - 5_000);
    if (!reservation.changes) {
      const result = this.#cached(hash);
      if (result !== undefined) return result;
      throw new Error('OpenRouter request exceeds the $5 monthly budget or is already in flight');
    }

    let usage: WireUsage | undefined;
    let cost: number | null = null;
    let result: string | null = null;
    try {
      const supported = model.supported_parameters ?? [];
      const response = await fetch(`${api}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...request,
          ...(supported.includes('response_format') ? { response_format: { type: 'json_object' } } : {}),
          ...(supported.includes('reasoning') ? { reasoning: { effort: 'minimal', exclude: true } } : {}),
          provider: {
            require_parameters: true,
            allow_fallbacks: false,
            max_price: { prompt: prompt * 1e6, completion: completion * 1e6, request: requestRate },
          },
        }),
        signal: AbortSignal.timeout(completionTimeout),
      });
      if (unbilledStatuses.has(response.status)) cost = 0;
      const body = await response.json() as {
        usage?: WireUsage;
        error?: unknown;
        choices?: { finish_reason?: string; message?: { content?: unknown } }[];
      };
      usage = body?.usage;
      if (typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
        cost = usage.cost;
      }
      if (!response.ok || body?.error) throw new Error(`OpenRouter completion failed (HTTP ${response.status})`);
      const choice = body?.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== 'string' || choice?.finish_reason === 'length') {
        throw new Error('OpenRouter did not return a complete JSON response');
      }
      try {
        JSON.parse(content);
      } catch {
        throw new Error('OpenRouter returned invalid JSON');
      }
      result = content;
      return content;
    } finally {
      // Timeouts, interrupted requests, and missing usage keep their reservation.
      this.#db.prepare(`
        UPDATE ai_calls SET status = ?, cost = ?, charged = ?, prompt_tokens = ?,
          completion_tokens = ?, total_tokens = ?, result = ? WHERE id = ?
      `).run(result === null ? 'failed' : 'completed', cost,
        cost === null ? null : Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(cost * unitsPerDollar)),
        tokenCount(usage?.prompt_tokens), tokenCount(usage?.completion_tokens),
        tokenCount(usage?.total_tokens), result, reservation.lastInsertRowid);
    }
  }
}
