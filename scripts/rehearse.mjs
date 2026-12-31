// Build an isolated synthetic archive. Never read the real editions or call a provider.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { labs } from '../contract.ts'
import { models } from '../engine/ai.ts'
import { publish, verify, version } from '../engine/archive.ts'

const start = '2026-12'
const due = '2027-03'
const judges = [models.openai, models.anthropic, models.google, models.xai, models.deepseek]
const question = 'Will the sample be released?'
const injection = '<script>alert(1)</script>'
const url = 'https://example.org/'
function fixture(month) {
  return {
    month, version, cutoff: month + '-31T23:59:59Z', cost: 0, credits: 0, hits: 0,
    summary: 'Fictional rehearsal',
    progress: {
      name: 'Sample index', url, retrieved: month + '-28', from: '2026-01-31', to: month + '-28',
      labs: labs.map((lab, i) => ({
        lab, rank: i + 1, gain: 9 - i, monthGain: 0, before: { model: 'Old', score: 100 },
        after: { model: injection, score: 109 - i, low: 100, high: 120 }, trend: [null, 100, 109 - i],
      })),
    },
    labs: labs.map((name, i) => ({
      name, tldr: 'Sample summary for ' + name, growth: 'Unknown', hypothesis: injection,
      sources: [{ id: '1', title: 'Fixture', date: month + '-05', url }],
      forecasts: [{
        question, criteria: 'Public release', deadline: month === start ? '2027-03-31' : '2027-06-30',
        votes: judges.filter((_, j) => i !== j).slice(0, 4)
          .map((model, k) => ({ model, p: [.4, .6, .6, .8][k], reason: 'Fixture' })),
      }],
    })),
    resolutions: month === start ? [] : [
      { month: start, lab: 'xAI', question, reason: 'Published', outcome: 'yes', url, brier: .16 },
    ],
  }
}

mkdirSync('private', { recursive: true, mode: 0o700 })
const root = mkdtempSync('private/rehearsal-')
try {
  for (const file of ['src', 'public', 'specs', 'astro.config.mjs', 'package.json', 'contract.ts']) {
    cpSync(file, join(root, file), { recursive: true })
  }
  const reports = [fixture(start), fixture(due)]
  for (const report of reports) publish(root, report, { models, usage: [], commit: 'fixture' })
  assert.deepEqual(verify(root).reports, reports)
  execFileSync('npm', ['run', 'build'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
  })
  const read = (...path) => readFileSync(join(root, ...path), 'utf8')
  for (const { month } of reports) {
    const path = 'editions/' + month + '/'
    const html = read('dist', path, 'index.html')
    for (const name of labs) assert(html.includes('Sample summary for ' + name))
    assert(html.includes('Panel mean · 60%'))
    assert(!html.includes(injection))
    assert(html.includes('&lt;script'))
    for (const file of ['report.json', 'spec.md', 'manifest.json']) {
      assert(html.includes('href="/singularity-bench/' + path + file + '"'))
      assert.equal(read('dist', path, file), read(path, file))
    }
  }
  const home = read('dist/index.html')
  assert(home.includes('Who is improving fastest') && home.includes('+9') && home.includes('0.160 over 1 forecast'))
  assert(!home.includes(injection) && !home.includes('NaN'))
  const archive = read('dist/editions/index.html')
  assert(archive.includes('1 scored · 0 unresolved'))
  assert(archive.includes('0.160'))
  assert(archive.includes('GPT-5.6 Luna') && !archive.includes('Grok 4.7'))
  assert(read('dist/editions', due, 'index.html').includes('Brier score 0.160'))
  console.log('Rehearsal passed for two editions, matched ballots, escaped content and frozen downloads.')
} finally {
  rmSync(root, { recursive: true, force: true })
}
