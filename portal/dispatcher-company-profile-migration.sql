-- Dispatcher company profile. Carriers receive only the values explicitly marked visible.
create table if not exists public.dispatcher_company_profiles (
  dispatcher_user_id uuid primary key references auth.users(id) on delete cascade,
  company_name text not null default 'Tucker''s Truckers LLC',
  contact_name text,
  phone text,
  email text,
  hide_company_name boolean not null default false,
  hide_contact_name boolean not null default false,
  hide_phone boolean not null default false,
  hide_email boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.dispatcher_company_profiles enable row level security;
revoke all on public.dispatcher_company_profiles from anon, authenticated;
grant select, insert, update on public.dispatcher_company_profiles to authenticated;

drop policy if exists "Dispatcher company profiles visible to authorized users" on public.dispatcher_company_profiles;
drop policy if exists "Platform admins manage dispatcher company profiles" on public.dispatcher_company_profiles;
drop policy if exists "Platform admins update dispatcher company profiles" on public.dispatcher_company_profiles;
drop policy if exists "Dispatcher company profile owner and admins read" on public.dispatcher_company_profiles;
create policy "Dispatcher company profile owner and admins read"
on public.dispatcher_company_profiles for select to authenticated
using (dispatcher_user_id = (select auth.uid()) or (select public.is_portal_admin()));

create policy "Platform admins insert dispatcher company profiles"
on public.dispatcher_company_profiles for insert to authenticated
with check ((select public.is_portal_admin()));

create policy "Platform admins update dispatcher company profiles"
on public.dispatcher_company_profiles for update to authenticated
using ((select public.is_portal_admin()))
with check ((select public.is_portal_admin()));

-- A non-updatable, filtered view is the only carrier-facing profile endpoint.
-- The view owner reads the base table, but the WHERE clause explicitly limits
-- rows to the signed-in dispatcher/admin or a carrier with an active assignment.
drop view if exists public.dispatcher_company_profiles_shared;
create view public.dispatcher_company_profiles_shared
with (security_barrier = true)
as
select
  p.dispatcher_user_id,
  case when not p.hide_company_name then p.company_name else null end as company_name,
  case when not p.hide_contact_name then p.contact_name else null end as contact_name,
  case when not p.hide_phone then p.phone else null end as phone,
  case when not p.hide_email then p.email else null end as email
from public.dispatcher_company_profiles p
where p.dispatcher_user_id = (select auth.uid())
   or (select public.is_portal_admin())
   or exists (
     select 1
     from public.dispatcher_carrier_assignments a
     where a.dispatcher_user_id = p.dispatcher_user_id
       and a.carrier_user_id = (select auth.uid())
   );

revoke all on public.dispatcher_company_profiles_shared from anon;
grant select on public.dispatcher_company_profiles_shared to authenticated;

-- Carriers can see only their own assignment; dispatchers and platform admins
-- retain their own assignment visibility.
grant select, insert, update on public.dispatcher_carrier_assignments to authenticated;
drop policy if exists "Carriers read their dispatcher assignments" on public.dispatcher_carrier_assignments;
create policy "Carriers read their dispatcher assignments"
on public.dispatcher_carrier_assignments for select to authenticated
using (carrier_user_id = (select auth.uid()));

drop policy if exists "Platform admins read dispatcher carrier assignments" on public.dispatcher_carrier_assignments;
create policy "Platform admins read dispatcher carrier assignments"
on public.dispatcher_carrier_assignments for select to authenticated
using ((select public.is_portal_admin()));

drop policy if exists "Platform admins insert dispatcher carrier assignments" on public.dispatcher_carrier_assignments;
create policy "Platform admins insert dispatcher carrier assignments"
on public.dispatcher_carrier_assignments for insert to authenticated
with check ((select public.is_portal_admin()) and dispatcher_user_id = (select auth.uid()) and assigned_by = (select auth.uid()));

drop policy if exists "Platform admins update dispatcher carrier assignments" on public.dispatcher_carrier_assignments;
create policy "Platform admins update dispatcher carrier assignments"
on public.dispatcher_carrier_assignments for update to authenticated
using ((select public.is_portal_admin()))
with check ((select public.is_portal_admin()) and dispatcher_user_id = (select auth.uid()) and assigned_by = (select auth.uid()));

create or replace function public.assign_platform_owner_to_carrier(target_carrier_user_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  assignment_id uuid;
begin
  if not public.is_portal_admin() then
    raise exception 'Only the platform administrator can assign Tucker''s Truckers.';
  end if;

  if not exists (
    select 1 from public.carrier_profiles c
    where c.user_id = target_carrier_user_id
  ) then
    raise exception 'The selected carrier profile does not exist.';
  end if;

  insert into public.dispatcher_carrier_assignments
    (dispatcher_user_id, carrier_user_id, assigned_by)
  values
    ((select auth.uid()), target_carrier_user_id, (select auth.uid()))
  on conflict (dispatcher_user_id, carrier_user_id)
  do update set assigned_by = (select auth.uid())
  returning id into assignment_id;

  return assignment_id;
end;
$function$;

revoke all on function public.assign_platform_owner_to_carrier(uuid) from public, anon;
grant execute on function public.assign_platform_owner_to_carrier(uuid) to authenticated;

-- The carrier can read their agreed rate, but only the assigned dispatcher or
-- platform admin can create or change it. Invoice history remains untouched.
drop policy if exists "Carrier or dispatcher manages billing settings" on public.carrier_billing_settings;
drop policy if exists "Carrier or dispatcher updates billing settings" on public.carrier_billing_settings;
drop policy if exists "Dispatchers and admins insert billing settings" on public.carrier_billing_settings;
drop policy if exists "Dispatchers and admins update billing settings" on public.carrier_billing_settings;

create policy "Dispatchers and admins insert billing settings"
on public.carrier_billing_settings for insert to authenticated
with check (private.can_manage_carrier_loads(carrier_user_id));

create policy "Dispatchers and admins update billing settings"
on public.carrier_billing_settings for update to authenticated
using (private.can_manage_carrier_loads(carrier_user_id))
with check (private.can_manage_carrier_loads(carrier_user_id));
