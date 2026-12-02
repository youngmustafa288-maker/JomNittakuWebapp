-- Records which version of the Terms and Privacy Policy each account agreed to.
-- The app asks a coach to agree when there is no row for the current version
-- (LEGAL_VERSION in src/legacy-app.js).

create table if not exists public.legal_acceptances (
  user_id uuid not null references auth.users(id) on delete cascade,
  version text not null,
  accepted_at timestamptz not null default now(),
  primary key (user_id, version)
);

alter table public.legal_acceptances enable row level security;

drop policy if exists legal_acceptances_select_own on public.legal_acceptances;
create policy legal_acceptances_select_own on public.legal_acceptances
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists legal_acceptances_insert_own on public.legal_acceptances;
create policy legal_acceptances_insert_own on public.legal_acceptances
  for insert to authenticated
  with check (user_id = (select auth.uid()));

revoke all on public.legal_acceptances from anon;
grant select, insert on public.legal_acceptances to authenticated;
