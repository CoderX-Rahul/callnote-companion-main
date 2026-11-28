import { memoryStorage } from "./memory-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDraftStore, syncLocalDrafts } from "@/lib/local-drafts";

afterEach(() => vi.unstubAllGlobals());

const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const report = "00000000-0000-4000-8000-000000000003";
const created = { status: "done" as const, id: report };
const note = "  Fictional call note.  ";
const queue = () => localDraftStore(window.localStorage, "test-account:");
const options = { shouldContinue: () => true, onProgress: () => {} };

describe("local draft sync", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    queue().put({ id: second, createdAt: 2, status: "queued", note: "Second fictional note." });
    queue().put({ id: first, createdAt: 1, status: "queued", note });
  });

  it("isolates accounts and sends exact notes in order, one request at a time", async () => {
    expect(localDraftStore(window.localStorage, "other-account:").list()).toEqual([]);
    let resolveFirst!: (value: typeof created) => void;
    const pending = new Promise<typeof created>((resolve) => {
      resolveFirst = resolve;
    });
    const send = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(created);
    const sync = syncLocalDrafts({ ...options, store: queue(), send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ id: first, note });
    resolveFirst(created);
    expect(await sync).toMatchObject({ ready: 2, paused: false });
    expect(send.mock.calls[1]?.[0]).toMatchObject({ id: second });
    expect(queue().list()).toEqual([
      { id: first, createdAt: 1, status: "review", reportId: report },
      { id: second, createdAt: 2, status: "review", reportId: report },
    ]);
    expect(await syncLocalDrafts({ ...options, store: queue(), send })).toMatchObject({ ready: 0 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("pauses on a lost response, then retries with the same ID and bytes after reloading", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValue(created);
    expect(await syncLocalDrafts({ ...options, store: queue(), send })).toMatchObject({
      ready: 0,
      paused: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue().get(first)).toMatchObject({ status: "queued", note });
    expect(queue().get(second)).toMatchObject({ status: "queued" });
    expect(await syncLocalDrafts({ ...options, store: queue(), send })).toMatchObject({ ready: 2 });
    expect(send.mock.calls[1]?.[0]).toMatchObject({ id: first, note });
  });

  it("leaves a note needing correction on the device and processes the next note", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        status: "error",
        error: { kind: "bad_output", message: "Please rephrase this note." },
      })
      .mockResolvedValueOnce(created);
    expect(await syncLocalDrafts({ ...options, store: queue(), send })).toMatchObject({
      ready: 1,
      needsAttention: 1,
    });
    expect(queue().get(first)).toMatchObject({
      status: "queued",
      message: "Please rephrase this note.",
    });
    expect(queue().get(second)).toMatchObject({ status: "review" });
  });

  it("preserves processing and storage failures without consuming later notes", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ status: "in_progress" })
      .mockResolvedValue(created);
    const store = queue();
    expect(await syncLocalDrafts({ ...options, store, send })).toMatchObject({ paused: true });
    vi.spyOn(store, "put").mockImplementationOnce(() => {
      throw new Error("Quota exceeded");
    });
    await expect(syncLocalDrafts({ ...options, store, send })).rejects.toThrow("Quota exceeded");
    expect(send).toHaveBeenCalledTimes(2);
    expect(queue().get(first)).toMatchObject({ status: "queued", note });
    expect(queue().get(second)).toMatchObject({ status: "queued" });
  });
});
