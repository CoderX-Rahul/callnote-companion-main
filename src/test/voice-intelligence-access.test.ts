import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: [] as ((input: {
    data: FormData;
    context: { userId: string; profile: { id: string; organization_id: string } };
  }) => Promise<unknown>)[],
  catalog: vi.fn(),
  transcribe: vi.fn(),
  middleware: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const chain = {
      middleware: (guards: unknown) => {
        mocks.middleware(guards);
        return chain;
      },
      validator: () => chain,
      handler: (fn: (typeof mocks.handlers)[number]) => {
        mocks.handlers.push(fn);
        return fn;
      },
    };
    return chain;
  },
}));
vi.mock("@/lib/mr-auth", () => ({ requireMrProfile: "active-profile-guard" }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: "service-client" }));
vi.mock("@/lib/pob-db", () => ({ loadCompanyCatalog: mocks.catalog }));
vi.mock("@/lib/voice-intelligence.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice-intelligence.server")>()),
  sarvamProvider: () => ({ transcribe: mocks.transcribe }),
}));
import "@/lib/voice-intelligence.functions";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("uses the active profile and keeps organization dictionaries separate", async () => {
  vi.stubEnv("FIELDIQ_VOICE_PROVIDER", "sarvam");
  vi.stubEnv("FIELDIQ_VOICE_ORGANIZATIONS", "company-a, company-b");
  vi.stubEnv("FIELDIQ_VOICE_TERMS_COMPANY_A", '["Only A"]');
  vi.stubEnv("FIELDIQ_VOICE_TERMS_COMPANY_B", '["Only B"]');
  vi.stubEnv("SARVAM_API_KEY", "synthetic-key");
  mocks.catalog.mockResolvedValue({ products: [{ name: "Catalog A" }] });
  mocks.transcribe.mockResolvedValue({
    transcript: "Verified mock result",
    originalTranscript: "Verified mock result",
  });
  vi.spyOn(console, "info").mockImplementation(() => {});
  expect(mocks.middleware).toHaveBeenCalledWith(["active-profile-guard"]);
  const handler = mocks.handlers[1]!;
  const data = new FormData();
  data.set("audio", new Blob(["fixture"], { type: "audio/webm" }));
  data.set("userId", "wrong-user");
  data.set("organizationId", "company-b");
  const context = { userId: "user-a", profile: { id: "profile-a", organization_id: "company-a" } };
  expect(await handler({ data, context })).toMatchObject({ ok: false });
  data.set("userId", "user-a");
  expect(
    await handler({
      data,
      context: { ...context, profile: { ...context.profile, organization_id: "unlisted" } },
    }),
  ).toMatchObject({ ok: false });
  expect(mocks.catalog).not.toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();

  expect(await handler({ data, context })).toEqual({
    ok: true,
    transcript: "Verified mock result",
    originalTranscript: "Verified mock result",
  });
  expect(mocks.catalog).toHaveBeenCalledExactlyOnceWith("service-client", "company-a");
  const terms = mocks.transcribe.mock.calls[0]?.[1];
  expect(terms).toEqual(expect.arrayContaining(["Only A", "Catalog A"]));
  expect(terms).not.toContain("Only B");
});
