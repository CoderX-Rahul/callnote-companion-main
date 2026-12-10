# FieldIQ AI

FieldIQ AI helps pharmaceutical medical representatives turn post-visit notes into structured, reviewable doctor-call reports. It gives sales managers a view of field activity, overdue follow-ups, and booked orders across their authorized teams. The application UI is branded **FieldIQ Pharma**.

## What it does

- **Capture field observations.** Type a note, save it in an account-scoped browser queue, and sync when connected. When enabled, Sarvam dictation produces English text from post-visit speech.
- **Review AI-assisted drafts.** The application matches doctors and products to the organization’s catalog and keeps the original note visible during review. It validates evidence for structured observations such as samples, materials, barriers, and commitments.
- **Track follow-ups.** Owners approve their own reports. The directly assigned area sales manager (ASM) confirms completion of overdue representative follow-ups through the Manager approvals view.
- **Analyze approved activity.** Search and filter call history, export approved reports as CSV, and review monthly Product Order Booking (POB) metrics, booked value at price to retailer (PTR), and pricing coverage.

## Workflow

1. A representative records a visit and submits the note immediately or from the local queue.
2. The server checks the employee’s active profile and organization, then sends the note and relevant catalog entries to the configured AI provider. It validates the structured response and creates a draft. Submission retries reuse the draft request key.
3. The owner checks the original note, resolves missing fields, and selects **Approve and sync**. Approved report content is locked and edits and status changes are audited.
4. Managers can read reports within their assigned scope. Approved reports feed follow-ups, CSV export, and monthly order metrics. Overdue representative follow-ups go to the assigned ASM for completion confirmation.

## Screenshots

The existing application captures below use fictional local data.

![Team dashboard with field activity and monthly PTR metrics](marketing/fieldiq-screenshots/01-fieldiq-team-dashboard.png)

[Draft review alongside the original note](marketing/fieldiq-screenshots/03-fieldiq-source-backed-review.png) · [Manager follow-up approvals](marketing/fieldiq-screenshots/05-fieldiq-manager-approvals.png)

## Stack and architecture

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, TanStack Router and Query, Tailwind CSS, Radix UI |
| Server | TanStack Start server functions, Zod validation, Vite and Nitro |
| Data and identity | Supabase Auth, PostgreSQL, Drizzle schema and SQL migrations |
| AI | Vercel AI SDK, Lovable AI Gateway (configured default model ID `openai/gpt-6-astra`), optional OpenAI-compatible provider and fallback |
| Build and verification | Lovable Vite configuration, Nitro Cloudflare Worker output, Vitest, Testing Library, ESLint |

```mermaid
flowchart LR
    Browser["React app and local note queue"] --> Auth["Supabase Auth"]
    Browser --> Server["TanStack Start server functions"]
    Server --> Auth
    Server --> DB["Supabase PostgreSQL"]
    Server --> AI["Configured AI provider"]
```

See the [architecture, routes, and schema](docs/architecture.md) and [development and onboarding guide](docs/development.md).

## Local setup

Use Node.js 22.13+ on the Node 22 line (or a newer compatible Node release), npm, and a running Docker-compatible engine for the Supabase CLI. Run these commands from the repository root.

```sh
git clone https://github.com/CoderX-Rahul/callnote-companion-main.git
cd callnote-companion-main
npm ci
npm run db:local:start
npm run db:local:env
npm run db:local:migrate
npm run db:local:seed
npm run dev:local
```

Open the URL printed by Vite and use **Developer sign-in** with a generated account from `dev-users.local`. The seed adds fictional accounts and sample catalog access. To populate the reporting dashboard with fictional approved orders, run `npm run db:local:seed-pob` and select November 2026.

The local setup generates `.env.local`. Use [`.env.example`](.env.example) as the variable reference. Configure AI before creating a draft. The development guide includes a loopback mock for synthetic notes.

```sh
npm run lint
npm test
npm run build
npm run db:local:test-sql
npm run test:db
```

The last two commands require a migrated and seeded local Supabase stack.

## Status and roadmap

FieldIQ AI is an independently developed portfolio project inspired by pharmaceutical field reporting, built with [Lovable](https://lovable.dev). It demonstrates how field observations become structured operational data for review and analysis.

- AI output requires human review. Use fictional data for demos and keep patient identifiers out of notes. Submitted notes and relevant catalog data are processed by the configured provider.
- The browser queue supports saving notes on the loaded form. AI extraction and sync require connectivity. Sarvam dictation requires connectivity, a compatible browser, and a secure context.
- Order metrics describe booked orders and known pricing coverage. Company onboarding currently uses manual provisioning.
- **Planned:** organization-admin invitations and validated CSV import, an installable offline app shell, and a doctor visit timeline. See the [roadmap](roadmap.md).
