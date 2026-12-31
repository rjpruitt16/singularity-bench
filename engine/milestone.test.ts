import assert from 'node:assert/strict';
import test from 'node:test';
import {isMilestone, milestone} from './milestone.ts';

test('the quarterly question covers the three months after the edition', () => {
  for (const [month, from, to] of [['2026-12', '2026-12-31', '2027-03-31'], ['2027-11', '2027-11-30', '2028-02-29']]) {
    const q = milestone('xAI', month);
    assert.equal(q.deadline, to);
    assert.ok(q.question.includes(to) && q.criteria.includes(`between ${from} and ${to}`) && isMilestone(q.question));
  }
  assert.throws(() => milestone('xAI', '2027-13'), /Bad month/);
});
