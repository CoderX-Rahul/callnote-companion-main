BEGIN;

DO $$
DECLARE
  company_a uuid := gen_random_uuid();
  company_b uuid := gen_random_uuid();
  catalog_a jsonb;
  catalog_b jsonb;
BEGIN
  INSERT INTO public.organizations (id, name) VALUES (company_a, 'Catalog test A'), (company_b, 'Catalog test B');
  INSERT INTO public.doctors (id, name, organization_id) VALUES
    ('catalog-test-a-doctor', 'Dr. Catalog Test', company_a),
    ('catalog-test-b-doctor', 'Dr. Catalog Test', company_b),
    ('catalog-test-unassigned', 'Unassigned doctor', NULL);
  INSERT INTO public.products (id, name, ptr, organization_id) VALUES
    ('catalog-test-a-product', 'Catalog Test Product', 100, company_a),
    ('catalog-test-b-product', 'Catalog Test Product', 120, company_b);
  INSERT INTO public.product_schemes (product_id, label, scheme_type, discount_pct) VALUES
    ('catalog-test-a-product', 'Catalog Test 5%', 'discount_percent', 5),
    ('catalog-test-b-product', 'Catalog Test 10%', 'discount_percent', 10);

  catalog_a := public.company_catalog(company_a);
  catalog_b := public.company_catalog(company_b);
  IF jsonb_array_length(catalog_a->'doctors') <> 1 OR jsonb_array_length(catalog_b->'doctors') <> 1
    OR catalog_a#>>'{doctors,0,id}' <> 'catalog-test-a-doctor'
    OR catalog_b#>>'{doctors,0,id}' <> 'catalog-test-b-doctor' THEN
    RAISE EXCEPTION 'Doctor rows leaked outside their company.';
  END IF;
  IF jsonb_array_length(catalog_a->'products') <> 1 OR jsonb_array_length(catalog_b->'products') <> 1
    OR (catalog_a#>>'{products,0,ptr}')::numeric <> 100
    OR (catalog_b#>>'{products,0,ptr}')::numeric <> 120
    OR jsonb_array_length(catalog_a->'schemes') <> 1 OR jsonb_array_length(catalog_b->'schemes') <> 1
    OR (catalog_a#>>'{schemes,0,discount_pct}')::numeric <> 5
    OR (catalog_b#>>'{schemes,0,discount_pct}')::numeric <> 10 THEN
    RAISE EXCEPTION 'Catalog pricing or schemes leaked outside their company.';
  END IF;
  IF NOT (public.company_catalog('00000000-0000-4000-8000-000000000001')->'products' @> '[{"id":"PR-201"}]') THEN
    RAISE EXCEPTION 'Demo product was unavailable to the demo organization.';
  END IF;
  IF has_function_privilege('authenticated', 'public.company_catalog(uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.company_catalog(uuid)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.company_catalog(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Company catalog must only be callable through the backend.';
  END IF;
END $$;

ROLLBACK;
