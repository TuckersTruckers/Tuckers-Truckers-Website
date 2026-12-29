-- Invoice editing and deletion permissions for dispatcher-managed carriers.
-- Invoice numbers remain sequence-backed and are never reused after deletion.

drop policy if exists "Dispatchers update dispatch invoice lines" on public.dispatch_invoice_lines;
create policy "Dispatchers update dispatch invoice lines"
on public.dispatch_invoice_lines for update to authenticated
using (exists (
  select 1 from public.dispatch_invoices i
  where i.id = dispatch_invoice_lines.invoice_id
    and private.can_manage_carrier_loads(i.carrier_user_id)
))
with check (exists (
  select 1 from public.dispatch_invoices i
  where i.id = dispatch_invoice_lines.invoice_id
    and private.can_manage_carrier_loads(i.carrier_user_id)
));

drop policy if exists "Dispatchers delete dispatch invoice lines" on public.dispatch_invoice_lines;
create policy "Dispatchers delete dispatch invoice lines"
on public.dispatch_invoice_lines for delete to authenticated
using (exists (
  select 1 from public.dispatch_invoices i
  where i.id = dispatch_invoice_lines.invoice_id
    and private.can_manage_carrier_loads(i.carrier_user_id)
));

drop policy if exists "Dispatchers delete dispatch invoices" on public.dispatch_invoices;
create policy "Dispatchers delete dispatch invoices"
on public.dispatch_invoices for delete to authenticated
using (private.can_manage_carrier_loads(carrier_user_id));

create or replace function public.update_dispatch_invoice(
  p_invoice_id uuid,
  p_due_date date,
  p_status text,
  p_lines jsonb
) returns void
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_carrier_user_id uuid;
  v_expected integer;
  v_received integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  select carrier_user_id into v_carrier_user_id
  from public.dispatch_invoices where id = p_invoice_id;
  if v_carrier_user_id is null or not private.can_manage_carrier_loads(v_carrier_user_id) then
    raise exception 'You are not authorized to edit this invoice.';
  end if;
  if p_status not in ('issued','paid','void') then
    raise exception 'Invoice status must be Issued, Paid, or Void.';
  end if;
  if jsonb_typeof(coalesce(p_lines,'[]'::jsonb)) <> 'array' then
    raise exception 'Invoice lines must be supplied as an array.';
  end if;

  select count(*) into v_expected
  from public.dispatch_invoice_lines where invoice_id = p_invoice_id;
  select count(*) into v_received
  from jsonb_to_recordset(coalesce(p_lines,'[]'::jsonb)) as x(id uuid, revenue numeric, fee_percent numeric);
  if v_expected <> v_received then
    raise exception 'The invoice line list changed. Reload the invoice and try again.';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(coalesce(p_lines,'[]'::jsonb)) as x(id uuid, revenue numeric, fee_percent numeric)
    left join public.dispatch_invoice_lines l on l.id = x.id and l.invoice_id = p_invoice_id
    where l.id is null or x.revenue is null or x.revenue < 0
       or x.fee_percent is null or x.fee_percent < 0 or x.fee_percent > 100
  ) then
    raise exception 'Invoice line values are invalid or do not belong to this invoice.';
  end if;

  update public.dispatch_invoice_lines l
  set revenue = x.revenue,
      fee_percent = x.fee_percent,
      dispatch_fee = round(x.revenue * x.fee_percent / 100, 2)
  from jsonb_to_recordset(coalesce(p_lines,'[]'::jsonb)) as x(id uuid, revenue numeric, fee_percent numeric)
  where l.id = x.id and l.invoice_id = p_invoice_id;

  update public.dispatch_invoices i
  set due_date = p_due_date,
      status = p_status,
      total_revenue = coalesce((select sum(l.revenue) from public.dispatch_invoice_lines l where l.invoice_id = p_invoice_id),0),
      total_fee = coalesce((select sum(l.dispatch_fee) from public.dispatch_invoice_lines l where l.invoice_id = p_invoice_id),0),
      fee_percent = coalesce((select min(l.fee_percent) from public.dispatch_invoice_lines l where l.invoice_id = p_invoice_id),i.fee_percent)
  where i.id = p_invoice_id;
end;
$function$;

create or replace function public.delete_dispatch_invoice(p_invoice_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_carrier_user_id uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  select carrier_user_id,status into v_carrier_user_id,v_status
  from public.dispatch_invoices where id = p_invoice_id;
  if v_carrier_user_id is null or not private.can_manage_carrier_loads(v_carrier_user_id) then
    raise exception 'You are not authorized to delete this invoice.';
  end if;
  if v_status = 'paid' then
    raise exception 'Paid invoices cannot be deleted. Void the invoice instead.';
  end if;
  delete from public.dispatch_invoice_lines where invoice_id = p_invoice_id;
  delete from public.dispatch_invoices where id = p_invoice_id;
end;
$function$;

revoke all on function public.update_dispatch_invoice(uuid,date,text,jsonb) from public, anon;
grant execute on function public.update_dispatch_invoice(uuid,date,text,jsonb) to authenticated;
revoke all on function public.delete_dispatch_invoice(uuid) from public, anon;
grant execute on function public.delete_dispatch_invoice(uuid) to authenticated;
