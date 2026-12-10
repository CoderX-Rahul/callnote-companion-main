CREATE FUNCTION public.enforce_overdue_follow_up_approver() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.follow_up_due < (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
    AND EXISTS (
      SELECT 1
      FROM public.mr_profiles AS owner
      WHERE owner.id = OLD.mr_profile_id
        AND owner.organization_id = OLD.organization_id
        AND owner.role = 'mr'
        AND (
          NOT NEW.follow_up_done OR NOT EXISTS (
            SELECT 1
            FROM public.mr_profiles AS manager
            WHERE manager.id = owner.reports_to
              AND manager.organization_id = owner.organization_id
              AND manager.role = 'asm'
              AND manager.active
              AND manager.user_id = NEW.updated_by
          )
        )
    ) THEN
    RAISE EXCEPTION 'Only the assigned area sales manager can confirm an overdue MR follow-up.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_overdue_follow_up_approver
BEFORE UPDATE OF follow_up_done ON public.call_reports
FOR EACH ROW WHEN (OLD.follow_up_done IS DISTINCT FROM NEW.follow_up_done)
EXECUTE FUNCTION public.enforce_overdue_follow_up_approver();
