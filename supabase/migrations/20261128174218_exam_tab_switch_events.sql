-- Record when a student leaves an active exam tab. This is a monitoring signal,
-- not proof of misconduct: browsers also hide tabs when users switch apps.
create table public.exam_tab_switch_events (
  id bigint generated always as identity primary key,
  exam_id bigint not null references public.exams(id) on delete cascade,
  attempt_id bigint not null references public.attempts(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  occurred_at timestamptz not null default now()
);

create index exam_tab_switch_events_exam_time_idx
  on public.exam_tab_switch_events(exam_id, occurred_at desc);

alter table public.exam_tab_switch_events enable row level security;
revoke all on public.exam_tab_switch_events from anon, authenticated;
grant select, insert, delete on public.exam_tab_switch_events to service_role;
grant usage, select on sequence public.exam_tab_switch_events_id_seq to service_role;
