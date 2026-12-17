-- Existing production schema already includes carrier_billing_settings,
-- dispatch_invoices, dispatch_invoice_lines, and carrier_branding.logo_position.
-- Keep those established tables and invoice-number identity sequence; do not
-- create parallel billing or invoice tables.
--
-- Backfill the default 10% fee for existing carrier accounts without
-- overwriting any carrier-specific rate already saved.
insert into public.carrier_billing_settings (carrier_user_id, dispatch_fee_percent)
select cp.user_id, 10.00
from public.carrier_profiles cp
on conflict (carrier_user_id) do nothing;
