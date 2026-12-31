import type {Source} from '../contract.ts';
import {parseAndNormalizeDate, type Web} from './web.ts';
import {brands, type Lab} from './panel.ts';
import {suites} from './suites.ts';
import {monthName, within, type Window} from './dates.ts';

export type Evidence = Readonly<Source & {text: string}>;

// Small on purpose: AI spend is reserved at the worst case, so long prompts use up the monthly budget.
const maxPages = 5, maxTries = 14, maxBytes = 4000;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function canonical(raw: unknown): string | undefined {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
    if (u.username || u.password) return;
    if ([...u.searchParams.keys()].some(k => /^(api[_-]?key|access_token|auth|token|signature|x-amz-signature)$/i.test(k))) return;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return; }
}

export const hostIs = (url: string, host: string) => {
  const h = new URL(url).hostname;
  return h === host || h.endsWith(`.${host}`);
};

/** Keeps the lines about the lab or a tracked test, so long pages do not lose the relevant part. */
function excerpt(text: string, brand: RegExp): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const lines = text.split('\n');
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (brand.test(line) || suites.some(s => s.page.some(p => p.test(line)))) [i - 1, i, i + 1].forEach(n => keep.add(n));
  });
  const picked = lines.filter((_, i) => keep.has(i)).join('\n');
  const from = Buffer.byteLength(picked) <= maxBytes ? 0 : Math.max(0, picked.search(brand) - 500);
  // Bytes, not characters: spend is reserved per byte, and Chinese text takes three bytes a character.
  return Buffer.from(picked.slice(from)).subarray(0, maxBytes).toString().replace(/\uFFFD$/, '');
}

// A Firecrawl search hit can lack a date even when the article itself is dated.
// Accept only an unambiguous date line in the masthead. A list of entries, an
// update in the body or a year in the URL cannot establish first publication.
function byline(page: string): string | undefined {
  const lines = page.slice(0, 2400).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const dates = lines.map((line, i) => {
    const raw = line.replace(/^[-*_\s]+|[*_\s]+$/g, '').replace(/^(?:Published(?: on)?|发布日期|发布时间)[:： ]+\s*/i, '')
      .replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/, '$1-$2-$3');
    return {date: parseAndNormalizeDate(raw), i};
  }).filter(d => d.date);
  if (dates.length === 1 && dates[0].i < 5) return dates[0].date ?? undefined;
}

const official: Record<Lab, string> = {
  OpenAI: 'openai.com', Anthropic: 'anthropic.com', 'Google DeepMind': 'deepmind.google',
  xAI: 'x.ai', DeepSeek: 'deepseek.com', Qwen: 'qwen.ai',
};
const chinese = {Qwen: '通义千问', DeepSeek: '深度求索'};

// Trouble with one page only loses that page. These stop the run, so an outage cannot pass for thin evidence.
const fatal = new Set(['CREDIT_CAP_EXCEEDED', 'AUTH_ERROR', 'MISSING_API_KEY', 'RATE_LIMITED']);

async function readPage(web: Web, lab: Lab, url: string): Promise<{page: string, text: string} | undefined> {
  try {
    const page = await web.read(url);
    return brands[lab].test(page) ? {page, text: excerpt(page, brands[lab])} : undefined;
  } catch (e) {
    if (fatal.has((e as {code?: string}).code ?? '')) throw e;
  }
}

/** Searches, reads each page once, then freezes. Only pages dated inside the window and naming the lab are kept. */
export async function collect(web: Web, lab: Lab, window: Window, queries: string[]): Promise<readonly Evidence[]> {
  const results: Source[][] = [];
  for (const q of queries) results.push(await web.search(q));
  // Round-robin, so one query cannot use every slot.
  const queue: Source[] = [];
  for (let i = 0; i < Math.max(0, ...results.map(r => r.length)); i++) for (const r of results) if (r[i]) queue.push(r[i]);

  const seen = new Set<string>(), kept: Evidence[] = [];
  for (const s of queue) {
    if (seen.size === maxTries || kept.length === maxPages) break;
    const url = canonical(s.url), found = parseAndNormalizeDate(s.date);
    if (!url || seen.has(url) || (found && !within(found, window))) continue;
    seen.add(url);
    const read = await readPage(web, lab, url);
    if (!read) continue;
    // Most search hits are undated. Page metadata comes next, then a clear date line at the top of the full page.
    const date = found || parseAndNormalizeDate(web.lookup(url)?.publishedDate) || byline(read.page);
    if (!date || !within(date, window)) continue;
    kept.push(Object.freeze({id: `${slug(lab)}-${kept.length + 1}`, title: String(s.title || url).trim(), url, date, text: read.text}));
  }
  return Object.freeze(kept);
}

/** Reads sources that earlier editions published. Pages that cannot be read now are missing from the result. */
export async function reread(web: Web, lab: Lab, sources: Source[]): Promise<Evidence[]> {
  const out: Evidence[] = [];
  for (const s of sources) {
    const read = await readPage(web, lab, s.url);
    if (read) out.push(Object.freeze({...s, text: read.text}));
  }
  return out;
}

export function labQueries(lab: Lab, window: Window): string[] {
  const when = monthName(window.start);
  const local = lab === 'Qwen' || lab === 'DeepSeek'
    ? [`${lab} ${chinese[lab]} 新模型 发布 评测 ${window.start.slice(0, 4)}年${Number(window.start.slice(5, 7))}月`] : [];
  // One query per evaluator domain, even if it maintains several tracked tiers.
  const evaluators = [...new Set(suites.map(s => s.host))].map(host =>
    `site:${host} ${lab} ${suites.find(s => s.host === host)!.search} ${when}`);
  return [
    `site:${official[lab]} ${lab} new model release ${when}`,
    `${lab} new AI model release ${when}`,
    ...local,
    `${lab} model independent evaluation results ${when}`,
    ...evaluators,
  ];
}

const plain = (s: string) => s.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();

export const quoted = (quote: unknown, e: Evidence | undefined): quote is string =>
  typeof quote === 'string' && quote.trim().length >= 12 && !!e && plain(e.text).includes(plain(quote));

export const numbersIn = (s: string) => (s.normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) ?? []).map(n => Number(n.replace(/,/g, '')));
