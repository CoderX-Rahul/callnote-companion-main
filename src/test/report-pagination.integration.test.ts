import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScopedMrProfile } from "@/lib/mr-auth";
import {
  exportApprovedCsv,
  getDashboard,
  listFollowUps,
  listReports,
} from "@/lib/reports.functions";

// Invoke the actual handlers against local PostgREST with an explicit verified-profile fixture.
vi.mock("@tanstack/react-start", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...original,
    createServerFn: () => {
      let validate = (data: unknown) => data;
      const builder = {
        middleware: () => builder,
        inputValidator: (validator: typeof validate) => {
          validate = validator;
          return builder;
        },
        handler:
          (handler: (input: { data: unknown; context: unknown }) => unknown) =>
          (input: { data?: unknown; context: unknown }) =>
            handler({ ...input, data: validate(input.data) }),
      };
      return builder;
    },
  };
});

const runDb = process.env["RUN_DB_INTEGRATION"] === "1";
const organizationId = randomUUID();
const otherOrganizationId = randomUUID();
const userId = randomUUID();
const otherUserId = randomUUID();
const managerId = randomUUID();
const repId = randomUUID();
const marker = `PAGINATION-${randomUUID()}`;
let sql: ReturnType<typeof postgres> | undefined;

const manager: ScopedMrProfile = {
  id: managerId,
  user_id: userId,
  organization_id: organizationId,
  role: "nsm",
  full_name: "Pagination manager",
  employee_code: null,
  division: null,
  territory: null,
  headquarters: null,
  reports_to: null,
  active: true,
  reportScope: { kind: "organization", organizationId },
};

function call<T>(endpoint: (...args: never[]) => Promise<T>, data?: unknown): Promise<T> {
  const invoke = endpoint as unknown as (options: {
    data?: unknown;
    context: { profile: ScopedMrProfile };
  }) => Promise<T>;
  return invoke({ data, context: { profile: manager } });
}

describe.skipIf(!runDb)("large scoped reporting queries through local PostgREST", () => {
  beforeAll(async () => {
    const url = process.env["DATABASE_URL"];
    if (!url) throw new Error("Missing guarded local database URL.");
    sql = postgres(url, { max: 1, prepare: false });
    await sql.begin(async (tx) => {
      await tx`insert into auth.users (id) values (${userId}), (${otherUserId})`;
      await tx`insert into public.organizations (id, name) values
        (${organizationId}, 'Pagination test'), (${otherOrganizationId}, 'External pagination test')`;
      await tx`insert into public.mr_profiles (id, user_id, organization_id, full_name, role) values
        (${managerId}, ${userId}, ${organizationId}, 'Pagination manager', 'nsm'),
        (${repId}, ${otherUserId}, ${otherOrganizationId}, 'External rep', 'mr')`;
      await tx`insert into public.call_reports
        (organization_id, mr_profile_id, updated_by, original_note, status, doctor_id,
         call_date_only, product_ids, purpose, follow_up_action, follow_up_due, follow_up_done)
        select ${organizationId}, ${managerId}, ${userId}, ${marker} || '-' || n,
          'approved', 'DR-1001', '2025-01-01', ARRAY['PR-201'], 'Routine visit',
          'Bring product information', '2025-01-02', n > 1000
        from generate_series(1, 1051) n`;
      await tx`insert into public.call_reports
        (organization_id, mr_profile_id, updated_by, original_note, status)
        values (${organizationId}, ${managerId}, ${userId}, ${marker + "-deleted"}, 'draft'),
          (${otherOrganizationId}, ${repId}, ${otherUserId}, ${marker + "-external"}, 'approved')`;
      await tx`update public.call_reports set deleted_at=now(), deleted_by=${userId}
        where original_note=${marker + "-deleted"}`;
    });
  });

  afterAll(async () => {
    if (!sql) return;
    try {
      await sql.begin(async (tx) => {
        await tx`select set_config('app.allow_hard_delete', 'on', true)`;
        await tx`delete from public.call_reports where organization_id in (${organizationId}, ${otherOrganizationId})`;
        await tx`delete from auth.users where id in (${userId}, ${otherUserId})`;
        await tx`delete from public.organizations where id in (${organizationId}, ${otherOrganizationId})`;
      });
    } finally {
      await sql.end();
    }
  });

  it("counts all live reports and exports all approved reports once", async () => {
    const dashboard = await call(getDashboard);
    expect(dashboard).toMatchObject({
      total: 1051,
      approved: 1051,
      drafts: 0,
      followUpsDue: 1000,
      overdue: 1000,
    });
    const csv = await call(exportApprovedCsv);
    expect(csv).not.toContain(marker + "-external");
    expect(new Set(csv.match(new RegExp(`${marker}-\\d+`, "g"))).size).toBe(1051);
    expect(csv.match(new RegExp(`${marker}-\\d+`, "g"))).toHaveLength(1051);
  });

  it("pages beyond 200 history matches and keeps pending and completed tasks reachable", async () => {
    const first = await call(listReports, { q: marker });
    const fifth = await call(listReports, { q: marker, page: 4 });
    const last = await call(listReports, { q: marker, page: 21 });
    expect(first.rows).toHaveLength(50);
    expect(fifth.rows).toHaveLength(50);
    expect(new Set([...first.rows, ...fifth.rows].map(({ id }) => id)).size).toBe(100);
    expect(last.rows).toHaveLength(1);
    expect(last.hasNext).toBe(false);
    const pending = await call(listFollowUps, { done: false, page: 19 });
    expect(pending.rows).toHaveLength(50);
    expect(pending.hasNext).toBe(false);
    const completed = await call(listFollowUps, { done: true, page: 1 });
    expect(completed.rows).toHaveLength(1);
    expect(completed.rows[0]?.follow_up_done).toBe(true);
  });
});
