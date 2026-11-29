# Deployment

The backend is a Node.js 24 service connected to Supabase. The frontend calls `/api` with relative URLs, so deploy the frontend and API behind one origin and reverse-proxy `/api` to the Node service. Set `FRONTEND_ORIGIN` to that frontend origin.

## Backend environment

Set these values in the host's secret configuration, not in source control:

- `PORT` and `HOST` for the listener (`0.0.0.0` is needed in containers/managed hosts).
- `FRONTEND_ORIGIN` to the deployed frontend origin.
- `SUPABASE_URL` to the Supabase project URL.
- `SUPABASE_SECRET_KEY` to the server-only Supabase secret key.
- `GEMINI_API_KEY` (optional) to enable lecturer question generation. Check Google's current free-tier limits and pricing; keep the key on the backend only.
- `GEMINI_MODEL` (optional) to choose an API-supported model; defaults to `gemini-3.5-flash-lite`.
- `PDF_MAX_BYTES` to the upload size limit (default: 20 MiB).

Install production dependencies with `npm ci --omit=dev`, build with `npm run build`, and start with `npm start` from `backend/`. Configure the host health check to call `/api/health`. Students can create their own accounts; lecturers must still enroll them in a course and section. Lecturer profiles must be provisioned by the institution.

## Supabase

Apply all SQL files in `supabase/migrations` in order. Confirm that `exam-pdfs` is private, Auth email/password is enabled, and the production service key is available only to the backend. Provision lecturer Auth users and matching `public.profiles` rows as described in [Supabase setup](../supabase/README.md); student profiles are created by the app's student signup flow.

## Release checks

Run the frontend and backend lint, test, and build commands from the root [README](../README.md#verification). Verify login, course enrollment, PDF upload/search/view authorization, exam publish, answer autosave, submission, and results release using test accounts before exposing the service to students. Back up Supabase data and storage using the project's Supabase plan and retention settings.
