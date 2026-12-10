BEGIN;

DO $$
DECLARE
  rep public.mr_profiles;
  area_manager public.mr_profiles;
  other_manager public.mr_profiles;
  zonal_manager public.mr_profiles;
  overdue_id uuid := gen_random_uuid();
  due_today_id uuid := gen_random_uuid();
  today_ist date := (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  SELECT * INTO STRICT rep FROM public.mr_profiles WHERE employee_code = 'DEV-MR-A1';
  SELECT * INTO STRICT area_manager FROM public.mr_profiles WHERE employee_code = 'DEV-ASM-A';
  SELECT * INTO STRICT other_manager FROM public.mr_profiles WHERE employee_code = 'DEV-ASM-B';
  SELECT * INTO STRICT zonal_manager FROM public.mr_profiles WHERE employee_code = 'DEV-ZSM';

  INSERT INTO public.call_reports (id, organization_id, mr_profile_id, original_note, status)
  VALUES
    (overdue_id, rep.organization_id, rep.id, 'Overdue follow-up fixture', 'draft'),
    (due_today_id, rep.organization_id, rep.id, 'Due today follow-up fixture', 'draft');

  UPDATE public.call_reports
  SET status = 'approved', doctor_id = 'DR-1001', call_date_only = today_ist - 2,
      product_ids = ARRAY['PR-201'], purpose = 'Fixture purpose', follow_up_action = 'Confirm with doctor',
      follow_up_due = CASE WHEN id = overdue_id THEN today_ist - 1 ELSE today_ist END,
      updated_by = rep.user_id
  WHERE id IN (overdue_id, due_today_id);

  IF has_function_privilege('authenticated', 'public.set_follow_up_done(uuid,uuid,boolean)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.set_follow_up_done(uuid,uuid,boolean)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.set_follow_up_done(uuid,uuid,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'The approval function must be callable only by the backend.';
  END IF;
  IF public.set_follow_up_done(overdue_id, rep.user_id, true)
    OR public.set_follow_up_done(overdue_id, other_manager.user_id, true)
    OR public.set_follow_up_done(overdue_id, zonal_manager.user_id, true)
    OR public.set_follow_up_done(due_today_id, area_manager.user_id, true) THEN
    RAISE EXCEPTION 'Unauthorized follow-up completion accepted.';
  END IF;
  BEGIN
    UPDATE public.call_reports SET follow_up_done = true, updated_by = rep.user_id WHERE id = overdue_id;
    RAISE EXCEPTION 'Direct update allowed the MR to complete their overdue follow-up.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  IF NOT public.set_follow_up_done(due_today_id, rep.user_id, true) THEN
    RAISE EXCEPTION 'MR could not complete a follow-up due today.';
  END IF;
  IF NOT public.set_follow_up_done(overdue_id, area_manager.user_id, true) THEN
    RAISE EXCEPTION 'Assigned ASM could not complete an overdue follow-up.';
  END IF;
  IF public.set_follow_up_done(overdue_id, area_manager.user_id, true)
    OR public.set_follow_up_done(overdue_id, area_manager.user_id, false)
    OR public.set_follow_up_done(overdue_id, rep.user_id, false) THEN
    RAISE EXCEPTION 'Duplicate completion or reopening of an escalated follow-up accepted.';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.report_edits
    WHERE report_id = overdue_id AND field = 'follow_up_done' AND actor_user_id = area_manager.user_id
  ) THEN
    RAISE EXCEPTION 'ASM completion was not audited.';
  END IF;
END $$;

ROLLBACK;
