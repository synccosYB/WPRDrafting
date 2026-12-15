# Milestone 1 · Foundation

| Priority | Deliverable | Acceptance |
| --- | --- | --- |
| 1 | Initialize the standalone repository and enable Node 22, strict TypeScript, lint and GitHub Actions | Each PR runs lint, type checking, unit tests, build, migrations, PostgreSQL integration and Chromium smoke tests. |
| 2 | Set up the Replit workspace, PostgreSQL, App Storage and deployment secrets | Configure a dedicated WPR Drafting app on Autoscale for the initial release. Record the storage backend decision and use Replit Secrets for credentials. |
| 3 | Implement and test the calibration and revision core | Exercise both scale methods, both Y directions, an independent test point and round trips within 0.1 mm. Recalibration and unlinking preserve saved world coordinates. |
| 4 | Connect the revision persistence foundation | Apply numbered migrations on a clean PostgreSQL database. Verify concurrent save conflicts, retry receipts, transaction rollback and immutable history. |
| 5 | Publish and verify the exact release | Run the checks against the published app at 1440 px and 390 px. Verify `/health/ready` returns the release commit and a ready database. |

`src/domain` holds pure drawing rules. `apps/api` contains the Fastify server, Drizzle schema, PostgreSQL migrations and tests. `apps/web` holds the React/Vite entry point. `e2e` holds Playwright smoke tests.

## Deployment configuration

Set Node 22, run `npm ci && npm run build`, apply `npm run db:migrate` against the deployment database, and start with `npm start`. Pass the published checkout SHA as `RELEASE_COMMIT`. The server binds to `0.0.0.0` and uses `PORT` (default 3000).

The Replit deployment uses the repository's numbered SQL migrations on startup. The migration lock serializes startup across instances. Replit-managed schema migrations are disabled so production applies the same SQL, including triggers, as local and CI databases.

Move to a Reserved VM before enabling the in-process AI worker, which needs to run while the web app is idle.

Set the platform-provided `DATABASE_URL`. Reserve `SESSION_SECRET` for sign-in and `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` and storage credentials for their corresponding integrations. Foundation readiness checks the migrated database and reports storage and worker as pending. Enable checks when those services have app integrations.

## Implementation decisions

- PDF sheet units are points. A printed scale starts unconfirmed. World points are normalized to 0.01 mm, and rotation and Y direction are recorded in the transform.
- A revision saves its world geometry and mapping independently. A mapping change clears inherited calibration when the next revision is created. The sheet index milestone will add the plan-sheet relation and mapping workflow.
- The database serializes saves per floor. Each actor and request ID has one receipt, committed with the revision. The same request returns its original result after later saves. Reusing its ID with different changes fails.
- Revision persistence is an internal service. Expose save routes when sign-in and project membership enforcement are in place. Sign-in and the usable project shell are milestone 2.
