# Milestone 3 · Plan sets and sheet index

Open a project and select **Plan Sets**. Upload one or more PDFs up to 100 MB and 200 pages per PDF. The app saves the upload in 4 MiB parts. If a transfer or indexing request fails, **Try again** continues using the parts already accepted. After reloading, choosing the same file restores upload progress in the same browser. The database keeps one plan file and sheet index for identical PDF bytes within each project.

The sheet index records page dimensions, page number, and title-block text evidence. Explicit sheet number, title, and floor labels prefill the review. The index also reads separate title labels, standalone sheet numbers, and supported multiline titles in the right title block. The floor range from a title describes its stated scope, which can differ from the views drawn on that page. Pages without extractable or unambiguous title-block labels leave those fields blank; this milestone does not OCR scanned pages. Review and save each sheet. To create a linked drafting floor, set the purpose to **Floor plan** and enter its name. Floor calibration is the following milestone.

## Replit setup

Create a private App Storage bucket for WPR Drafting and set its ID in `PLAN_STORAGE_BUCKET_ID`. Grant the WPR Drafting app access to that bucket. Apply migration `0003_plan_sets.sql` through the existing startup migration command. Originals, staged parts and cached page PNGs use private object storage. Keep PDF and preview access behind the app's project-membership checks. The live app does not have this bucket configured yet.

## Acceptance

CI uses a disposable PostgreSQL database and an in-memory storage fixture. It indexes every sheet of a generated 50-page PDF, interrupts the second upload part and resumes, verifies deduplication, tests an authenticated PNG preview, and checks that a reviewed floor-plan sheet creates one linked floor. Playwright exercises the plan screen at 1440 px and 390 px.
