import assert from 'node:assert/strict';
import test from 'node:test';
import {labs} from '../contract.ts';
import {milestone} from './milestone.ts';
import {suites} from './suites.ts';

test('the performance question covers exactly the following three UTC calendar months', () => {
  for (const [month, start, end] of [
    ['2026-12', '2027-01-01', '2027-03-31'],
    ['2027-11', '2027-12-01', '2028-02-29'],
    ['2027-01', '2027-02-01', '2027-04-30'],
  ]) {
    const q = milestone('xAI', month);
    assert.equal(q.deadline, end);
    assert.ok(q.question.includes(end));
    assert.ok(q.criteria.includes(`between ${start} and ${end}`));
    assert.ok(!('votes' in q));
  }
  assert.throws(() => milestone('xAI', '2027-13'), /Bad month/);
});

test('each ballot names the lab and freezes the eligible evaluator protocols and threshold', () => {
  for (const lab of labs) {
    const {question, criteria} = milestone(lab, '2027-04');
    assert.ok(question.includes(lab) && criteria.includes(lab));
    assert.match(criteria, /original dated publication/);
    assert.match(criteria, /immediate predecessor/);
    assert.match(criteria, /strictly higher under the same test version, task set, tools and compute budget/);
    for (const {metric, protocol, host} of suites) {
      assert.ok(criteria.includes(`${metric} (${protocol}, ${host})`));
    }
  }
});
