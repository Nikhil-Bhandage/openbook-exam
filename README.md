# openbook-exam

OpenBook is a computer-based open-book examination platform. The current backend is a Node.js and TypeScript API backed by Supabase.

## Current backend feature

The Node backend now provides the main lecturer and student examination flow:

- lecturers can create courses, enroll existing students by username, and author scheduled MCQ exams;
- lecturers can place each enrollee in Section A, B, C, or D and select everyone in a section when assigning an exam;
- exams validate and publish a frozen revision, enforce one attempt per assigned student, and support timed answer/scratchpad saves and submission;
- lecturers can review grades and performance, then release results after the exam closes and started attempts are finalized;
- lecturers can upload, version, and organize PDFs up to 20 MiB;
- PDFs are stored in the private Supabase Storage bucket `exam-pdfs`;
- uploaded files must be valid PDFs; the backend extracts page text and makes text-bearing PDFs searchable;
- documents are stored with course metadata in Supabase Postgres;
- only the owning lecturer or an assigned student with valid exam access can list documents or obtain a 60-second viewing URL;
- students can persist bookmarks and pins for permitted pages and see released feedback.

The React frontend calls the Node API using username/password login and the HTTP-only session cookie. Configure the allowed frontend origin in the backend environment.

## One-time Supabase setup

Follow [supabase/README.md](supabase/README.md). Run all three SQL migrations in order, then create lecturer/student Auth users and profiles with unique usernames.

For a demo course, the optional [demo cohort seeder](supabase/README.md#optional-demo-cohort) can create 40 synthetic students (`student_01`–`student_40`) and enroll 10 in each section. Their demo passwords match their usernames.

## Run the Node API locally

Install Node.js 24 LTS. From the repository root:

```powershell
Set-Location backend
Copy-Item .env.example .env
notepad .env
npm.cmd install
npm.cmd run dev
```

Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `backend/.env`. The secret key belongs only in this backend environment file; it must never be committed or passed to the frontend.

The health endpoint is `http://127.0.0.1:8000/api/health`.

In a second terminal, start the frontend:

```powershell
Set-Location frontend
npm.cmd install
npm.cmd run dev
```

Vite proxies `/api` to `http://127.0.0.1:8000` during local development.

## API routes

Protected browser routes use the `openbook_session` HTTP-only cookie set by `/api/login`.

| Route | Purpose |
| --- | --- |
| `POST /api/login`, `GET /api/me`, `POST /api/logout` | Cookie-based username/password sessions backed by Supabase Auth. |
| `GET/POST /api/courses` and `GET /api/courses/:id` | Course list/create and lecturer roster. |
| `POST /api/courses/:id/enroll` | Lecturer enrols a student by username. |
| `/api/lecturer/courses/:id/exams` | List and create course exams. |
| `/api/lecturer/exams/:id` | Read/save exam draft and publish a revision. |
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
