# Singularity Bench

[Read the publication](https://rjpruitt16.github.io/singularity-bench/)

A monthly public record of evidence and forecasts about OpenAI, Anthropic, Google DeepMind, xAI, DeepSeek and Qwen.

Read the [v1.0.0 specification](specs/1.0.0.md) for the method, design rationale, limitations and FAQ. The benchmark does not claim to detect superintelligence.

The first edition covers December 2026 and is scheduled for January 1, 2027. Later editions run on the first of each month in UTC.

## Development

The site uses Astro and TypeScript, stores working data in SQLite and publishes to GitHub Pages. It requires Node.js 24 or later.

```sh
npm ci
npm test
npm run build
```

GitHub Actions runs the previous calendar month at 03:17 UTC on the first. Repository secrets are `OPENROUTER_API_KEY`, `FIRECRAWL_API_KEY` and `BENCH_CACHE_PASSWORD`. Only the first two are needed in the environment for a local paid run. Keep them outside this checkout.

For a local round with those variables set

```sh
npm run monthly
```

A round uses paid services and is capped at $5 and 700 Firecrawl credits. Publication is automated, so check the linked sources before relying on a claim.

## Editions

Published editions are fixed, versioned snapshots. Later editions record forecast resolutions without rewriting the originals.

## Support

GitHub Sponsors support is pending.
