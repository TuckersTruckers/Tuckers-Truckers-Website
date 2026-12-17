-- Carrier-specific dispatch fees, immutable weekly invoice snapshots, and per-carrier logo placement.
-- This migration does not update or rewrite existing dispatch_loads.

create table if not exists public.carrier_dispatch_settings (
  carrier_user_id uuid primary key references public.carrier_profiles(user_id) on delete cascade,
  dispatch_fee_percent numeric(5,2) not null default 10.00
    check (dispatch_fee_percent >= 0 and dispatch_fee_percent <= 100),
  updated_at timestamptz not null default now()
);
alter table public.carrier_dispatch_settings enable row level security;
grant select, insert, update on public.carrier_dispatch_settings to authenticated;

drop policy if exists "Read authorized carrier dispatch settings" on public.carrier_dispatch_settings;
create policy "Read authorized carrier dispatch settings"
on public.carrier_dispatch_settings for select to authenticated
using (auth.uid() = carrier_user_id or (select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(carrier_user_id));

drop policy if exists "Carrier or admin inserts dispatch settings" on public.carrier_dispatch_settings;
create policy "Carrier or admin inserts dispatch settings"
on public.carrier_dispatch_settings for insert to authenticated
with check (auth.uid() = carrier_user_id or (select is_portal_admin()));

drop policy if exists "Carrier or admin updates dispatch settings" on public.carrier_dispatch_settings;
create policy "Carrier or admin updates dispatch settings"
on public.carrier_dispatch_settings for update to authenticated
using (auth.uid() = carrier_user_id or (select is_portal_admin()))
with check (auth.uid() = carrier_user_id or (select is_portal_admin()));

alter table public.carrier_branding
  add column if not exists desktop_zoom numeric(5,2) not null default 1.00,
  add column if not exists desktop_x numeric(5,2) not null default 50.00,
  add column if not exists desktop_y numeric(5,2) not null default 50.00,
  add column if not exists mobile_zoom numeric(5,2) not null default 1.00,
  add column if not exists mobile_x numeric(5,2) not null default 50.00,
  add column if not exists mobile_y numeric(5,2) not null default 50.00;

create table if not exists public.dispatch_invoices (
  id bigint generated always as identity primary key,
  invoice_number text generated always as (lpad(id::text, 6, '0')) stored unique,
  carrier_user_id uuid not null references public.carrier_profiles(user_id) on delete cascade,
  week_start date not null,
  week_end date not null,
  fee_percent numeric(5,2) not null check (fee_percent >= 0 and fee_percent <= 100),
  base_revenue numeric(12,2) not null default 0,
  dispatch_fee_total numeric(12,2) not null default 0,
  generated_by uuid not null,
  generated_at timestamptz not null default now(),
  constraint dispatch_invoices_week_order check (week_end >= week_start),
  constraint dispatch_invoices_carrier_week_unique unique (carrier_user_id, week_start, week_end)
);

create table if not exists public.dispatch_invoice_lines (
  id bigint generated always as identity primary key,
  invoice_id bigint not null references public.dispatch_invoices(id) on delete cascade,
  load_id uuid,
  delivery_date date,
  po_number text,
  pickup_state text,
  delivery_state text,
  base_revenue numeric(12,2) not null default 0,
  fee_percent numeric(5,2) not null check (fee_percent >= 0 and fee_percent <= 100),
  dispatch_fee numeric(12,2) not null default 0
);
create index if not exists dispatch_invoice_lines_invoice_id_idx
  on public.dispatch_invoice_lines(invoice_id);

alter table public.dispatch_invoices enable row level security;
alter table public.dispatch_invoice_lines enable row level security;
grant select, insert on public.dispatch_invoices to authenticated;
grant select, insert on public.dispatch_invoice_lines to authenticated;
grant usage, select on sequence public.dispatch_invoices_id_seq to authenticated;
grant usage, select on sequence public.dispatch_invoice_lines_id_seq to authenticated;

drop policy if exists "Read authorized dispatch invoices" on public.dispatch_invoices;
drop policy if exists "Read authorized dispatch invoices" on public.dispatch_invoices;
create policy "Read authorized dispatch invoices"
on public.dispatch_invoices for select to authenticated
using (auth.uid() = carrier_user_id or (select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(carrier_user_id));

drop policy if exists "Assigned dispatcher creates invoices" on public.dispatch_invoices;
drop policy if exists "Assigned dispatcher creates invoices" on public.dispatch_invoices;
create policy "Assigned dispatcher creates invoices"
on public.dispatch_invoices for insert to authenticated
with check ((select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(carrier_user_id));

drop policy if exists "Read authorized invoice lines" on public.dispatch_invoice_lines;
drop policy if exists "Read authorized invoice lines" on public.dispatch_invoice_lines;
create policy "Read authorized invoice lines"
on public.dispatch_invoice_lines for select to authenticated
using (exists (
  select 1 from public.dispatch_invoices i
  where i.id = invoice_id
    and (auth.uid() = i.carrier_user_id or (select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(i.carrier_user_id))
));

drop policy if exists "Assigned dispatcher creates invoice lines" on public.dispatch_invoice_lines;
drop policy if exists "Assigned dispatcher creates invoice lines" on public.dispatch_invoice_lines;
create policy "Assigned dispatcher creates invoice lines"
on public.dispatch_invoice_lines for insert to authenticated
with check (exists (
  select 1 from public.dispatch_invoices i
  where i.id = invoice_id
    and ((select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(i.carrier_user_id))
));

create or replace function public.generate_dispatch_invoice(
  p_carrier_user_id uuid,
  p_week_start date,
  p_week_end date
)
returns public.dispatch_invoices
language plpgsql
security invoker
set search_path = public, private
as $$
declare
  v_rate numeric(5,2);
  v_invoice public.dispatch_invoices;
  v_lock_key bigint;
begin
  if p_week_end < p_week_start then
    raise exception 'Invoice week end must be on or after week start';
  end if;
  if not ((select is_portal_admin()) or private.is_dispatcher_assigned_to_carrier(p_carrier_user_id)) then
    raise exception 'Not authorized to generate an invoice for this carrier';
  end if;

  v_lock_key := hashtextextended(p_carrier_user_id::text || ':' || p_week_start::text || ':' || p_week_end::text, 0);
  perform pg_advisory_xact_lock(v_lock_key);

  select coalesce(s.dispatch_fee_percent, 10.00)
    into v_rate
  from public.carrier_profiles cp
  left join public.carrier_dispatch_settings s on s.carrier_user_id = cp.user_id
  where cp.user_id = p_carrier_user_id;
  if not found then
    raise exception 'Carrier account not found';
  end if;

  select * into v_invoice
  from public.dispatch_invoices
  where carrier_user_id = p_carrier_user_id
    and week_start = p_week_start and week_end = p_week_end;
  if found then
    raise exception 'An invoice already exists for this carrier and week (%). Existing invoices are not recalculated.', v_invoice.invoice_number;
  end if;

  if not exists (
    select 1
    from public.dispatch_loads l
    join public.dispatch_load_financials f on f.load_id = l.id
    join lateral (
      select appointment_date
      from public.dispatch_load_stops
      where load_id = l.id and stop_type = 'delivery'
      order by stop_order desc limit 1
    ) d on true
    where l.carrier_user_id = p_carrier_user_id
      and l.status = 'delivered'
      and d.appointment_date between p_week_start and p_week_end
      and coalesce(f.carrier_pay, 0) > 0
  ) then
    raise exception 'There are no delivered loads with base pay in the selected week';
  end if;

  insert into public.dispatch_invoices (
    carrier_user_id, week_start, week_end, fee_percent, generated_by
  ) values (
    p_carrier_user_id, p_week_start, p_week_end, v_rate, auth.uid()
  ) returning * into v_invoice;

  insert into public.dispatch_invoice_lines (
    invoice_id, load_id, delivery_date, po_number, pickup_state, delivery_state,
    base_revenue, fee_percent, dispatch_fee
  )
  select
    v_invoice.id, l.id, d.appointment_date, l.po_number, p.state, d.state,
    f.carrier_pay, v_rate, round(f.carrier_pay * v_rate / 100, 2)
  from public.dispatch_loads l
  join public.dispatch_load_financials f on f.load_id = l.id
  left join lateral (
    select state
    from public.dispatch_load_stops
    where load_id = l.id and stop_type = 'pickup'
    order by stop_order limit 1
  ) p on true
  join lateral (
    select appointment_date, state
    from public.dispatch_load_stops
    where load_id = l.id and stop_type = 'delivery'
    order by stop_order desc limit 1
  ) d on true
  where l.carrier_user_id = p_carrier_user_id
    and l.status = 'delivered'
    and d.appointment_date between p_week_start and p_week_end
    and coalesce(f.carrier_pay, 0) > 0;

  update public.dispatch_invoices
  set base_revenue = coalesce((select sum(base_revenue) from public.dispatch_invoice_lines where invoice_id = v_invoice.id), 0),
      dispatch_fee_total = coalesce((select sum(dispatch_fee) from public.dispatch_invoice_lines where invoice_id = v_invoice.id), 0)
  where id = v_invoice.id
  returning * into v_invoice;

  return v_invoice;
end;
$$;
revoke all on function public.generate_dispatch_invoice(uuid, date, date) from public, anon;
grant execute on function public.generate_dispatch_invoice(uuid, date, date) to authenticated;
