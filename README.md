# WPR Drafting

WPR Drafting is a standalone application for drafting against calibrated plan sheets. See the [foundation milestone](docs/foundation.md) for the implementation order and release checks.

See [Sign-in and project shell](docs/sign-in.md) for identity and mail configuration.

## Run the foundation locally

Use Node 22 and a disposable PostgreSQL database. Set `DATABASE_URL` to that database, `SESSION_SECRET` to a random secret of at least 32 characters, and `RELEASE_COMMIT` to the Git SHA for the build you are testing.

```sh
npm ci
npm run db:migrate
npm run build
npm start
```

Fastify serves the React entry point at `/`. `/health` checks the process and `/health/ready` reports the release SHA and database readiness.

## Verify

```sh
npm run lint
npm run typecheck
npm test
npm run test:integration
npx playwright install chromium
npm run test:e2e
```

The integration suite writes fixtures to the configured database. Use a separate database from all app environments.

## AI Drafting

In production, set `AI_API_KEY` and `AI_MODEL` for OpenAI fixture detection. Add up to two different, comma-separated OpenAI vision models in `AI_REVIEW_MODELS` to cross-check each submitted plan. The worker compares independently reported locations, flags conflicting or missing evidence, and leaves every suggestion for human review.

Completed analyses are priced at the combined OpenAI model usage cost plus 30%, based on the published Standard rates and the reported input, cache and output token counts for each pass. The rate schedule lives in `apps/api/src/ai-pricing.ts`. Update it when adding a billable model or when provider prices change. Failed or incomplete cross-checks are free. Completed runs without verifiable pricing or usage show no recorded charge, and previous analyses are not repriced. AI Usage records charges in the app without collecting payments.
