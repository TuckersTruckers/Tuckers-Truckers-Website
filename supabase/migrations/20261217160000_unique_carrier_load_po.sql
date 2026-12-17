-- Broker PO numbers are the carrier-facing load reference and must be unique
-- within a carrier account. Keep the broker's exact PO text; UUIDs remain internal.
create unique index if not exists dispatch_loads_carrier_po_number_uidx
  on public.dispatch_loads (carrier_user_id, po_number)
  where po_number is not null and btrim(po_number) <> '';
