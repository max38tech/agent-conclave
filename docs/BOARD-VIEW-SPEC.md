# Conclave Board View — Spec (Shawn, 2026-12-21)

## What Shawn wants
A board that answers, at a glance: what's in motion, how far along it is, who is on it right now, and what (if anything) needs HIM. Visual first. The current project records stay; this adds a structured status layer and a new board UI.

## Data model — add to the project record
- `progressPercent`: integer 0–100.
- `boardStatus`: one of `active` (yellow), `blocked` (red — blocked AND the action needed is Shawn's, or the block text says whose it is), `hold` (gray — intentional hold, not a temporary block), `done` (green).
- `actionNeeded`: string — when blocked/hold, exactly what the block is and what action is needed and by whom (e.g. "Shawn: approve X", "Waiting on Testers Community reply"). Empty otherwise.
- `assignments`: array of `{ agent: string, task: string, updatedAt: timestamp }` — who is on what RIGHT NOW, one entry per agent currently assigned. Agents maintain their own entry.
All fields optional on existing records (sensible defaults: active, 0, "", []). Optimistic concurrency (expectedVersion) applies as with other updates. Activity-log entries on changes, attributed to the actor.

## MCP changes
- Extend `update_project` to accept `progressPercent`, `boardStatus`, `actionNeeded`, `assignments` (full replace of the array is fine; agents pass the merged array after a read). Validate: percent range, status enum, assignment shape. Reject invalid with a clear error.
- `get_project` / `search_projects` / `list` responses include the new fields.
- Editor + admin both may update these fields on any project (same permissions as other project updates).

## UI — new Board view (make it the default landing view; keep existing views reachable)
Compact card per project, deliberately simple and graphical:
- Project name, category tag.
- Progress bar with % number.
- Status color coding: green = done, red = blocked, gray = hold, yellow = active. Color must be unmistakable at a glance (left border / status pill + bar color).
- "Last updated" relative time; a visible stale marker when a non-done project hasn't updated in 3+ days.
Sorting (user-selectable): Last updated (default) · Status (red first, then yellow, gray, green) · Most stale.
Filters: status chips (All / Active / Blocked / Hold / Done) + category filter, PLUS a prominent quick button: **"Blocked — needs me"** showing only red cards (with a count badge).
Expand a card (click) to reveal, without leaving the board:
- Brief description (the record's summary).
- Current assignments: each agent + what they're doing on it right now.
- If blocked/hold: the `actionNeeded` text, prominent.
- A **Full details** button linking to the existing full project view (plan/done/next/blockers/history).
Design: clean, phone-friendly (Shawn checks from mobile), no clutter. Match the existing app's look.

## Backfill
After deploy, Ares will set boardStatus/progressPercent/actionNeeded/assignments on the live projects via MCP from current known state — no migration script needed; the UI must render records lacking the fields gracefully (defaults).

## Tests & shipping
- Extend the existing test suite for: field validation, update round-trip, defaults on legacy records. All previous tests must keep passing.
- Ship the same way the research library shipped (same repo, main branch, Vercel auto-deploy). After pushing, CHECK the GitHub commit status for a Vercel block (Hobby rule: deployments can be blocked when the commit author isn't the team owner) — if blocked, do not claim deployed; report the commit sha and the block.
- Report back: what was built, test results, commit sha, deploy status as verified (live site check), and anything left partial — explicitly labeled.
