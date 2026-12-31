import assert from 'node:assert/strict';
import {test} from 'node:test';
import {labs, type Report, type Source} from '../contract.ts';
import type {AI} from './ai.ts';
import type {Web} from './web.ts';
import {models} from './ai.ts';
import {editorsFor, judgesFor, maker, type Lab} from './panel.ts';
import {DatabaseSync} from 'node:sqlite';
import {Web as RealWeb} from './web.ts';
import type {Row} from './progress.ts';
import {dueForecasts, questionsFor, run} from './run.ts';
import {validate} from './validate.ts';

const month = '2026-03';
const brand: Record<Lab, string> = {'OpenAI': 'GPT', 'Anthropic': 'Claude', 'Google DeepMind': 'Gemini', 'xAI': 'Grok', 'DeepSeek': 'DeepSeek', 'Qwen': 'Qwen'};
/** An outside index where each lab gains a different amount in each quarter. xAI is not on it. */
const orgs: [string, number][] = [['OpenAI', 8], ['Anthropic', 8], ['Google DeepMind', 13], ['DeepSeek', 4], ['Alibaba', 0]];
const index: Row[] = orgs.flatMap(([org, gain]) => [['2025-06-01', 150], ['2026-03-10', 150 + gain]].map(([date, score]) =>
  ({model: `${org} ${date}`, orgs: [org], date: String(date), score: Number(score), low: 145, high: 170})));
const slug = (lab: string) => lab.toLowerCase().replace(/\W+/g, '-');
type Call = {model: string, task: string, data: any};
type Page = {url: string, date: string, text: string};

/** By default each lab has a news page, and OpenAI and xAI also have a score page from the evaluator. */
function pagesFor(lab: Lab): Page[] {
  const b = brand[lab], pages = [1, 2].map(n => ({url: `https://news.test/${slug(lab)}/${n}`, date: `2026-03-0${n}`, text: `${b} Nova became available to everyone through the API today.`}));
  const after = ({'OpenAI': 45, 'xAI': 52} as Record<string, number>)[lab];
  if (after) pages.push({url: `https://arcprize.org/${slug(lab)}`, date: '2026-03-20', text: `ARC-AGI-2 semi-private results.\n${b} Old scored 40% overall.\n${b} Nova scored ${after}% overall.`});
  return pages;
}

function fakeWeb(pages: (lab: Lab) => Page[] = pagesFor) {
  const all = new Map<string, string>(), queries: string[] = [];
  const web = {
    credits: 7, hits: 3, queries,
    async search(q: string): Promise<Source[]> {
      queries.push(q);
      const lab = labs.find(l => q.includes(l))!;
      return pages(lab).map((p, i) => { all.set(p.url, p.text); return {id: `dup-${i}`, title: `Page ${i}`, url: p.url, date: p.date}; });
    },
    async read(url: string) { return all.get(url)!; },
    lookup: () => null,
  };
  return web as unknown as Web & {queries: string[]};
}

const claim = (e: any, text: string) => ({text, sourceId: e.id, quote: e.text.split('\n')[0]});

function answer({task, data}: Call): any {
  const [e] = data.evidence;
  if (task.includes('"claims"')) {
    return {claims: [claim(e, `${data.lab} opened a new model to the public.`)], hypothesis: claim(e, 'Wider access may be the priority.')};
  }
  if (task.includes('"votes"')) return {votes: data.questions.map(() => ({p: 0.6, reason: 'The evidence says little.'}))};
  if (task.includes('"verdicts"')) return {verdicts: data.items.map((i: any) => ({id: i.id, supported: true}))};
  if (task.includes('"outcome"')) return {outcome: 'yes', sourceId: e.id, quote: e.text.split('\n')[0]};
  throw new Error('unexpected task');
}

function fakeAI(reply: (c: Call) => any = answer) {
  const calls: Call[] = [];
  const ai = {cost: 1.25, calls, async ask(model: string, task: string, data: any) { const c = {model, task, data}; calls.push(c); return structuredClone(reply(c)); }};
  return ai as unknown as AI & {calls: Call[]};
}

const lab = (r: Report, name: Lab) => r.labs.find(l => l.name === name)!;

/** An earlier report, made by the real pipeline so its shape is always right. */
async function prior(m: string) {
  const shift = (l: Lab) => pagesFor(l).map(p => ({...p, date: p.date.replace('2026-03', m)}));
  return run(m, [], fakeWeb(shift), fakeAI());
}

test('publishes six labs with four independent votes on three release forecasts and a quarterly milestone', async () => {
  const ai = fakeAI(), r = await run(month, [], fakeWeb(), ai);
  assert.deepEqual(r.labs.map(l => l.name), [...labs]);
  for (const l of r.labs) {
    assert.deepEqual(l.forecasts.map(f => f.deadline), ['2026-04-30', '2026-05-31', '2026-06-30', '2026-06-30']);
    for (const f of l.forecasts) {
      assert.equal(new Set(f.votes.map(v => v.model)).size, 4);
      assert.ok(f.votes.every(v => maker(v.model) !== l.name));
    }
  }
  assert.ok(ai.calls.every(c => maker(c.model) !== c.data.lab), 'no model may work on its own lab');
  assert.deepEqual([r.cutoff, r.cost, r.credits, r.hits], ['2026-03-31', 1.25, 7, 3]);
});

test('Qwen panel rotates through all five judges; editors avoid their own lab', () => {
  const out = [1, 2, 3, 4, 5].map(m => {
    const panel = judgesFor('Qwen', `2026-0${m}`);
    return [models.openai, models.anthropic, models.google, models.xai, models.deepseek].find(j => !panel.includes(j));
  });
  assert.equal(new Set(out).size, 5);
  assert.deepEqual(editorsFor('OpenAI'), {writer: models.opus, reviewer: models.neon});
  assert.equal(editorsFor('Anthropic').writer, models.neon);
  for (const l of labs) {
    const {writer, reviewer} = editorsFor(l);
    for (const e of [writer, reviewer]) assert.ok(maker(e) !== l && !judgesFor(l, month).includes(e), 'editors are neither tied to the lab nor judging it');
    assert.notEqual(writer, reviewer);
  }
  assert.throws(() => maker('mystery'), /independence/);
});

test('every judge of a lab sees the same frozen evidence', async () => {
  const ai = fakeAI();
  await run(month, [], fakeWeb(), ai);
  const seen = ai.calls.filter(c => c.data.lab === 'xAI').map(c => c.data.evidence);
  assert.ok(seen.length >= 6 && seen.every(e => e === seen[0]) && Object.isFrozen(seen[0]) && Object.isFrozen(seen[0][0]));
});

test('ranks labs from the index, with the arithmetic written by code', async () => {
  const ai = fakeAI(), r = await run(month, [], fakeWeb(), ai, index);
  assert.deepEqual(r.progress!.labs.map(l => [l.lab, l.rank]), [['Google DeepMind', 1], ['OpenAI', 2], ['Anthropic', 2], ['DeepSeek', 4], ['Qwen', 5]]);
  assert.match(r.summary, /^Google DeepMind improved fastest over the last three months, up 13 points/);
  assert.match(lab(r, 'OpenAI').growth, /at 158\.0\. That is up 8 points in three months, from OpenAI 2025-06-01 at 150\.0/);
  assert.match(lab(r, 'Qwen').growth, /has not moved/);
  assert.match(lab(r, 'xAI').growth, /^Not ranked/);
  const votes = ai.calls.filter(c => c.task.includes('"votes"') && c.data.lab === 'OpenAI');
  assert.ok(votes.length === 4 && votes.every(c => c.data.index.gainOverPastThreeMonths === 8 && c.data.index.scoreNeededForYes === 163), 'judges see the past record and the target');
});

test('without the index the edition still publishes, unranked', async () => {
  const r = await run(month, [], fakeWeb(), fakeAI());
  assert.equal(r.progress, undefined);
  assert.match(r.summary, /^No ranking this month/);
  assert.ok(r.labs.every(l => /^Not ranked/.test(l.growth)));
});

test('sources outside the month, undated, off-topic or unsafe are dropped; no sources means no claim', async () => {
  const bad: Page[] = [
    {url: 'https://a.test/1', date: '2026-04-01', text: 'Qwen news from the future.'}, {url: 'https://a.test/2', date: '', text: 'Qwen undated.'},
    {url: 'https://a.test/3', date: '2026-03-03', text: 'Nothing relevant.'}, {url: 'javascript:alert(1)', date: '2026-03-03', text: 'Qwen'},
    {url: 'https://a.test/4?token=abc', date: '2026-03-03', text: 'Qwen'},
  ];
  const ai = fakeAI(), r = await run(month, [], fakeWeb(l => l === 'Qwen' ? bad : pagesFor(l)), ai);
  assert.deepEqual(lab(r, 'Qwen').sources, []);
  assert.match(lab(r, 'Qwen').tldr, /make no claim/);
  assert.equal(lab(r, 'Qwen').forecasts[0].votes.length, 4);
  assert.ok(!ai.calls.some(c => c.data.lab === 'Qwen' && c.task.includes('"claims"')));
  assert.match(r.summary, /5 of 6 labs/);
});

test('an invented quote or number is rejected, then repaired or fatal', async () => {
  const lie = (always: boolean) => (c: Call) => {
    const a = answer(c);
    if (c.data.lab === 'xAI' && a.claims && (always || !c.task.includes('rejected'))) a.claims[0].text = 'xAI cut prices by 90%.';
    return a;
  };
  const ai = fakeAI(lie(false));
  assert.doesNotMatch(lab(await run(month, [], fakeWeb(), ai), 'xAI').tldr, /90/);
  assert.ok(ai.calls.some(c => c.task.includes('number that its quote does not')));
  await assert.rejects(run(month, [], fakeWeb(), fakeAI(lie(true))), /unusable reply twice/);
});

test('text the reviewer rejects is not published', async () => {
  const r = await run(month, [], fakeWeb(), fakeAI(c => c.task.includes('"verdicts"')
    ? {verdicts: c.data.items.map((i: any) => ({id: i.id, supported: false}))} : answer(c)));
  for (const l of r.labs) {
    assert.match(l.tldr, /no claim passed review/);
    assert.match(l.hypothesis, /does not support/);
    assert.ok(l.forecasts.every(f => f.votes.every(v => /withheld/.test(v.reason) && v.p === 0.6)));
  }
});

test('invalid JSON gets one retry; a budget failure stops at once', async () => {
  let failed = 0;
  await run(month, [], fakeWeb(), fakeAI(c => { if (!failed++) throw new Error('OpenRouter returned invalid JSON'); return answer(c); }));
  const broke = fakeAI(() => { throw new Error('request exceeds the $5 monthly budget'); });
  await assert.rejects(run(month, [], fakeWeb(), broke), /budget/);
  assert.ok(broke.calls.every(c => !c.task.includes('rejected')));
  const web = fakeWeb();
  web.read = async () => { throw Object.assign(new Error('Firecrawl credit budget reached'), {code: 'CREDIT_CAP_EXCEEDED'}); };
  await assert.rejects(run(month, [], web, fakeAI()), /credit budget/);
});

test('due forecasts are scored with the mean vote; settled ones are not asked again', async () => {
  const feb = await prior('2026-02'), r = await run(month, [feb], fakeWeb(), fakeAI());
  assert.equal(r.resolutions.length, 6);
  for (const x of r.resolutions) {
    assert.deepEqual([x.month, x.outcome, x.brier], ['2026-02', 'yes', 0.16]);
    assert.match(x.url!, /^https:/);
  }
  assert.match(r.summary, /6 earlier forecasts came due.*0\.16/);
  const due = dueForecasts('2026-04', [feb, r]);
  assert.equal(due.length, 12);
  assert.ok(due.every(d => d.forecast.deadline === '2026-04-30'));
});

test('no needs enough sources, and a split or no evidence stays unresolved without a score', async () => {
  const feb = await prior('2026-02');
  const no = (c: Call) => c.task.includes('"outcome"') ? {outcome: 'no', sourceId: null, quote: null} : answer(c);
  const r = await run(month, [feb], fakeWeb(), fakeAI(no));
  const got = (name: Lab, rep = r) => rep.resolutions.find(x => x.lab === name)!;
  assert.deepEqual([got('xAI').outcome, got('xAI').brier], ['no', 0.36]); // three sources
  assert.deepEqual([got('Qwen').outcome, got('Qwen').brier], ['unresolved', undefined]); // two sources
  const split = await run(month, [feb], fakeWeb(), fakeAI(c => c.model === editorsFor(c.data.lab).writer ? answer(c) : no(c)));
  assert.ok(split.resolutions.every(x => x.outcome === 'unresolved' && x.brier === undefined));
  assert.ok(dueForecasts('2026-04', [feb, r]).every(d => d.forecast.deadline === '2026-04-30'), 'unresolved is final');
});

test('rejects unfinished months, bad months, unsorted history and empty research', async () => {
  const go = (m: string, prev: Report[] = [], web = fakeWeb()) => run(m, prev, web, fakeAI());
  await assert.rejects(go('2999-01'), /not over/);
  await assert.rejects(go('2026-13'), /Bad month/);
  const [jan, feb] = [await prior('2026-01'), await prior('2026-02')];
  await assert.rejects(go(month, [feb, jan]), /sorted/);
  await assert.rejects(go('2026-02', [feb]), /come before/);
  await assert.rejects(go(month, [], fakeWeb(() => [])), /No usable sources/);
});

test('validate catches tampering', async () => {
  const good = await run(month, [], fakeWeb(), fakeAI(), index);
  const broken = (edit: (r: Report) => void) => { const r = structuredClone(good); edit(r); return () => validate(r); };
  assert.throws(broken(r => { r.progress!.labs[1].rank = 1; }), /rank/);
  assert.throws(broken(r => { r.labs[0].forecasts[0].votes[0].model = models.openai; }), /wrong judges/);
  assert.throws(broken(r => { r.progress!.labs[0].after.score = 200; }), /rank does not follow/);
  assert.throws(broken(r => { r.labs[0].forecasts.pop(); }), /three months/);
});

test('deadlines cross the year end', () => {
  assert.deepEqual(questionsFor('xAI', '2026-12').map(q => q.deadline), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-03-31']);
});

test('the quarterly forecast is settled by arithmetic, using the threshold on its ballot', async () => {
  const dec = await prior('2025-12');
  for (const l of dec.labs) l.forecasts = l.forecasts.slice(3);
  const settle = async (rows: Row[]) => {
    const ai = fakeAI(), r = await run(month, [dec], fakeWeb(), ai, rows);
    assert.ok(!ai.calls.some(c => c.task.includes('"outcome"')), 'no model has a say');
    return Object.fromEntries(r.resolutions.map(x => [x.lab, [x.outcome, x.brier]]));
  };
  const got = await settle(index);
  assert.deepEqual([got.OpenAI, got.DeepSeek, got.xAI], [['yes', 0.16], ['no', 0.36], ['unresolved', undefined]]);
  for (const l of dec.labs) l.forecasts[0].criteria = l.forecasts[0].criteria.replace('rises by 5 or more', 'rises by 9 or more');
  assert.equal((await settle(index)).OpenAI[0], 'no');
  assert.ok(Object.values(await settle([])).every(([outcome]) => outcome === 'unresolved'));
});

test('an unreadable archived page blocks a no; an outage stops the run', async () => {
  const late = async (code: string) => {
    const [dec, jan] = [await prior('2025-12'), await prior('2026-01')];
    for (const r of [dec, jan]) for (const l of r.labs) l.forecasts = r === dec && l.name === 'xAI' ? l.forecasts.slice(0, 1) : [];
    const web = fakeWeb(), read = web.read.bind(web);
    web.read = async url => { if (/news\.test\/xai\/1/.test(url)) throw Object.assign(new Error(code), {code}); return read(url).then(t => t ?? 'Grok page'); };
    return run(month, [dec, jan], web, fakeAI(c => c.task.includes('"outcome"') ? {outcome: 'no'} : answer(c)));
  };
  assert.match((await late('API_ERROR')).resolutions[0].reason, /can no longer be read|too few/);
  await assert.rejects(late('AUTH_ERROR'), /AUTH_ERROR/);
});

test('a failed optional comparison cannot cost us the edition or its resolutions', async () => {
  const feb = await prior('2026-02');
  const r = await run(month, [feb], fakeWeb(), fakeAI(c => {
    if (c.task.includes('earlier reports')) throw new Error('request exceeds the $5 monthly budget');
    return answer(c);
  }));
  assert.equal(r.resolutions.length, 6);
  assert.match(lab(r, 'xAI').growth, /could not verify/);
});

test('with the real Web class, dates come from page metadata or a clear top line', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const paid: string[] = [];
  const names = labs.map(l => brand[l]).join(', ');
  const pages: Record<string, {markdown: string, metadata: object}> = {
    meta: {markdown: `${names} Nova is out now.`, metadata: {publishedTime: '2026-03-09'}},
    top: {markdown: `# ${names} Nova\n\nMarch 12, 2026\n\n${'Long body. '.repeat(900)}`, metadata: {}},
    late: {markdown: `${names} Nova.\n\nMarch 12, 2026`, metadata: {publishedTime: '2026-04-02'}},
    list: {markdown: `${names}\n\nMarch 1, 2026\n\nMarch 2, 2026`, metadata: {}},
    none: {markdown: `${names} Nova.`, metadata: {}},
  };
  const web = new RealWeb(db, month, 'offline-test', {fetch: async (input, init) => {
    const body = JSON.parse(String(init!.body));
    paid.push(body.url ?? body.query);
    if (String(input).endsWith('/scrape')) return Response.json({success: true, creditsUsed: 1, data: pages[body.url.split('/').at(-1)]});
    const l = slug(labs.find(l => body.query.includes(l))!);
    return Response.json({success: true, creditsUsed: 2, data: {web: Object.keys(pages).map(p => ({url: `https://example.com/${l}/${p}`, title: p}))}});
  }});
  const r = await run(month, [], web, fakeAI());
  for (const l of r.labs) assert.deepEqual(l.sources.map(s => [s.title, s.date]), [['meta', '2026-03-09'], ['top', '2026-03-12']]);
  assert.equal(new Set(paid).size, paid.length, 'nothing is paid for twice');
});
