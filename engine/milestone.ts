import type {Report} from '../contract.ts';
import {monthWindow} from './dates.ts';
import type {Lab} from './panel.ts';
import {indexName, indexURL, jump} from './progress.ts';

type Question = Omit<Report['labs'][number]['forecasts'][number], 'votes'>;

/** Code settles this one from the index, so no model has a say in the outcome. */
export function milestone(lab: Lab, month: string): Question {
  const {end: from} = monthWindow(month), {end: to} = monthWindow(month, 3);
  return {
    question: `Will ${lab}'s best score on the ${indexName} be at least ${jump} points higher on ${to} than it was on ${from}?`,
    deadline: to,
    criteria: `Yes if the highest score among ${lab} models rises by ${jump} or more points between ${from} and ${to}, counting models by release date. No if it rises by less. Both scores come from one copy of Epoch AI's index (${indexURL}), downloaded when we publish the edition that settles this. Gains made before ${from} do not count. Models not yet released do not count. Unresolved if the index is not available.`,
  };
}

export const isMilestone = (question: string) => question.includes(indexName);
