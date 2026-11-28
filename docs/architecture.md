# Architecture

OpenBook uses a React and TypeScript browser app, a Node.js 24 and TypeScript API built with Fastify, and Supabase for Postgres, Auth, and private PDF Storage. The API owns authorization and access to the Supabase service key. The browser never receives that key.

## Request flow

The frontend submits username/password to `POST /api/login`. The API resolves usernames to Supabase Auth emails, signs in with Supabase, and stores the access token in an HTTP-only, SameSite Strict cookie. Protected routes validate that token with Supabase Auth and load the caller's profile and role. Mutations require the OpenBook request header and pass origin checks.

The database stores UUID identities and relationships. Numeric `api_id` values are exposed where the existing frontend expects numeric IDs. Every exam and reference route checks course ownership, enrolment, assignment, attempt state, or result release before returning data.

## Exams

Lecturers create courses, enroll students into course sections A–D, and create drafts. They can assign individuals or select a whole section, then publish a validated frozen revision. Publishing and assignment creation use a database function so both changes commit atomically. Students can start or resume their assigned attempt, save answers and scratchpad notes, and submit before the server-enforced deadline. The API finalizes expired attempts and calculates objective MCQ scores. Lecturers can inspect results and release feedback after the exam closes and attempts are finalized.

## PDF references

Lecturers upload versioned PDFs up to the configured size limit to the private `exam-pdfs` bucket. The API verifies the PDF, extracts page text, and stores page-level search content. Only the owning lecturer or an eligible assigned student can search, list, or request a short-lived signed viewing URL. Students can save page bookmarks and pins against authorized references.

## Supabase security

Apply SQL migrations in order from `supabase/migrations`. Database tables have row-level security enabled and are restricted to the server-side service role; authorization is enforced in the API. Keep `SUPABASE_SECRET_KEY` only in the backend environment. Keep the bucket private and do not add public read policies. See [Supabase setup](../supabase/README.md).

## Local development

Run the React development server and the Node API separately. Configure `FRONTEND_ORIGIN`, `SUPABASE_URL`, and `SUPABASE_SECRET_KEY` in `backend/.env`. The API is available at `http://127.0.0.1:8000`; the frontend is served by Vite on port 5173 by default.
