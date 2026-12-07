-- OpenBook exam authoring, assignments, attempts, bookmarks, and grading.
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists api_id bigint generated always as identity;
update public.profiles p set username=split_part(u.email, '@', 1)
from auth.users u where u.id=p.id and (p.username is null or trim(p.username)='');
create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username)) where username is not null;
create unique index if not exists profiles_api_id_idx on public.profiles(api_id);
alter table public.courses add column if not exists api_id bigint generated always as identity;
create unique index if not exists courses_api_id_idx on public.courses(api_id);

create table if not exists public.exams (
  id bigint generated always as identity primary key,
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  draft jsonb not null,
  edit_number integer not null default 1,
  published_number integer,
  published jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists exams_course_idx on public.exams(course_id);

create table if not exists public.exam_assignments (
  exam_id bigint not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  primary key (exam_id, student_id)
);

create table if not exists public.exam_releases (
  exam_id bigint primary key references public.exams(id) on delete cascade,
  released_by uuid not null references public.profiles(id),
  released_at timestamptz not null default now()
);

create table if not exists public.attempts (
  id bigint generated always as identity primary key,
  exam_id bigint not null references public.exams(id) on delete restrict,
  student_id uuid not null references public.profiles(id) on delete restrict,
  deadline timestamptz not null,
  responses jsonb not null default '{}'::jsonb,
  scratchpad text not null default '',
  revision integer not null default 0,
  final_reason text check (final_reason in ('submitted','expired')),
  finalized_at timestamptz,
  score integer,
  created_at timestamptz not null default now(),
  unique(exam_id, student_id)
);

create table if not exists public.course_marks (
  student_id uuid not null references public.profiles(id) on delete cascade,
  document_id uuid not null references public.course_documents(id) on delete cascade,
  page integer not null check (page > 0),
  name text not null default '',
  pinned boolean not null default false,
  primary key(student_id, document_id, page)
);

create table if not exists public.exam_questions_index (
  id bigint generated always as identity primary key,
  exam_id bigint not null references public.exams(id) on delete cascade,
  position integer not null,
  stem text not null,
  options jsonb not null,
  correct integer not null,
  explanation text,
  topics text[] not null default '{}',
  objectives text[] not null default '{}',
  unique(exam_id, position)
);

create table if not exists public.document_pages (
  document_id uuid not null references public.course_documents(id) on delete cascade,
  page integer not null check(page > 0),
  text_content text not null,
  search_vector tsvector generated always as (to_tsvector('simple', text_content)) stored,
  primary key(document_id, page)
);
create index if not exists document_pages_text_idx on public.document_pages using gin (search_vector);

create or replace function public.publish_exam(
  p_exam_id bigint,
  p_expected_edit_number integer,
  p_student_ids uuid[]
)
returns public.exams
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_exam public.exams;
begin
  select * into current_exam from public.exams where id = p_exam_id for update;
  if not found then raise exception 'exam_not_found'; end if;
  if current_exam.edit_number <> p_expected_edit_number then raise exception 'draft_changed'; end if;
  if current_exam.published is not null and (current_exam.published->>'opens_at')::timestamptz <= now() then
    raise exception 'exam_frozen';
  end if;
  update public.exams
     set published_number = coalesce(current_exam.published_number, 0) + 1,
         published = current_exam.draft,
         updated_at = now()
   where id = p_exam_id
   returning * into current_exam;
  delete from public.exam_assignments where exam_id = p_exam_id;
  insert into public.exam_assignments (exam_id, student_id)
  select p_exam_id, ids.student_id from unnest(p_student_ids) as ids(student_id);
  return current_exam;
end;
$$;

alter table public.exams enable row level security;
alter table public.exam_assignments enable row level security;
alter table public.exam_releases enable row level security;
alter table public.attempts enable row level security;
alter table public.course_marks enable row level security;
alter table public.exam_questions_index enable row level security;
alter table public.document_pages enable row level security;
revoke all on public.exams, public.exam_assignments, public.exam_releases, public.attempts, public.course_marks, public.exam_questions_index, public.document_pages from anon, authenticated;
grant select, insert, update, delete on public.exams, public.exam_assignments, public.exam_releases, public.attempts, public.course_marks, public.exam_questions_index, public.document_pages to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke execute on function public.publish_exam(bigint, integer, uuid[]) from public, anon, authenticated;
grant execute on function public.publish_exam(bigint, integer, uuid[]) to service_role;

-- Extend course documents to the reference-library versioning contract.
alter table public.course_documents add column if not exists document_id bigint;
alter table public.course_documents add column if not exists api_id bigint generated always as identity;
alter table public.course_documents add column if not exists logical_document_id bigint generated always as identity;
alter table public.course_documents add column if not exists version_number integer not null default 1;
alter table public.course_documents add column if not exists folder text not null default 'General';
alter table public.course_documents add column if not exists topics text[] not null default '{}';
alter table public.course_documents add column if not exists page_count integer not null default 0;
alter table public.course_documents add column if not exists status text not null default 'view-only';
-- Numeric API identifiers keep the existing frontend route shape while UUIDs
-- remain the database and storage identifiers. Existing rows each become the
-- first version of their own logical document.
update public.course_documents set document_id=logical_document_id where document_id is null;
alter table public.course_documents alter column document_id set not null;
create unique index if not exists course_documents_api_id_idx on public.course_documents(api_id);
create index if not exists course_documents_document_idx on public.course_documents(document_id, version_number desc);

create or replace function public.set_course_document_group()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.document_id is null then new.document_id := new.logical_document_id; end if;
  return new;
end;
$$;
drop trigger if exists course_document_group_default on public.course_documents;
create trigger course_document_group_default before insert on public.course_documents
for each row execute function public.set_course_document_group();
