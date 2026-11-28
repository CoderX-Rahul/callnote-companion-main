import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { AppShell, PageHeader, fmtDate } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { listFollowUps, setFollowUpDone } from "@/lib/reports.functions";
import { todayIST } from "@/lib/report-rules";

const fuQ = (done = false, page = 0) => queryOptions({
  queryKey: ["followups", done, page],
  queryFn: () => listFollowUps({ data: { done, page } }),
});

export const Route = createFileRoute("/_authenticated/followups")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Follow-ups — FieldIQ Pharma" },
      { name: "description", content: "Upcoming follow-up tasks from approved doctor-call reports." },
      { property: "og:title", content: "Follow-ups — FieldIQ Pharma" },
      { property: "og:description", content: "Upcoming follow-up tasks from approved call reports." },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(fuQ()),
  component: FollowUps,
});

function FollowUps() {
  const [done, setDone] = useState(false);
  const [page, setPage] = useState(0);
  const { data, isFetching, isError, refetch } = useQuery(fuQ(done, page));
  const toggle = useServerFn(setFollowUpDone);
  const qc = useQueryClient();
  const today = todayIST();

  async function set(id: string, v: boolean) {
    try {
      await toggle({ data: { id, done: v } });
      await qc.invalidateQueries();
    } catch {
      toast.error("Could not update follow-up. Please try again.");
    }
  }

  const Item = ({ f }: { f: NonNullable<typeof data>["rows"][number] }) => {
    const overdue = !f.follow_up_done && f.follow_up_due && f.follow_up_due < today;
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-card p-4 shadow-card">
        {f.is_owner && (
          <button
            aria-label={f.follow_up_done ? "Mark not done" : "Mark done"}
            onClick={() => set(f.id, !f.follow_up_done)}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 ${f.follow_up_done ? "border-success bg-success text-primary-foreground" : "border-input"}`}
          >
            {f.follow_up_done && <Check className="h-5 w-5" />}
          </button>
        )}
        <Link to="/review/$id" params={{ id: f.id }} className="min-w-0 flex-1">
          <div className={`font-medium ${f.follow_up_done ? "line-through text-muted-foreground" : ""}`}>{f.follow_up_action}</div>
          <div className="text-xs text-muted-foreground">
            {f.doctor_name} ·{" "}
            <span className={overdue ? "font-semibold text-destructive" : ""}>
              {f.follow_up_due ? `Due ${fmtDate(f.follow_up_due)}${overdue ? " (overdue)" : ""}` : "No due date"}
            </span>
          </div>
          {!f.is_owner && <div className="text-xs text-muted-foreground">Rep: {f.rep_name}</div>}
        </Link>
      </div>
    );
  };

  return (
    <AppShell>
      <PageHeader title="Follow-ups" subtitle="From approved reports" />
      <div className="mb-4 flex gap-2" role="group" aria-label="Follow-up status">
        {[false, true].map((completed) => (
          <Button
            key={String(completed)}
            aria-pressed={done === completed}
            variant={done === completed ? "default" : "outline"}
            onClick={() => { setDone(completed); setPage(0); }}
          >
            {completed ? "Completed" : "Pending"}
          </Button>
        ))}
      </div>
      {!data && isFetching && <p role="status">Loading follow-ups…</p>}
      {isError && <Button variant="outline" onClick={() => void refetch()}>Retry loading follow-ups</Button>}
      {data?.rows.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {page ? "No follow-ups on this page." : done ? "No completed follow-ups yet." : "Nothing pending."}
        </p>
      )}
      <div className="space-y-2">{data?.rows.map((f) => <Item key={f.id} f={f} />)}</div>
      {(page > 0 || data?.hasNext) && (
        <nav aria-label="Follow-up pages" className="mt-4 flex items-center justify-between gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-sm" aria-live="polite">Page {page + 1}</span>
          <Button variant="outline" disabled={!data?.hasNext || isFetching} onClick={() => setPage(page + 1)}>Next</Button>
        </nav>
      )}
    </AppShell>
  );
}
