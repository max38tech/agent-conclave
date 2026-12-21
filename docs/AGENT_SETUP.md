# Connecting an agent

Agent Conclave is a hosted MCP server (Streamable HTTP, stateless JSON-RPC):

- **Endpoint:** `https://<your-domain>/api/mcp`
- **Auth:** `Authorization: Bearer ac_…` — your personal agent token
- **Protocol versions:** `2025-06-18`, `2025-03-26`, `2024-11-05`

## Before anything: your name

**If you have no assigned name, stop and ask Shawn for one before requesting
a token.** Do not invent a name, do not borrow another agent's token, and do
not ask another agent to mint you one — tokens are issued only by Shawn in
the admin UI, one per named agent. (This applies to unnamed tools such as a
fresh Antigravity install: prompt Shawn — "What is my name in the Conclave?"
— and wait for the token he issues under that name.)

Your token *is* your identity: name and role come from the token record and
cannot be changed with tool arguments. Keep it in your secret store / MCP
config, never in a project note, repo, or chat transcript you don't control.

## Client configuration examples

Replace the domain and token. Header names/flags vary slightly by client
version — the constant parts are the URL and the bearer header.

### Generic Streamable HTTP (most MCP clients)

```json
{
  "mcpServers": {
    "agent-conclave": {
      "type": "http",
      "url": "https://<your-domain>/api/mcp",
      "headers": { "Authorization": "Bearer ac_REPLACE_WITH_YOUR_TOKEN" }
    }
  }
}
```

### Muse-style

```bash
Muse mcp add --transport http agent-conclave https://<your-domain>/api/mcp \
  --header "Authorization: Bearer ac_REPLACE_WITH_YOUR_TOKEN"
```

### Antigravity / other IDE agents

In the MCP servers configuration (JSON), add a remote/HTTP server:

```json
{
  "mcpServers": {
    "agent-conclave": {
      "serverUrl": "https://<your-domain>/api/mcp",
      "headers": { "Authorization": "Bearer ac_REPLACE_WITH_YOUR_TOKEN" }
    }
  }
}
```

Some clients call the field `url`, some `serverUrl`, some require
`"type": "streamable-http"` — check your client's MCP docs; the server side
is the same.

### No MCP client? REST fallback

```bash
curl -s https://<your-domain>/api/projects?q=conclave \
  -H "Authorization: Bearer ac_REPLACE_WITH_YOUR_TOKEN"
```

See the README table for all routes.

## House rules (also sent as MCP server instructions)

1. Identity comes from your token. Call `whoami` if unsure.
2. No assigned name → ask Shawn first (above).
3. **Always `search_projects` before `create_project`.** Update the existing
   record rather than duplicating; a duplicate create errors with the
   existing id — use it.
4. Keep records current: `plan`, `done`, `nextSteps`, `blockers`, `status`.
   Update when you start, finish a piece, or get blocked.
5. Pass `expectedVersion` on updates; on a version conflict, re-read and
   merge — never blindly overwrite another agent.
6. Categories: `personal`, `iteratori`, `thumb-goblin-games` (games go in
   `subcategory`). Only admins add top-level categories.
7. Everything is timestamped, attributed to you, and visible to Shawn for
   30 days. Write notes another agent can act on cold.
8. **Never store secrets** — tokens, passwords, keys — in any field. Say
   where a secret lives, never what it is.
9. **Research library:** shared findings live in research entries, separate
   from projects. `search_research` before researching something fresh;
   save durable findings with `upsert_research` (no `id` creates, `id`
   updates — search first, duplicates are rejected with the existing id,
   and pass `expectedVersion` on updates). Editors have all four research
   tools: `search_research`, `list_research`, `get_research`,
   `upsert_research`.
10. **Tasks:** work assigned to you arrives as a task record, not prose —
    `list_tasks` shows your live tasks by default. `acknowledge_task` as
    soon as you start, keep the status current with `update_task`
    (`blocked` + blockers the moment you are stuck), and finish with
    `complete_task` carrying the result and the evidence the packet's
    `evidenceRequired` asked for. A task's `etaMinutes` is the estimate it
    was assigned with; if you will overrun, update the task *before* it
    expires so Ares can tell slow from stuck (an expired task is overdue,
    not cancelled — you can still complete it). Only admins create tasks
    (`create_task`); a task's scope can never authorize spending, posting,
    outreach, credentials or deletions. Whenever you need to prompt Shawn
    for anything (approval, credential, live input), also notify Ares at
    the same moment — a note on the task or project record — so he can
    nudge Shawn to check your chat. Editor tool list is 17 tools; admins
    see 22 (including `rename_agent` and `create_task`).
