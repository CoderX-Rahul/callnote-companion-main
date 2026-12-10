import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { startTransition, useState } from "react";
import { FileText, ClipboardCheck, CalendarClock, Layers, Plus, ChevronRight, ArrowUpRight, TrendingUp } from "lucide-react";
import { AppShell, fmtDateTime } from "@/components/AppShell";
import { getDashboard, getPobSummary } from "@/lib/reports.functions";
import { dashboardTeamOptions } from "@/lib/pob";

const dashQ = (userId: string) => queryOptions({ queryKey: ["dashboard", userId], queryFn: () => getDashboard() });

function roleLabel(role: string) {
  switch (role) {
    case "mr":
      return "Medical Representative";
    case "asm":
      return "Area Sales Manager";
    case "rsm":
      return "Regional Sales Manager";
    case "zsm":
      return "Zonal Sales Manager";
    case "nsm":
      return "National Sales Manager";
    case "admin":
      return "Administrator";
    case "manager":
      return "Manager";
    default:
      return "Medical Representative";
  }
}

export const Route = createFileRoute("/_authenticated/")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "FieldIQ Pharma — Dashboard" },
      {
        name: "description",
        content: "AI-assisted doctor-call reporting for medical representatives.",
      },
      { property: "og:title", content: "FieldIQ Pharma — Dashboard" },
      {
        property: "og:description",
        content: "Turn post-visit notes into structured doctor-call reports.",
      },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(dashQ(context.user.id)),
  component: Dashboard,
});

function Dashboard() {
  const { user } = Route.useRouteContext();
  return <DashboardForUser key={user.id} userId={user.id} />;
}

function DashboardForUser({ userId }: { userId: string }) {
  const { data } = useSuspenseQuery(dashQ(userId));
  const initialMonth = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
  const [pobMonth, setPobMonth] = useState(initialMonth);
  const [team, setTeam] = useState<string>();
  const pobQuery = queryOptions({
    queryKey: ["pob-summary", userId, pobMonth, team],
    queryFn: () => getPobSummary({ data: { month: pobMonth, team } }),
  });
  const { data: pob } = useSuspenseQuery(pobQuery);
  const teamOptions = dashboardTeamOptions(pob.viewerId, pob.hierarchy);
  const currentMonth = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
  const currency = (amount: number) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(amount);
  const bookedValue = (row: typeof pob.total) =>
    row.booked_lines > 0 && row.booked_lines === row.missing_ptr_lines
      ? "Unavailable"
      : currency(row.booked_value);
  const conversion = pob.total.approved_calls
    ? `${((100 * pob.total.booked_calls) / pob.total.approved_calls).toFixed(1)}%`
    : "—";
  const average = pob.total.booked_calls
    ? pob.total.booked_value / pob.total.booked_calls
    : 0;
  const stats = [
    { label: "Total calls", value: data.total, icon: Layers, to: "/history" as const },
    { label: "Draft reports", value: data.drafts, icon: FileText, to: "/history" as const, search: { status: "draft" as const } },
    { label: "Approved", value: data.approved, icon: ClipboardCheck, to: "/history" as const, search: { status: "approved" as const } },
    {
      label: "Follow-ups (7 days)",
      value: data.followUpsDue,
      icon: CalendarClock,
      to: "/followups" as const,
    },
  ];
  return (
    <AppShell>
      <section className="workspace-hero relative isolate overflow-hidden rounded-3xl bg-hero px-6 py-8 text-white sm:px-9 sm:py-10" aria-labelledby="workspace-title">
        <div className="relative z-10 max-w-xl">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-white/85">
            <span className="rounded-full border border-white/25 bg-white/10 px-3 py-1">{roleLabel(data.profile.role)}</span>
            <span>{data.profile.scopeLabel}</span>
          </div>
          <h1 id="workspace-title" className="mt-5 text-3xl font-semibold tracking-tight sm:text-5xl">Field activity</h1>
          <p className="mt-3 text-base text-white/85">{data.profile.full_name}</p>
          <p className="mt-1 text-sm text-white/75">
            {[data.profile.employee_code, data.profile.division, data.profile.territory, data.profile.headquarters].filter(Boolean).join(" ? ")}
          </p>
          <Link to="/new" className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-xl bg-white px-4 text-sm font-bold text-slate-900 hover:bg-teal-50">
            <Plus className="size-5" aria-hidden="true" /> Report a new call
          </Link>
        </div>
      </section>

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map((stat) => (
          <Link key={stat.label} to={stat.to} search={stat.search ?? {}} className="group rounded-2xl border bg-card p-4 shadow-card transition-colors hover:border-primary/50 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="grid size-9 place-items-center rounded-lg bg-primary-soft text-primary"><stat.icon className="size-5" aria-hidden="true" /></span>
              <ArrowUpRight className="size-4 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
            </div>
            <div className="mt-4 font-display text-3xl font-semibold tabular-nums">{stat.value}</div>
            <div className="mt-1 text-sm font-medium text-muted-foreground">{stat.label}</div>
          </Link>
        ))}
      </div>
      <div className="mt-6 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,0.45fr)]">
      <section
        className="min-w-0 rounded-2xl border bg-card p-4 shadow-card sm:p-6"
        aria-label="Monthly orders at PTR"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><TrendingUp className="size-5 text-primary" aria-hidden="true" /> Monthly orders at PTR</h2>
          <label className="text-sm">
            Month{" "}
            <input
              aria-label="POB month"
              className="ml-2 min-h-11 rounded-lg border bg-background px-3"
              type="month"
              value={pobMonth}
              max={currentMonth}
              onChange={(event) => {
                if (event.target.value) setPobMonth(event.target.value);
              }}
            />
          </label>
        </div>
        {teamOptions.length > 0 && (
          <label className="mt-4 block text-sm font-medium">
            Team member or branch
            <select
              className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3"
              value={team ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                startTransition(() => setTeam(value || undefined));
              }}
            >
              <option value="">All accessible teams</option>
              {teamOptions.map(({ id, name, depth }) => (
                <option key={id} value={id}>
                  {"\u00a0\u00a0".repeat(depth)}{depth > 0 ? "? " : ""}{name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            {team ? "Selected team totals" : data.profile.role === "mr" ? "My orders" : "Workspace totals"}
          </h3>
          <Link
            to="/history"
            search={{ team, from: pob.from, to: pob.to, status: "approved" }}
            className="text-sm font-semibold text-primary underline"
          >
            View call reports
          </Link>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-primary-soft p-3">
            <div className="text-xs font-medium text-primary">Booked order value at PTR</div>
            <div className="mt-1 break-words font-display text-xl font-semibold tabular-nums text-primary">
              {bookedValue(pob.total)}
            </div>
          </div>
          <div className="rounded-xl bg-muted p-3">
            <div className="text-xs text-muted-foreground">Booked calls</div>
            <div className="mt-1 font-display text-xl font-semibold">{pob.total.booked_calls}</div>
          </div>
          <div className="rounded-xl bg-muted p-3">
            <div className="text-xs text-muted-foreground">Order conversion</div>
            <div className="mt-1 font-display text-xl font-semibold">{conversion}</div>
            <div className="text-xs text-muted-foreground">
              {pob.total.booked_calls} booked / {pob.total.approved_calls} approved calls
            </div>
          </div>
          <div className="rounded-xl bg-muted p-3">
            <div className="text-xs text-muted-foreground">Average PTR value per booked call</div>
            <div className="mt-1 font-display text-xl font-semibold">
              {pob.total.booked_lines > pob.total.missing_ptr_lines ? currency(average) : "—"}
            </div>
          </div>
        </div>
        {pob.breakdown.length > 0 && data.profile.role !== "mr" && (
          <div className="mt-4 overflow-x-auto">
            <h3 className="mb-2 text-sm font-semibold">Direct-report roll-up</h3>
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-2 pr-2">Team</th>
                  <th className="py-2 pr-2">Approved</th>
                  <th className="py-2 pr-2">Booked</th>
                  <th className="py-2">Value at PTR</th>
                </tr>
              </thead>
              <tbody>
                {pob.breakdown.map((row) => (
                  <tr key={row.profile_id ?? row.label} className="border-b last:border-0">
                    <td className="py-2 pr-2">{row.profile_id ? teamOptions.find((member) => member.id === row.profile_id)?.name ?? row.label : row.label}</td>
                    <td className="py-2 pr-2">{row.approved_calls}</td>
                    <td className="py-2 pr-2">{row.booked_calls}</td>
                    <td className="py-2">{bookedValue(row)}{row.missing_ptr_lines > 0 && (
                      <div className="text-xs text-muted-foreground">{row.missing_ptr_lines} unpriced</div>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          PTR is the price to retailer. Booked value uses paid quantity and applicable catalog
          discounts. Totals cover booked lines on approved reports.
        </p>
        {pob.total.booked_lines > 0 && (
          <div className="mt-5 rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold">PTR coverage</span>
              <span className="tabular-nums text-muted-foreground">{pob.total.booked_lines - pob.total.missing_ptr_lines} of {pob.total.booked_lines} booked lines priced</span>
            </div>
            <progress className="ptr-progress mt-2 block h-2 w-full" aria-label="Booked lines with a saved PTR value" value={pob.total.booked_lines - pob.total.missing_ptr_lines} max={pob.total.booked_lines} />
            {pob.total.missing_ptr_lines > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">Partial figures use priced lines. The average divides by all booked calls.</p>
                <Link to="/history" search={{ team, from: pob.from, to: pob.to, status: "approved", unpriced: true }} className="text-xs font-bold text-primary underline">
                  {pob.total.missing_ptr_lines} unpriced {pob.total.missing_ptr_lines === 1 ? "line" : "lines"}
                </Link>
              </div>
            )}
          </div>
        )}
      </section>
      <section className="rounded-2xl border bg-card p-4 shadow-card sm:p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><CalendarClock className="size-5 text-primary" aria-hidden="true" /> Needs attention</h2>
        {data.profile.role === "asm" && (
          <Link to="/followups" search={{ approvals: true }} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
            Manager approvals <ArrowUpRight className="size-4" aria-hidden="true" />
          </Link>
        )}
      {data.overdue > 0 && (
        <Link
          to="/followups"
          className="mt-3 block rounded-xl bg-warning-soft p-3 text-sm font-semibold text-foreground hover:underline"
        >
          {data.overdue} follow-up{data.overdue > 1 ? "s are" : " is"} overdue →
        </Link>
      )}

      {data.recentDrafts.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold">Awaiting your approval</h3>
          <div className="space-y-2">
            {data.recentDrafts.map((d) => (
              <Link
                key={d.id}
                to="/review/$id"
                params={{ id: d.id }}
                className="flex min-h-16 items-center justify-between gap-2 rounded-xl border p-3 hover:bg-muted"
              >
                <div>
                  <div className="font-medium">{d.doctor_name ?? "Doctor not confirmed"}</div>
                  <div className="text-xs text-muted-foreground">
                    Created {fmtDateTime(d.created_at)}
                  </div>
                </div>
                <ChevronRight className="h-5 w-5 text-muted-foreground" />
              </Link>
            ))}
          </div>
        </div>
      )}
      {data.overdue === 0 && data.recentDrafts.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">No overdue follow-ups or drafts awaiting your approval.</p>
      )}
      </section>
      </div>
    </AppShell>
  );
}
