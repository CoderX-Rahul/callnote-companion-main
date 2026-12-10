import { z } from "zod";
import { safeDate, verbatimEvidence } from "./report-rules";

export const EXTRACTION_SCHEMA_VERSION = 2;
export const POB_STATUSES = ["Booked", "Tentative", "Unknown"] as const;

export const extractedPobLineSchema = z.object({
  mention: z.string(),
  candidate_ids: z.array(z.string()),
  quantity: z.number().int().nonnegative().max(999_999_999).nullable(),
  status: z.enum(POB_STATUSES),
  scheme_mention: z.string().nullable(),
  stated_unit_price: z.number().nonnegative().max(99_999_999.99).nullable(),
  evidence: z.string().nullable(),
});
export type ExtractedPobLine = z.infer<typeof extractedPobLineSchema>;

export const pobLineSchema = z.object({
  product_mention: z.string(),
  candidate_ids: z.array(z.string()),
  product_id: z.string().nullable(),
  quantity: z.number().int().nonnegative().max(999_999_999).nullable(),
  scheme_mention: z.string().nullable(),
  scheme_id: z.guid().nullable(),
  scheme_declined: z.literal(true).optional(),
  status: z.enum(POB_STATUSES),
  free_quantity: z.number().int().nonnegative().nullable(),
  unit_mrp_snapshot: z.number().nonnegative().nullable(),
  unit_ptr_snapshot: z.number().nonnegative().nullable().optional(),
  ptr_line_value: z.number().nonnegative().nullable().optional(),
  discount_pct_snapshot: z.number().min(0).max(100).nullable(),
  line_value: z.number().nonnegative().nullable(),
  stated_unit_price: z.number().nonnegative().nullable(),
  evidence: z.string().nullable(),
  warnings: z.array(z.string()),
});
export const pobSchema = z.object({ lines: z.array(pobLineSchema).max(30) });
export type PobLine = z.infer<typeof pobLineSchema>;
export type PobDocument = z.infer<typeof pobSchema>;

export type ProductForPob = {
  id: string;
  name: string;
  mrp: number | string | null;
  ptr?: number | string | null;
  category?: string | null;
};
export type ProductScheme = {
  id: string;
  product_id: string;
  label: string;
  scheme_type: "free_goods" | "discount_percent";
  buy_qty: number | null;
  free_qty: number | null;
  discount_pct: number | string | null;
  active: boolean;
  valid_from: string | null;
  valid_to: string | null;
};

export function emptyPob(): PobDocument {
  return { lines: [] };
}

function decimalMinorUnits(value: number | string | null | undefined): bigint | null {
  if (value == null || value === "") return null;
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole = "0", fraction = ""] = text.split(".");
  if (fraction.length > 2) return null;
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

function amountFromMinor(minor: bigint): number {
  return Number(minor) / 100;
}

/** Computes INR using integer paise throughout; percentage fractions round half-up. */
export function computePobLine(input: {
  quantity: number | null;
  unitMrp: number | string | null;
  discountPct?: number | string | null;
  buyQty?: number | null;
  freeQty?: number | null;
}) {
  const pricePaise = decimalMinorUnits(input.unitMrp);
  const q = input.quantity;
  const discountPaise = decimalMinorUnits(input.discountPct ?? 0);
  const discountBasisPoints = discountPaise;
  const hasFreeGoodsScheme =
    input.buyQty != null && input.buyQty > 0 && input.freeQty != null && input.freeQty > 0;
  const freeQuantity = hasFreeGoodsScheme
    ? q !== null && Number.isInteger(q) && q >= 0
      ? Math.floor(q / input.buyQty!) * input.freeQty!
      : null
    : 0;
  if (
    pricePaise === null ||
    q === null ||
    !Number.isInteger(q) ||
    q < 0 ||
    discountBasisPoints === null
  ) {
    return { freeQuantity, lineValue: null };
  }
  const grossPaise = BigInt(q) * pricePaise;
  const discount = BigInt(discountBasisPoints);
  const netPaise = (grossPaise * (10_000n - discount) + 5_000n) / 10_000n;
  if (netPaise > 999_999_999_999n) return { freeQuantity, lineValue: null };
  return { freeQuantity, lineValue: amountFromMinor(netPaise) };
}

export type ParsedSchemeMention =
  | { scheme_type: "free_goods"; buy_qty: number; free_qty: number }
  | { scheme_type: "discount_percent"; discount_pct: number };

export function parseSchemeMention(value: string | null | undefined): ParsedSchemeMention | null {
  if (!value) return null;
  const text = value.trim();
  const free =
    /^(\d{1,6})\s*\+\s*(\d{1,6})(?:\s+free)?$/i.exec(text) ??
    /^buy\s+(\d{1,6})\s*,?\s*get\s+(\d{1,6})\s+free$/i.exec(text);
  if (free)
    return { scheme_type: "free_goods", buy_qty: Number(free[1]), free_qty: Number(free[2]) };
  const pct = /^(\d{1,3}(?:\.\d{1,2})?)\s*%(?:\s+(?:discount|off))?$/i.exec(text);
  if (pct && Number(pct[1]) > 0 && Number(pct[1]) <= 100)
    return { scheme_type: "discount_percent", discount_pct: Number(pct[1]) };
  return null;
}

// Recover explicit offers only from the verified quote for this order line.
function schemesInEvidence(evidence: string) {
  return Array.from(
    evidence.matchAll(/(?<![\d.])\b(?:buy\s+\d{1,6}\s*,?\s*get\s+\d{1,6}\s+free\b|\d{1,6}\s*\+\s*\d{1,6}\b|\d{1,3}(?:\.\d{1,2})?\s*%(?:\s+(?:discount|off)\b)?)/gi),
    (match) => match[0],
  );
}

export function readPob(value: unknown): PobDocument {
  const parsed = pobSchema.safeParse(value);
  return parsed.success ? parsed.data : emptyPob();
}

/** Browser input cannot replace extracted prices; retain only the immutable AI snapshot value. */
export function restoreAiStatedPrices(value: PobDocument, aiSnapshot: unknown): PobDocument {
  const trusted = readPob(aiSnapshot);
  return {
    lines: value.lines.map((line) => {
      const source = trusted.lines.find(
        (candidate) =>
          candidate.product_mention === line.product_mention &&
          candidate.evidence === line.evidence,
      );
      return { ...line, stated_unit_price: source?.stated_unit_price ?? null };
    }),
  };
}

function isSchemeValid(scheme: ProductScheme, date: string | null) {
  return (
    !!date &&
    scheme.active &&
    (!scheme.valid_from || scheme.valid_from <= date) &&
    (!scheme.valid_to || scheme.valid_to >= date)
  );
}

export function normalizePob(
  input: { lines: Array<Partial<PobLine> & Partial<ExtractedPobLine>> },
  originalNote: string,
  callDate: string | null,
  products: ProductForPob[],
  schemes: ProductScheme[],
): PobDocument {
  const productById = new Map(products.map((p) => [p.id, p]));
  const date = safeDate(callDate);
  const lines = input.lines.slice(0, 30).map((raw) => {
    const mention =
      String(raw.product_mention ?? raw.mention ?? "")
        .trim()
        .slice(0, 200) || "Unknown product";
    const candidateIds = [
      ...new Set(
        (raw.candidate_ids ?? []).filter(
          (id): id is string => typeof id === "string" && productById.has(id),
        ),
      ),
    ];
    const requestedId =
      typeof raw.product_id === "string" && productById.has(raw.product_id) ? raw.product_id : null;
    const productId = requestedId ?? (candidateIds.length === 1 ? (candidateIds[0] ?? null) : null);
    const product = productId ? productById.get(productId) : null;
    const evidence = verbatimEvidence(raw.evidence, originalNote);
    const numericEvidence = !!evidence;
    const quantity =
      numericEvidence &&
      typeof raw.quantity === "number" &&
      Number.isInteger(raw.quantity) &&
      raw.quantity >= 0 &&
      raw.quantity <= 999_999_999
        ? raw.quantity
        : null;
    const statedUnitPrice =
      numericEvidence &&
      typeof raw.stated_unit_price === "number" &&
      Number.isFinite(raw.stated_unit_price) &&
      raw.stated_unit_price >= 0 &&
      raw.stated_unit_price <= 99_999_999.99
        ? amountFromMinor(decimalMinorUnits(raw.stated_unit_price) ?? 0n)
        : null;
    const status = numericEvidence ? (raw.status ?? "Unknown") : "Unknown";
    const suppliedScheme =
      typeof raw.scheme_mention === "string" && raw.scheme_mention.trim()
        ? raw.scheme_mention.trim().slice(0, 120)
        : null;
    const sourceSchemes = evidence ? schemesInEvidence(evidence) : [];
    const suppliedTerms = parseSchemeMention(suppliedScheme);
    const quotedText = evidence?.toLowerCase();
    const orderQuote =
      quotedText?.includes(mention.toLowerCase()) ||
      (product && quotedText?.includes(product.name.toLowerCase()));
    const recoveredScheme =
      orderQuote && sourceSchemes.length === 1 && /\+|free\b|discount\b|off\b/i.test(sourceSchemes[0]!)
        ? sourceSchemes[0]!
        : null;
    const schemeMention = raw.scheme_declined
      ? null
      : suppliedTerms
        ? suppliedScheme
        : (recoveredScheme ?? suppliedScheme);
    const parsedMention = parseSchemeMention(schemeMention);
    const verifiedScheme =
      orderQuote && parsedMention !== null && sourceSchemes.some(
        (source) => JSON.stringify(parseSchemeMention(source)) === JSON.stringify(parsedMention),
      );
    const eligible =
      productId && parsedMention && verifiedScheme
        ? schemes.filter(
            (scheme) =>
              scheme.product_id === productId &&
              isSchemeValid(scheme, date) &&
              (parsedMention.scheme_type === "free_goods"
                ? scheme.scheme_type === "free_goods" &&
                  scheme.buy_qty === parsedMention.buy_qty &&
                  scheme.free_qty === parsedMention.free_qty
                : scheme.scheme_type === "discount_percent" &&
                  Number(scheme.discount_pct) === parsedMention.discount_pct),
          )
        : [];
    const selectedId =
      typeof raw.scheme_id === "string" && eligible.some((scheme) => scheme.id === raw.scheme_id)
        ? raw.scheme_id
        : eligible.length === 1 && sourceSchemes.length === 1
          ? (eligible[0]?.id ?? null)
          : null;
    const selected = eligible.find((scheme) => scheme.id === selectedId) ?? null;
    const linePricing = {
      quantity,
      discountPct: selected?.scheme_type === "discount_percent" ? selected.discount_pct : null,
      buyQty: selected?.scheme_type === "free_goods" ? selected.buy_qty : null,
      freeQty: selected?.scheme_type === "free_goods" ? selected.free_qty : null,
    };
    const calculation = computePobLine({ ...linePricing, unitMrp: product?.mrp ?? null });
    const { lineValue: ptrLineValue } = computePobLine({
      ...linePricing,
      unitMrp: product?.ptr ?? null,
    });
    const warnings: string[] = [];
    if (schemeMention && !parsedMention) warnings.push("Unrecognized scheme mention");
    else if (schemeMention && !verifiedScheme) warnings.push("Scheme terms are missing from the order evidence");
    else if (!selected && !raw.scheme_declined && sourceSchemes.length > 1) warnings.push("Multiple scheme terms in order evidence. Review the source quote.");
    else if (schemeMention && eligible.length === 0) warnings.push("scheme not in master");
    else if (eligible.length > 1 && !selectedId) warnings.push("Ambiguous scheme match");
    if (
      statedUnitPrice !== null &&
      product?.ptr != null &&
      Math.abs(statedUnitPrice - Number(product.ptr)) >= 0.01
    )
      warnings.push("Stated unit price differs from catalog PTR");
    return {
      product_mention: mention,
      candidate_ids: candidateIds,
      product_id: productId,
      quantity,
      scheme_mention: schemeMention,
      scheme_id: selectedId,
      ...(raw.scheme_declined ? { scheme_declined: true as const } : {}),
      status,
      free_quantity:
        parsedMention?.scheme_type === "free_goods" && !selected ? null : calculation.freeQuantity,
      unit_mrp_snapshot: product?.mrp == null ? null : Number(product.mrp),
      unit_ptr_snapshot: product?.ptr == null ? null : Number(product.ptr),
      ptr_line_value: ptrLineValue,
      discount_pct_snapshot:
        selected?.scheme_type === "discount_percent" ? Number(selected.discount_pct) : null,
      line_value: calculation.lineValue,
      stated_unit_price: statedUnitPrice,
      evidence,
      warnings,
    } satisfies PobLine;
  });
  return { lines };
}

export type PobTotals = {
  approved_calls: number;
  booked_calls: number;
  booked_lines: number;
  missing_ptr_lines: number;
  booked_value: number;
};
export type HierarchyRow = {
  id: string;
  reports_to: string | null;
  role: string;
  full_name: string;
  employee_code: string | null;
};

export function dashboardTeamOptions(viewerId: string, hierarchy: HierarchyRow[]) {
  const members = new Map(hierarchy.filter((row) => row.id !== viewerId).map((row) => [row.id, row]));
  const children = new Map<string, HierarchyRow[]>();
  const nameCounts = new Map<string, number>();
  for (const row of members.values()) {
    const parent = row.reports_to && members.has(row.reports_to) ? row.reports_to : viewerId;
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
    nameCounts.set(row.full_name, (nameCounts.get(row.full_name) ?? 0) + 1);
  }
  const options: { id: string; name: string; depth: number }[] = [];
  function append(parent: string, depth: number) {
    const group = children.get(parent) ?? [];
    for (const row of group.sort((a, b) => a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id))) {
      const name = (nameCounts.get(row.full_name) ?? 0) > 1
        ? `${row.full_name} (${row.employee_code || row.id.slice(-8)})`
        : row.full_name;
      options.push({ id: row.id, name, depth });
      append(row.id, depth + 1);
    }
  }
  append(viewerId, 0);
  return options;
}
export type PobRollupRow = PobTotals & { profile_id: string | null; label: string; role: string };

const ZERO: PobTotals = { approved_calls: 0, booked_calls: 0, booked_lines: 0, missing_ptr_lines: 0, booked_value: 0 };
function addTotals(target: PobTotals, value: PobTotals) {
  target.approved_calls += value.approved_calls;
  target.booked_calls += value.booked_calls;
  target.booked_lines += value.booked_lines;
  target.missing_ptr_lines += value.missing_ptr_lines;
  target.booked_value = Math.round((target.booked_value + value.booked_value) * 100) / 100;
}

export function sumPobTotals(ids: Iterable<string>, totals: Map<string, PobTotals>): PobTotals {
  const sum = { ...ZERO };
  for (const id of ids) addTotals(sum, totals.get(id) ?? ZERO);
  return sum;
}

export function rollUpByDirectReport(
  viewer: HierarchyRow,
  hierarchyRows: HierarchyRow[],
  totalsByProfile: Map<string, PobTotals> | Record<string, PobTotals>,
): PobRollupRow[] {
  const totals =
    totalsByProfile instanceof Map ? totalsByProfile : new Map(Object.entries(totalsByProfile));
  const inTree = new Set<string>([viewer.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of hierarchyRows)
      if (row.reports_to && inTree.has(row.reports_to) && !inTree.has(row.id)) {
        inTree.add(row.id);
        changed = true;
      }
  }
  const direct = hierarchyRows.filter((row) => row.reports_to === viewer.id);
  if (viewer.role === "mr")
    return [
      {
        profile_id: viewer.id,
        label: viewer.full_name,
        role: "mr",
        ...{ ...(totals.get(viewer.id) ?? ZERO) },
      },
    ];
  const output: PobRollupRow[] = direct.map((child) => {
    const subtree = new Set<string>([child.id]);
    let hasChild = true;
    while (hasChild) {
      hasChild = false;
      for (const row of hierarchyRows)
        if (row.reports_to && subtree.has(row.reports_to) && !subtree.has(row.id)) {
          subtree.add(row.id);
          hasChild = true;
        }
    }
    const sum = sumPobTotals(subtree, totals);
    return {
      profile_id: child.id,
      label: child.full_name,
      role: child.role,
      ...sum,
    };
  });
  const assigned = new Set<string>([viewer.id]);
  for (const id of inTree) assigned.add(id);
  const unassigned = hierarchyRows.filter((row) => !assigned.has(row.id));
  if (unassigned.length) {
    const sum = { ...ZERO };
    for (const row of unassigned) addTotals(sum, totals.get(row.id) ?? ZERO);
    output.push({ profile_id: null, label: "Unassigned", role: "unassigned", ...sum });
  }
  return output;
}
