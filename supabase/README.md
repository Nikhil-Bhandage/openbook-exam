# Supabase setup

## First-time setup

1. In the Supabase dashboard, open **SQL Editor** and run `migrations/202611240001_pdf_library.sql`.
2. Run `migrations/202611280001_exam_workflows.sql` after the first migration succeeds.
3. In **Authentication > Users**, create the lecturer and student accounts that will sign in to the app.
4. For each created user, copy the user's UUID and add a matching profile in SQL Editor:

```sql
insert into public.profiles (id, role, display_name, username)
values ('USER_UUID_HERE', 'lecturer', 'Lecturer name', 'lecturer');
```

Use `student` instead of `lecturer` for student accounts and choose a matching username. Do not run this with a real password in the query.

## Security model

- `exam-pdfs` is a private bucket; it has no public URLs.
- The Node API is the only code that uses `SUPABASE_SECRET_KEY`.
- The browser calls the Node API; it must never receive the server-only key.
- The API validates its HTTP-only session cookie, checks the role and course membership, and returns a view URL valid for 60 seconds.
- The React UI signs in with username/password. The API resolves the profile username to its Auth email, signs in with Supabase Auth, and sets an HTTP-only cookie with the Supabase access token.

Serve the frontend and proxy `/api` to the Node service on the same origin. The frontend uses relative `/api` URLs and does not support a separately hosted API origin without a proxy.

Exam references are selected by their numeric API version IDs in the published draft. Students can read those files only during an eligible pre-release window or while holding an active attempt.
