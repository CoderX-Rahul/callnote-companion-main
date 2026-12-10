ALTER TABLE public.organizations ADD COLUMN use_sample_catalog boolean NOT NULL DEFAULT false;

ALTER TABLE public.doctors
  ADD COLUMN organization_id uuid REFERENCES public.organizations(id),
  ADD COLUMN is_sample boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT doctors_sample_has_no_owner CHECK (NOT is_sample OR organization_id IS NULL);

ALTER TABLE public.products
  ADD COLUMN organization_id uuid REFERENCES public.organizations(id),
  ADD COLUMN is_sample boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT products_sample_has_no_owner CHECK (NOT is_sample OR organization_id IS NULL);

CREATE INDEX doctors_organization_id_idx ON public.doctors (organization_id);
CREATE INDEX products_organization_id_idx ON public.products (organization_id);
CREATE INDEX product_schemes_product_id_idx ON public.product_schemes (product_id);

-- Only the original fictional fixtures qualify for the shared demonstration catalog.
UPDATE public.doctors SET is_sample = true
WHERE id IN ('DR-1001','DR-1002','DR-1003','DR-1004','DR-1005','DR-1006','DR-1007','DR-1008');
UPDATE public.products SET is_sample = true
WHERE id IN ('PR-201','PR-202','PR-203','PR-204','PR-205','PR-206','PR-207');

UPDATE public.organizations SET use_sample_catalog = true
WHERE id = '00000000-0000-4000-8000-000000000001';

CREATE FUNCTION public.company_catalog(p_organization_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH organization AS (
    SELECT id, use_sample_catalog FROM public.organizations WHERE id = p_organization_id
  ), doctors AS (
    SELECT d.id, d.name, d.specialty, d.clinic, d.city
    FROM public.doctors d CROSS JOIN organization o
    WHERE d.organization_id = o.id OR (o.use_sample_catalog AND d.is_sample)
  ), products AS (
    SELECT p.id, p.name, p.category, p.mrp, p.ptr
    FROM public.products p CROSS JOIN organization o
    WHERE p.organization_id = o.id OR (o.use_sample_catalog AND p.is_sample)
  ), schemes AS (
    SELECT s.id, s.product_id, s.label, s.scheme_type, s.buy_qty, s.free_qty,
      s.discount_pct, s.active, s.valid_from, s.valid_to
    FROM public.product_schemes s JOIN products p ON p.id = s.product_id
  )
  SELECT jsonb_build_object(
    'doctors', COALESCE((SELECT jsonb_agg(d ORDER BY d.name, d.id) FROM doctors d), '[]'::jsonb),
    'products', COALESCE((SELECT jsonb_agg(p ORDER BY p.name, p.id) FROM products p), '[]'::jsonb),
    'schemes', COALESCE((SELECT jsonb_agg(s ORDER BY s.label, s.id) FROM schemes s), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.company_catalog(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_catalog(uuid) TO service_role;
