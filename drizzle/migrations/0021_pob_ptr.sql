-- Historical approved reports retain their original snapshots. Missing PTR stays null.
ALTER TABLE public.products ADD COLUMN ptr numeric(10,2) CHECK (ptr >= 0);
ALTER TABLE public.report_pob_items
  ADD COLUMN unit_ptr_snapshot numeric(10,2) CHECK (unit_ptr_snapshot >= 0),
  ADD COLUMN ptr_line_value numeric(12,2) CHECK (ptr_line_value >= 0);

CREATE OR REPLACE FUNCTION public.project_report_pob() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE item jsonb; n integer := 0;
BEGIN
  IF TG_OP='UPDATE' AND NEW.pob IS NOT DISTINCT FROM OLD.pob THEN RETURN NEW; END IF;
  DELETE FROM public.report_pob_items WHERE report_id=NEW.id;
  FOR item IN SELECT value FROM jsonb_array_elements(NEW.pob->'lines') LOOP
    INSERT INTO public.report_pob_items(report_id,position,product_mention,product_id,quantity,scheme_id,free_quantity,unit_mrp_snapshot,discount_pct_snapshot,line_value,unit_ptr_snapshot,ptr_line_value,status,stated_unit_price,evidence)
    VALUES(NEW.id,n,item->>'product_mention',NULLIF(item->>'product_id',''),NULLIF(item->>'quantity','')::integer,NULLIF(item->>'scheme_id','')::uuid,
      NULLIF(item->>'free_quantity','')::integer,NULLIF(item->>'unit_mrp_snapshot','')::numeric,NULLIF(item->>'discount_pct_snapshot','')::numeric,
      NULLIF(item->>'line_value','')::numeric,NULLIF(item->>'unit_ptr_snapshot','')::numeric,
      NULLIF(item->>'ptr_line_value','')::numeric,item->>'status',NULLIF(item->>'stated_unit_price','')::numeric,NULLIF(item->>'evidence',''));
    n:=n+1;
  END LOOP;
  IF TG_OP='UPDATE' THEN
    INSERT INTO public.report_edits(report_id,field,old_value,new_value,actor_user_id)
    VALUES(NEW.id,'pob',OLD.pob::text,NEW.pob::text,NEW.updated_by);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.project_report_pob() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pob_monthly_ptr_totals(
  p_organization_id uuid,
  p_profile_ids uuid[],
  p_from date,
  p_to date
) RETURNS TABLE(
  mr_profile_id uuid,
  approved_calls bigint,
  booked_calls bigint,
  booked_lines bigint,
  booked_value numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  WITH requested_profiles AS (
    SELECT DISTINCT unnest(COALESCE(p_profile_ids, ARRAY[]::uuid[])) AS id
  ), report_totals AS (
    SELECT r.mr_profile_id,
      count(DISTINCT r.id) AS approved_calls,
      count(DISTINCT i.report_id) FILTER (WHERE i.status='Booked') AS booked_calls,
      count(i.position) FILTER (WHERE i.status='Booked') AS booked_lines,
      CASE
        WHEN count(i.position) FILTER (WHERE i.status='Booked' AND i.ptr_line_value IS NULL)>0 THEN NULL
        ELSE COALESCE(sum(i.ptr_line_value) FILTER (WHERE i.status='Booked'),0)::numeric
      END AS booked_value
    FROM public.call_reports r
    LEFT JOIN public.report_pob_items i ON i.report_id=r.id
    WHERE r.organization_id=p_organization_id
      AND r.deleted_at IS NULL
      AND r.status='approved'
      AND COALESCE(r.call_date_only,(r.call_datetime AT TIME ZONE 'Asia/Kolkata')::date) BETWEEN p_from AND p_to
      AND (p_profile_ids IS NULL OR r.mr_profile_id=ANY(p_profile_ids))
    GROUP BY r.mr_profile_id
  )
  SELECT rp.id,
    COALESCE(t.approved_calls,0)::bigint,
    COALESCE(t.booked_calls,0)::bigint,
    COALESCE(t.booked_lines,0)::bigint,
    CASE WHEN t.mr_profile_id IS NULL THEN 0::numeric ELSE t.booked_value END
  FROM requested_profiles rp
  LEFT JOIN report_totals t ON t.mr_profile_id=rp.id
  WHERE p_from <= p_to
  ORDER BY rp.id;
$$;
REVOKE ALL ON FUNCTION public.pob_monthly_ptr_totals(uuid,uuid[],date,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pob_monthly_ptr_totals(uuid,uuid[],date,date) TO service_role;
