import assert from 'node:assert/strict';
import {test} from 'node:test';
import {best, loadIndex, measure, parseIndex, settleJump, type Row} from './progress.ts';

const row = (org: string, date: string, score: number): Row => ({model: `${org} ${date}`, orgs: org.split(','), date, score, low: score - 3, high: score + 3});
const index = [
  row('OpenAI', '2025-12-01', 150), row('OpenAI', '2026-03-10', 158.4), row('OpenAI', '2026-03-20', 140),
  row('Google DeepMind,Google', '2025-11-01', 140), row('Google DeepMind', '2026-02-01', 152),
  row('Anthropic', '2025-12-31', 151), row('Anthropic', '2026-03-31', 158.6), row('Anthropic', '2026-04-01', 199),
  row('Alibaba', '2025-10-01', 130), row('DeepSeek', '2026-03-01', 145),
];

test('ranks the three-month rise of each best score; near-equal gains share a place', () => {
  const p = measure(index, '2026-03')!;
  assert.deepEqual([p.from, p.to], ['2025-12-31', '2026-03-31']);
  assert.deepEqual(p.labs.map(l => [l.lab, l.rank, l.gain, l.monthGain]),
    [['Google DeepMind', 1, 12, 0], ['Anthropic', 2, 8, 8], ['OpenAI', 2, 8, 8], ['Qwen', 4, 0, 0]]);
  assert.equal(p.labs[2].after.score, 158.4, 'a weaker new model does not lower the best score');
  assert.ok(!p.labs.some(l => l.lab === 'DeepSeek' || l.lab === 'xAI'), 'no earlier score means no rank');
  assert.equal(p.labs[0].trend.length, 13);
  assert.equal(measure([], '2026-03'), undefined);
});

test('settles the quarterly forecast by arithmetic', () => {
  assert.equal(settleJump(index, 'OpenAI', '2025-12-31', '2026-03-31', 5).outcome, 'yes');
  assert.equal(settleJump(index, 'Qwen', '2025-12-31', '2026-03-31', 5).outcome, 'no');
  assert.equal(settleJump(index, 'xAI', '2025-12-31', '2026-03-31', 5).outcome, 'unresolved');
  assert.equal(settleJump([], 'OpenAI', '2025-12-31', '2026-03-31', 5).outcome, 'unresolved');
  assert.equal(settleJump(index, 'OpenAI', '2025-12-31', '2026-03-31', 9).outcome, 'no', 'the ballot sets the threshold');
});

const head = 'Model,eci,eci_ci_low,eci_ci_high,date,Organization,Model accessibility';
const filler = Array.from({length: 50}, (_, i) => `M${i},${100 + i},99,101,2025-01-01,Other,API access`).join('\n');

test('reads the CSV and refuses a changed format', () => {
  const rows = parseIndex(`${head}\n${filler}\n"A, ""B""\nC",150,149,151,2026-01-01,"Google DeepMind,Google",API access\nHidden,200,199,201,2026-01-01,OpenAI,Unreleased\nBlank,,,,2026-01-01,OpenAI,API access\n`);
  assert.equal(rows.length, 51);
  assert.equal(best(rows, 'Google DeepMind', '2026-01-01')!.model, 'A, "B"\nC');
  assert.equal(best(rows, 'OpenAI', '2026-12-31'), undefined);
  assert.throws(() => parseIndex('name,value\na,1'), /format/);
});

test('an outage is retried, then leaves the index empty', async t => {
  t.mock.method(console, 'error', () => {});
  const replies = [() => new Response('', {status: 503}), () => new Response(`${head}\n${filler}`)];
  const mock = t.mock.method(globalThis, 'fetch', async () => (replies.shift() ?? (() => { throw new Error('down'); }))());
  assert.equal((await loadIndex(0)).length, 50);
  assert.deepEqual(await loadIndex(0), []);
  assert.equal(mock.mock.callCount(), 5);
});
