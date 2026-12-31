import type { Report } from '../contract.ts';

// Match each model to the panel over exactly the ballots it cast.
// Use the panel score recorded at resolution, never today's scoring settings.
export function trackRecord(reports: Report[]) {
  const rows = new Map<string, {count:number, judge:number, panel:number}>();
  const byMonth = new Map(reports.map(r=>[r.month,r]));
  let scored = 0, unresolved = 0, total = 0, unmatched = 0;
  // Retries appear in later editions while the original archive remains immutable.
  // Include the forecast month so overlapping windows retain their own ballots.
  const latest = new Map<string, Report['resolutions'][number]>();
  for (const {resolutions} of reports.toSorted((a,b)=>a.month.localeCompare(b.month))) {
    for (const item of resolutions) {
      latest.set(JSON.stringify([item.month,item.lab,item.question]),item);
    }
  }
  for (const item of latest.values()) {
    if (item.outcome === 'unresolved') {
      unresolved++;
      continue;
    }
    const lab = byMonth.get(item.month)?.labs.find(l=>l.name===item.lab);
    const ballot = lab?.forecasts.find(f=>f.question===item.question);
    if (!ballot?.votes.length || item.brier === undefined) {
      unmatched++;
      continue;
    }
    scored++;
    total += item.brier;
    const outcome = item.outcome === 'yes' ? 1 : 0;
    for (const vote of ballot.votes) {
      const row = rows.get(vote.model) ?? {count:0,judge:0,panel:0};
      row.count++;
      row.judge += (vote.p-outcome)**2;
      row.panel += item.brier;
      rows.set(vote.model,row);
    }
  }
  return { scored, unresolved, unmatched, panelMean: scored ? total/scored : undefined,
    rows: Array.from(rows,([model,r])=>({model,count:r.count,judge:r.judge/r.count,panel:r.panel/r.count}))
      .sort((a,b)=>a.model.localeCompare(b.model)) };
}
