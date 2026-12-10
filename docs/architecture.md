# Architecture and database

## Application entry points

TanStack Start uses file-based routes under `src/routes/`. The root layout is `__root.tsx`. The pathless `_authenticated` layout gates the application and the generated `src/routeTree.gen.ts` is maintained by the router tooling.

| Route | Purpose |
| --- | --- |
| `/auth` | Employee sign-in, invitation acceptance, password recovery |
| `/` | Field activity, approved reports and follow-up counts, monthly PTR and hierarchy roll-ups |
| `/new` | Post-visit note capture, local drafts, upload and retry |
| `/review/$id` | Source note, editable owner draft, approval, scoped read-only view |
| `/history` | Scoped report search, filters, and approved CSV export |
| `/followups` | Pending and completed tasks, assigned ASM confirmation of overdue completions |

Report operations are TanStack Start server functions in [`reports.functions.ts`](../src/lib/reports.functions.ts). They cover extraction, master data, list and detail reads, draft edits and deletion, approval, follow-ups, dashboard queries, and CSV export. Supabase Auth verifies the session, and the active profile supplies organization and hierarchy scope. Because the server's service role bypasses row-level security, server queries explicitly scope reads and writes. Owners edit and approve their own drafts. The approved-follow-up workflow enforces the assigned ASM rule at the server and database.

## Database model

The [ordered SQL migrations](../drizzle/migrations/) define PostgreSQL behavior. [Drizzle's schema file](../drizzle/schema.ts) and [Supabase types](../src/integrations/supabase/types.ts) accompany them.

| Relations | Responsibilities |
| --- | --- |
| `organizations`, `mr_profiles` | Organization membership, active employment, roles, and reporting lines |
| `doctors`, `products`, `product_schemes` | Organization-owned catalog, optional sample catalog, product pricing and schemes |
| `call_reports`, `report_edits` | Owned call reports, source notes, status and follow-up state, transactional audit history |
| `report_competitors`, `report_barriers` | Structured competitor and barrier projections |
| `report_samples`, `report_collateral`, `report_commitments` | Field effectiveness projections |
| `report_pob_items` | Product Order Booking projections, price and scheme snapshots |
| `ai_draft_requests` | Per-owner idempotency keys, request leases, and extraction diagnostics |

Database triggers enforce original-note immutability, approval validation, approved-content locking, draft soft deletion, and atomic audit and projection updates. Report edits use optimistic concurrency. The database records audit actors from the verified server-side user. Monthly order totals use approved, live reports and Asia/Kolkata call dates. CSV generation uses scoped approved rows and guards cells against spreadsheet formula execution.

The [maintainer notes](../AGENTS.md) preserve detailed evidence rules, hierarchy checks, retry semantics, and migration invariants. Regression coverage lives in [`src/test/`](../src/test/).
