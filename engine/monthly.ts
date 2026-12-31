import { strict as assert } from 'node:assert'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { completedMonth, firstMonth, publish, verify } from './archive.ts'

async function main() {
  const args = process.argv.slice(2)
  assert(args.length === 0 || (args.length === 1 && args[0] === '--verify'), 'Usage: monthly [--verify]')
  const root = process.cwd()
  const { reports } = verify(root)
  if (args[0] === '--verify') {
    console.log('Verified %d archived editions.', reports.length)
    return
  }
  const month = completedMonth()
  if (month < firstMonth || reports.some(report => report.month === month)) {
    console.log('No unpublished edition due for %s.', month)
    return
  }
  const { OPENROUTER_API_KEY, FIRECRAWL_API_KEY, GITHUB_SHA } = process.env
  assert(OPENROUTER_API_KEY && FIRECRAWL_API_KEY, 'Missing research credentials')
  const { AI, models } = await import('./ai.ts')
  const { Web } = await import('./web.ts')
  const { run } = await import('./run.ts')
  const { loadIndex } = await import('./progress.ts')
  mkdirSync('private', { recursive: true, mode: 0o700 })
  const db = new DatabaseSync('private/cache.sqlite')
  try {
    const ai = new AI(db, month, OPENROUTER_API_KEY)
    const web = new Web(db, month, FIRECRAWL_API_KEY)
    const report = await run(month, reports, web, ai, await loadIndex())
    assert.equal(report.month, month)
    publish(root, report, { models, usage: ai.usage(), commit: process.env.GIT_COMMIT ?? GITHUB_SHA ?? 'local' })
    console.log('Published %s at $%s and %d Firecrawl credits.', month, report.cost.toFixed(4), report.credits)
  } finally {
    db.close()
  }
}

await main()
