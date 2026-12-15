# Milestone 2 · Sign-in and project shell

Set a random `SESSION_SECRET` of at least 32 characters, a separate random `SETUP_TOKEN`, and the deployment's HTTPS `APP_ORIGIN`. Apply the numbered migrations before launch. Visit `/setup` to create the first administrator, then remove the setup token from deployment secrets.

Set `RESEND_API_KEY` and `MAIL_FROM` using a verified sender for invitation and reset mail. One-time links open the set-password screen. Invite links last 24 hours and reset links last 30 minutes. A password change ends existing sessions and invalidates other links issued before the change.

Administrators can create projects, assign active users, and manage roles and review permissions. The server checks project membership on list and detail requests. The administrator role does not implicitly grant drawing review permission. Permission and role changes are visible on the next request and recorded with the actor and old and new values.

## Acceptance

- Bootstrap the first administrator, invite a QA drafter, accept the invite and sign in.
- Assign the drafter to one QA project and leave them off a second project. Check the project list and direct navigation.
- Repeat at 1440 px and 390 px. Verify role changes and sign-out with the same session.
- Use a disposable PostgreSQL server for CI. The integration test creates an isolated database and substitutes a mailbox fixture. The deployed mail check requires the verified sender and a QA recipient.
