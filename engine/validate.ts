import {labs, type Report} from '../contract.ts';
import {maker, judgesFor} from './panel.ts';
import {monthWindow, within} from './dates.ts';
import {place, points} from './progress.ts';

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

  const p = r.progress;
  if (p) {
    const places = place(p.labs);
    need(p.to === month.end && p.from === monthWindow(r.month, -3).end, 'progress covers the wrong months');
    need(p.labs.length > 1 && new Set(p.labs.map(l => l.lab)).size === p.labs.length && p.labs.every(l => labs.includes(l.lab as typeof labs[number])), 'progress has repeated or unknown labs');
    for (const l of p.labs) {
      need([l.before.score, l.after.score, l.after.low, l.after.high].every(Number.isFinite) && l.after.score >= l.before.score && text(l.before.model) && text(l.after.model), `${l.lab}: bad index score`);
      need(l.gain === points(l.before.score, l.after.score) && l.rank === places.get(l.lab), `${l.lab}: rank does not follow from the index`);
    }
  }
  for (const l of r.labs) {
    const name = l.name as typeof labs[number], ids = new Set(l.sources.map(s => s.id));
    need(text(l.tldr) && text(l.growth) && text(l.hypothesis), `${name}: empty text`);
    need(ids.size === l.sources.length, `${name}: duplicate source ids`);
    for (const s of l.sources) need(/^https?:\/\//.test(s.url) && within(s.date, month), `${name}: source ${s.id} has a bad url or date`);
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
