import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Sparkles, Loader2 } from "lucide-react";
import { AppShell, PageHeader } from "@/components/AppShell";
import { VoiceIntelligenceControl } from "@/components/VoiceIntelligenceControl";
import { Button } from "@/components/ui/button";
import { createDraftFromNote } from "@/lib/reports.functions";
import {
  localDraftPrefix,
  localDraftStore,
  newLocalDraft,
  syncLocalDrafts,
  type LocalDraft,
} from "@/lib/local-drafts";

export const Route = createFileRoute("/_authenticated/new")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "New call report — FieldIQ Pharma" },
      {
        name: "description",
        content: "Describe your doctor visit and let AI draft the call report.",
      },
      { property: "og:title", content: "New call report — FieldIQ Pharma" },
      {
        property: "og:description",
        content: "Describe your doctor visit and let AI draft the call report.",
      },
    ],
  }),
  component: NewCallRoute,
});

const EXAMPLE = `Visit
On 2026-12-03 at 11:15 AM IST, I met Dr. Anita Sharma, cardiologist at Heartline Clinic, Pune. Dr. Sharma is classified as HCP tier B. We had a detailed face-to-face discussion.

Purpose and products discussed
I visited to review stock and share product information for Cardiovex 10 mg, Cardiovex Plus and Glucorin XR.

Doctor feedback and materials requested
Dr. Sharma said the Cardiovex 10 mg dosage chart was clear and requested the latest product information brochure and a clinical trial reprint by email.

Competitor and conversion barrier
Dr. Sharma spoke positively about the competitor brand ExampleCardio because local pharmacies keep it in stock. She said inconsistent availability of Cardiovex 10 mg was the main barrier to switching and that the issue was still open. I suggested confirming replenishment dates with the distributor.

Samples and materials shared
I handed over 2 sample packs of Cardiovex 10 mg and shared the printed Cardiovex 10 mg dosage chart.

Doctor commitment and outcome
Dr. Sharma confirmed a Cardiovex 10 mg trial with 3 patients starting on 2026-12-10. At this visit she confirmed the start date, and the trial had yet to begin.

Orders
The clinic confirmed an order of 20 paid packs of Cardiovex 10 mg at ₹90 per paid pack with the 10+1 offer. The clinic confirmed an order of 12 paid packs of Cardiovex Plus at ₹130 per paid pack before the 5% discount. The clinic tentatively discussed 10 paid packs of Glucorin XR and did not place that order.

Next follow-up
I agreed to email the requested brochure and clinical trial reprint, check the distributor's replenishment date, and call Dr. Sharma by 2026-12-08.`;

function NewCallRoute() {
  const { user } = Route.useRouteContext();
  return <NewCall key={user.id} userId={user.id} />;
}

function NewCall({ userId }: { userId: string }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [onlineVoiceBusy, setOnlineVoiceBusy] = useState(false);
  const [drafts, setDrafts] = useState<LocalDraft[]>([]);
  const [activeDraft, setActiveDraft] = useState<string>();
  const [notice, setNotice] = useState("");
  const [storageError, setStorageError] = useState(false);
  const prefix = localDraftPrefix(userId);
  const noteRef = useRef(note);
  const originalVoice = useRef<string | undefined>(undefined);
  function updateNote(value: string) {
    if (!value) originalVoice.current = undefined;
    noteRef.current = value;
    setNote(value);
  }
  const copiedDraft = useRef<string | undefined>(undefined);
  const mountedRef = useRef(false);
  const pending = useRef(false);
  const create = useServerFn(createDraftFromNote);
  const nav = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const refresh = () => {
      try {
        setDrafts(localDraftStore(window.localStorage, prefix).list());
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    };
    refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [prefix]);

  function saveLocally() {
    if (pending.current || noteRef.current.trim().length < 10 || noteRef.current.length > 5000)
      return;
    try {
      const store = localDraftStore(window.localStorage, prefix);
      const source = copiedDraft.current ? store.get(copiedDraft.current) : undefined;
      if (source?.status === "review") {
        setNotice("That note has already been processed. Open its review below.");
        return;
      }
      const draft =
        source?.status === "queued" && source.note === noteRef.current &&
        source.originalVoiceTranscript === originalVoice.current
          ? source
          : newLocalDraft(noteRef.current, store.list().at(-1)?.createdAt, originalVoice.current);
      store.put(draft);
      copiedDraft.current = undefined;
      noteRef.current = "";
      originalVoice.current = undefined;
      setNote("");
      setNotice("Draft saved on this device.");
      setDrafts(store.list());
      setStorageError(false);
      return draft.id;
    } catch {
      setStorageError(true);
      return undefined;
    }
  }

  async function sync(only?: string, openReview = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      const store = localDraftStore(window.localStorage, prefix);
      const run = () =>
        syncLocalDrafts({
          store,
          only,
          shouldContinue: () => mountedRef.current,
          onProgress: setActiveDraft,
          send: (draft) =>
            create({
              data: {
                note: draft.note, clientDraftId: draft.id, expectedUserId: userId,
                ...(draft.originalVoiceTranscript ? { originalVoiceTranscript: draft.originalVoiceTranscript } : {}),
              },
            }),
        });
      const result = navigator.locks
        ? await navigator.locks.request(prefix, { ifAvailable: true }, (lock) =>
            lock ? run() : null,
          )
        : await run();
      if (!mountedRef.current) return;
      setStorageError(false);
      setDrafts(store.list());
      if (!result) {
        setNotice("Drafts are already syncing in another tab.");
        return;
      }
      if (result.ready) void qc.invalidateQueries();
      if (openReview && result.reportId) {
        await nav({ to: "/review/$id", params: { id: result.reportId } });
        return;
      }
      const messages = [
        result.ready ? `${result.ready} ready for review.` : "",
        result.needsAttention ? `${result.needsAttention} need attention.` : "",
        result.paused ? "Sync paused. Remaining notes are saved here." : "",
      ].filter(Boolean);
      setNotice(messages.join(" "));
    } catch {
      if (mountedRef.current) setStorageError(true);
    } finally {
      pending.current = false;
      if (mountedRef.current) {
        setActiveDraft(undefined);
        setBusy(false);
      }
    }
  }

  function discard(draft: LocalDraft) {
    if (!window.confirm("Remove this draft from this device?")) return;
    try {
      const store = localDraftStore(window.localStorage, prefix);
      store.remove(draft.id);
      setDrafts(store.list());
    } catch {
      setStorageError(true);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl">
      <PageHeader
        title="New call report"
        subtitle="Describe the visit in your own words. No patient details."
      />
      <textarea
        aria-label="Call note"
        value={note}
        onChange={(e) => {
          updateNote(e.target.value);
        }}
        rows={9}
        maxLength={5000}
        disabled={busy}
        placeholder="Who you met, when, products discussed, feedback and next steps"
        className="w-full rounded-2xl border bg-card p-4 text-base leading-relaxed shadow-card outline-none focus:ring-2 focus:ring-ring sm:p-5"
      />
      <VoiceIntelligenceControl userId={userId} onBusy={setOnlineVoiceBusy} disabled={busy} onUse={(edited, original) => {
        const combined = noteRef.current.trim() ? noteRef.current + "\n" + edited : edited;
        const source = originalVoice.current ? originalVoice.current + "\n" + original : original;
        if (combined.length > 5000 || source.length > 5000) return "Call notes and original transcriptions are limited to 5,000 characters.";
        originalVoice.current = source;
        updateNote(combined);
        return undefined;
      }} />
      <details className="mt-3 rounded-xl border bg-card p-3">
        <summary className="cursor-pointer text-sm font-semibold">Use example</summary>
        <p className="mt-2 text-sm">
          Start with the doctor, call date, products discussed, and purpose. Replace the fictional
          details with your own and omit any optional section that did not come up.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Use the names in your doctor and product lists. For each order, state whether it was
          booked or tentative, the paid quantity, and the exact offer if one was agreed. The app
          calculates order value from the catalog PTR and any matched scheme.
        </p>
        <p className="mt-2 whitespace-pre-wrap text-sm">{EXAMPLE}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={busy || note.length > 0}
          onClick={() => {
            copiedDraft.current = undefined;
            originalVoice.current = undefined;
            noteRef.current = EXAMPLE;
            setNote(EXAMPLE);
          }}
        >
          Load example into empty note
        </Button>
      </details>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Button
          variant="outline"
          className="min-h-12"
          disabled={busy || onlineVoiceBusy || note.trim().length < 10}
          onClick={saveLocally}
        >
          Save locally
        </Button>
        <Button
          className="min-h-12"
          disabled={busy || onlineVoiceBusy || note.trim().length < 10}
          onClick={() => {
            const id = saveLocally();
            if (id) void sync(id, true);
          }}
        >
          <Sparkles className="h-5 w-5" /> Create draft now
        </Button>
      </div>
      <section className="mt-5 rounded-2xl border bg-card p-4" aria-labelledby="local-drafts-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="local-drafts-title" className="text-lg font-semibold">
            Draft queue
          </h2>
          <Button
            disabled={busy || !drafts.some((draft) => draft.status === "queued")}
            onClick={() => void sync()}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}{" "}
            {busy ? "Syncing..." : "Sync all drafts"}
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          Saved notes stay in this browser until processed. Use a trusted device. Check each
          generated report and approve it to finish.
        </p>
        {notice && (
          <p role="status" className="mt-2 text-sm">
            {notice}
          </p>
        )}
        {storageError && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            This browser could not access local draft storage. Check browser storage before trying
            again.
          </p>
        )}
        {drafts.length === 0 && !storageError && (
          <p className="mt-3 text-sm text-muted-foreground">No saved drafts.</p>
        )}
        <ul className="mt-3 space-y-2">
          {drafts.map((draft) => (
            <li key={draft.id} className="rounded-xl border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{new Date(draft.createdAt).toLocaleString()}</p>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${draft.status === "review" ? "bg-primary-soft text-primary" : "bg-muted text-foreground"}`}>
                  {draft.status === "review" ? "Needs review" : activeDraft === draft.id ? "Syncing" : draft.message ? "Retry needed" : "Saved on this device"}
                </span>
              </div>
              {draft.status === "review" ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <Link
                    to="/review/$id"
                    params={{ id: draft.reportId }}
                    className="text-sm font-semibold text-primary underline"
                  >
                    Review generated draft
                  </Link>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => discard(draft)}>
                    Clear from list
                  </Button>
                </div>
              ) : (
                <>
                  <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-sm">
                    {draft.note}
                  </p>
                  {activeDraft === draft.id ? (
                    <p role="status" className="mt-1 text-sm">
                      Processing this draft...
                    </p>
                  ) : (
                    draft.message && (
                      <p className="mt-1 text-sm text-destructive">{draft.message}</p>
                    )
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void sync(draft.id)}
                    >
                      Sync draft
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || note.length > 0}
                      onClick={() => {
                        copiedDraft.current = draft.id;
                        originalVoice.current = draft.originalVoiceTranscript;
                        noteRef.current = draft.note;
                        setNote(draft.note);
                        setNotice("Note copied to the editor. The original is still saved.");
                      }}
                    >
                      Copy to editor
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => discard(draft)}
                    >
                      Discard
                    </Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
      <p className="mt-3 text-center text-xs text-muted-foreground">
        AI only uses what you wrote. Anything missing is marked unknown for you to confirm.
      </p>
      </div>
    </AppShell>
  );
}
