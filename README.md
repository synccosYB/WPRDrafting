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
