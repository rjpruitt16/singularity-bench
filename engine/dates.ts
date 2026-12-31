const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type Window = {start: string, end: string};

/** First and last UTC day of the month `offset` months away from `month`. */
export function monthWindow(month: string, offset = 0): Window {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Bad month "${month}", expected YYYY-MM`);
  const [y, m] = month.split('-').map(Number);
  return {start: day(Date.UTC(y, m - 1 + offset, 1)), end: day(Date.UTC(y, m + offset, 0))};
}

export const monthName = (date: string) =>
  new Date(`${date.slice(0, 7)}-01T00:00:00Z`).toLocaleString('en-US', {month: 'long', year: 'numeric', timeZone: 'UTC'});

export const within = (date: string, w: Window) => date >= w.start && date <= w.end;
