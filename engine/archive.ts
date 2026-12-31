import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { labs, type Report } from '../contract.ts'

export const version = '1.0.0'
export const firstMonth = '2026-12'
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

export function completedMonth(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 7)
}

type Roster = Record<string, string>
type Provenance = { models: Roster; usage: unknown[]; commit: string }
type Archive = { reports: Report[]; digests: Record<string, string> }

function checkURL(value: string) {
  const url = new URL(value)
  assert(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password,
    'Unsafe source link')
  for (const key of url.searchParams.keys()) {
    assert(!/^(?:api[_-]?key|access_token|auth|token|signature|x-amz-signature)$/i.test(key),
      'Credential-bearing source link')
  }
}

function publicOnly(text: string) {
  const secrets = [process.env.FIRECRAWL_API_KEY, process.env.OPENROUTER_API_KEY]
  assert(!secrets.some(key => key && key.length >= 8 && text.includes(key))
    && !/\b(?:sk-or-|fc-|gh[pousr]_)[\w-]{16,}/.test(text), 'Possible credential in public archive')
}

function nonempty(value: unknown) {
  assert(typeof value === 'string' && value.trim().length > 0, 'Required report text missing')
}

// These are v1 release gates only. Historical verification checks pinned bytes,
// so changing the roster, scoring rules or required fields cannot rescore old runs.
function validate(report: Report, models: Roster, previous: Report[]) {
  assert.equal(report.version, version)
  assert(monthPattern.test(report.month) && report.month >= firstMonth)
  assert(Number.isFinite(Date.parse(report.cutoff)))
  nonempty(report.summary)
  assert(Number.isFinite(report.cost) && report.cost >= 0 && report.cost <= 5)
  assert(Number.isInteger(report.credits) && report.credits >= 0 && report.credits <= 700)
  assert(Number.isInteger(report.hits) && report.hits >= 0)
  assert.deepEqual(report.labs.map(lab => lab.name).sort(), [...labs].sort())
  assert(report.labs.some(lab => lab.sources.length), 'No published evidence')
  assert(report.labs.some(lab => lab.forecasts.length), 'No forecasts')
  const judges = [models.openai, models.anthropic, models.google, models.xai, models.deepseek]
  for (const lab of report.labs) {
    for (const text of [lab.tldr, lab.growth, lab.hypothesis]) nonempty(text)
    for (const source of lab.sources) {
      checkURL(source.url)
      nonempty(source.id)
      nonempty(source.title)
    }
    if (lab.measurement) {
      const { before, after, sourceIds, metric, protocol } = lab.measurement
      nonempty(metric)
      nonempty(protocol)
      assert(Number.isFinite(before) && Number.isFinite(after))
      assert(sourceIds.length && sourceIds.every(id => lab.sources.some(s => s.id === id)))
    }
    if (lab.rank !== undefined) assert(lab.measurement && Number.isInteger(lab.rank) && lab.rank > 0)
    const ownModel = judges[labs.findIndex(name => name === lab.name)]
    for (const forecast of lab.forecasts) {
      nonempty(forecast.question)
      nonempty(forecast.criteria)
      assert(Number.isFinite(Date.parse(forecast.deadline)))
      assert.equal(forecast.votes.length, 4)
      assert.equal(new Set(forecast.votes.map(vote => vote.model)).size, 4)
      for (const vote of forecast.votes) {
        assert(judges.includes(vote.model) && vote.model !== ownModel, 'Ineligible judge')
        assert(Number.isFinite(vote.p) && vote.p >= 0 && vote.p <= 1)
        nonempty(vote.reason)
      }
    }
  }
  for (const item of report.resolutions) {
    const original = previous.find(r => r.month === item.month)?.labs
      .find(lab => lab.name === item.lab)?.forecasts.find(f => f.question === item.question)
    assert(original, 'Resolution does not reference a published forecast')
    assert(['yes', 'no', 'unresolved'].includes(item.outcome))
    if (item.url) checkURL(item.url)
    if (item.brier !== undefined) assert(Number.isFinite(item.brier) && item.brier >= 0 && item.brier <= 1)
  }
}

export function verify(root: string): Archive {
  const dir = join(root, 'editions')
  const reports: Report[] = []
  const digests: Record<string, string> = {}
  if (existsSync(dir)) {
    for (const month of readdirSync(dir).sort()) {
      if (month === '.gitkeep' || month === '.DS_Store') continue
      assert(monthPattern.test(month) && lstatSync(join(dir, month)).isDirectory(), 'Invalid edition directory')
      const read = (file: string) => {
        const path = join(dir, month, file)
        assert(lstatSync(path).isFile())
        const text = readFileSync(path, 'utf8')
        publicOnly(text)
        return text
      }
      const raw = read('report.json')
      const spec = read('spec.md')
      const manifestText = read('manifest.json')
      const manifest = JSON.parse(manifestText)
      const report = JSON.parse(raw)
      assert.equal(manifest.month, month)
      assert.equal(report.month, month)
      assert.equal(manifest.version, report.version)
      assert.equal(manifest.reportSha256, digest(raw), 'Archived report changed')
      assert.equal(manifest.specSha256, digest(spec), 'Archived specification changed')
      assert.deepEqual(manifest.previous, digests, 'Archive history changed')
      digests[month] = digest(manifestText)
      reports.push(report)
    }
  }
  return { reports, digests }
}

export function publish(root: string, report: Report, provenance: Provenance) {
  const { month } = report
  const { reports, digests } = verify(root)
  validate(report, provenance.models, reports)
  assert(month > (reports.at(-1)?.month ?? ''), 'Editions are append-only')
  const raw = json(report)
  const spec = readFileSync(join(root, 'specs', version + '.md'), 'utf8')
  nonempty(spec)
  const manifest = json({
    month, version, releasedAt: new Date().toISOString(),
    commit: provenance.commit, models: provenance.models, usage: provenance.usage,
    reportSha256: digest(raw), specSha256: digest(spec), previous: digests,
  })
  for (const text of [raw, spec, manifest]) publicOnly(text)
  const editions = join(root, 'editions')
  mkdirSync(editions, { recursive: true })
  const stage = mkdtempSync(join(root, '.release-'))
  try {
    writeFileSync(join(stage, 'report.json'), raw)
    writeFileSync(join(stage, 'spec.md'), spec)
    writeFileSync(join(stage, 'manifest.json'), manifest)
    renameSync(stage, join(editions, month))
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
