import {labs, type Progress, type Standing} from '../contract.ts';
import {monthWindow} from './dates.ts';
import type {Lab} from './panel.ts';

export const indexName = 'Epoch Capabilities Index';
export const indexURL = 'https://epoch.ai/eci';
const csvURL = 'https://epoch.ai/data/eci_scores.csv';

/** Points a lab's best score must rise in three months for the quarterly forecast to come true. */
export const jump = 5;
const windowMonths = 3, trendMonths = 12;

/** One scored model. Epoch refits the whole index as tests are added, so only compare rows from one download. */
export type Row = {model: string, orgs: string[], date: string, score: number, low: number, high: number};

const orgName: Record<Lab, string> = {
  OpenAI: 'OpenAI', Anthropic: 'Anthropic', 'Google DeepMind': 'Google DeepMind', xAI: 'xAI', DeepSeek: 'DeepSeek', Qwen: 'Alibaba',
};

/** Minimal CSV reader: quoted fields may hold commas, line breaks and doubled quotes. */
function csv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let field = '', quoted = false;
  const end = () => { rows.at(-1)!.push(field); field = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') end();
    else if (c === '\n') { end(); rows.push([]); }
    else if (c !== '\r') field += c;
  }
  if (field || rows.at(-1)!.length) end();
  const [head, ...body] = rows.filter(r => r.length > 1);
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

export function parseIndex(text: string): Row[] {
  const rows = csv(text.replace(/^﻿/, '')).flatMap((r): Row[] => {
    const [score, low, high] = [r.eci, r.eci_ci_low, r.eci_ci_high].map(v => v?.trim() ? Number(v) : NaN);
    if (![score, low, high].every(Number.isFinite) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !r.Model?.trim()) return [];
    // Progress the public cannot use yet is not public progress.
    if (/unreleased/i.test(r['Model accessibility'] ?? '')) return [];
    return [{model: r.Model.trim().slice(0, 80), orgs: (r.Organization ?? '').split(',').map(o => o.trim()), date: r.date, score, low, high}];
  });
  if (rows.length < 50) throw new Error(`The index has ${rows.length} usable rows; its format has probably changed`);
  return rows;
}

/** Three tries. Without the index, an edition still publishes, says so and leaves labs unranked. */
export async function loadIndex(wait = 5000): Promise<Row[]> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(csvURL, {signal: AbortSignal.timeout(30_000)});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseIndex(await response.text());
    } catch (e) {
      console.error('Index download %d of 3 failed: %s', attempt, (e as Error).message);
      if (attempt < 3) await new Promise(r => setTimeout(r, wait * attempt));
    }
  }
  return [];
}

/** The lab's highest-scoring model released on or before a date. */
export function best(index: Row[], lab: string, date: string): Row | undefined {
  return index.filter(r => r.orgs.includes(orgName[lab as Lab]) && r.date <= date)
    .reduce<Row | undefined>((a, r) => !a || r.score > a.score ? r : a, undefined);
}

export const points = (from: number, to: number) => Math.round(to - from);

/** Places by whole points, because the index is not precise beyond that. Equal gains share a place. */
export function place(standings: Pick<Standing, 'lab' | 'gain'>[]): Map<string, number> {
  return new Map(standings.map(s => [s.lab, 1 + standings.filter(o => o.gain > s.gain).length]));
}

export function measure(index: Row[], month: string): Progress | undefined {
  const to = monthWindow(month).end, from = monthWindow(month, -windowMonths).end, last = monthWindow(month, -1).end;
  const list = labs.flatMap((lab): Omit<Standing, 'rank'>[] => {
    const before = best(index, lab, from), after = best(index, lab, to);
    if (!before || !after) return [];
    const trend = Array.from({length: trendMonths + 1}, (_, i) => best(index, lab, monthWindow(month, i - trendMonths).end)?.score ?? null);
    return [{
      lab, before: {model: before.model, score: before.score}, after: {model: after.model, score: after.score, low: after.low, high: after.high},
      gain: points(before.score, after.score), monthGain: points(best(index, lab, last)!.score, after.score), trend,
    }];
  });
  if (list.length < 2) return;
  const places = place(list);
  return {name: indexName, url: indexURL, retrieved: new Date().toISOString().slice(0, 10), from, to,
    labs: list.map(s => ({...s, rank: places.get(s.lab)!})).sort((a, b) => a.rank - b.rank || b.after.score - a.after.score)};
}

/** What judges see. Field names say what is past, because a past gain is easy to mistake for the forecast one. */
export function pastRecord(index: Row[], lab: string, month: string) {
  const {end: asOf} = monthWindow(month), now = best(index, lab, asOf), earlier = best(index, lab, monthWindow(month, -windowMonths).end);
  if (!now) return;
  const since = monthWindow(month, 1 - trendMonths).start;
  return {
    asOf, bestScoreNow: now.score, bestModelNow: now.model,
    scoreNeededForYes: Math.round((now.score + jump) * 100) / 100,
    gainOverPastThreeMonths: earlier ? Math.round((now.score - earlier.score) * 100) / 100 : null,
    scoredModelsReleasedInPastYear: index.filter(r => r.orgs.includes(orgName[lab as Lab]) && r.date >= since && r.date <= asOf)
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20).map(r => `${r.date} ${r.model}: ${r.score}`),
  };
}
export type PastRecord = ReturnType<typeof pastRecord>;

/** Settles the quarterly forecast by arithmetic. Both scores come from the same download. */
export function settleJump(index: Row[], lab: string, from: string, to: string, needed: number) {
  const before = best(index, lab, from), after = best(index, lab, to);
  if (!before || !after || !Number.isFinite(needed)) return {outcome: 'unresolved' as const, reason: `The ${indexName} was not available for ${lab}.`};
  const rise = Math.round((after.score - before.score) * 100) / 100;
  return {outcome: rise >= needed ? 'yes' as const : 'no' as const, url: indexURL,
    reason: `${lab}'s best score went from ${before.score} (${before.model}) to ${after.score} (${after.model}), a rise of ${rise} points.`};
}
