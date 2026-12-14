# Project rules
- Remove publisher furniture before Readability and clean structural paragraphs afterward; preserve actual reporting and avoid arbitrary body truncation.
- Firestore is an additive mirror of newly fetched articles only, with create-only writes and a persistent retry queue; never import old archives or replace admin data.
- News and market data have two paths: the Cloud cron/tables (admin, archive) and the free GitHub Action JSON in /data that the site reads directly; the GitHub path must never depend on Cloud being awake, because the free Cloud allowance can pause the backend.
- Share source URL normalization and enablement rules between ingestion and regression tests so admin changes reach the same fetch path.
- Keep official brand media in asset pointers and generate Hosting-local copies during deployment because Firebase does not serve Lovable's host-relative asset gateway.- Full article bodies from the free fetcher live in data/<LANG>/content/<fingerprint>.json as text[]/images[] (loaded by the article page for "rss-" ids) so homepage feed JSON stays small.
- Firestore (project iram24, free Spark plan) is the primary database: the site imports `supabase` from `@/lib/dataClient`, a Supabase-compatible layer over Firestore; `VITE_DATA_BACKEND=supabase` rolls back. Why: one free database without rewriting every screen.
- Firestore queries must not need composite indexes (the service account cannot create them): filter on one field server-side, finish in the browser.
- Uploaded media is stored as small data URLs in the Firestore `media` collection, because Firebase Storage needs the paid plan.
