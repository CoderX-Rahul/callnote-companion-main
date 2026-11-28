-- The table's existing RLS and service_role grants apply to these columns.
ALTER TABLE public.ai_draft_requests
  ADD COLUMN error_code text,
  ADD COLUMN model_used text;
