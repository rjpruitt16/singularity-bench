import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { AI, models } from './ai.ts';

function fixture(t: TestContext, pricing = { prompt: '0.000001', completion: '0.000002' }) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const calls: RequestInit[] = [];
  const replies: (() => Response | Promise<Response>)[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(init.signal instanceof AbortSignal);
    if (url === 'https://openrouter.ai/api/v1/models') {
      assert.equal(init.headers, undefined);
      return Response.json({ data: [{
        id: models.openai,
        pricing,
        supported_parameters: ['response_format', 'reasoning'],
      }] });
    }
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    calls.push(init);
    const reply = replies.shift();
    assert.ok(reply, 'unexpected completion request');
    return reply();
  });
  return { db, calls, replies, ai: new AI(db, '2026-12', 'offline-test') };
}

function completion(content = '{"ok":true}', cost = 0.01): Response {
  return Response.json({
    choices: [{ message: { content } }],
    usage: { cost, prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
  });
}

test('parses JSON, reports public usage and reuses an exact request across instances', async t => {
  const { ai, db, calls, replies } = fixture(t);
  replies.push(() => completion(), () => completion());
  assert.deepEqual(await ai.ask('openai', 'private task', { private: 'input' }, 100), { ok: true });
  const other = new AI(db, '2026-12', 'offline-test');
  assert.deepEqual(await other.ask(models.openai, 'private task', { private: 'input' }, 100), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(other.cost, 0.01);
  const [usage] = other.usage();
  assert.deepEqual(Object.keys(usage).sort(), [
    'completion_tokens', 'cost', 'model', 'prompt_tokens', 'reserved', 'status', 'total_tokens',
  ]);
  assert.equal(usage.total_tokens, 60);
  const payload = JSON.parse(String(calls[0].body));
  assert.deepEqual(payload.response_format, { type: 'json_object' });
  assert.deepEqual(payload.reasoning, { effort: 'minimal', exclude: true });
  assert.equal(payload.max_tokens, 100);
  await other.ask('openai', 'private task', { private: 'input' }, 101);
  assert.equal(calls.length, 2);
});

test('reserves before dispatch across clients and isolates months', async t => {
  const { ai, db, calls, replies } = fixture(t, { prompt: '0', completion: '0.001' });
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let finish!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { finish = resolve; });
  replies.push(() => { start(); return response; }, () => completion());
  const work = ai.ask('openai', 'first', {}, 2000);
  await started;
  const sameMonth = new AI(db, '2026-12', '');
  await assert.rejects(sameMonth.ask('openai', 'second', {}, 2000), /monthly budget/);
  assert.equal(calls.length, 1);
  const nextMonth = new AI(db, '2027-01', '');
  await nextMonth.ask('openai', 'second', {}, 2000);
  finish(completion());
  await work;
  assert.equal(ai.cost, 0.01);
  assert.equal(nextMonth.cost, 0.01);
});

test('rejects an oversized request and unavailable pricing before dispatch', async t => {
  const { ai, calls } = fixture(t, { prompt: '0', completion: '0.001' });
  await assert.rejects(ai.ask('openai', 'large', {}, 5000), /monthly budget/);
  await assert.rejects(ai.ask('google', 'missing', {}, 100), /pricing unavailable/);
  assert.equal(calls.length, 0);
  assert.deepEqual(ai.usage(), []);
});

test('releases rejected requests and accounts for billed invalid JSON before retrying', async t => {
  const { ai, replies } = fixture(t, { prompt: '0', completion: '0.001' });
  replies.push(
    () => Response.json({ error: {} }, { status: 429 }),
    () => completion('not JSON', 0.25),
    () => completion(),
  );
  await assert.rejects(ai.ask('openai', 'retry', {}, 2000), /429/);
  await assert.rejects(ai.ask('openai', 'retry', {}, 2000), /invalid JSON/);
  await ai.ask('openai', 'retry', {}, 2000);
  assert.equal(ai.cost, 0.26);
  assert.deepEqual(ai.usage().map(row => [row.status, row.cost]), [
    ['failed', 0], ['failed', 0.25], ['completed', 0.01],
  ]);
});

test('keeps a reservation when a transport failure leaves billing unknown', async t => {
  const { ai, replies, calls } = fixture(t, { prompt: '0', completion: '0.001' });
  replies.push(() => { throw new Error('connection interrupted'); });
  await assert.rejects(ai.ask('openai', 'first', {}, 2000), /connection interrupted/);
  assert.equal(ai.usage()[0].cost, null);
  await assert.rejects(ai.ask('openai', 'first', {}, 2000), /monthly budget/);
  assert.equal(calls.length, 1);
});
