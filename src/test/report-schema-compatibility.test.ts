import { describe, expect, it } from "vitest";
import { z } from "zod";
import { extractionSchema } from "@/lib/ai.server";
import { localDraftStore } from "@/lib/local-drafts";
import { pobSchema } from "@/lib/pob";
import { memoryStorage } from "./memory-storage";

const extraction = {
  doctor_mention: null,
  doctor_candidate_ids: [],
  product_mentions: [{ mention: "Example brand", candidate_ids: [] }],
  call_date: null,
  call_time: null,
  purpose: null,
  feedback: null,
  materials_requested: null,
  follow_up_action: null,
  follow_up_due: null,
  clarifying_questions: [],
  competitors: [],
  barriers: [],
  samples: [],
  collateral: [],
  commitments: [],
  hcp_tier: null,
  access_quality: "Unknown",
  pob: [],
};

describe("Zod 4 report schema compatibility", () => {
  it("keeps unknown extraction fields nullable but required, with typed arrays", () => {
    const parsed = extractionSchema.parse({ ...extraction, ignored: true });
    expect(parsed).toEqual(extraction);
    expect(extractionSchema.safeParse({ ...extraction, doctor_mention: undefined }).success).toBe(
      false,
    );
    expect(extractionSchema.safeParse({ ...extraction, product_mentions: null }).success).toBe(
      false,
    );
    expect(
      extractionSchema.safeParse({ ...extraction, product_mentions: [{ mention: "Example" }] })
        .success,
    ).toBe(false);
    const schema = z.toJSONSchema(extractionSchema);
    expect(schema.required).toEqual(
      expect.arrayContaining(["doctor_mention", "product_mentions", "pob"]),
    );
    expect(schema.properties?.["pob"]).toMatchObject({ type: "array", maxItems: 30 });
  });

  it("reads legacy queued IDs and leaves optional voice text absent", () => {
    const id = "00000000-0000-4000-0000-000000000001";
    const storage = memoryStorage();
    const draft = { id, createdAt: 1, status: "queued", note: "Fictional post-visit note." };
    storage.setItem("legacy:" + id, JSON.stringify(draft));
    expect(localDraftStore(storage, "legacy:").get(id)).toEqual(draft);
  });

  it("keeps the order arrays bounded and rejects invalid enum values", () => {
    expect(pobSchema.parse({ lines: [] })).toEqual({ lines: [] });
    const invalid = {
      product_mention: "Example",
      candidate_ids: [],
      quantity: 1,
      status: "invalid",
      scheme_mention: null,
      evidence: null,
    };
    const result = pobSchema.safeParse({ lines: [invalid] });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.some((issue) => issue.path.join(".") === "lines.0.status")).toBe(
        true,
      );
  });
});
