import type {Report} from '../contract.ts';
import {monthWindow} from './dates.ts';
import type {Lab} from './panel.ts';
import {suites} from './suites.ts';

type Question = Omit<Report['labs'][number]['forecasts'][number], 'votes'>;

// Freeze the eligible evaluator and setup in the ballot itself. Later editions can change suites.
export function milestone(lab: Lab, month: string): Question {
  const {start} = monthWindow(month, 1);
  const {end} = monthWindow(month, 3);
  const tests = suites.map(s => `${s.metric} (${s.protocol}, ${s.host})`).join('. ');
  return {
    question: `By ${end}, will our monthly editions cite an independent evaluator showing that a model from ${lab} beat its predecessor on a tracked test?`,
    deadline: end,
    criteria: [
      `Yes if a source in our editions shows that an independent evaluator first published the new result between ${start} and ${end}, inclusive in UTC.`,
      `Require an original dated publication on the evaluator's own site showing both scores and identifying the ${lab} model and its immediate predecessor in the same model line.`,
      'The new score must be strictly higher under the same test version, task set, tools and compute budget.',
      `Only these tests and protocols qualify. ${tests}.`,
      'Exclude lab self-reports, third-party summaries, undated results and republications.',
      'No if we published an edition for every month in the window and none of their sources qualify. This records what our searches found, so a no does not prove that no such result exists. Unresolved if an edition is missing, a cited page can no longer be read or the two checks disagree.',
    ].join(' '),
  };
}
