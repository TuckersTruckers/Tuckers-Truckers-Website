-- Grant authenticated portal sessions permission to query accessorial rows.
-- The existing SELECT RLS policy remains the row-level authorization boundary.
grant select on table public.dispatch_load_accessorials to authenticated;
