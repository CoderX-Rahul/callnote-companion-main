import { z } from "zod";
import { generateClientDraftId } from "./draft-idempotency";

const baseDraft = z.object({ id: z.guid(), createdAt: z.number().finite() });
const draftSchema = z.discriminatedUnion("status", [
  baseDraft.extend({
    status: z.literal("queued"),
    note: z.string().max(5000),
    originalVoiceTranscript: z.string().max(5000).optional(),
    message: z.string().optional(),
  }),
  baseDraft.extend({ status: z.literal("review"), reportId: z.guid() }),
]);
export type LocalDraft = z.infer<typeof draftSchema>;
type QueuedDraft = Extract<LocalDraft, { status: "queued" }>;

export function localDraftPrefix(userId: string) {
  const backend = import.meta.env["VITE_SUPABASE_URL"]?.replace(/\/+$/, "") ?? "";
  return `fieldiq:local-drafts:v1:${encodeURIComponent(backend)}:${userId}:`;
}

export function localDraftStore(storage: Storage, prefix: string) {
  function get(id: string) {
    const raw = storage.getItem(prefix + id);
    if (raw === null) return undefined;
    const draft = draftSchema.parse(JSON.parse(raw));
    if (draft.id !== id) throw new Error("Invalid local draft key.");
    return draft;
  }

  return {
    get,
    list() {
      const drafts: LocalDraft[] = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (!key?.startsWith(prefix)) continue;
        const draft = get(key.slice(prefix.length));
        if (draft) drafts.push(draft);
      }
      return drafts.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    },
    put(draft: LocalDraft) {
      storage.setItem(prefix + draft.id, JSON.stringify(draft));
    },
    remove(id: string) {
      storage.removeItem(prefix + id);
    },
  };
}

export function newLocalDraft(note: string, previousCreatedAt = 0, originalVoiceTranscript?: string): QueuedDraft {
  return {
    id: generateClientDraftId(),
    createdAt: Math.max(Date.now(), previousCreatedAt + 1),
    status: "queued",
    note,
    ...(originalVoiceTranscript ? { originalVoiceTranscript } : {}),
  };
}

export function removeLocalReview(userId: string, reportId: string) {
  const store = localDraftStore(window.localStorage, localDraftPrefix(userId));
  const match = store
    .list()
    .find((draft) => draft.status === "review" && draft.reportId === reportId);
  if (match) store.remove(match.id);
  return !!match;
}

type DraftResult =
  | { status: "done"; id: string }
  | { status: "in_progress" }
  | { status: "error"; error: { kind: string; message: string } };

export async function syncLocalDrafts({
  store,
  send,
  only,
  onProgress,
  shouldContinue,
}: {
  store: ReturnType<typeof localDraftStore>;
  send: (draft: QueuedDraft) => Promise<DraftResult>;
  only?: string | undefined;
  onProgress: (id: string) => void;
  shouldContinue: () => boolean;
}) {
  let ready = 0;
  let needsAttention = 0;
  let paused = false;
  let reportId: string | undefined;

  for (const draft of store.list()) {
    if (!shouldContinue()) break;
    if ((only && draft.id !== only) || draft.status !== "queued") continue;
    if (store.get(draft.id)?.status !== "queued") continue;
    onProgress(draft.id);

    let result: DraftResult;
    try {
      result = await send(draft);
    } catch {
      result = {
        status: "error",
        error: { kind: "connection", message: "Could not reach the service. Try syncing again." },
      };
    }
    if (result.status === "done") {
      if (store.get(draft.id)?.status === "queued") {
        store.put({
          id: draft.id,
          createdAt: draft.createdAt,
          status: "review",
          reportId: result.id,
        });
        ready++;
        reportId = result.id;
      }
      continue;
    }

    const message =
      result.status === "in_progress"
        ? "This draft is still processing. Try syncing again shortly."
        : result.error.message;
    if (store.get(draft.id)?.status === "queued") store.put({ ...draft, message });
    if (
      result.status === "error" &&
      ["bad_output", "bad_request", "key_reuse_conflict"].includes(result.error.kind)
    ) {
      needsAttention++;
      continue;
    }
    paused = true;
    break;
  }

  return { ready, needsAttention, paused, reportId };
}
