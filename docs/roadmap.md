# Development roadmap

The current implementation uses a React frontend, a Node.js/TypeScript API, and Supabase Auth, Postgres, and private Storage. The Python API and Docker deployment described in older phase notes have been removed; use the root [README](../README.md), [architecture](architecture.md), and [deployment guide](deployment.md) for current instructions.

| Workstream | Current state | Next verification gate |
| --- | --- | --- |
| Authentication and course management | Supabase Auth username login, role profiles, course creation, and student enrollment routes are implemented. | Apply the migrations and exercise lecturer/student access with test accounts. |
| Exams and results | Draft authoring, frozen publication, attempts, autosave, submission, grading, and results release are implemented. | Exercise the complete lifecycle against the configured Supabase project. |
| PDF references | Private upload, versioning, extraction, text search, signed viewing, organization, and bookmarks are implemented. | Verify a text PDF and scanned/view-only PDF, including authorization boundaries. |
| Deployment | Node API and static frontend can be deployed behind one origin with `/api` proxied to the API. | Configure host secrets, Supabase retention/backups, HTTPS, and health checks. |
| Optional AI assistance | Disabled in the current API. | Remains deferred until a provider and data handling are explicitly selected. |
