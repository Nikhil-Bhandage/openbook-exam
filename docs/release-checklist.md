# Release checklist

## Before pilot

- [ ] Apply `supabase/migrations/202611240001_pdf_library.sql`, `supabase/migrations/202611280001_exam_workflows.sql`, and `supabase/migrations/202611280002_course_sections.sql` in order in the intended Supabase project.
- [ ] Create test lecturer/student Auth accounts and matching `public.profiles` rows with unique usernames.
- [ ] Confirm the `exam-pdfs` bucket is private and the service-only key is configured in the backend host secrets.
- [ ] Deploy frontend and API on the same origin, proxy `/api` to the Node service, enable HTTPS, and confirm `/api/health`.
- [ ] Exercise enrollment, exam draft/publish, assigned student attempt, autosave, submission, grading, and results release with test accounts.
- [ ] Upload searchable and view-only PDFs. Verify search, versioning, viewer access, bookmarks, and cross-course/exam isolation.
- [ ] Configure and rehearse Supabase database and Storage backup/restore for the selected plan.
- [ ] Review the current [security notes](security-review.md) and institution's exam policies before inviting students.

## Verified in this checkout

- [x] Frontend lint, tests, and production build.
- [x] Backend TypeScript lint/build and PDF utility tests.
- [ ] Supabase migrations and live API workflow integration (target project is not connected to the available Supabase tool).
- [ ] Production hosting, HTTPS, and recovery rehearsal.
