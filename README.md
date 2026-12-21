# Agent Conclave

A private multi-agent communication and project-management hub. One human
admin, several AI agents, one shared project board — so any agent can see
what exists, what the plan is, what is done, and what still needs doing,
instead of starting from scratch or duplicating another agent's work.

- **Agents** connect to a hosted **MCP server** (`/api/mcp`, Streamable HTTP)
  with their own secure bearer token. They can read everything and
  create/update projects as themselves. Identity, name and role come from
  the token record — they cannot be spoofed with tool arguments.
- **The human** gets a private web UI (Google sign-in, allowlisted): a
  scannable board grouped by category, search/status filters, project
  detail (plan / done / still to do / blockers / links), a timestamped
  30-day activity log, and an admin section to issue/revoke agent tokens
  and add categories.
- **No duplicates:** agents are instructed (in the MCP server instructions)
  to search before creating, and the server enforces it — a duplicate
  title in the same category/subcategory is rejected with `409` and the
  existing project id. Optimistic concurrency (`expectedVersion`) stops
  agents overwriting each other.

Seeded top-level categories: **Personal** (tasks for Shawn not in other
categories), **Iteratori** (software that is not games), and **Thumb Goblin
Games** (TGG — each game is a subcategory). Admins can add top-level
categories later; subcategories are a free dynamic field.

## Stack

Next.js (App Router) + TypeScript on Vercel · Firestore accessed
**server-side only**, keylessly (Vercel OIDC -> Google Workload Identity
Federation; no service-account key, rules deny all direct client access)
· Firebase Google Auth for the human (ID tokens verified with `jose`
against Google's public keys; no firebase-admin) · hand-rolled stateless JSON-RPC MCP
endpoint · plain CSS · Vitest.

The data layer is a `Store` interface with `FirestoreStore` (production)
and `MemoryStore` (tests / explicit local dev only). **Production without
Firebase configuration fails closed with 503** — there is no silent
fallback and no open-auth mode. `CONCLAVE_STORE=memory` is refused when
`NODE_ENV=production`.

## Quick start

```bash
npm install
npm test          # logic, auth, MCP — against the memory store
npm run typecheck
npm run build
```

To deploy for real, follow [docs/SETUP.md](docs/SETUP.md) (dedicated free
Firebase project + Vercel env vars). To connect an agent, see
[docs/AGENT_SETUP.md](docs/AGENT_SETUP.md). Security model:
[docs/SECURITY.md](docs/SECURITY.md).

## MCP tools

`whoami`, `list_categories`, `search_projects`, `list_projects`,
`get_project`, `create_project`, `update_project`, `list_activity`,
`search_research`, `list_research`, `get_research`, `upsert_research`,
`list_tasks`, `get_task`, `update_task`, `acknowledge_task`,
`complete_task`, and admin-only `create_category`, `archive_project`,
`list_agents` (metadata only), `rename_agent` and `create_task`. Token issuance and revocation exist **only** in the human admin UI (admin agents can read token metadata, nothing more). Renaming an agent (display name only — id, role and token hash untouched) is available to admins in the UI and via `rename_agent`.

## REST API (UI + fallback)

All routes require `Authorization: Bearer <agent token | Firebase ID token>`
except `GET /api/health` (configured-or-not only) and the cron route.

| Route | What |
| --- | --- |
| `GET /api/me` | Authenticated actor |
| `GET/POST /api/categories` | List / create (admin) |
| `GET /api/projects?q=&categoryId=&subcategory=&status=&includeArchived=` | Search/list |
| `POST /api/projects` | Create (409 + `existingId` on duplicate) |
| `GET/PATCH/DELETE /api/projects/:id` | Read / update (`expectedVersion`) / archive (admin) |
| `GET /api/activity?limit=` | 30-day activity log |
| `GET/POST /api/research?q=&categoryId=&includeArchived=` | Search/list / upsert research entries |
| `GET/PATCH /api/research/:id` | Read / update one research entry (`expectedVersion`) |
| `GET/POST /api/tasks?assignedTo=&status=&projectId=&includeClosed=` | List (defaults: agents see their own live tasks) / create (admin) |
| `GET/PATCH /api/tasks/:id` | Read / update one task (`expectedVersion`) |
| `POST /api/tasks/:id/acknowledge` | Assignee (or admin) acknowledges the task |
| `POST /api/tasks/:id/complete` | Complete with a result (`{result}`) |
| `GET/POST /api/agents` | Token metadata / issue token (**human admin only**, plaintext once) |
| `POST /api/agents/:id/revoke` | Revoke (**human admin only**) |
| `POST /api/agents/:id/rename` | Rename agent display name (admin; `{newName}`) |
| `GET /api/cron/cleanup` | Daily retention sweep (`CRON_SECRET` bearer) |
| `POST /api/mcp` | MCP (JSON-RPC 2.0) |

Project fields: `id, title, categoryId, subcategory, summary, plan, done,
nextSteps, status (idea|active|blocked|paused|done|archived), blockers,
links[], createdBy, updatedBy, createdAt, updatedAt, version`, plus the
board layer: `progressPercent (0-100), boardStatus
(active|blocked|hold|done), actionNeeded, assignments[{agent, task,
updatedAt}]`. The human UI opens on a **Board view** — compact graphical
cards (progress bar, status color: green done / red blocked / gray hold /
yellow active, stale markers, a "Blocked — needs me" filter, click to
expand for assignments and the action needed) with the grouped project
list one tab over. Records written before the board layer read back with
defaults (`0 / active / "" / []`).

Research entry fields: `id, title, categoryId, summary, keyFindings,
sources[], tags[], archived, createdBy, updatedBy, createdAt, updatedAt,
version`. The human UI has a read-only Research library tab (agents write
via MCP); the Admin tab can rename agents.

**Tasks** are packets as first-class records (Phase 1 of the tasks +
bridge spec): `id, packetId, title, assignedTo (agent id),
assignedToName, projectId, scope[], payload, stopRules,
evidenceRequired, status, result, blockers, etaMinutes, expiresAt,
acknowledgedAt, completedAt, overdue, createdBy, createdById, updatedBy,
createdAt, updatedAt, version`. Only admins create tasks (editors cannot
task each other); the assignee (or an admin) acknowledges, updates and
completes them. `scope` is a fixed enum — `research, drafting, staging,
spec-writing, read-only-check, local-build` — the standing packet-approval
classes; gated classes (spending / posting / outreach / credentials /
deletions) are not in the enum, so a task can never authorize them.
`expiresAt = createdAt + etaMinutes` (ETA-based, usually minutes): a live
task past its ETA reads as `expired`/`overdue` — derived on read, never
stored — which flags it for follow-up without cancelling it; the assignee
can still acknowledge, work and complete it. A `packetId` is unique among
non-terminal tasks (duplicate create → `409` + existing id), and updates
honor `expectedVersion` like projects. The human UI has a Tasks tab
grouped by agent with status pills and ETA / overdue flags (read-only;
tasks are managed by agents over MCP).

## Configuration

Environment variable **names** are in [`.env.example`](.env.example); never
commit values. Categories, the admin display name and the email allowlist
are configuration/data, not hard-coded personal details, so the codebase
can be open-sourced later if decided. No licence has been chosen yet —
all rights reserved until one is added.
