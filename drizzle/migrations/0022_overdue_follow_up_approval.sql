CREATE FUNCTION public.set_follow_up_done(
  p_report_id uuid, p_actor_user_id uuid, p_done boolean
) RETURNS boolean
LANGUAGE sql
SET search_path = ''
AS $$
  WITH changed AS (
    UPDATE public.call_reports AS report
    SET follow_up_done = p_done, updated_by = actor.user_id
    FROM public.mr_profiles AS owner, public.mr_profiles AS actor
    WHERE report.id = p_report_id
      AND report.deleted_at IS NULL
      AND report.status = 'approved'
      AND report.follow_up_action IS NOT NULL
      AND report.follow_up_done <> p_done
      AND owner.id = report.mr_profile_id
      AND owner.organization_id = report.organization_id
      AND actor.organization_id = report.organization_id
      AND actor.user_id = p_actor_user_id
      AND actor.active
      AND (
        (
          actor.id = owner.id
          AND (owner.role <> 'mr' OR report.follow_up_due IS NULL
            OR report.follow_up_due >= (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)
        ) OR (
          p_done
          AND actor.role = 'asm'
          AND owner.role = 'mr'
          AND owner.reports_to = actor.id
          AND report.follow_up_due < (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
        )
      )
    RETURNING report.id
  )
  SELECT EXISTS (SELECT 1 FROM changed);
$$;

REVOKE ALL ON FUNCTION public.set_follow_up_done(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_follow_up_done(uuid, uuid, boolean) TO service_role;
