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

type FollowUpTab = "Pending" | "Completed" | "Manager approvals";

const fuQ = (userId: string, tab: FollowUpTab = "Pending", page = 0) => queryOptions({
  queryKey: ["followups", userId, tab, page],
  queryFn: () => listFollowUps({ data: { done: tab === "Completed", approvals: tab === "Manager approvals", page } }),
});

export const Route = createFileRoute("/_authenticated/followups")({
  validateSearch: (search: Record<string, unknown>): { approvals?: boolean } =>
    search["approvals"] === true ? { approvals: true } : {},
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
  loader: ({ context }) => context.queryClient.ensureQueryData(fuQ(context.user.id)),
  component: FollowUps,
});

function FollowUps() {
  const { user } = Route.useRouteContext();
  const { approvals } = Route.useSearch();
  return <FollowUpsForUser key={`${user.id}:${!!approvals}`} userId={user.id} showApprovals={!!approvals} />;
}

function FollowUpsForUser({ userId, showApprovals }: { userId: string; showApprovals: boolean }) {
  const { isAreaManager } = Route.useLoaderData();
  const [tab, setTab] = useState<FollowUpTab>(showApprovals && isAreaManager ? "Manager approvals" : "Pending");
  const [page, setPage] = useState(0);
  const [updating, setUpdating] = useState<string | null>(null);
  const { data, isFetching, isError, refetch } = useQuery(fuQ(userId, tab, page));
  const toggle = useServerFn(setFollowUpDone);
  const qc = useQueryClient();
  const today = todayIST();

  async function set(id: string, v: boolean) {
    setUpdating(id);
    try {
      await toggle({ data: { id, done: v, expectedUserId: userId } });
      if (page > 0 && data?.rows.length === 1) setPage(page - 1);
    } catch {
      toast.error("Could not update follow-up. Check its current status and try again.");
    } finally {
      await qc.invalidateQueries();
      setUpdating(null);
    }
  }

  const Item = ({ f }: { f: NonNullable<typeof data>["rows"][number] }) => {
    const overdue = !f.follow_up_done && f.follow_up_due && f.follow_up_due < today;
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4 shadow-card">
        {f.can_toggle && (
          <button
            aria-label={f.follow_up_done ? "Mark not done" : "Mark done"}
            onClick={() => set(f.id, !f.follow_up_done)}
            disabled={updating !== null}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 disabled:opacity-50 ${f.follow_up_done ? "border-success bg-success text-primary-foreground" : "border-input"}`}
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
          {f.awaiting_approval && <div className="text-xs font-medium text-muted-foreground">Requires area manager approval</div>}
        </Link>
        {f.can_approve && (
          <Button size="sm" disabled={updating !== null} onClick={() => set(f.id, true)}>
            {updating === f.id ? "Confirming…" : "Confirm completed"}
          </Button>
        )}
      </div>
    );
  };

  return (
    <AppShell>
      <PageHeader title="Follow-ups" subtitle="From approved reports" />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Follow-up status">
        {(["Pending", "Completed", ...(isAreaManager ? ["Manager approvals"] : [])] as FollowUpTab[]).map((option) => (
          <Button
            key={option}
            aria-pressed={tab === option}
            variant={tab === option ? "default" : "outline"}
            onClick={() => { setTab(option); setPage(0); }}
          >
            {option}
          </Button>
        ))}
      </div>
      {!data && isFetching && <p role="status">Loading follow-ups…</p>}
      {isError && <Button variant="outline" onClick={() => void refetch()}>Retry loading follow-ups</Button>}
      {data?.rows.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {page ? "No follow-ups on this page." : {
            Pending: "Nothing pending.",
            Completed: "No completed follow-ups yet.",
            "Manager approvals": "No overdue follow-ups awaiting your approval.",
          }[tab]}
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
