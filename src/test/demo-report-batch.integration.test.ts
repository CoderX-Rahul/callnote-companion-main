/** Local demo acceptance run. Retains only the tagged fictional reports and can be rerun. */
// Run: node --env-file=.env.local node_modules/vitest/vitest.mjs run src/test/demo-report-batch.integration.test.ts
// Set RUN_DEMO_REPORT_BATCH=1 to populate the local database.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { assertSafeTarget } from "../../scripts/local-db/local-utils.mjs";
import { extractionSchema } from "@/lib/ai.server";
import { normalizePob, readPob } from "@/lib/pob";
import {
  createDraftFromNote,
  exportApprovedCsv,
  getPobSummary,
  getReport,
  listReports,
  listFollowUps,
  saveReport,
} from "@/lib/reports.functions";

const transport = vi.hoisted(() => ({ token: "", extract: vi.fn() }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("http://localhost", { headers: { Authorization: `Bearer ${transport.token}` } }),
}));
vi.mock("@tanstack/react-start", () => {
  type Context = Record<string, unknown>;
  type Middleware = (args: {
    context: Context;
    next: (patch: { context: Context }) => unknown;
  }) => unknown;
  const builder = (chain: Middleware[] = [], validate = (data: unknown) => data) => ({
    middleware: (items: Middleware[][]) => builder([...chain, ...items.flat()], validate),
    inputValidator: (parse: typeof validate) => builder(chain, parse),
    server: (middleware: Middleware) => [...chain, middleware],
    handler:
      (handler: (input: { data: unknown; context: Context }) => unknown) =>
      async ({ data }: { data?: unknown } = {}) => {
        const run = (index: number, context: Context): unknown => {
          const middleware = chain[index];
          return middleware
            ? middleware({
                context,
                next: (patch) => run(index + 1, { ...context, ...patch.context }),
              })
            : handler({ data: validate(data), context });
        };
        return run(0, {});
      },
  });
  return { createServerFn: () => builder(), createMiddleware: () => builder() };
});
vi.mock("@/lib/ai.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai.server")>()),
  extractFromNote: transport.extract,
}));

const marker = "FIELDIQ-QA-2026-12";
const month = "2026-12";
const finishDemoDrafts = process.env["RUN_DEMO_FINISH_DRAFTS"] === "1";
const roles = [
  ["mr.a1", 10],
  ["mr.a2", 10],
  ["mr.b1", 10],
  ["orgb.mr", 10],
  ["asm.a", 2],
  ["asm.b", 2],
  ["zsm", 2],
] as const;
type Account = (typeof roles)[number][0];
type Extraction = ReturnType<typeof extractionSchema.parse>;
const orders = [
  [
    {
      id: "PR-201",
      name: "Cardiovex 10 mg",
      quantity: 20,
      status: "Booked",
      offer: "buy 10, get 1 free",
    },
  ],
  [{ id: "PR-202", name: "Cardiovex Plus", quantity: 12, status: "Booked", offer: "5% discount" }],
  [
    {
      id: "PR-201",
      name: "Cardiovex 10 mg",
      quantity: 3,
      status: "Booked",
      offer: "festival bundle",
    },
  ],
  [{ id: "PR-201", name: "Cardiovex 10 mg", quantity: 6, status: "Tentative" }],
  [{ id: "PR-202", name: "Cardiovex Plus", quantity: null, status: "Unknown" }],
  [{ id: "PR-203", name: "Glucorin XR", quantity: 4, status: "Booked" }],
  [
    { id: "PR-201", name: "Cardiovex 10 mg", quantity: 5, status: "Booked" },
    { id: "PR-202", name: "Cardiovex Plus", quantity: 2, status: "Booked" },
  ],
] as const;
const expectedLineValues = [[1800], [1482], [270], [540], [null], [null], [450, 260]];

function fixture(account: Account, index: number, doctors: { id: string; name: string }[]) {
  const number = index + 1;
  const doctor = doctors[index % doctors.length]!;
  const date = `${month}-${String(number).padStart(2, "0")}`;
  const tag = `${marker}-${account}-${number}`;
  const callTime = index % 2 === 0 ? "14:30" : null;
  const purpose = index === 8 ? null : "Discuss product availability and clinic needs";
  const doctorName = index === 9 ? "Dr. Example Unlisted" : doctor.name;
  const notes = [
    `${tag}. Visited ${doctorName} on ${date}${callTime ? ` at ${callTime}` : ""}.`,
    purpose ? `Purpose: ${purpose}.` : "",
  ];
  const lines = (orders[index] ?? []).map((order) => {
    const offer = "offer" in order ? order.offer : null;
    const lead =
      order.status === "Booked"
        ? "Booked"
        : order.status === "Tentative"
          ? "Tentatively discussed"
          : "Discussed";
    const evidence = `${lead} ${order.quantity === null ? "" : `${order.quantity} paid packs of `}${order.name}${offer ? ` with ${offer}` : ""}.`;
    notes.push(evidence);
    return {
      mention: order.name,
      candidate_ids: [order.id],
      quantity: order.quantity,
      status: order.status,
      scheme_mention: index === 0 ? null : offer,
      stated_unit_price: index === 2 ? 100 : null,
      evidence,
    };
  });
  const enhanced = index === 0 || index === 7;
  const optional = {
    feedback: "Doctor requested more clinical evidence.",
    materials: "Clinical trial reprint",
    action: "Email the clinical trial reprint",
    due: index === 0 ? "2026-12-02" : "2026-12-28",
    competitor: "Doctor preferred ExampleBrand because of availability.",
    barrier: "Stock availability remains a barrier.",
    samples: "Distributed 2 samples of Cardiovex 10 mg.",
    commitment: "Doctor committed to a 3-patient trial on 2026-12-20.",
  };
  if (enhanced)
    notes.push(
      optional.feedback,
      `Requested ${optional.materials}.`,
      `${optional.action} by ${optional.due}.`,
      optional.competitor,
      optional.barrier,
      optional.samples,
      optional.commitment,
      "Shared a dosage chart. HCP tier B. Detailed face-to-face interaction.",
    );
  const productMentions = lines.length
    ? lines.map((line) => ({ mention: line.mention, candidate_ids: line.candidate_ids }))
    : [{ mention: "Cardiovex 10 mg", candidate_ids: ["PR-201"] }];
  const extraction: Extraction = extractionSchema.parse({
    doctor_mention: doctorName,
    doctor_candidate_ids: index === 9 ? [] : [doctor.id],
    product_mentions: productMentions,
    call_date: date,
    call_time: callTime,
    purpose,
    feedback: enhanced ? optional.feedback : null,
    materials_requested: enhanced ? optional.materials : null,
    follow_up_action: enhanced ? optional.action : null,
    follow_up_due: enhanced ? optional.due : null,
    clarifying_questions: [],
    competitors: enhanced
      ? [
          {
            original_mention: "ExampleBrand",
            brand_discussed: "ExampleBrand",
            candidate_ids: [],
            ambiguous: false,
            sentiment: "Positive",
            reason_for_preference: "Availability",
            preference_detail: "Availability",
            evidence: optional.competitor,
          },
        ]
      : [],
    barriers: enhanced
      ? [
          {
            category: "Stock or availability issues",
            status: "Open",
            primary: true,
            evidence: optional.barrier,
            suggested_followup_action: "Check stock",
          },
        ]
      : [],
    samples: enhanced
      ? [
          {
            product_mention: "Cardiovex 10 mg",
            candidate_ids: ["PR-201"],
            quantity: 2,
            distribution_status: "Distributed",
            evidence: optional.samples,
          },
        ]
      : [],
    collateral: enhanced
      ? [{ material_type: "Dosage chart", detail: "Shared a dosage chart" }]
      : [],
    commitments: enhanced
      ? [
          {
            commitment_date: "2026-12-20",
            trial_patient_count: 3,
            status: "Confirmed product trial",
            follow_up_outcome: null,
            evidence: optional.commitment,
          },
        ]
      : [],
    hcp_tier: enhanced ? "B" : null,
    access_quality: enhanced ? "Detailed face-to-face interaction" : "Unknown",
    pob: lines,
  });
  const key = createHash("sha256").update(tag).digest("hex");
  const clientDraftId = `${key.slice(0, 8)}-${key.slice(8, 12)}-4${key.slice(13, 16)}-8${key.slice(17, 20)}-${key.slice(20, 32)}`;
  return { tag, note: notes.filter(Boolean).join("\n"), extraction, clientDraftId };
}

it.skipIf(process.env["RUN_DEMO_REPORT_BATCH"] !== "1")(
  "populates demo calls and verifies authenticated sync, approval, evidence, PTR and hierarchy",
  async () => {
    const url = process.env["SUPABASE_URL"]!;
    const publishable = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
    const envFile = readFileSync(".env", "utf8");
    const trackedSupabaseUrl = envFile.match(/^VITE_SUPABASE_URL=["']?([^"'\r\n]+)/m)?.[1];
    const protectedProjectId = readFileSync("supabase/config.toml", "utf8").match(
      /^\s*project_id\s*=\s*["']([^"']+)/m,
    )?.[1];
    if (
      !trackedSupabaseUrl ||
      !protectedProjectId ||
      !assertSafeTarget(url, { trackedSupabaseUrl, protectedProjectId }).isLocal ||
      !assertSafeTarget(process.env["DATABASE_URL"]!, { trackedSupabaseUrl, protectedProjectId })
        .isLocal ||
      (process.env["VITE_SUPABASE_URL"] && process.env["VITE_SUPABASE_URL"] !== url)
    ) {
      throw new Error("The demo batch requires the isolated local backend.");
    }
    const credentials = JSON.parse(readFileSync("dev-users.local", "utf8")) as {
      users: { email: string; password: string }[];
    };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: doctors, error: doctorError } = await supabaseAdmin
      .from("doctors")
      .select("id,name,clinic,specialty")
      .in("id", ["DR-1001", "DR-1002", "DR-1003"])
      .order("id");
    if (doctorError || doctors?.length !== 3)
      throw new Error("Expected three fictional doctors in the local catalog.");
    const liveAi = finishDemoDrafts
      ? await vi.importActual<typeof import("@/lib/ai.server")>("@/lib/ai.server")
      : null;
    const sessions = new Map<Account, { id: string; access_token: string }>();
    const reports = new Map<Account, string[]>();
    for (const [account] of roles) {
      const login = credentials.users.find(({ email }) => email === `${account}.test@example.com`);
      if (!login) throw new Error(`Missing seeded credentials for ${account}`);
      const client = createClient(url, publishable, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await client.auth.signInWithPassword(login);
      if (error || !data.session) throw new Error(`Local sign-in failed for ${account}`);
      sessions.set(account, { id: data.user.id, access_token: data.session.access_token });
    }
    for (const [account, count] of roles) {
      const session = sessions.get(account)!;
      transport.token = session.access_token;
      const ids: string[] = [];
      for (let index = 0; index < count; index++) {
        const { tag, note, extraction, clientDraftId } = fixture(account, index, doctors);
        transport.extract.mockImplementation(async (_note, _catalog, _today, originalNote) => {
          expect(originalNote).toBe(note);
          return extraction;
        });
        const payload = { data: { note, clientDraftId, expectedUserId: session.id } };
        const result = await createDraftFromNote(payload);
        if (result.status !== "done")
          throw new Error(`${tag}: sync returned ${JSON.stringify(result)}`);
        const id = result.id;
        ids.push(id);
        const afterSyncCalls = transport.extract.mock.calls.length;
        expect(await createDraftFromNote(payload)).toMatchObject({ status: "done", id });
        expect(transport.extract).toHaveBeenCalledTimes(afterSyncCalls);
        const { report } = await getReport({ data: { id } });
        const correctedDemo = index >= 8 && report.status === "approved";
        expect(report).toMatchObject({
          original_note: note,
          can_edit: true,
          call_date_only: extraction.call_date,
          doctor_id:
            correctedDemo && index === 9
              ? doctors[0]!.id
              : (extraction.doctor_candidate_ids[0] ?? null),
          purpose:
            correctedDemo && index === 8
              ? "Discuss Cardiovex 10 mg availability"
              : extraction.purpose,
          feedback: extraction.feedback,
          materials_requested: extraction.materials_requested,
          follow_up_action: extraction.follow_up_action,
          follow_up_due: extraction.follow_up_due,
        });
        expect(!!report.call_datetime).toBe(!!extraction.call_time);
        const pob = readPob(Reflect.get(report, "pob"));
        expect(pob.lines.map((line) => line.ptr_line_value)).toEqual(
          expectedLineValues[index] ?? [],
        );
        if (index === 0)
          expect(pob.lines[0]).toMatchObject({
            scheme_mention: "buy 10, get 1 free",
            free_quantity: 2,
            warnings: [],
          });
        if (index === 1)
          expect(pob.lines[0]).toMatchObject({ discount_pct_snapshot: 5, warnings: [] });
        if (index === 2) expect(pob.lines[0]?.warnings).toContain("Unrecognized scheme mention");
        if (extraction.hcp_tier) {
          expect(report.intelligence).toMatchObject({
            competitors: [{ original_mention: "ExampleBrand", identity_confirmed: false }],
            barriers: [{ category: "Stock or availability issues", status: "Open" }],
          });
          expect(report.effectiveness).toMatchObject({
            samples: [{ product_id: "PR-201", quantity: 2, distribution_status: "Distributed" }],
            collateral: [{ material_type: "Dosage chart" }],
            commitments: [{ trial_patient_count: 3, commitment_date: "2026-12-20" }],
            hcp_tier: "B",
            access_quality: "Detailed face-to-face interaction",
          });
        }
        const fields = {
          call_datetime: report.call_datetime,
          call_date_only: report.call_date_only,
          doctor_id: report.doctor_id,
          product_ids: report.product_ids,
          purpose: report.purpose,
          feedback: report.feedback,
          materials_requested: report.materials_requested,
          follow_up_action: report.follow_up_action,
          follow_up_due: report.follow_up_due,
        };
        if (index >= 8 && report.status === "draft" && liveAi) {
          const doctor = index === 9 ? doctors[0]! : doctors[index % doctors.length]!;
          const purpose = fields.purpose ?? "Discuss Cardiovex 10 mg availability";
          const product = { id: "PR-201", name: "Cardiovex 10 mg" };
          const correctedNote = [
            `Fictional demo call on ${fields.call_date_only} with ${doctor.name}.`,
            `Purpose: ${purpose}. Discussed ${product.name}.`,
            "There was no order, and no samples were distributed.",
          ].join(" ");
          const extract = () =>
            liveAi.extractFromNote(
              correctedNote,
              { doctors: [doctor], products: [product] },
              fields.call_date_only!,
            );
          const checked = await extract().catch(async (error: unknown) => {
            if (!(error instanceof liveAi.AiResilienceError) || error.kind !== "rate_limited")
              throw error;
            const seconds = Number(/about (\d+) seconds/.exec(error.message)?.[1] ?? 30);
            await delay(Math.min(seconds + 2, 62) * 1000);
            return extract();
          });
          expect(checked.doctor_candidate_ids).toContain(doctor.id);
          expect(checked.call_date).toBe(fields.call_date_only);
          expect(
            checked.product_mentions.some((item) => item.candidate_ids.includes(product.id)),
          ).toBe(true);
          expect(checked.pob.some((item) => item.status === "Booked")).toBe(false);
          fields.doctor_id = doctor.id;
          fields.purpose = purpose;
          fields.product_ids = [product.id];
        }
        const approval = {
          data: { id, fields, approve: true, pob, expectedUpdatedAt: report.updated_at },
        };
        if (index >= 8 && !liveAi && !correctedDemo) {
          await expect(saveReport(approval)).rejects.toThrow("Please fill:");
          expect(report.status).toBe("draft");
        } else {
          if (report.status === "draft")
            await expect(saveReport(approval)).resolves.toMatchObject({ ok: true });
          const synced = await getReport({ data: { id } });
          expect(synced.report.status).toBe("approved");
          expect(readPob(Reflect.get(synced.report, "pob"))).toEqual(pob);
          expect(
            synced.edits.some(
              (edit) => edit.field === "status" && edit.actor_user_id === session.id,
            ),
          ).toBe(true);
        }
      }
      reports.set(account, ids);
    }
    expect(new Set([...reports.values()].flat()).size).toBe(46);
    const approvedIds = new Set<string>();
    for (const [account, ids] of reports) {
      transport.token = sessions.get(account)!.access_token;
      for (const id of ids) {
        const { report } = await getReport({ data: { id } });
        if (report.status === "approved") approvedIds.add(id);
      }
    }
    if (finishDemoDrafts) expect(approvedIds.size).toBe(46);
    const visibility = {
      "mr.a1": ["mr.a1"],
      "mr.a2": ["mr.a2"],
      "mr.b1": ["mr.b1"],
      "orgb.mr": ["orgb.mr"],
      "asm.a": ["asm.a", "mr.a1", "mr.a2"],
      "asm.b": ["asm.b", "mr.b1"],
      zsm: ["zsm", "asm.a", "asm.b", "mr.a1", "mr.a2", "mr.b1"],
    } as const;
    for (const [account] of roles) {
      transport.token = sessions.get(account)!.access_token;
      const allowed: readonly string[] = visibility[account];
      const csv = await exportApprovedCsv({ data: {} });
      const exportedIds = new Set(csv.split("\n").map((row) => row.split(",", 1)[0]));
      const unpricedFilters = { q: marker, from: `${month}-01`, to: `${month}-31`, unpriced: true };
      const unpricedReports = await listReports({ data: unpricedFilters });
      const unpricedCsv = await exportApprovedCsv({ data: unpricedFilters });
      const unpricedIds = [...reports].flatMap(([owner, ids]) => allowed.includes(owner) && ids[5] ? [ids[5]] : []);
      expect(unpricedReports.rows.map((row) => row.id).sort()).toEqual(unpricedIds.sort());
      for (const id of unpricedIds) expect(unpricedCsv).toContain(`${id},`);
      const summary = await getPobSummary({ data: { month } });
      const followUpIds = new Set<string>();
      for (const done of [false, true]) {
        for (let page = 0; ; page++) {
          const followUps = await listFollowUps({ data: { page, done } });
          followUps.rows.forEach((row) => followUpIds.add(row.id));
          if (!followUps.hasNext) break;
        }
      }
      for (const [owner, ids] of reports) {
        const permitted = allowed.includes(owner);
        if (permitted) {
          const result = await getReport({ data: { id: ids[0]! } });
          expect(result.report.can_edit).toBe(owner === account);
        } else {
          await expect(getReport({ data: { id: ids[0]! } })).rejects.toThrow("Report not found");
        }
        for (const id of ids) {
          expect(exportedIds.has(id)).toBe(permitted && approvedIds.has(id));
        }
        expect(followUpIds.has(ids[0]!)).toBe(permitted);
      }
      const ownMrCount = allowed.filter(
        (name) => name.startsWith("mr.") || name === "orgb.mr",
      ).length;
      const managerCount = allowed.length - ownMrCount;
      // Other December demo data may exist. Each fixture's exact line value is checked above.
      expect(summary.total.booked_value).toBeGreaterThanOrEqual(
        4262 * ownMrCount + 3282 * managerCount,
      );
      expect(summary.total.missing_ptr_lines).toBeGreaterThanOrEqual(ownMrCount);
    }
    console.info(
      `${marker}: 46 reports, ${approvedIds.size} approved and ${46 - approvedIds.size} drafts retained across seven demo users.`,
    );
  },
  240_000,
);

// Sends only the fictional note and two fictional catalog entries to the configured provider.
it.skipIf(process.env["RUN_DEMO_LIVE_AI"] !== "1")(
  "extracts and values a fictional call using the configured AI",
  async () => {
    const { extractFromNote } =
      await vi.importActual<typeof import("@/lib/ai.server")>("@/lib/ai.server");
    const date = "2026-12-03";
    const note =
      "On 2026-12-03 at 14:30 I visited Dr. Fictional Rao at Example Clinic to discuss stock. The clinic booked 20 paid packs of DemoCardio with buy 10, get 1 free. I distributed 2 DemoCardio samples and the doctor requested a dosage chart. Follow up on 2026-12-08.";
    const products = [{ id: "QA-P1", name: "DemoCardio", mrp: 125, ptr: 90 }];
    const master = {
      doctors: [
        { id: "QA-D1", name: "Dr. Fictional Rao", specialty: null, clinic: "Example Clinic" },
      ],
      products,
    };
    const extraction = await extractFromNote(note, master, date);
    expect(extraction).toMatchObject({
      doctor_candidate_ids: ["QA-D1"],
      call_date: date,
      follow_up_due: "2026-12-08",
    });
    expect(extraction.samples).toMatchObject([{ quantity: 2, distribution_status: "Distributed" }]);
    const booking = normalizePob({ lines: extraction.pob }, note, date, products, [
      {
        id: "11111111-1111-4111-8111-111111111111",
        product_id: "QA-P1",
        label: "10+1",
        scheme_type: "free_goods",
        buy_qty: 10,
        free_qty: 1,
        discount_pct: null,
        active: true,
        valid_from: null,
        valid_to: null,
      },
    ]);
    expect(booking.lines).toMatchObject([
      { status: "Booked", quantity: 20, free_quantity: 2, ptr_line_value: 1800 },
    ]);
  },
  45_000,
);
