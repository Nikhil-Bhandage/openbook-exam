-- Run this migration in Supabase SQL Editor before starting the Node API.
-- The Node API uses a server-only secret key and performs authorization itself.

create type public.user_role as enum ('lecturer', 'student');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role public.user_role not null,
  display_name text not null check (char_length(trim(display_name)) between 1 and 120),
  created_at timestamptz not null default now()
);

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 200),
  lecturer_id uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index courses_lecturer_id_idx on public.courses(lecturer_id);

create table public.course_enrolments (
  course_id uuid not null references public.courses(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (course_id, student_id)
);
create index course_enrolments_student_id_idx on public.course_enrolments(student_id);

create table public.course_documents (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  original_filename text not null check (char_length(original_filename) between 1 and 255),
  storage_path text not null unique,
  byte_size bigint not null check (byte_size > 0 and byte_size <= 20971520),
  uploaded_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index course_documents_course_id_idx on public.course_documents(course_id, created_at desc);

create or replace function public.can_access_course(course_id uuid, requesting_user_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.courses c
    where c.id = can_access_course.course_id
      and c.lecturer_id = can_access_course.requesting_user_id
  ) or exists (
    select 1 from public.course_enrolments ce
    where ce.course_id = can_access_course.course_id
      and ce.student_id = can_access_course.requesting_user_id
  );
$$;

-- Keep database tables private from the browser Data API. The API's server-only
-- key is never included in the React app and bypasses RLS after its own checks.
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.course_enrolments enable row level security;
alter table public.course_documents enable row level security;
revoke all on public.profiles, public.courses, public.course_enrolments, public.course_documents from anon, authenticated;
revoke execute on function public.can_access_course(uuid, uuid) from public, anon, authenticated;
grant select, insert, update, delete on public.profiles, public.courses, public.course_enrolments, public.course_documents to service_role;
grant execute on function public.can_access_course(uuid, uuid) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exam-pdfs', 'exam-pdfs', false, 20971520, array['application/pdf'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
