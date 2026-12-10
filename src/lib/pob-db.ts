import type { PobTotals, ProductForPob, ProductScheme } from "./pob";
import type { HierarchyRow } from "./pob";

type Result<T> = { data: T | null; error: { message?: string } | null };
interface PobQuery<T> extends PromiseLike<Result<T>> {
  select(columns: string): PobQuery<T>;
  order(column: string): PobQuery<T>;
  eq(column: string, value: string): PobQuery<T>;
  in(column: string, values: string[]): PobQuery<T>;
  range(from: number, to: number): PobQuery<T>;
}
type PobDb = {
  from(table: "mr_profiles"): PobQuery<HierarchyRow[]>;
  rpc(
    name: "company_catalog",
    args: { p_organization_id: string },
  ): PromiseLike<Result<CompanyCatalog>>;
  rpc(
    name: "pob_monthly_ptr_coverage",
    args: Record<string, unknown>,
  ): PromiseLike<
    Result<
      {
        mr_profile_id: string;
        approved_calls: number;
        booked_calls: number;
        booked_lines: number;
        missing_ptr_lines: number;
        booked_value: number | string;
      }[]
    >
  >;
};
interface PobReportUpdate extends PromiseLike<Result<{ id: string }>> {
  update(values: Record<string, unknown>): PobReportUpdate;
  eq(column: string, value: string): PobReportUpdate;
  in(column: string, values: string[]): PobReportUpdate;
  is(column: string, value: null): PobReportUpdate;
  select(columns: string): PobReportUpdate;
  single(): PromiseLike<Result<{ id: string }>>;
}

/** Isolates all generated Supabase type gaps introduced by the Part B schema/RPC. */
function pobDb(client: unknown): PobDb {
  return client as PobDb;
}

export function pobReportUpdate(query: unknown, values: Record<string, unknown>): PobReportUpdate {
  return (query as { update(values: Record<string, unknown>): PobReportUpdate }).update(values);
}

type CompanyCatalog = {
  doctors: { id: string; name: string; specialty: string | null; clinic: string | null; city: string | null }[];
  products: (ProductForPob & { category: string | null })[];
  schemes: ProductScheme[];
};

export async function loadCompanyCatalog(client: unknown, organizationId: string) {
  const { data, error } = await pobDb(client).rpc("company_catalog", {
    p_organization_id: organizationId,
  });
  if (error) throw error;
  if (!data) throw new Error("Company catalog unavailable.");
  return data;
}

export async function loadPobHierarchy(
  client: unknown,
  organizationId: string,
  profileIds?: string[],
) {
  const baseQuery = () =>
    pobDb(client)
      .from("mr_profiles")
      .select("id,reports_to,role,full_name,employee_code")
      .eq("organization_id", organizationId)
      .order("id");
  if (profileIds) {
    if (!profileIds.length) return [];
    const { data, error } = await baseQuery().in("id", profileIds);
    if (error) throw error;
    return data ?? [];
  }

  const rows: HierarchyRow[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await baseQuery().range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

export async function fetchPobTotals(
  client: unknown,
  organizationId: string,
  profileIds: string[],
  from: string,
  to: string,
) {
  const { data, error } = await pobDb(client).rpc("pob_monthly_ptr_coverage", {
    p_organization_id: organizationId,
    p_profile_ids: profileIds,
    p_from: from,
    p_to: to,
  });
  if (error) throw error;
  const result = new Map<string, PobTotals>();
  for (const row of data ?? [])
    result.set(row.mr_profile_id, {
      approved_calls: Number(row.approved_calls),
      booked_calls: Number(row.booked_calls),
      booked_lines: Number(row.booked_lines),
      missing_ptr_lines: Number(row.missing_ptr_lines),
      booked_value: Number(row.booked_value),
    });
  return result;
}
