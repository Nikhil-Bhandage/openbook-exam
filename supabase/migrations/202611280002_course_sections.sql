-- Add course-scoped student sections for lecturer enrollment and exam assignment.
alter table public.course_enrolments
  add column if not exists section text not null default 'A';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'course_enrolments_section_check'
      and conrelid = 'public.course_enrolments'::regclass
  ) then
    alter table public.course_enrolments
      add constraint course_enrolments_section_check
      check (section in ('A', 'B', 'C', 'D'));
  end if;
end;
$$;
