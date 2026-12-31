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

## How publication works

- The first scheduled run starts on January 1, 2027. If research fails, the workflow can resume from an encrypted checkpoint on the second and third of that month. An expired or unavailable checkpoint prevents those retries from spending another full budget.
- Run `npm run verify` to check report hashes, specification hashes and links between manifests. A successful release adds one directory under `editions/`. Keep old specifications in `specs/` and introduce a new version for method changes.
- The benchmark uses OpenRouter directly. We evaluated the [OpenRouter harness](https://github.com/OpenRouterTeam/benchmark-harness). Its Bun-based runner would add a separate runtime, and this project needs to score forecasts months after inference. The model requests and scoring rules live in `engine/`.
- The release workflow deploys static files only. The SQLite cache and raw article text stay out of the archive. Readers can download the results, specification and run manifest from each edition.

## Data

The ranking uses the [Epoch Capabilities Index](https://epoch.ai/eci) from Epoch AI under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The gains and places are calculated here.

## Credits

Research concept by Rahmi Pruitt. The website uses [Geist](public/licenses/geist.txt), [Newsreader](public/licenses/newsreader.txt) and [Lobe Icons](public/licenses/lobe-icons.txt).
