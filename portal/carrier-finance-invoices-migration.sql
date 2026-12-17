-- Carrier-specific dispatch billing settings and immutable weekly invoice snapshots.
-- Applied to Supabase as carrier_finance_dispatch_invoices.

alter table public.carrier_branding
  add column if not exists logo_position jsonb not null default '{"zoom":1,"x":50,"y":50}'::jsonb;

create table if not exists public.carrier_billing_settings (
  carrier_user_id uuid primary key references public.carrier_profiles(user_id) on delete restrict,
  dispatch_fee_percent numeric(5,2) not null default 10.00 check (dispatch_fee_percent between 0 and 100),
  updated_at timestamptz not null default now()
);
alter table public.carrier_billing_settings enable row level security;
grant select,insert,update on public.carrier_billing_settings to authenticated;
drop policy if exists "Carrier billing settings are visible to authorized parties" on public.carrier_billing_settings;
create policy "Carrier billing settings are visible to authorized parties" on public.carrier_billing_settings
for select to authenticated using(carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(carrier_user_id));
drop policy if exists "Carrier or dispatcher manages billing settings" on public.carrier_billing_settings;
create policy "Carrier or dispatcher manages billing settings" on public.carrier_billing_settings
for insert to authenticated with check(carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(carrier_user_id));
drop policy if exists "Carrier or dispatcher updates billing settings" on public.carrier_billing_settings;
create policy "Carrier or dispatcher updates billing settings" on public.carrier_billing_settings
for update to authenticated using(carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(carrier_user_id))
with check(carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(carrier_user_id));

create table if not exists public.dispatch_invoices (
 id uuid primary key default gen_random_uuid(),
 invoice_number bigint generated always as identity unique,
 carrier_user_id uuid not null references public.carrier_profiles(user_id) on delete restrict,
 week_start date not null,
 week_end date not null,
 issued_at timestamptz not null default now(),
 due_date date not null default (current_date+7),
 fee_percent numeric(5,2) not null check(fee_percent between 0 and 100),
 total_revenue numeric(14,2) not null default 0,
 total_fee numeric(14,2) not null default 0,
 status text not null default 'issued' check(status in('issued','paid','void')),
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now(),
 constraint dispatch_invoices_week_monday check(extract(isodow from week_start)=1),
 constraint dispatch_invoices_week_range check(week_end=week_start+6),
 constraint dispatch_invoices_carrier_week_unique unique(carrier_user_id,week_start)
);
alter table public.dispatch_invoices enable row level security;
grant select,insert,update on public.dispatch_invoices to authenticated;
grant usage,select on sequence public.dispatch_invoices_invoice_number_seq to authenticated;
create index if not exists dispatch_invoices_carrier_week_idx on public.dispatch_invoices(carrier_user_id,week_start desc);
drop policy if exists "Authorized parties read dispatch invoices" on public.dispatch_invoices;
create policy "Authorized parties read dispatch invoices" on public.dispatch_invoices for select to authenticated
using(carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(carrier_user_id));
drop policy if exists "Dispatchers create dispatch invoices" on public.dispatch_invoices;
create policy "Dispatchers create dispatch invoices" on public.dispatch_invoices for insert to authenticated
with check(private.can_manage_carrier_loads(carrier_user_id) and created_by=(select auth.uid()));
drop policy if exists "Dispatchers update dispatch invoices" on public.dispatch_invoices;
create policy "Dispatchers update dispatch invoices" on public.dispatch_invoices for update to authenticated
using(private.can_manage_carrier_loads(carrier_user_id)) with check(private.can_manage_carrier_loads(carrier_user_id));

create table if not exists public.dispatch_invoice_lines (
 id uuid primary key default gen_random_uuid(),
 invoice_id uuid not null references public.dispatch_invoices(id) on delete restrict,
 load_id uuid not null references public.dispatch_loads(id) on delete restrict,
 delivery_date date not null,
 po_number text,
 pickup_state text,
 delivery_state text,
 lane text,
 revenue numeric(14,2) not null default 0,
 fee_percent numeric(5,2) not null,
 dispatch_fee numeric(14,2) not null default 0,
 created_at timestamptz not null default now(),
 constraint dispatch_invoice_lines_invoice_load_unique unique(invoice_id,load_id)
);
alter table public.dispatch_invoice_lines enable row level security;
grant select,insert on public.dispatch_invoice_lines to authenticated;
create index if not exists dispatch_invoice_lines_invoice_idx on public.dispatch_invoice_lines(invoice_id,delivery_date);
drop policy if exists "Authorized parties read dispatch invoice lines" on public.dispatch_invoice_lines;
create policy "Authorized parties read dispatch invoice lines" on public.dispatch_invoice_lines for select to authenticated
using(exists(select 1 from public.dispatch_invoices i where i.id=invoice_id and
 (i.carrier_user_id=(select auth.uid()) or private.can_manage_carrier_loads(i.carrier_user_id))));
drop policy if exists "Dispatchers create dispatch invoice lines" on public.dispatch_invoice_lines;
create policy "Dispatchers create dispatch invoice lines" on public.dispatch_invoice_lines for insert to authenticated
with check(exists(select 1 from public.dispatch_invoices i where i.id=invoice_id and private.can_manage_carrier_loads(i.carrier_user_id)));

create or replace function public.generate_dispatch_invoice(p_carrier_user_id uuid,p_week_start date)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare v_invoice_id uuid; v_fee numeric(5,2); v_revenue numeric(14,2); v_total_fee numeric(14,2);
begin
 if auth.uid() is null or not private.can_manage_carrier_loads(p_carrier_user_id) then raise exception 'You are not authorized to generate invoices for this carrier.'; end if;
 if p_week_start is null or extract(isodow from p_week_start)<>1 then raise exception 'Invoice week must begin on a Monday.'; end if;
 perform pg_advisory_xact_lock(hashtext(p_carrier_user_id::text),hashtext(p_week_start::text));
 select id into v_invoice_id from public.dispatch_invoices where carrier_user_id=p_carrier_user_id and week_start=p_week_start;
 if v_invoice_id is not null then return v_invoice_id; end if;
 select coalesce((select dispatch_fee_percent from public.carrier_billing_settings where carrier_user_id=p_carrier_user_id),10.00) into v_fee;
 with eligible as (
  select l.id,coalesce(d.appointment_date,(d.appointment_start at time zone 'UTC')::date) delivery_date,
   l.po_number,p.state pickup_state,d.state delivery_state,
   concat_ws(' → ',nullif(concat_ws(', ',p.city,p.state),''),nullif(concat_ws(', ',d.city,d.state),'')) lane,
   coalesce(f.carrier_pay,0)::numeric(14,2) revenue
  from public.dispatch_loads l
  left join public.dispatch_load_financials f on f.load_id=l.id
  left join lateral(select s.city,s.state from public.dispatch_load_stops s where s.load_id=l.id and s.stop_type='pickup' order by s.stop_order limit 1)p on true
  left join lateral(select s.city,s.state,s.appointment_date,s.appointment_start from public.dispatch_load_stops s where s.load_id=l.id and s.stop_type='delivery' order by s.stop_order desc limit 1)d on true
  where l.carrier_user_id=p_carrier_user_id and l.status='delivered'
   and coalesce(d.appointment_date,(d.appointment_start at time zone 'UTC')::date) between p_week_start and p_week_start+6
 )
 select coalesce(sum(revenue),0),coalesce(sum(round(revenue*v_fee/100,2)),0) into v_revenue,v_total_fee from eligible;
 if not exists(select 1 from public.dispatch_loads l join public.dispatch_load_stops d on d.load_id=l.id and d.stop_type='delivery'
  where l.carrier_user_id=p_carrier_user_id and l.status='delivered'
  and coalesce(d.appointment_date,(d.appointment_start at time zone 'UTC')::date) between p_week_start and p_week_start+6)
 then raise exception 'There are no delivered loads for this invoice week.'; end if;
 insert into public.dispatch_invoices(carrier_user_id,week_start,week_end,due_date,fee_percent,total_revenue,total_fee,created_by)
 values(p_carrier_user_id,p_week_start,p_week_start+6,current_date+7,v_fee,v_revenue,v_total_fee,auth.uid()) returning id into v_invoice_id;
 insert into public.dispatch_invoice_lines(invoice_id,load_id,delivery_date,po_number,pickup_state,delivery_state,lane,revenue,fee_percent,dispatch_fee)
 select v_invoice_id,e.id,e.delivery_date,e.po_number,e.pickup_state,e.delivery_state,e.lane,e.revenue,v_fee,round(e.revenue*v_fee/100,2)
 from (
  select l.id,coalesce(d.appointment_date,(d.appointment_start at time zone 'UTC')::date) delivery_date,
   l.po_number,p.state pickup_state,d.state delivery_state,
   concat_ws(' → ',nullif(concat_ws(', ',p.city,p.state),''),nullif(concat_ws(', ',d.city,d.state),'')) lane,
   coalesce(f.carrier_pay,0)::numeric(14,2) revenue
  from public.dispatch_loads l
  left join public.dispatch_load_financials f on f.load_id=l.id
  left join lateral(select s.city,s.state from public.dispatch_load_stops s where s.load_id=l.id and s.stop_type='pickup' order by s.stop_order limit 1)p on true
  left join lateral(select s.city,s.state,s.appointment_date,s.appointment_start from public.dispatch_load_stops s where s.load_id=l.id and s.stop_type='delivery' order by s.stop_order desc limit 1)d on true
  where l.carrier_user_id=p_carrier_user_id and l.status='delivered'
   and coalesce(d.appointment_date,(d.appointment_start at time zone 'UTC')::date) between p_week_start and p_week_start+6
 )e;
 return v_invoice_id;
end $$;
revoke all on function public.generate_dispatch_invoice(uuid,date) from public,anon;
grant execute on function public.generate_dispatch_invoice(uuid,date) to authenticated;

insert into public.carrier_billing_settings(carrier_user_id,dispatch_fee_percent)
values('b49fdaa5-7926-40f0-838c-724eaa7a93be'::uuid,10.00)
on conflict(carrier_user_id) do update set dispatch_fee_percent=excluded.dispatch_fee_percent,updated_at=now();
