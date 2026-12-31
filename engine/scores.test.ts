import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import type {Report} from '../contract.ts';
import {trackRecord} from '../src/scores.ts';

test('a retried resolution overrides only the same lab, forecast month and question', () => {
  const original: Report = {
    month:'2026-12', version:'1.0.0', cutoff:'', summary:'', credits:0, hits:0, cost:0, resolutions:[],
    labs:[{name:'Qwen', tldr:'', growth:'', hypothesis:'', sources:[], forecasts:[{
      question:'Will it ship?', criteria:'', deadline:'', votes:[{model:'A',p:0.75,reason:''}],
    }]}],
  };
  const pending = {month:original.month, lab:'Qwen', question:'Will it ship?', outcome:'unresolved' as const, reason:''};
  const first = {...original,month:'2027-03',resolutions:[pending, {...pending,lab:'DeepSeek'},
    {...pending,month:'2027-01'}, {...pending,question:'Is it open?'}]};
  const retry = {...first,month:'2027-04'};
  const final: Report = {...original,month:'2027-05',resolutions:[{...pending,outcome:'yes',brier:0.0625}]};
  assert.equal(trackRecord([first,retry]).unresolved,4);
  const reports = [final,retry,first,original];
  const expected = {scored:1,unresolved:3,unmatched:0,panelMean:0.0625,
    rows:[{model:'A',count:1,judge:0.0625,panel:0.0625}]};
  assert.deepEqual(trackRecord(reports),expected);
  assert.deepEqual(trackRecord(reports.toReversed()),expected);
  assert.equal(reports[0],final);
});
