# Security notes

This page describes the current Node/Supabase implementation. It is an implementation summary, not an independent security audit.

- The browser receives only an HTTP-only, SameSite Strict session cookie; the server-only Supabase secret stays in the API environment.
- The API validates each session with Supabase Auth and checks role, course ownership, student enrollment, exam assignment, attempt state, and result release before serving protected records.
- API responses are marked `Cache-Control: no-store`. State-changing requests require the `X-OpenBook-Request: 1` header and pass origin checks.
- PDFs use a private Supabase Storage bucket. The API checks file signatures and size, extracts bounded page text, and issues short-lived signed URLs only after authorization.
- Postgres tables enable RLS and revoke browser-role grants; the API uses the service key after performing its own authorization checks.
- Optional AI assistance is disabled. The browser export setting controls UI behavior and cannot prevent screenshots or copying visible content.

Before a real cohort uses the system, apply the migrations in a test project, verify lecturer/student isolation and PDF access, configure HTTPS and host secrets, and establish Supabase data/storage backups. The local test suite does not replace those integration and operational checks.
