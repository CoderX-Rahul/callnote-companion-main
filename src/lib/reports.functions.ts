import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { computeSubtreeIds, requireMrProfile, scoped, scopedOwn, softDeleteReportQuery, type ScopedMrProfile } from "./mr-auth";
import { EDITABLE_FIELDS, addDays, combineDateTime, dateFromCallDatetime, filterKnownIds, missingRequired, safeDate, todayIST } from "./report-rules";
import { toExportCsv } from "./report-export";
import { normalizePharmaNote } from "./pharma-glossary";
import { unresolvedQuestions } from "./doctor-search";
import { intelligenceSchema, normalizeIntelligence, readIntelligence, validateIntelligence } from "./report-intelligence";
import { effectivenessSchema, normalizeEffectiveness, readEffectiveness, validateEffectiveness } from "./report-effectiveness";
import { runIdempotentDraft, sha256Note, type DraftRequestStore, type ExistingDraftRequest } from "./draft-idempotency";
import { EXTRACTION_SCHEMA_VERSION, normalizePob, pobSchema, readPob, restoreAiStatedPrices, rollUpByDirectReport, sumPobTotals } from "./pob";
import { fetchPobTotals, loadCompanyCatalog, loadPobHierarchy, pobReportUpdate } from "./pob-db";

// Every privileged query runs through the service-role client, so each one applies
// an explicit ownership/organization scope (scoped() in mr-auth) derived from the verified session profile.
// Tables remain inaccessible to browser clients.
async function db() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

type Db = Awaited<ReturnType<typeof db>>;

type DraftRequestRow = ExistingDraftRequest & {
  mr_profile_id: string;
  client_draft_id: string;
  error_kind: string | null;
};
type IdempotencyDbError = { code?: string; message?: string };
type IdempotencyDbResponse<T> = { data: T | null; error: IdempotencyDbError | null };
type IdempotencyQuery<T> = {
  upsert(
    values: Record<string, unknown>,
    options: { onConflict: string; ignoreDuplicates: boolean },
  ): IdempotencyQuery<T>;
  insert(values: Record<string, unknown>): IdempotencyQuery<T>;
  update(values: Record<string, unknown>): IdempotencyQuery<T>;
  select(columns: string): IdempotencyQuery<T>;
  eq(column: string, value: unknown): IdempotencyQuery<T>;
  lte(column: string, value: string): IdempotencyQuery<T>;
  is(column: string, value: null): IdempotencyQuery<T>;
  maybeSingle(): PromiseLike<IdempotencyDbResponse<T>>;
  single(): PromiseLike<IdempotencyDbResponse<T>>;
};
type IdempotencyTables = {
  from(table: "ai_draft_requests"): IdempotencyQuery<DraftRequestRow>;
  from(table: "call_reports"): IdempotencyQuery<{ id: string }>;
};

// Keep the generated Supabase table-type gap for 0013 confined to this adapter.
function idempotencyTables(client: Db): IdempotencyTables {
  return client as unknown as IdempotencyTables;
}

function createDraftRequestStore(client: Db, profileId: string): DraftRequestStore {
  const requestTable = () => idempotencyTables(client).from("ai_draft_requests");
  const reportTable = () => idempotencyTables(client).from("call_reports");
  const requestFields =
    "mr_profile_id,client_draft_id,note_sha256,status,report_id,error_kind,created_at,updated_at";
  const findRequest = async (clientDraftId: string) => {
    const { data, error } = await requestTable()
      .select(requestFields)
      .eq("mr_profile_id", profileId)
      .eq("client_draft_id", clientDraftId)
      .maybeSingle();
    if (error) throw error;
    return data;
  };
  return {
    async claim(clientDraftId, noteSha) {
      const { data, error } = await requestTable()
        .upsert(
          {
            mr_profile_id: profileId,
            client_draft_id: clientDraftId,
            note_sha256: noteSha,
            status: "processing",
          },
          { onConflict: "mr_profile_id,client_draft_id", ignoreDuplicates: true },
        )
        .select(requestFields)
        .maybeSingle();
      if (error) throw error;
      return { inserted: !!data, row: data };
    },
    get: findRequest,
    async compareAndSetProcessing(clientDraftId, noteSha, expected, updatedAt, staleBefore) {
      let query = requestTable()
        .update({
          note_sha256: noteSha,
          status: "processing",
          report_id: null,
          error_kind: null,
          error_code: null,
          model_used: null,
          updated_at: updatedAt,
        })
        .eq("mr_profile_id", profileId)
        .eq("client_draft_id", clientDraftId)
        .eq("status", expected.status)
        .eq("updated_at", expected.updated_at);
      if (staleBefore) query = query.lte("updated_at", staleBefore);
      const { data, error } = await query.select(requestFields).maybeSingle();
      if (error) throw error;
      return data;
    },
    async complete(clientDraftId, leaseUpdatedAt, reportId, updatedAt, modelUsed) {
      const { data, error } = await requestTable()
        .update({
          status: "done",
          report_id: reportId,
          error_kind: null,
          error_code: null,
          model_used: modelUsed ?? null,
          updated_at: updatedAt,
        })
        .eq("mr_profile_id", profileId)
        .eq("client_draft_id", clientDraftId)
        .eq("status", "processing")
        .eq("updated_at", leaseUpdatedAt)
        .select("client_draft_id")
        .maybeSingle();
      if (error) throw error;
      return !!data;
    },
    async fail(clientDraftId, leaseUpdatedAt, errorKind, updatedAt, errorCode) {
      const { error } = await requestTable()
        .update({
          status: "failed",
          report_id: null,
          error_kind: errorKind,
          error_code: errorCode ?? null,
          model_used: null,
          updated_at: updatedAt,
        })
        .eq("mr_profile_id", profileId)
        .eq("client_draft_id", clientDraftId)
        .eq("status", "processing")
        .eq("updated_at", leaseUpdatedAt)
        .select("client_draft_id")
        .maybeSingle();
      if (error) throw error;
    },
    async findReport(clientDraftId) {
      const { data, error } = await scopedOwn(reportTable().select("id"), { id: profileId })
        .eq("client_draft_id", clientDraftId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw error;
      return data?.id ?? null;
    },
  };
}

async function loadMaster(organizationId: string) {
  return loadCompanyCatalog(await db(), organizationId);
}

export const getMasterData = createServerFn({ method: "GET" }).middleware([requireMrProfile])
  .handler(async ({ context }) => loadMaster(context.profile.organization_id));

const PAGE_SIZE = 50;
const pageInput = z.number().int().nonnegative().max(Math.floor(2_147_483_647 / PAGE_SIZE) - 1).default(0);

function reportPage<T>(rows: T[]) {
  return { rows: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
}

export const getDashboard = createServerFn({ method: "GET" }).middleware([requireMrProfile]).handler(async ({ context }) => {
  const s = await db();
  const today = todayIST();
  const in7 = addDays(today, 7) ?? today;
  const p = context.profile;
  const countReports = () => scoped(s.from("call_reports").select("id", { count: "exact", head: true }), p);
  const countOpenFollowUps = () => countReports().eq("status", "approved").eq("follow_up_done", false);
  const [drafts, approved, due, overdue, recent] = await Promise.all([
    countReports().eq("status", "draft"),
    countReports().eq("status", "approved"),
    countOpenFollowUps().lte("follow_up_due", in7),
    countOpenFollowUps().lt("follow_up_due", today),
    scopedOwn(
      s.from("call_reports").select("id,status,follow_up_due,follow_up_done,follow_up_action,doctor_name,created_at"),
      p,
    ).eq("status", "draft").order("created_at", { ascending: false }).order("id").limit(3),
  ]);
  for (const result of [drafts, approved, due, overdue, recent]) {
    if (result.error) throw result.error;
  }
  let teamSize: number;
  if (p.reportScope.kind === "profiles") {
    teamSize = Math.max(0, p.reportScope.profileIds.length - 1);
  } else {
    const { count: memberCount, error: memberError } = await s
      .from("mr_profiles")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", p.organization_id);
    if (memberError) throw memberError;
    teamSize = Math.max(0, (memberCount ?? 0) - 1);
  }
  return {
    profile: {
      full_name: p.full_name,
      employee_code: p.employee_code,
      division: p.division,
      territory: p.territory,
      headquarters: p.headquarters,
      role: p.role,
      scopeLabel: p.role === "mr" || p.reportScope.kind === "profiles" && p.reportScope.profileIds.length === 1
        ? "Own reports"
        : `Team: ${teamSize} reps`,
    },
    total: (drafts.count ?? 0) + (approved.count ?? 0),
    drafts: drafts.count ?? 0,
    approved: approved.count ?? 0,
    followUpsDue: due.count ?? 0,
    overdue: overdue.count ?? 0,
    recentDrafts: recent.data ?? [],
  };
});

async function reportHierarchy(client: Db, profile: ScopedMrProfile) {
  const ids = profile.reportScope.kind === "profiles" ? profile.reportScope.profileIds : undefined;
  return loadPobHierarchy(client, profile.organization_id, ids);
}

function selectedTeamIds(team: string, hierarchy: Awaited<ReturnType<typeof reportHierarchy>>) {
  const ids = computeSubtreeIds(team, hierarchy);
  if (!ids.length) throw new Error("Team not found");
  return ids;
}

const monthInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).refine((value) => Number(value.slice(0, 4)) >= 1900),
  team: z.guid().optional(),
});
export const getPobSummary = createServerFn({ method: "GET" }).middleware([requireMrProfile])
  .inputValidator((input: z.input<typeof monthInput>) => monthInput.parse(input))
  .handler(async ({ data, context }) => {
    const [year, month] = data.month.split("-").map(Number);
    const from = `${data.month}-01`;
    const to = new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
    const s = await db();
    const profile = context.profile;
    const hierarchy = await reportHierarchy(s, profile);
    const ids = data.team ? selectedTeamIds(data.team, hierarchy) : hierarchy.map((row) => row.id);
    const branch = new Set(ids);
    const branchRows = hierarchy.filter((row) => branch.has(row.id));
    const totals = await fetchPobTotals(s, profile.organization_id, ids, from, to);
    const viewer = hierarchy.find((row) => row.id === (data.team ?? profile.id));
    return {
      total: sumPobTotals(ids, totals),
      breakdown: viewer ? rollUpByDirectReport(viewer, branchRows, totals) : [],
      hierarchy,
      viewerId: profile.id,
      from,
      to,
    };
  });

const reportFilters = z.object({
  q: z.string().optional(),
  doctorId: z.string().optional(),
  team: z.guid().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  unpriced: z.boolean().optional(),
});
const listInput = reportFilters.extend({
  page: pageInput,
  status: z.enum(["all", "draft", "approved"]).optional(),
});
type ReportRow = Database["public"]["Tables"]["call_reports"]["Row"];
type HistoryRow = Pick<ReportRow, "id" | "status" | "call_datetime" | "call_date_only" | "doctor_name" | "doctor_id" | "product_names" | "purpose" | "rep_name" | "mr_profile_id" | "created_at">;

function applyReportFilters<T extends {
  eq(column: string, value: string): T;
  is(column: string, value: null): T;
  or(expression: string): T;
}>(query: T, filters: z.output<typeof reportFilters>): T {
  if (filters.doctorId) query = query.eq("doctor_id", filters.doctorId);
  const from = safeDate(filters.from);
  const toExclusive = safeDate(filters.to) && addDays(filters.to!, 1);
  if (from) query = query.or(`call_date_only.gte.${from},and(call_date_only.is.null,call_datetime.gte.${from}T00:00:00+05:30)`);
  if (toExclusive) query = query.or(`call_date_only.lt.${toExclusive},and(call_date_only.is.null,call_datetime.lt.${toExclusive}T00:00:00+05:30)`);
  const text = filters.q?.replace(/[%,()]/g, "").trim();
  if (text) query = query.or(`doctor_name.ilike.%${text}%,purpose.ilike.%${text}%,original_note.ilike.%${text}%`);
  if (filters.unpriced) {
    query = query.eq("unpriced_items.status", "Booked").is("unpriced_items.ptr_line_value", null);
  }
  return query;
}

const unpricedSelection = (unpriced?: boolean) =>
  unpriced ? ",unpriced_items:report_pob_items!inner()" : "";

export const listReports = createServerFn({ method: "GET" }).middleware([requireMrProfile])
  .inputValidator((i: z.input<typeof listInput>) => listInput.parse(i))
  .handler(async ({ data, context }) => {
    const s = await db();
    let query = scoped(
      s.from("call_reports")
        .select(`id,status,call_datetime,call_date_only,doctor_name,doctor_id,product_names,purpose,rep_name,mr_profile_id,created_at${unpricedSelection(data.unpriced)}`)
        .order("created_at", { ascending: false })
        .order("id"),
      context.profile,
    );
    if (data.team) query = query.in("mr_profile_id", selectedTeamIds(data.team, await reportHierarchy(s, context.profile)));
    if (data.unpriced) query = query.eq("status", "approved");
    else if (data.status && data.status !== "all") query = query.eq("status", data.status);
    const offset = data.page * PAGE_SIZE;
    const { data: rows, error } = await applyReportFilters(query, data)
      .range(offset, offset + PAGE_SIZE)
      .overrideTypes<HistoryRow[], { merge: false }>();
    if (error) throw error;
    return reportPage(rows.map(({ mr_profile_id, ...row }) => ({ ...row, is_owner: mr_profile_id === context.profile.id })));
  });

export const getReport = createServerFn({ method: "GET" }).middleware([requireMrProfile])
  .inputValidator((i: { id: string }) => z.object({ id: z.guid() }).parse(i))
  .handler(async ({ data, context }) => {
    const s = await db();
    const r = await scoped(s.from("call_reports").select("*").eq("id", data.id), context.profile).single();
    if (r.error) throw new Error("Report not found");
    const e = await s.from("report_edits").select("*").eq("report_id", data.id).order("edited_at", { ascending: false });
    if (e.error) throw e.error;
    return { report: { ...r.data, can_edit: r.data.mr_profile_id === context.profile.id }, edits: e.data ?? [] };
  });

export const createDraftFromNote = createServerFn({ method: "POST" })
  .middleware([requireMrProfile])
  .inputValidator((i: { note: string; clientDraftId: string; expectedUserId?: string; originalVoiceTranscript?: string }) =>
    z
      .object({
        note: z
          .string()
          .max(5000, "Notes must be 5,000 characters or fewer.")
          .refine((note) => note.trim().length >= 10, "Please enter at least 10 characters."),
        originalVoiceTranscript: z.string().min(1).max(5000).optional(),
        clientDraftId: z.guid(),
        expectedUserId: z.guid().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    if (data.expectedUserId && data.expectedUserId !== context.userId) {
      return { status: "error" as const, error: { kind: "account_changed", message: "Sign back into this draft's account before syncing." } };
    }
    const requestStarted = Date.now();
    try {
      const { logAiTiming, resolveAiLimits, classifyAiError, AiResilienceError } =
        await import("./ai.server");
      const noteSha = await sha256Note(data.originalVoiceTranscript === undefined
        ? data.note
        : "\0voice:" + JSON.stringify([data.note, data.originalVoiceTranscript]));
      const s = await db();
      const limits = resolveAiLimits(process.env);
      const store = createDraftRequestStore(s, context.profile.id);
      const result = await runIdempotentDraft({
        clientDraftId: data.clientDraftId,
        noteSha,
        staleAfterMs: limits.totalDeadlineMs + 30_000,
        store,
        now: Date.now,
        getErrorCode: (error) => error instanceof AiResilienceError ? error.errorCode : undefined,
        getErrorKind: (error) =>
          error instanceof AiResilienceError ? error.kind : classifyAiError(error).kind,
        getErrorMessage: (error, kind) => {
          if (error instanceof AiResilienceError) return error.message;
          const safeMessages: Record<string, string> = {
            timeout: "The AI service took too long. Your note is safe; please retry.",
            rate_limited: "The AI service is busy. Please wait a moment and retry.",
            provider_unavailable:
              "The AI service is having trouble. Your note is safe; please retry.",
            auth_or_config: "The AI service is not available right now. Please contact support.",
            bad_request: "The AI could not process this note. Please check it and try again.",
            bad_output: "The AI could not read this note. Please try rephrasing.",
            unknown: "The draft could not be created. Your note is safe; please retry.",
          };
          return (
            safeMessages[kind] ?? "The draft could not be created. Your note is safe; please retry."
          );
        },
        createReport: async () => {
          const masterStarted = Date.now();
          const master = await loadMaster(context.profile.organization_id);
          logAiTiming("master-data", {
            durationMs: Date.now() - masterStarted,
            doctors: master.doctors.length,
            products: master.products.length,
          });
          const today = todayIST();
          const promptStarted = Date.now();
          const normalized = normalizePharmaNote(data.note);
          logAiTiming("note-normalized", {
            durationMs: Date.now() - promptStarted,
            noteLength: data.note.length,
          });
          const { extractFromNote } = await import("./ai.server");
          let modelUsed: string | undefined;
          const x = await extractFromNote(
            normalized.normalized,
            master,
            today,
            data.note,
            requestStarted,
            (model) => {
              modelUsed = model;
            },
          );

          const docIds = new Set(master.doctors.map((d) => d.id));
          const prodIds = new Set(master.products.map((p) => p.id));
          const pob = normalizePob(
            { lines: x.pob },
            data.note,
            safeDate(x.call_date),
            master.products,
            master.schemes,
          );
          const doctorCandidates = filterKnownIds(x.doctor_candidate_ids, docIds);
          const productGroups = x.product_mentions
            .map((m) => ({ mention: m.mention, ids: filterKnownIds(m.candidate_ids, prodIds) }))
            .filter((m) => m.ids.length > 0);
          const doctor =
            doctorCandidates.length === 1
              ? (master.doctors.find((d) => d.id === doctorCandidates[0]) ?? null)
              : null;
          const confirmedProducts = productGroups.flatMap((g) =>
            g.ids.length === 1 && g.ids[0] ? [g.ids[0]] : [],
          );
          const ambiguousProducts = productGroups.filter((g) => g.ids.length > 1);
          const questions = [...x.clarifying_questions];
          if (x.doctor_mention && doctorCandidates.length === 0)
            questions.unshift(
              `"${x.doctor_mention}" is not in the doctor list. Which doctor did you visit?`,
            );
          const unmatchedProducts = x.product_mentions.filter(
            (m) => filterKnownIds(m.candidate_ids, prodIds).length === 0,
          );
          for (const m of unmatchedProducts)
            questions.push(`"${m.mention}" is not a known product. Please pick the right one.`);
          const callDatetime = combineDateTime(x.call_date, x.call_time);
          const dateOnly = safeDate(x.call_date);
          const productNames = confirmedProducts.flatMap((id) => {
            const p = master.products.find((p) => p.id === id);
            return p ? [p.name] : [];
          });
          const unknown = [
            !doctor && "doctor",
            !callDatetime && "call_datetime",
            confirmedProducts.length === 0 && "products",
            !x.purpose && "purpose",
            !x.feedback && "feedback",
            !x.materials_requested && "materials_requested",
            !x.follow_up_action && "follow_up_action",
            !safeDate(x.follow_up_due) && "follow_up_due",
          ].filter(Boolean) as string[];
          const insert = await idempotencyTables(s)
            .from("call_reports")
            .insert({
              organization_id: context.profile.organization_id,
              mr_profile_id: context.profile.id,
              client_draft_id: data.clientDraftId,
              updated_by: context.userId,
              rep_name: context.profile.full_name,
              original_note: data.note,
              ...(data.originalVoiceTranscript === undefined ? {} : { original_voice_transcript: data.originalVoiceTranscript }),
              intelligence: normalizeIntelligence(x, data.note, prodIds),
              ai_intelligence: normalizeIntelligence(x, data.note, prodIds),
              effectiveness: normalizeEffectiveness(x, data.note, prodIds),
              ai_effectiveness: normalizeEffectiveness(x, data.note, prodIds),
              pob,
              ai_pob: pob,
              extraction_schema_version: EXTRACTION_SCHEMA_VERSION,
              normalized_note: normalized.normalized,
              glossary_version: normalized.version,
              original_doctor_mention: x.doctor_mention,
              call_datetime: callDatetime,
              call_date_only: dateOnly,
              doctor_id: doctor?.id ?? null,
              doctor_name: doctor?.name ?? null,
              specialty: doctor?.specialty ?? null,
              clinic: doctor?.clinic ?? null,
              product_ids: confirmedProducts,
              product_names: productNames,
              purpose: x.purpose,
              feedback: x.feedback,
              materials_requested: x.materials_requested,
              follow_up_action: x.follow_up_action,
              follow_up_due: safeDate(x.follow_up_due),
              ai_unknown_fields: unknown,
              ai_doctor_choices: doctorCandidates.length > 1 ? doctorCandidates : [],
              ai_product_choices: ambiguousProducts,
              ai_questions: unresolvedQuestions(
                Array.from(new Set(questions)),
                doctor?.id ?? null,
                !!dateOnly,
              ).slice(0, 6),
              status: "draft",
            })
            .select("id")
            .single();
          if (insert.error) {
            const error = insert.error;
            if (
              error.code === "23505" &&
              error.message?.includes("call_reports_mr_profile_client_draft_id_uidx")
            ) {
              const existingReport = await store.findReport(data.clientDraftId);
              if (existingReport) return { reportId: existingReport, reused: true };
            }
            throw insert.error;
          }
          if (!insert.data) throw new Error("Draft report insert returned no row.");
          return { reportId: insert.data.id, ...(modelUsed ? { modelUsed } : {}) };
        },
      });
      logAiTiming("request-complete", {
        durationMs: Date.now() - requestStarted,
        result: result.status,
      });
      if (result.status === "done")
        return { status: "done" as const, id: result.reportId, reused: result.reused };
      if (result.status === "in_progress") return result;
      if (result.status === "error") {
        return {
          status: "error" as const,
          error: {
            kind: result.kind,
            message: "This retry key belongs to a different note. Please submit again.",
          },
        };
      }
      return { status: "error" as const, error: { kind: result.kind, message: result.message } };
    } catch {
      const { logAiTiming } = await import("./ai.server");
      logAiTiming("request-complete", {
        durationMs: Date.now() - requestStarted,
        result: "failure",
      });
      return {
        status: "error" as const,
        error: {
          kind: "unknown",
          message: "The draft could not be created. Your note is safe; please retry.",
        },
      };
    }
  });

const updateInput = z.object({
  id: z.guid(),
  fields: z.object({
    call_datetime: z.string().nullable(),
    call_date_only: z.string().nullable(),
    doctor_id: z.string().nullable(),
    product_ids: z.array(z.string()),
    purpose: z.string().nullable(),
    feedback: z.string().nullable(),
    materials_requested: z.string().nullable(),
    follow_up_action: z.string().nullable(),
    follow_up_due: z.string().nullable(),
  }),
  approve: z.boolean().optional(),
  intelligence: intelligenceSchema.optional(),
  effectiveness: effectivenessSchema.optional(),
  pob: pobSchema.optional(),
  expectedUpdatedAt: z.string().optional(),
});

function norm(v: unknown) {
  if (v == null || v === "") return null;
  if (typeof v === "object") return JSON.stringify(v);
  if (Array.isArray(v)) return [...v].sort().join(", ") || null;
  return String(v);
}

export const saveReport = createServerFn({ method: "POST" }).middleware([requireMrProfile])
  .inputValidator((i: z.infer<typeof updateInput>) => updateInput.parse(i))
  .handler(async ({ data, context }) => {
    const s = await db();
    const master = await loadMaster(context.profile.organization_id);
    const { data: current, error } = await scopedOwn(
      s.from("call_reports").select("*").eq("id", data.id),
      context.profile,
    ).single();
    if (error || !current) throw new Error("Report not found");
    if (current.status === "approved") throw new Error("Approved reports are locked.");
    if (data.expectedUpdatedAt && data.expectedUpdatedAt !== current.updated_at) throw new Error("Report changed. Reload before saving.");
    const intelligence = data.intelligence ?? readIntelligence(current.intelligence);
    validateIntelligence(intelligence, new Set(master.products.map((p) => p.id)));
    const effectiveness = data.effectiveness ?? readEffectiveness(current.effectiveness);
    validateEffectiveness(effectiveness, new Set(master.products.map((p) => p.id)));

    const f = { ...data.fields };
    const clean = (v: string | null) => (v && v.trim() ? v.trim() : null);
    f.purpose = clean(f.purpose);
    f.feedback = clean(f.feedback);
    f.materials_requested = clean(f.materials_requested);
    f.follow_up_action = clean(f.follow_up_action);
    f.follow_up_due = safeDate(f.follow_up_due);
    if (f.call_date_only && !safeDate(f.call_date_only)) throw new Error("Invalid call date");
    if (f.call_datetime && !dateFromCallDatetime(f.call_datetime)) throw new Error("Invalid call date or time");
    const datetimeDate = dateFromCallDatetime(f.call_datetime);
    if (datetimeDate && f.call_date_only && datetimeDate !== f.call_date_only) throw new Error("Call date and time disagree");
    f.call_date_only = safeDate(f.call_date_only) ?? datetimeDate;

    const doctor = f.doctor_id ? master.doctors.find((d) => d.id === f.doctor_id) : null;
    if (f.doctor_id && !doctor) throw new Error("Unknown doctor");
    const prodSet = new Set(master.products.map((p) => p.id));
    if (f.product_ids.some((id) => !prodSet.has(id))) throw new Error("Unknown product");
    const requestedPob = restoreAiStatedPrices(
      data.pob ?? readPob(Reflect.get(current, "pob")),
      Reflect.get(current, "ai_pob"),
    );
    const pob = normalizePob(
      requestedPob,
      current.original_note,
      safeDate(f.call_date_only) ?? dateFromCallDatetime(f.call_datetime),
      master.products,
      master.schemes,
    );

    const edits: { report_id: string; field: string; old_value: string | null; new_value: string | null }[] = [];
    for (const k of EDITABLE_FIELDS) {
      const previous = k === "pob" ? Reflect.get(current, "pob") : current[k as keyof typeof current];
      const before = k === "call_datetime" && previous ? new Date(String(previous)).toISOString() : previous;
      const fieldValue = k === "pob" ? pob : f[k as keyof typeof f];
      const after = k === "call_datetime" && fieldValue ? new Date(String(fieldValue)).toISOString() : fieldValue;
      if (norm(before) !== norm(after)) edits.push({ report_id: data.id, field: k, old_value: norm(before), new_value: norm(after) });
    }

    if (data.approve) {
      const missing = missingRequired(f);
      if (missing.length) throw new Error(`Please fill: ${missing.join(", ")}`);
    }

    const now = new Date().toISOString();
    const { error: upErr } = await scopedOwn(
      pobReportUpdate(s.from("call_reports"), {
          ...f,
          intelligence,
          effectiveness,
          pob,
          ai_questions: unresolvedQuestions(current.ai_questions, f.doctor_id, !!f.call_date_only),
          doctor_name: doctor?.name ?? null,
          specialty: doctor?.specialty ?? null,
          clinic: doctor?.clinic ?? null,
          product_names: f.product_ids.flatMap((id) => { const p = master.products.find((p) => p.id === id); return p ? [p.name] : []; }),
          updated_at: now,
          updated_by: context.userId,
          ...(data.approve ? { status: "approved", approved_at: now } : {}),
        })
        .eq("id", data.id)
        .eq("status", "draft")
        .eq("updated_at", current.updated_at),
      context.profile,
    )
      .select("id")
      .single();
    if (upErr) throw new Error("Report changed or was locked. Reload before saving.");
    return { ok: true, edits: edits.length };
  });

export const deleteDraft = createServerFn({ method: "POST" }).middleware([requireMrProfile])
  .inputValidator((i: { id: string }) => z.object({ id: z.guid() }).parse(i))
  .handler(async ({ data, context }) => {
    const s = await db();
    const { error } = await scopedOwn(
      softDeleteReportQuery(s.from("call_reports"), {
        deleted_at: new Date().toISOString(),
        deleted_by: context.userId,
        updated_by: context.userId,
      }).eq("id", data.id).eq("status", "draft"),
      context.profile,
    ).select("id").single();
    if (error) throw error;
    return { ok: true };
  });

const followUpInput = z.object({ page: pageInput, done: z.boolean(), approvals: z.boolean().optional() });
export const listFollowUps = createServerFn({ method: "GET" }).middleware([requireMrProfile])
  .inputValidator((input: z.input<typeof followUpInput>) => followUpInput.parse(input))
  .handler(async ({ data: input, context }) => {
    const s = await db();
    const profile = context.profile;
    const isAreaManager = profile.role === "asm";
    const directMrIds = isAreaManager
      ? (await reportHierarchy(s, profile))
          .filter((row) => row.role === "mr" && row.reports_to === profile.id)
          .map((row) => row.id)
      : [];
    if (input.approvals && (!directMrIds.length || input.done)) {
      return { ...reportPage([]), isAreaManager };
    }
    const today = todayIST();
    const offset = input.page * PAGE_SIZE;
    const queryProfile: ScopedMrProfile = input.approvals
      ? { ...profile, reportScope: { kind: "profiles", profileIds: directMrIds } }
      : profile;
    const query = scoped(
      s.from("call_reports")
        .select("id,doctor_name,follow_up_action,follow_up_due,follow_up_done,product_names,rep_name,mr_profile_id")
        .eq("status", "approved")
        .eq("follow_up_done", input.done)
        .not("follow_up_action", "is", null)
        .order("follow_up_due", { ascending: true, nullsFirst: false })
        .order("id")
        .range(offset, offset + PAGE_SIZE),
      queryProfile,
    );
    if (input.approvals) query.lt("follow_up_due", today);
    const { data, error } = await query;
    if (error) throw error;
    const rows = data.map(({ mr_profile_id, ...row }) => {
      const isOwner = mr_profile_id === profile.id;
      const pastDue = row.follow_up_due !== null && row.follow_up_due < today;
      const requiresApproval = isOwner && profile.role === "mr" && pastDue;
      return {
        ...row,
        is_owner: isOwner,
        can_toggle: isOwner && !requiresApproval,
        awaiting_approval: requiresApproval && !row.follow_up_done,
        can_approve: !!input.approvals && !row.follow_up_done && pastDue && directMrIds.includes(mr_profile_id ?? ""),
      };
    });
    return { ...reportPage(rows), isAreaManager };
  });

export const setFollowUpDone = createServerFn({ method: "POST" }).middleware([requireMrProfile])
  .inputValidator((i: { id: string; done: boolean; expectedUserId?: string }) =>
    z.object({ id: z.guid(), done: z.boolean(), expectedUserId: z.guid().optional() }).parse(i),
  )
  .handler(async ({ data, context }) => {
    if (data.expectedUserId && data.expectedUserId !== context.userId) {
      throw new Error("Your signed-in account changed. Reload Follow-ups and try again.");
    }
    const s = await db();
    const { data: changed, error } = await s.rpc("set_follow_up_done", {
      p_report_id: data.id,
      p_actor_user_id: context.userId,
      p_done: data.done,
    });
    if (error || !changed) throw new Error("This follow-up is no longer eligible for that update.");
    return { ok: true };
  });

export const exportApprovedCsv = createServerFn({ method: "GET" }).middleware([requireMrProfile]).inputValidator((input?: z.input<typeof reportFilters>) => reportFilters.parse(input ?? {})).handler(async ({ context, data }) => {
  const s = await db();
  const teamIds = data.team ? selectedTeamIds(data.team, await reportHierarchy(s, context.profile)) : undefined;
  const rows: Record<string, unknown>[] = [];
  let lastId: string | undefined;
  while (true) {
    const query = scoped(
      s.from("call_reports").select(`*${unpricedSelection(data.unpriced)}`).eq("status", "approved").order("id").limit(250),
      context.profile,
    );
    if (teamIds) query.in("mr_profile_id", teamIds);
    if (lastId) query.gt("id", lastId);
    const { data: page, error } = await applyReportFilters(query, data).overrideTypes<ReportRow[], { merge: false }>();
    if (error) throw error;
    const lastRow = page.at(-1);
    if (!lastRow) return toExportCsv(rows);
    rows.push(...page);
    lastId = lastRow.id;
  }
});
