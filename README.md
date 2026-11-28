# openbook-exam

OpenBook is a computer-based open-book examination platform. The current backend is a Node.js and TypeScript API backed by Supabase.

## Current backend feature

The Node backend now provides the main lecturer and student examination flow:

- lecturers can create courses, enroll students by username, and author MCQ, numerical, and written questions;
- lecturers can place each enrollee in Section A, B, C, or D and select everyone in a section when assigning an exam;
- exams validate and publish a frozen revision, enforce one attempt per assigned student, and support timed answer/scratchpad saves and submission;
- MCQs are auto-graded; lecturers manually score numerical/written answers, then release results after all started attempts are finalized and graded;
- students can create student-only accounts; lecturers enroll them into courses and Sections A–D;
- lecturers can generate real-world application-question drafts with Gemini when a server-side API key is configured, then review and save them manually;
- lecturers can upload, version, and organize PDFs up to 20 MiB;
- PDFs are stored in the private Supabase Storage bucket `exam-pdfs`;
- uploaded files must be valid PDFs; the backend extracts page text and makes text-bearing PDFs searchable;
- documents are stored with course metadata in Supabase Postgres;
- only the owning lecturer or an assigned student with valid exam access can list documents or obtain a 60-second viewing URL;
- students can persist bookmarks and pins for permitted pages and see released feedback.

The React frontend calls the Node API using username/password login and the HTTP-only session cookie. Configure the allowed frontend origin in the backend environment.

## One-time Supabase setup

Follow [supabase/README.md](supabase/README.md). Run all SQL migrations in order, create lecturer Auth users and profiles with unique usernames, and use the sign-in page to create student accounts.

For a demo course, the optional [demo cohort seeder](supabase/README.md#optional-demo-cohort) can create 40 synthetic students (`student_01`–`student_40`) and enroll 10 in each section. Their demo passwords match their usernames.

## Run the app locally

Install Node.js 24 LTS. From the repository root:

```powershell
Set-Location backend
Copy-Item .env.example .env
notepad .env
npm.cmd install
Set-Location ..\frontend
npm.cmd install
Set-Location ..\backend
npm.cmd run dev
```

Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `backend/.env`. To enable AI question generation, add your Gemini API key as `GEMINI_API_KEY` and optionally choose a model with `GEMINI_MODEL`. Check Google's current free-tier limits and pricing. Secrets belong only in the backend environment and must never be committed or passed to the frontend. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/app/apikey).

The `npm.cmd run dev` command prints the frontend URL and starts the API on `http://127.0.0.1:8000`. Before starting, it stops processes listening on frontend port `5173` and the configured backend port (default `8000`) so those ports are available for this app. Press **Ctrl+C** to stop both servers. The API health endpoint is `http://127.0.0.1:8000/api/health`.

## API routes

Protected browser routes use the `openbook_session` HTTP-only cookie set by `/api/login`.

| Route | Purpose |
| --- | --- |
| `POST /api/login`, `GET /api/me`, `POST /api/logout` | Cookie-based username/password sessions backed by Supabase Auth. |
| `POST /api/register` | Create a student account. Lecturer roles are not offered through public signup. |
| `GET/POST /api/courses` and `GET /api/courses/:id` | Course list/create and lecturer roster. |
| `POST /api/courses/:id/enroll` | Lecturer enrols a student by username. |
| `/api/lecturer/courses/:id/exams` | List and create course exams. |
| `/api/lecturer/exams/:id` | Read/save exam draft, delete drafts or published exams without attempts, and publish a revision. |
| `/api/student/exams` and `/api/student/exams/:id` | Assigned exam list and details. |
| `/api/student/exams/:id/attempt` | Start/resume, save answers and scratchpad, submit. |
| `/api/lecturer/courses/:id/references` | Upload, organize, list, and preview course PDFs. |
| `/api/student/exams/:id/references` | Search/read permitted PDFs and manage bookmarks. |
| `/api/lecturer/exams/:id/results` | Review attempts, performance, and release results. |
| `GET /api/health` | Checks the API and Supabase connection. |

## Verification

```powershell
Set-Location backend
npm.cmd run lint
npm.cmd test
npm.cmd run build
Set-Location ..\frontend
npm.cmd run lint
npm.cmd test
npm.cmd run build
```
