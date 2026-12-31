import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { labs, type Report } from '../contract.ts'
import { completedMonth, publish, verify } from './archive.ts'

const models = { openai: 'a', anthropic: 'b', google: 'c', xai: 'd', deepseek: 'e' }
const provenance = { models, usage: [], commit: 'fixture' }

function directory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'archive-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'specs'))
  writeFileSync(join(root, 'specs/1.0.0.md'), 'method one')
  return root
}

function report(month = '2026-12'): Report {
  return {
    month, version: '1.0.0', summary: 'Summary', cutoff: '2027-01-01T00:00:00Z',
    cost: 0, credits: 0, hits: 0, resolutions: [],
    labs: labs.map((name, index) => ({
      name, tldr: 'Brief', growth: 'Unknown', hypothesis: 'Unknown',
      sources: [{ id: 'source', title: 'Title', date: '2026-12-15', url: 'https://example.org' }],
      forecasts: [{
        question: 'Will it ship?', criteria: 'Release', deadline: '2027-03-31',
        votes: Object.values(models).filter((_, i) => i !== index).slice(0, 4)
          .map(model => ({ model, p: 0.4, reason: 'Evidence' })),
      }],
    })),
  }
}

test('runs only the last fully completed UTC month', () => {
  assert.equal(completedMonth(new Date('2026-12-31T23:59:59Z')), '2026-11')
  assert.equal(completedMonth(new Date('2027-01-01T00:00:00Z')), '2026-12')
  assert.equal(completedMonth(new Date('2028-03-31T12:00:00Z')), '2028-02')
})

test('old editions retain original spec and forecasts as later results arrive', t => {
  const root = directory(t)
  publish(root, report(), provenance)
  const first = verify(root)
  assert.throws(() => publish(root, report(), provenance), /append-only/)
  writeFileSync(join(root, 'specs/1.0.0.md'), 'unrelated local edits')
  assert.equal(readFileSync(join(root, 'editions/2026-12/spec.md'), 'utf8'), 'method one')
  const next = report('2027-03')
  next.resolutions.push({
    month: '2026-12', lab: 'OpenAI', question: 'Different question',
    outcome: 'unresolved', reason: 'Insufficient evidence',
  })
  assert.throws(() => publish(root, next, provenance), /published forecast/)
  next.resolutions[0].question = 'Will it ship?'
  publish(root, next, provenance)
  const archive = verify(root)
  assert.deepEqual(archive.reports, [report(), next])
  assert.equal(archive.digests['2026-12'], first.digests['2026-12'])
  writeFileSync(join(root, 'editions/2026-12/manifest.json'),
    readFileSync(join(root, 'editions/2026-12/manifest.json'), 'utf8') + ' ')
  assert.throws(() => verify(root), /history changed/)
})

test('detects report and spec edits', t => {
  const root = directory(t)
  publish(root, report(), provenance)
  for (const file of ['spec.md', 'report.json']) {
    const path = join(root, 'editions/2026-12', file)
    const raw = readFileSync(path, 'utf8')
    writeFileSync(path, raw + ' ')
    assert.throws(() => verify(root), /changed/)
    writeFileSync(path, raw)
  }
})

test('bad ballots, empty results, unsafe URLs and private keys fail before publishing', t => {
  const root = directory(t)
  for (const mutate of [
    (r: Report) => { r.labs.pop() },
    (r: Report) => { r.labs.forEach(l => { l.sources = [] }) },
    (r: Report) => { r.labs.forEach(l => { l.forecasts = [] }) },
    (r: Report) => { r.labs[0].forecasts[0].votes[0].model = models.openai },
    (r: Report) => { r.labs[0].forecasts[0].votes[0].p = -0.2 },
    (r: Report) => { r.labs[0].sources[0].url = 'javascript:alert(1)' },
    (r: Report) => { r.labs[0].sources[0].url = 'https://user:pass@example.org' },
    (r: Report) => { r.summary = 'sk-or-' + 'a'.repeat(32) },
  ]) {
    const candidate = report()
    mutate(candidate)
    assert.throws(() => publish(root, candidate, provenance))
    assert.deepEqual(verify(root).reports, [])
  }
})
