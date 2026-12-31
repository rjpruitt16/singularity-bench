import {labs, type Report} from '../contract.ts';
import {maker, judgesFor} from './panel.ts';
import {suites} from './suites.ts';
import {monthWindow, within} from './dates.ts';
import {hostIs} from './evidence.ts';

type LabReport = Report['labs'][number];

/** Points gained, rounded so floating-point noise cannot break a tie. */
export const gain = (m: {before: number, after: number}) => Math.round((m.after - m.before) * 100) / 100;

const setup = (l: LabReport) => l.measurement && `${l.measurement.metric}|${l.measurement.protocol}`;

/** Ranks the one matched test covering the most labs. Fewer than two labs on it means no ranking. */
export function rank(list: LabReport[]): Map<string, number> {
  const groups = Map.groupBy(list.filter(l => l.measurement), l => setup(l)!);
  const best = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0]?.[1] ?? [];
  if (best.length < 2) return new Map();
  return new Map(best.map(l => [l.name, 1 + best.filter(o => gain(o.measurement!) > gain(l.measurement!)).length]));
}

/** Throws with every problem found. A report that fails must not be published. */
export function validate(r: Report): Report {
  const bad: string[] = [];
  const need = (ok: unknown, msg: string) => { if (!ok) bad.push(msg); };
  const text = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
  const month = monthWindow(r.month);

  need(text(r.version) && text(r.summary), 'version or summary is empty');
  need(r.cutoff === month.end, 'cutoff is not the last day of the month');
  for (const k of ['cost', 'credits', 'hits'] as const) need(Number.isFinite(r[k]) && r[k] >= 0, `${k} is not a non-negative number`);
  need(r.labs.map(l => l.name).join() === labs.join(), 'labs are missing or out of order');

  const ranks = rank(r.labs);
  for (const l of r.labs) {
    const name = l.name as typeof labs[number], ids = new Set(l.sources.map(s => s.id));
    need(text(l.tldr) && text(l.growth) && text(l.hypothesis), `${name}: empty text`);
    need(ids.size === l.sources.length, `${name}: duplicate source ids`);
    for (const s of l.sources) need(/^https?:\/\//.test(s.url) && within(s.date, month), `${name}: source ${s.id} has a bad url or date`);
    const m = l.measurement;
    if (m) {
      const suite = suites.find(s => s.metric === m.metric && s.protocol === m.protocol);
      need(suite, `${name}: unknown test`);
      need([m.before, m.after].every(n => Number.isFinite(n) && n >= 0 && n <= 100), `${name}: score outside 0-100`);
      need(m.sourceIds.length && m.sourceIds.every(id => ids.has(id)), `${name}: measurement cites a missing source`);
      need(suite && l.sources.filter(s => m.sourceIds.includes(s.id)).every(s => hostIs(s.url, suite.host)), `${name}: measurement is not from the evaluator`);
    }
    need(l.rank === ranks.get(name), `${name}: rank does not follow from matched gains`);
    need(l.forecasts.map(f => f.deadline).join() === [1, 2, 3, 3].map(n => monthWindow(r.month, n).end).join(), `${name}: forecasts must cover the next three months`);
    const panel = judgesFor(name, r.month).slice().sort().join();
    for (const f of l.forecasts) {
      need(text(f.question) && text(f.criteria), `${name}: empty forecast text`);
      need(f.votes.map(v => v.model).sort().join() === panel && f.votes.every(v => maker(v.model) !== name), `${name}: wrong judges`);
      need(f.votes.every(v => Number.isFinite(v.p) && v.p >= 0 && v.p <= 1 && text(v.reason)), `${name}: bad vote`);
    }
  }
  const keys = new Set<string>();
  for (const x of r.resolutions) {
    const key = [x.month, x.lab, x.question].join('|');
    need(!keys.has(key), `resolution repeated: ${key}`);
    keys.add(key);
    need(x.month < r.month && text(x.reason), `bad resolution: ${key}`);
    need(x.outcome === 'unresolved' ? x.brier === undefined : Number.isFinite(x.brier) && x.brier! >= 0 && x.brier! <= 1, `bad Brier score: ${key}`);
    need(x.outcome !== 'yes' || /^https?:\/\//.test(x.url ?? ''), `yes without a source: ${key}`);
  }
  if (bad.length) throw new Error(`Invalid report ${r.month}:\n- ${bad.join('\n- ')}`);
  return r;
}
