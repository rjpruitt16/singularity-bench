import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import type {Report} from '../contract.ts';
import type {AI} from './ai.ts';
import {editorsFor} from './panel.ts';
import {compareHistory} from './history.ts';

const lab: Report['labs'][number] = {
  name: 'Anthropic', tldr: 'Claude is now available on mobile.', growth: '', hypothesis: '',
  sources: [{id:'s', title:'Update', url:'https://example.org', date:'2027-03-10'}], forecasts: [],
};
const prior = (month: string): Report => ({
  month, version:'1.0.0', summary:'', cutoff:'', cost:0, credits:0, hits:0, resolutions:[],
  labs:[{...lab, tldr:'Claude launched on desktop.'}],
});
const draft = {month:'2027-02', earlierQuote:'launched on desktop', currentQuote:'available on mobile',
  sentence:'Claude expanded from desktop to mobile.'};
function fake(...responses: unknown[]) {
  const calls: {model:string, data:unknown}[] = [];
  const ai = {async ask(model:string, _task:string, data:unknown) {
    calls.push({model,data});
    const value = responses.shift();
    if (value instanceof Error) throw value;
    return value;
  }} as unknown as AI;
  return {ai,calls};
}

test('first report, empty sources and unverified claims do not incur costs', async () => {
  const {ai,calls} = fake();
  assert.match(await compareHistory(ai,lab,[]),/first edition/);
  await compareHistory(ai,{...lab,sources:[]},[prior('2027-02')]);
  const report = prior('2027-02');
  report.labs[0].tldr = 'We found sources on Anthropic, but no claim passed review this month.';
  await compareHistory(ai,lab,[report]);
  assert.equal(calls.length,0);
});

test('compares recent TLDRs only, cites the checked month and uses independent editors', async () => {
  const {ai,calls} = fake(draft,{supported:true});
  const reports = ['2026-11','2026-12','2027-01','2027-02'].map(prior);
  const before = structuredClone(reports);
  assert.equal(await compareHistory(ai,lab,reports),'Claude expanded from desktop to mobile (compared with the February 2027 report).');
  const {writer,reviewer} = editorsFor('Anthropic');
  assert.deepEqual(calls.map(c=>c.model),[writer,reviewer]);
  assert.deepEqual(calls[0].data,{lab:lab.name,current:lab.tldr,
    history:reports.slice(1).map(r=>({month:r.month,tldr:r.labs[0].tldr}))});
  assert.deepEqual(reports,before);
});

test('refuses invented references or quantities before asking the reviewer', async () => {
  for (const change of [{month:'2025-01'}, {currentQuote:'a new invention'}, {earlierQuote:'unreported'},
    {sentence:'Mobile scores improved by 30%.'}]) {
    const {ai,calls} = fake({...draft,...change},{supported:true});
    assert.match(await compareHistory(ai,lab,[prior('2027-02')]),/could not verify/);
    assert.equal(calls.length,1);
  }
});

test('review must explicitly agree and API failures never leak into the report', async () => {
  for (const review of [{supported:false},{supported:'true'},new Error('sensitive details')]) {
    const {ai} = fake(draft,review);
    assert.equal(await compareHistory(ai,lab,[prior('2027-02')]),'We could not verify a comparison with earlier reports.');
  }
});
