-- Dispatcher company profile shown only to carriers assigned to that dispatcher.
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
grant select, insert, update on public.dispatcher_company_profiles to authenticated;

drop policy if exists "Dispatcher company profiles visible to authorized users" on public.dispatcher_company_profiles;
create policy "Dispatcher company profiles visible to authorized users"
on public.dispatcher_company_profiles for select to authenticated
using (
  dispatcher_user_id = (select auth.uid())
  or (select public.is_portal_admin())
  or exists (
    select 1 from public.dispatcher_carrier_assignments a
    where a.dispatcher_user_id = dispatcher_company_profiles.dispatcher_user_id
      and a.carrier_user_id = (select auth.uid())
  )
);

drop policy if exists "Platform admins manage dispatcher company profiles" on public.dispatcher_company_profiles;
create policy "Platform admins manage dispatcher company profiles"
on public.dispatcher_company_profiles for insert to authenticated
with check ((select public.is_portal_admin()));

drop policy if exists "Platform admins update dispatcher company profiles" on public.dispatcher_company_profiles;
create policy "Platform admins update dispatcher company profiles"
on public.dispatcher_company_profiles for update to authenticated
using ((select public.is_portal_admin()))
with check ((select public.is_portal_admin()));

-- Platform admins can inspect assignments from the owner carrier workspace.
drop policy if exists "Platform admins read dispatcher carrier assignments" on public.dispatcher_carrier_assignments;
create policy "Platform admins read dispatcher carrier assignments"
on public.dispatcher_carrier_assignments for select to authenticated
using ((select public.is_portal_admin()));

-- The platform owner can assign their own Tucker's Truckers profile to a carrier
-- without requiring a separate dispatcher login/role.
create or replace function private.assign_platform_owner_to_carrier(target_carrier_user_id uuid)
returns uuid language plpgsql security definer set search_path=''
as $
declare assignment_id uuid;
begin
 if not public.is_portal_admin() then raise exception 'Only the platform administrator can assign Tucker''s Truckers.'; end if;
 if not exists(select 1 from public.carrier_profiles c where c.user_id=target_carrier_user_id) then
  raise exception 'The selected carrier profile does not exist.';
 end if;
 insert into public.dispatcher_carrier_assignments(dispatcher_user_id,carrier_user_id,assigned_by)
 values((select auth.uid()),target_carrier_user_id,(select auth.uid()))
 on conflict(dispatcher_user_id,carrier_user_id) do update set assigned_by=(select auth.uid())
 returning id into assignment_id;
 return assignment_id;
end;
$;
revoke all on function private.assign_platform_owner_to_carrier(uuid) from public,anon;
grant execute on function private.assign_platform_owner_to_carrier(uuid) to authenticated;

create or replace function public.assign_platform_owner_to_carrier(target_carrier_user_id uuid)
returns uuid language sql security invoker set search_path=''
as $ select private.assign_platform_owner_to_carrier(target_carrier_user_id); $;
revoke all on function public.assign_platform_owner_to_carrier(uuid) from public,anon;
grant execute on function public.assign_platform_owner_to_carrier(uuid) to authenticated;

-- Carriers may read only their own dispatcher assignment; they cannot alter assignments.
grant select on public.dispatcher_carrier_assignments to authenticated;
drop policy if exists "Carriers read their dispatcher assignments" on public.dispatcher_carrier_assignments;
create policy "Carriers read their dispatcher assignments"
on public.dispatcher_carrier_assignments for select to authenticated
using (carrier_user_id = (select auth.uid()));

-- Dispatch fee is set by the assigned dispatcher or platform administrator, never by the carrier.
drop policy if exists "Carrier or dispatcher manages billing settings" on public.carrier_billing_settings;
drop policy if exists "Carrier or dispatcher updates billing settings" on public.carrier_billing_settings;
create policy "Dispatchers and admins insert billing settings"
on public.carrier_billing_settings for insert to authenticated
with check (private.can_manage_carrier_loads(carrier_user_id));
create policy "Dispatchers and admins update billing settings"
on public.carrier_billing_settings for update to authenticated
using (private.can_manage_carrier_loads(carrier_user_id))
with check (private.can_manage_carrier_loads(carrier_user_id));

