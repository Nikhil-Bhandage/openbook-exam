-- Keep fullscreen exits distinct from hidden-tab switches in lecturer reports.
alter table public.exam_tab_switch_events
  add column event_type text not null default 'tab_switch';

alter table public.exam_tab_switch_events
  add constraint exam_tab_switch_events_event_type_check
  check (event_type in ('tab_switch', 'fullscreen_exit'));
