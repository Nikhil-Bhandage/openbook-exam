# Supabase setup

## First-time setup

1. In the Supabase dashboard, open **SQL Editor** and run `migrations/202611240001_pdf_library.sql`.
2. Run `migrations/202611280001_exam_workflows.sql` after the first migration succeeds.
3. Run `migrations/202611280002_course_sections.sql` after the exam workflow migration succeeds. Existing course enrolments start in Section A.
4. In **Authentication > Users**, create lecturer accounts that will sign in to the app. Students can use **Create a student account** on the sign-in page; the app creates their Auth user and profile with the `student` role.
5. For each lecturer account, copy the user's UUID and add a matching profile in SQL Editor:

```sql
insert into public.profiles (id, role, display_name, username)
values ('USER_UUID_HERE', 'lecturer', 'Lecturer name', 'lecturer');
```

Use a unique username. Do not run this with a real password in the query. Never create a lecturer profile for an untrusted user.

## Security model

- `exam-pdfs` is a private bucket; it has no public URLs.
- The Node API is the only code that uses `SUPABASE_SECRET_KEY`.
- The browser calls the Node API; it must never receive the server-only key.
- The API validates its HTTP-only session cookie, checks the role and course membership, and returns a view URL valid for 60 seconds.
- The React UI signs in with username/password. The API resolves the profile username to its Auth email, signs in with Supabase Auth, and sets an HTTP-only cookie with the Supabase access token.

Serve the frontend and proxy `/api` to the Node service on the same origin. The frontend uses relative `/api` URLs and does not support a separately hosted API origin without a proxy.

Exam references are selected by their numeric API version IDs in the published draft. Students can read those files only during an eligible pre-release window or while holding an active attempt.

## Optional demo cohort

Run the section migration first. Create a course in OpenBook and note its numeric course ID, then run the seeder from PowerShell:

```powershell
Set-Location backend
$env:OPENBOOK_SEED_DEMO_STUDENTS = '1'
npm.cmd run seed:demo -- --course-id 1
Remove-Item Env:OPENBOOK_SEED_DEMO_STUDENTS
```

Replace `1` with the course ID shown in the OpenBook URL. The script creates or refreshes synthetic Auth accounts and profiles, then enrolls ten students in each section. Usernames and demo passwords run from `student_01` through `student_40`, with each password matching its username. It prints the credentials after success. The synthetic accounts use confirmed `example.com` addresses and do not receive email. Their predictable passwords are for demos only; never use this cohort with real students or a production course.

The script requires the server-only `SUPABASE_SECRET_KEY` in `backend/.env` and refuses to run unless the explicit `OPENBOOK_SEED_DEMO_STUDENTS=1` confirmation is set. It preserves unrelated Auth accounts and aborts if a reserved demo email belongs to a non-demo user.
