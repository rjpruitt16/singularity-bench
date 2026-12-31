import {models} from './ai.ts';
import {labs} from '../contract.ts';

export type Lab = typeof labs[number];
type Key = 'openai'|'anthropic'|'google'|'xai'|'deepseek'|'opus'|'neon'|'glm';

/** Names that identify a lab or its models in page text. */
export const brands: Record<Lab, RegExp> = {
  'OpenAI': /openai|chatgpt|\bgpt(-?\d|\b)|\bo\d\b/i,
  'Anthropic': /anthropic|claude/i,
  'Google DeepMind': /deepmind|gemini|gemma|google/i,
  'xAI': /\bx\.?ai\b|grok/i,
  'DeepSeek': /deepseek/i,
  'Qwen': /qwen|tongyi/i,
};

/** Maker of a model id. An id with an unfamiliar provider prefix is a third party; a bare unfamiliar id is an error. */
export function maker(id: string): Lab | undefined {
  const known: [RegExp, Lab][] = [
    [/anthropic|claude|opus|haiku|sonnet|fable/i, 'Anthropic'],
    [/deepseek/i, 'DeepSeek'],
    [/openai|gpt|(^|\/)o\d/i, 'OpenAI'],
    [/google|gemini/i, 'Google DeepMind'],
    [/x-?ai\/|grok/i, 'xAI'],
    [/qwen|alibaba/i, 'Qwen'],
  ];
  const hit = known.find(([re]) => re.test(id));
  if (hit) return hit[1];
  if (id.includes('/')) return undefined;
  throw new Error(`Cannot tell which lab made model "${id}"; independence cannot be checked`);
}

const judgeKeys: Key[] = ['openai', 'anthropic', 'google', 'xai', 'deepseek'];
const id = (key: Key): string => (models as Record<Key, string>)[key];

/** Four judges with no tie to the lab. Qwen has five candidates, so one sits out each month in turn. */
export function judgesFor(lab: Lab, month: string): string[] {
  const free = judgeKeys.map(id).filter(m => maker(m) !== lab);
  const [year, mon] = month.split('-').map(Number);
  const out = free.length > 4 ? (year * 12 + mon) % free.length : -1;
  const panel = free.filter((_, i) => i !== out);
  if (panel.length !== 4 || new Set(panel.map(maker)).size !== 4) throw new Error(`Need four independent judges for ${lab}`);
  return panel;
}

/** Opus writes and Neon reviews. GLM, which has no tie to any lab here, steps in when one must sit out. Editors never judge. */
export function editorsFor(lab: Lab): {writer: string, reviewer: string} {
  const free = (keys: Key[]) => keys.map(id).filter(m => maker(m) !== lab);
  const writer = free(['opus', 'neon', 'glm'])[0];
  const reviewer = free(['neon', 'glm', 'opus']).find(m => m !== writer && maker(m) !== maker(writer));
  if (!writer || !reviewer) throw new Error(`Need an independent writer and reviewer for ${lab}`);
  return {writer, reviewer};
}
