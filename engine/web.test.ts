import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  buildFirecrawlTbs,
  extractDateFromJsonLd,
  extractDateFromUrl,
  DEFAULT_MONTHLY_CREDIT_CAP,
  isDateInMonth,
  makeSourceId,
  MERGED_RESULT_LIMIT,
  normalizeQuery,
  parseAndNormalizeDate,
  SEARCH_RESULT_LIMIT,
  validateAndCanonicalizeUrl,
  validateMonth,
  Web,
  WebError,
  type FetchLike,
} from './web.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeDb(): DatabaseSync {
  return new DatabaseSync(':memory:');
}

describe('Web pure validators & helpers', () => {
  it('validates month bounds including leap years and builds Firecrawl tbs params', () => {
    assert.deepEqual(validateMonth('2026-03'), {
      year: 2026,
      month: 3,
      start: '2026-03-01',
      end: '2026-03-31',
    });
    assert.deepEqual(validateMonth('2024-02'), {
      year: 2024,
      month: 2,
      start: '2024-02-01',
      end: '2024-02-29',
    });
    assert.deepEqual(validateMonth('2026-02'), {
      year: 2026,
      month: 2,
      start: '2026-02-01',
      end: '2026-02-28',
    });

    assert.equal(buildFirecrawlTbs('2026-03'), 'cdr:1,cd_min:3/1/2026,cd_max:3/31/2026');
    assert.equal(buildFirecrawlTbs('2024-02'), 'cdr:1,cd_min:2/1/2024,cd_max:2/29/2024');
    assert.equal(buildFirecrawlTbs('2026-04'), 'cdr:1,cd_min:4/1/2026,cd_max:4/30/2026');

    for (const bad of ['', '2026', '2026-3', '2026-00', '2026-13', '2026-03-01', 'abcd-ef']) {
      assert.throws(
        () => validateMonth(bad),
        (err: unknown) => err instanceof WebError && err.code === 'INVALID_INPUT',
      );
    }
  });

  it('parses and validates dates strictly without fabricating missing or invalid dates', () => {
    assert.equal(parseAndNormalizeDate('2026-03-15'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('2026/3/5'), '2026-03-05');
    assert.equal(parseAndNormalizeDate('2026年3月15日'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('2026年2月30日'), null);
    assert.equal(parseAndNormalizeDate('2026-03-15T14:30:00Z'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('2026-03-15T23:30:00-05:00'), '2026-03-16');
    assert.equal(parseAndNormalizeDate('March 15, 2026'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('15 Mar 2026'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('Sun, 15 Mar 2026 10:00:00 GMT'), '2026-03-15');
    assert.equal(parseAndNormalizeDate('2024-02-29'), '2024-02-29');

    // Invalid calendar dates (must not roll over)
    assert.equal(parseAndNormalizeDate('2026-02-29'), null);
    assert.equal(parseAndNormalizeDate('2026-02-30'), null);
    assert.equal(parseAndNormalizeDate('2026-04-31'), null);
    assert.equal(parseAndNormalizeDate('2026-13-01'), null);
    assert.equal(parseAndNormalizeDate('2026-02-30T10:00:00Z'), null);

    // Partial or relative dates (must never fabricate)
    assert.equal(parseAndNormalizeDate('2026-03'), null);
    assert.equal(parseAndNormalizeDate('March 2026'), null);
    assert.equal(parseAndNormalizeDate('2026'), null);
    assert.equal(parseAndNormalizeDate('2 days ago'), null);
    assert.equal(parseAndNormalizeDate('yesterday'), null);
    assert.equal(parseAndNormalizeDate(''), null);
    assert.equal(parseAndNormalizeDate(null), null);
    assert.equal(parseAndNormalizeDate(1710460800000), null);

    assert.equal(isDateInMonth('2026-03-01', '2026-03'), true);
    assert.equal(isDateInMonth('2026-03-31', '2026-03'), true);
    assert.equal(isDateInMonth('2026-02-28', '2026-03'), false);
    assert.equal(isDateInMonth('2026-04-01', '2026-03'), false);
  });

  it('canonicalizes URLs deterministically and blocks unsafe SSRF/non-HTTP URLs', () => {
    const a = validateAndCanonicalizeUrl(
      'HTTPS://Example.COM:443/blog/post/?utm_source=x&b=2&fbclid=123&a=1#section',
    );
    const b = validateAndCanonicalizeUrl('https://example.com/blog/post?a=1&b=2');
    assert.equal(a, 'https://example.com/blog/post?a=1&b=2');
    assert.equal(a, b);
    assert.equal(makeSourceId('2026-03', a), makeSourceId('2026-03', b));
    assert.notEqual(makeSourceId('2026-03', a), makeSourceId('2026-04', a));

    const blocked = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://example.com/file',
      'http://localhost/secret',
      'http://api.localhost:8080/x',
      'http://127.0.0.1/admin',
      'http://0x7f000001/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://172.16.5.1/internal',
      'http://192.168.1.10/router',
      'http://[::1]/secret',
      'http://[::ffff:127.0.0.1]/secret',
      'http://[fe80::1]/link',
      'http://[fc00::1]/ula',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://redis/keys',
      'https://user:pass@example.com/private',
      'https://example.com/bad\nheader',
    ];
    for (const url of blocked) {
      assert.throws(
        () => validateAndCanonicalizeUrl(url),
        (err: unknown) => err instanceof WebError && err.code === 'UNSAFE_URL',
        `Expected UNSAFE_URL for ${url}`,
      );
    }

    assert.equal(normalizeQuery('  OpenAI   GPT-5\trelease '), 'OpenAI GPT-5 release');
    assert.throws(
      () => normalizeQuery('   '),
      (err: unknown) => err instanceof WebError && err.code === 'INVALID_INPUT',
    );
  });
});

describe('Web search(), date validation, deduplication, and caching', () => {
  it('calls Firecrawl v2 /search with limit 5 and month tbs, validates dates, deduplicates, and caches', async () => {
    const db = makeDb();
    const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];

    const mockFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        auth: headers.get('authorization'),
      });
      return jsonResponse({
        success: true,
        creditsUsed: 2,
        data: {
          web: [
            // Valid in-month
            {
              url: 'https://openai.com/index/release-1/?utm_source=twitter#top',
              title: 'OpenAI March Release',
              description: 'Major model update',
              publishedDate: '2026-03-10T12:00:00Z',
            },
            // Duplicate canonical URL (should deduplicate)
            {
              url: 'https://OPENAI.com/index/release-1',
              title: 'Duplicate Title Ignored',
              publishedDate: '2026-03-10',
            },
            // Out-of-month (prior month -> MUST be rejected)
            {
              url: 'https://openai.com/index/feb-release',
              title: 'February Release',
              publishedDate: '2026-02-28',
            },
            // Out-of-month (next month -> MUST be rejected)
            {
              url: 'https://openai.com/index/apr-release',
              title: 'April Release',
              publishedDate: '2026-04-01',
            },
            // Missing / relative date (MUST be kept with date: '' - no fabrication)
            {
              url: 'https://anthropic.com/news/march-post',
              title: 'Anthropic March Post',
              description: 'Benchmark gains',
              date: '3 days ago',
            },
            // Unsafe URL (MUST be dropped)
            {
              url: 'http://127.0.0.1:9000/internal',
              title: 'Localhost Leak',
              date: '2026-03-12',
            },
            // Valid items 3 to 9, to test the merged limit of 8
            { url: 'https://deepmind.google/a', title: 'DM A', date: '2026-03-01' },
            { url: 'https://deepmind.google/b', title: 'DM B', date: '2026-03-15' },
            { url: 'https://x.ai/blog/c', title: 'xAI C', date: '2026-03-31' },
            { url: 'https://qwen.ai/e', title: 'Qwen E', date: '2026-03-18' },
            { url: 'https://qwen.ai/f', title: 'Qwen F', date: '2026-03-19' },
            { url: 'https://deepseek.com/d', title: 'DeepSeek D (capped)', date: '2026-03-20' },
          ],
          news: [{ url: 'https://news.test/n', title: 'News', date: 'Mar 9, 2026' }],
        },
      });
    };

    const web = new Web(db, '2026-03', 'fc-test-key', { fetch: mockFetch });
    const results = await web.search('  OpenAI   March   release ');

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.firecrawl.dev/v2/search');
    assert.equal(calls[0].auth, 'Bearer fc-test-key');
    assert.equal(calls[0].body.query, 'OpenAI March release');
    assert.equal(calls[0].body.limit, SEARCH_RESULT_LIMIT);
    assert.equal(calls[0].body.tbs, 'cdr:1,cd_min:3/1/2026,cd_max:3/31/2026');

    assert.deepEqual(calls[0].body.sources, ['web', 'news']);
    assert.equal(results.length, MERGED_RESULT_LIMIT);
    assert.equal(results.find((r) => r.url === 'https://news.test/n')?.date, '2026-03-09');
    assert.equal(results[0].url, 'https://openai.com/index/release-1');
    assert.equal(results[0].date, '2026-03-10');
    assert.equal(results[0].title, 'OpenAI March Release');
    assert.equal(results.find((r) => r.url === 'https://anthropic.com/news/march-post')?.date, ''); // No fabricated date!
    assert.equal(results.some((r) => r.url.includes('feb-release')), false);
    assert.equal(results.some((r) => r.url.includes('apr-release')), false);
    assert.equal(results.some((r) => r.url.includes('127.0.0.1')), false);
    assert.equal(results.some((r) => r.url.includes('deepseek.com/d')), false);

    assert.equal(web.credits, 2);
    assert.equal(web.hits, 0);

    // Mutate returned object to verify defensive copy
    results[0].title = 'MUTATED';

    // Second search with different case/spacing hits immutable cache
    const cached = await web.search('openai march release');
    assert.equal(calls.length, 1);
    assert.equal(web.credits, 2);
    assert.equal(web.hits, 1);
    assert.equal(cached[0].title, 'OpenAI March Release');
    assert.equal(cached[0].id, results[0].id);

    db.close();
  });

  it('deduplicates concurrent in-flight search() and read() calls without double billing', async () => {
    const db = makeDb();
    let fetchCount = 0;

    const mockFetch: FetchLike = async (input) => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 25));
      if (String(input).endsWith('/search')) {
        return jsonResponse({
          success: true,
          creditsUsed: 2,
          data: [
            {
              url: 'https://qwenlm.github.io/blog/qwen3',
              title: 'Qwen 3 Release',
              date: '2026-03-18',
            },
          ],
        });
      }
      return jsonResponse({
        success: true,
        creditsUsed: 1,
        data: {
          markdown: '# Qwen 3\n\nDetails here.',
          metadata: { title: 'Qwen 3 Release', publishedTime: '2026-03-18T00:00:00Z' },
        },
      });
    };

    const web = new Web(db, '2026-03', 'fc-key', { fetch: mockFetch });
    const [s1, s2, s3] = await Promise.all([
      web.search('Qwen 3'),
      web.search('  qwen   3 '),
      web.search('QWEN 3'),
    ]);

    assert.equal(fetchCount, 1);
    assert.equal(web.credits, 2);
    assert.equal(web.hits, 2);
    assert.deepEqual(s1, s2);
    assert.deepEqual(s2, s3);

    const [m1, m2] = await Promise.all([
      web.read('https://qwenlm.github.io/blog/qwen3/?utm_medium=email'),
      web.read('https://qwenlm.github.io/blog/qwen3#top'),
    ]);

    assert.equal(fetchCount, 2);
    assert.equal(web.credits, 3);
    assert.equal(web.hits, 3);
    assert.equal(m1, '# Qwen 3\n\nDetails here.');
    assert.equal(m2, m1);

    db.close();
  });
});

describe('Web read() markdown extraction, date backfill, and snapshot immutability', () => {
  it('fills missing Source.date from page metadata during read(), without overwriting valid dates or accepting out-of-month dates', async () => {
    const db = makeDb();
    let scrapeVersion = 1;

    const mockFetch: FetchLike = async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (String(input).endsWith('/search')) {
        return jsonResponse({
          success: true,
          creditsUsed: 2,
          data: {
            web: [
              {
                url: 'https://anthropic.com/news/missing-date',
                title: 'Anthropic Undated SERP',
              },
              {
                url: 'https://openai.com/news/already-dated',
                title: 'OpenAI Dated SERP',
                date: '2026-03-05',
              },
              {
                url: 'https://example.org/old-page-undated-in-serp',
                title: 'Old Page Undated In SERP',
              },
            ],
          },
        });
      }

      const url = String(body.url);
      if (url === 'https://anthropic.com/news/missing-date') {
        return jsonResponse({
          success: true,
          creditsUsed: 1,
          data: {
            markdown: `# Version ${scrapeVersion}\n\nPublished in March with benchmark metrics.`,
            metadata: {
              title: 'Anthropic Undated SERP',
              'article:published_time': '2026-03-22T09:15:00Z',
            },
          },
        });
      }
      if (url === 'https://openai.com/news/already-dated') {
        return jsonResponse({
          success: true,
          creditsUsed: 1,
          data: {
            markdown: '# OpenAI Post\n\nContent.',
            metadata: {
              publishedTime: '2026-03-29T00:00:00Z', // Different day: must NOT overwrite existing 2026-03-05!
            },
          },
        });
      }
      return jsonResponse({
        success: true,
        creditsUsed: 1,
        data: {
          markdown: '# Old Page\n\nPublished last year.',
          metadata: {
            datePublished: '2025-11-12', // Out of month!
          },
        },
      });
    };

    const web = new Web(db, '2026-03', 'fc-key', { fetch: mockFetch });
    const initial = await web.search('AI benchmarks');
    assert.equal(initial[0].date, '');
    assert.equal(initial[1].date, '2026-03-05');
    assert.equal(initial[2].date, '');

    // Read 1: fills missing date with valid in-month date
    const md1 = await web.read('https://anthropic.com/news/missing-date/?utm_source=test');
    assert.match(md1, /Version 1/);
    assert.equal(web.lookup('https://anthropic.com/news/missing-date')?.date, '2026-03-22');

    // Read 2: existing date is immutable
    await web.read('https://openai.com/news/already-dated');
    assert.equal(web.lookup('https://openai.com/news/already-dated')?.date, '2026-03-05');

    // Read 3: out-of-month date must NOT pollute Source.date, but publishedDate is retained in lookup
    await web.read('https://example.org/old-page-undated-in-serp');
    const oldEntry = web.lookup('https://example.org/old-page-undated-in-serp');
    assert.equal(oldEntry?.date, '');
    assert.equal(oldEntry?.publishedDate, '2025-11-12');
    assert.equal(oldEntry?.cachedPage, true);

    // Cached search now reflects the filled date for source 0
    const afterSearch = await web.search('AI benchmarks');
    assert.equal(afterSearch[0].date, '2026-03-22');
    assert.equal(afterSearch[1].date, '2026-03-05');
    assert.equal(afterSearch[2].date, '');

    // Immutability check: changing upstream scrapeVersion does NOT alter cached snapshot
    scrapeVersion = 999;
    const md1Again = await web.read('https://anthropic.com/news/missing-date');
    assert.equal(md1Again, md1);
    assert.equal(web.credits, 5); // 2 + 1 + 1 + 1
    assert.equal(web.hits, 2); // afterSearch + md1Again

    // Different month on the SAME DB gets its own fresh snapshot and independent credits
    const aprilWeb = new Web(db, '2026-04', 'fc-key', { fetch: mockFetch });
    assert.equal(aprilWeb.credits, 0);
    assert.equal(aprilWeb.list_sources().length, 0);
    const aprilMd = await aprilWeb.read('https://anthropic.com/news/missing-date');
    assert.match(aprilMd, /Version 999/);
    assert.equal(aprilWeb.credits, 1);
    // March snapshot remains completely untouched!
    assert.match(await web.read('https://anthropic.com/news/missing-date'), /Version 1/);

    db.close();
  });

  it('supports YAML frontmatter date extraction when metadata lacks a date', async () => {
    const db = makeDb();
    const mockFetch: FetchLike = async () =>
      jsonResponse({
        success: true,
        creditsUsed: 1,
        data: {
          markdown: '---\ntitle: DeepSeek Note\ndate: 2026-03-19\n---\n# DeepSeek\n\nWeights released.',
          metadata: { title: 'DeepSeek Note' },
        },
      });

    const web = new Web(db, '2026-03', 'fc-key', { fetch: mockFetch });
    await web.read('https://deepseek.com/blog/weights');
    const entry = web.lookup('https://deepseek.com/blog/weights');
    assert.equal(entry?.date, '2026-03-19');
    assert.equal(entry?.title, 'DeepSeek Note');

    db.close();
  });
});

describe('Researcher cache tools: lookup, search_cache, list_sources, and offline replay', () => {
  it('supports zero-credit lookup by URL/id, search_cache ranking, and list_sources filtering offline', async () => {
    const db = makeDb();
    let networkCalls = 0;

    const mockFetch: FetchLike = async (input) => {
      networkCalls += 1;
      if (String(input).endsWith('/search')) {
        return jsonResponse({
          success: true,
          creditsUsed: 2,
          data: {
            web: [
              {
                url: 'https://openai.com/blog/swe-bench',
                title: 'OpenAI SWE-bench Verified Update',
                description: 'New coding benchmark results',
                date: '2026-03-11',
              },
              {
                url: 'https://x.ai/blog/grok-reasoning',
                title: 'xAI Reasoning Update',
                description: 'Math and science evaluations',
              },
            ],
          },
        });
      }
      return jsonResponse({
        success: true,
        creditsUsed: 1,
        data: {
          markdown: '# SWE-bench Verified\n\nAchieved 74.2% pass@1 on SWE-bench Verified.',
          metadata: { title: 'OpenAI SWE-bench Verified Update', publishedTime: '2026-03-11' },
        },
      });
    };

    const writer = new Web(db, '2026-03', 'fc-key', { fetch: mockFetch });
    const sources = await writer.search('SWE-bench coding');
    await writer.read(sources[0].url);
    assert.equal(networkCalls, 2);

    // Create an offline researcher instance with NO API key and a fetch that fails if called!
    const failFetch: FetchLike = async () => {
      throw new Error('Offline instance must not call fetch!');
    };
    const researcher = new Web(db, '2026-03', '', { fetch: failFetch });
    assert.equal(researcher.credits, 3);

    // lookup by source id and by non-canonical URL
    const byId = researcher.lookup(sources[0].id);
    assert.equal(byId?.id, sources[0].id);
    assert.equal(byId?.cachedPage, true);
    assert.match(byId?.markdown ?? '', /74\.2% pass@1/);

    const byUrl = researcher.lookup('https://OPENAI.com/blog/swe-bench/?utm_source=abc#h1');
    assert.equal(byUrl?.id, sources[0].id);
    assert.equal(researcher.lookup('https://nonexistent.example.com'), null);
    assert.equal(researcher.lookup('src_000000000000'), null);

    // search_cache matches both cached markdown body and query/title
    const mdHits = researcher.search_cache('74.2% pass@1');
    assert.equal(mdHits.length, 1);
    assert.equal(mdHits[0].id, sources[0].id);
    assert.equal(mdHits[0].hasMarkdown, true);
    assert.match(mdHits[0].snippet, /74\.2%/);

    const exactQueryHits = researcher.searchCache('SWE-bench coding');
    assert.equal(exactQueryHits.length, 2);
    assert.equal(exactQueryHits[0].id, sources[0].id);

    // list_sources and filters
    assert.equal(researcher.list_sources().length, 2);
    assert.equal(researcher.list_sources({ hasMarkdown: true }).length, 1);
    assert.equal(researcher.list_sources({ hasMarkdown: false }).length, 1);
    assert.equal(researcher.list_sources({ withDateOnly: true }).length, 1);
    assert.equal(researcher.listSources({ query: 'grok' }).length, 1);
    assert.equal(researcher.list_sources({ limit: 1 }).length, 1);

    // Cached search & read work offline without an API key
    const replayedSearch = await researcher.search('SWE-bench coding');
    const replayedMd = await researcher.read(sources[0].url);
    assert.equal(replayedSearch.length, 2);
    assert.match(replayedMd, /74\.2%/);
    assert.equal(researcher.hits, 2);
    assert.equal(researcher.credits, 3);

    // Uncached live call without API key fails cleanly with MISSING_API_KEY
    await assert.rejects(
      () => researcher.search('brand new query'),
      (err: unknown) => err instanceof WebError && err.code === 'MISSING_API_KEY',
    );
    await assert.rejects(
      () => researcher.read('https://example.com/uncached'),
      (err: unknown) => err instanceof WebError && err.code === 'MISSING_API_KEY',
    );

    db.close();
  });
});

describe('Persistent credit reservation and 700/month cap', () => {
  it('persists credits across restarts/DB handles, honors crashed reservations, and enforces 700/month cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'singularity-web-test-'));
    const dbPath = join(dir, 'research.sqlite');

    try {
      const db1 = new DatabaseSync(dbPath);
      let calls = 0;
      const mockFetch: FetchLike = async (input) => {
        calls += 1;
        if (String(input).endsWith('/search')) {
          return jsonResponse({ success: true, creditsUsed: 2, data: { web: [] } });
        }
        return jsonResponse({
          success: true,
          creditsUsed: 1,
          data: { markdown: '# Ok', metadata: {} },
        });
      };

      const web1 = new Web(db1, '2026-03', 'fc-key', { fetch: mockFetch });
      assert.equal(DEFAULT_MONTHLY_CREDIT_CAP, 700);
      assert.equal(web1.remainingCredits, 700);

      await web1.search('query one');
      await web1.read('https://example.com/p1');
      assert.equal(web1.credits, 3);
      assert.equal(web1.remainingCredits, 697);

      // Simulate a crashed mid-flight process that reserved 696 credits and exited before settling
      const now = new Date().toISOString();
      db1
        .prepare(
          `INSERT INTO web_credit_ledger
            (id, month, op, target_key, reserved_credits, actual_credits, status, created_at, updated_at)
           VALUES ('crashed-1', '2026-03', 'search', 'in-flight', 696, 0, 'reserved', ?, ?)`,
        )
        .run(now, now);
      db1.close();

      // Re-open in a brand new DatabaseSync handle
      const db2 = new DatabaseSync(dbPath);
      const web2 = new Web(db2, '2026-03', 'fc-key', { fetch: mockFetch });
      assert.equal(web2.credits, 699);
      assert.equal(web2.remainingCredits, 1);

      const callsBeforeCap = calls;
      // Search needs 2 credits: 699 + 2 > 700 -> MUST fail BEFORE hitting fetch!
      await assert.rejects(
        () => web2.search('query blocked by cap'),
        (err: unknown) => err instanceof WebError && err.code === 'CREDIT_CAP_EXCEEDED',
      );
      assert.equal(calls, callsBeforeCap);

      // Read needs 1 credit: 699 + 1 <= 700 -> allowed!
      await web2.read('https://example.com/p2');
      assert.equal(web2.credits, 700);
      assert.equal(web2.remainingCredits, 0);

      // Next read needs 1 credit: 700 + 1 > 700 -> blocked!
      const callsAtCap = calls;
      await assert.rejects(
        () => web2.read('https://example.com/p3'),
        (err: unknown) => err instanceof WebError && err.code === 'CREDIT_CAP_EXCEEDED',
      );
      assert.equal(calls, callsAtCap);

      // Cached calls still succeed even at 700/700 cap!
      const cachedMd = await web2.read('https://example.com/p1');
      assert.equal(cachedMd, '# Ok');
      assert.equal(web2.hits, 1);

      // Re-open in a third handle: hits also persist month-to-date!
      db2.close();
      const db3 = new DatabaseSync(dbPath);
      const web3 = new Web(db3, '2026-03', 'fc-key', { fetch: mockFetch });
      assert.equal(web3.credits, 700);
      assert.equal(web3.hits, 1);
      await web3.search('query one');
      assert.equal(web3.hits, 2);

      // Next month has its own fresh 700 credit budget and 0 hits
      const webNextMonth = new Web(db3, '2026-04', 'fc-key', { fetch: mockFetch });
      assert.equal(webNextMonth.credits, 0);
      assert.equal(webNextMonth.hits, 0);
      assert.equal(webNextMonth.remainingCredits, 700);

      db3.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Timeouts, error handling, credit reconciliation, and safety', () => {
  it('aborts slow fetch requests and stalled body streams on timeout and retains uncertain reservation', async () => {
    const db = makeDb();

    const hangingFetch: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });

    const web1 = new Web(db, '2026-03', 'fc-key', { fetch: hangingFetch, timeoutMs: 40 });
    await assert.rejects(
      () => web1.search('slow search'),
      (err: unknown) => err instanceof WebError && err.code === 'TIMEOUT' && err.retryable,
    );
    // Conservative accounting: timed-out request keeps reserved credits so retries can't exceed cap
    assert.equal(web1.credits, 2);

    // Stalled response body stream (does NOT wire init.signal) must STILL time out cleanly
    const stalledBodyFetch: FetchLike = async () =>
      new Response(
        new ReadableStream({
          start() {
            // Never enqueues or closes
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const web2 = new Web(db, '2026-03', 'fc-key', { fetch: stalledBodyFetch, timeoutMs: 40 });
    await assert.rejects(
      () => web2.read('https://example.com/stalled'),
      (err: unknown) => err instanceof WebError && err.code === 'TIMEOUT' && err.retryable,
    );
    assert.equal(web2.credits, 3);

    db.close();
  });

  it('classifies HTTP/API/network errors, releases non-billed reservations, and redacts API keys', async () => {
    const db = makeDb();
    const secretKey = 'fc-super-secret-token-9999';

    // 401 auth error (echoing key to test redaction!) -> releases reservation
    const authWeb = new Web(db, '2026-03', secretKey, {
      fetch: async () => jsonResponse({ error: `Invalid key ${secretKey}` }, 401),
    });
    await assert.rejects(
      () => authWeb.search('auth test'),
      (err: unknown) => {
        assert.ok(err instanceof WebError);
        assert.equal(err.code, 'AUTH_ERROR');
        assert.equal(err.status, 401);
        assert.equal(err.retryable, false);
        assert.equal(err.message.includes(secretKey), false);
        assert.equal(err.message.includes('[REDACTED]'), true);
        return true;
      },
    );
    assert.equal(authWeb.credits, 0);

    // 429 rate limit -> releases reservation, retryable
    const rateWeb = new Web(db, '2026-03', secretKey, {
      fetch: async () => jsonResponse({ error: 'Too many requests' }, 429),
    });
    await assert.rejects(
      () => rateWeb.read('https://example.com/rate'),
      (err: unknown) =>
        err instanceof WebError && err.code === 'RATE_LIMITED' && err.retryable && err.status === 429,
    );
    assert.equal(rateWeb.credits, 0);

    // Network failure -> releases reservation, retryable
    const netWeb = new Web(db, '2026-03', secretKey, {
      fetch: async () => {
        throw new TypeError(`connect ECONNREFUSED using ${secretKey}`);
      },
    });
    await assert.rejects(
      () => netWeb.search('net test'),
      (err: unknown) =>
        err instanceof WebError &&
        err.code === 'NETWORK_ERROR' &&
        err.retryable &&
        !err.message.includes(secretKey),
    );
    assert.equal(netWeb.credits, 0);

    // 503 with explicit creditsUsed: 0 -> releases reservation
    const zero503Web = new Web(db, '2026-03', secretKey, {
      fetch: async () => jsonResponse({ error: 'Overloaded', creditsUsed: 0 }, 503),
    });
    await assert.rejects(
      () => zero503Web.search('503 zero'),
      (err: unknown) => err instanceof WebError && err.code === 'API_ERROR' && err.retryable,
    );
    assert.equal(zero503Web.credits, 0);

    // 500 without creditsUsed -> keeps uncertain reservation conservatively
    const opaque500Web = new Web(db, '2026-03', secretKey, {
      fetch: async () => new Response('Internal Server Error', { status: 500 }),
    });
    await assert.rejects(
      () => opaque500Web.read('https://example.com/500'),
      (err: unknown) => err instanceof WebError && err.code === 'API_ERROR' && err.retryable,
    );
    assert.equal(opaque500Web.credits, 1);

    // Empty markdown on 200 success -> settles credit, does NOT cache empty content
    const emptyWeb = new Web(db, '2026-03', secretKey, {
      fetch: async () =>
        jsonResponse({ success: true, creditsUsed: 1, data: { markdown: '   ', metadata: {} } }),
    });
    await assert.rejects(
      () => emptyWeb.read('https://example.com/empty'),
      (err: unknown) => err instanceof WebError && err.code === 'EMPTY_CONTENT',
    );
    assert.equal(emptyWeb.credits, 2);
    assert.equal(emptyWeb.lookup('https://example.com/empty'), null);

    // Verify API key was NEVER written anywhere in SQLite
    const tables = ['web_sources', 'web_queries', 'web_pages', 'web_credit_ledger', 'web_stats'];
    for (const table of tables) {
      const rows = db.prepare(`SELECT * FROM ${table}`).all();
      assert.equal(JSON.stringify(rows).includes(secretKey), false);
    }

    db.close();
  });

  it('enforces response byte limits and markdown truncation/sanitization', async () => {
    const db = makeDb();

    const oversizedWeb = new Web(db, '2026-03', 'fc-key', {
      maxResponseBytes: 128,
      fetch: async () =>
        jsonResponse({
          success: true,
          data: { markdown: 'x'.repeat(500), metadata: {} },
        }),
    });
    await assert.rejects(
      () => oversizedWeb.read('https://example.com/huge'),
      (err: unknown) => err instanceof WebError && err.code === 'INVALID_RESPONSE',
    );

    const truncateWeb = new Web(db, '2026-03', 'fc-key', {
      maxMarkdownChars: 20,
      fetch: async () =>
        jsonResponse({
          success: true,
          creditsUsed: 1,
          data: { markdown: 'Hello\0World! This is a much longer markdown document.', metadata: {} },
        }),
    });
    const md = await truncateWeb.read('https://example.com/long');
    assert.equal(md.length, 20);
    assert.equal(md.includes('\0'), false);
    assert.equal(md, 'HelloWorld! This is ');

    db.close();
  });
});

it('finds dates in schema.org data and full-date URLs, and refuses ambiguous ones', () => {
  const article = (datePublished: string) => ({'@type': 'NewsArticle', datePublished, dateModified: '2026-12-01'});
  assert.equal(extractDateFromJsonLd([{'@graph': [article('2026-11-09T19:24:51+00:00'), {'@type': 'WebPage', datePublished: '2020-01-01'}]}]), '2026-11-09');
  assert.equal(extractDateFromJsonLd({'@type': 'WebPage', datePublished: '2026-11-05'}), '2026-11-05');
  assert.equal(extractDateFromJsonLd([article('2026-11-09'), article('2026-11-10')]), null, 'a list of stories has no single date');
  assert.equal(extractDateFromJsonLd([{'@type': 'Comment', datePublished: '2026-11-09'}, {dateModified: '2026-11-09'}]), null);
  assert.equal(extractDateFromUrl('https://example.com/2026/11/09/story'), '2026-11-09');
  assert.equal(extractDateFromUrl('https://example.com/story-2026-11-09/'), '2026-11-09');
  assert.equal(extractDateFromUrl('https://example.com/2026/11/story'), null);
  assert.equal(extractDateFromUrl('https://example.com/2026/13/40/story'), null);
});
