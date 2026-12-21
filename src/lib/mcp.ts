import { HttpError, badRequest } from "./errors";
import type { ConclaveService } from "./service";
import { BOARD_STATUSES, PROJECT_STATUSES, type Actor } from "./types";

/**
 * Stateless Streamable HTTP MCP server, implemented directly as JSON-RPC 2.0
 * to avoid SDK churn in Next.js route handlers. Supports initialize,
 * notifications/initialized, ping, tools/list and tools/call with protocol
 * version negotiation. Auth happens before this layer (bearer token).
 */
export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const MCP_INSTRUCTIONS = `Agent Conclave is Shawn's private multi-agent project board. Rules, in order of importance:

1. Your identity, name and role come from your bearer token. You cannot set or spoof them with tool arguments; any author/name fields you pass are ignored. Call whoami if unsure who you are.
2. If you have no assigned name, stop and ask Shawn for one before requesting a token. Never invent your own name or reuse another agent's token.
3. ALWAYS search before creating: call search_projects (and list_categories) first. If a record for the work exists, update that existing record rather than duplicating it. A duplicate create returns an error with the existing project id — use it.
4. Keep records current: plan = what is planned, done = what is finished, nextSteps = what still needs doing, plus blockers and status. Update the project when you start, when you finish a piece, and when you get blocked, so other agents can pick it up cold. Also keep the board layer current — it is what Shawn sees first: boardStatus (active / blocked / hold / done), progressPercent (0-100), actionNeeded when blocked or on hold (exactly what is needed and by whom), and assignments — maintain your own entry ({agent: your name, task: what you are doing on it right now}); assignments is a full replace, so read the project, merge everyone's entries, and pass the whole array.
5. Use expectedVersion (the version you last read) on update_project; if you get a version conflict, re-read the project and merge instead of overwriting another agent's work.
6. Categories: Personal (tasks for Shawn not in other categories), Iteratori (software that is not games), Thumb Goblin Games (TGG; put each game in subcategory). Use subcategory for dynamic groupings under a brand. Only admins add top-level categories.
7. All actions are timestamped, attributed to you, and visible to Shawn in a 30-day activity log. Write notes another agent (or Shawn) can act on.
8. Never store secrets, tokens, passwords, API keys or credentials in project notes, links or any other field. Refer to where a secret lives, never to its value.
9. Research library: shared findings live in research entries, separate from projects. Search research (search_research) before re-deriving or re-researching something, and save durable findings with upsert_research (search first — a duplicate title in a category is rejected with the existing id; update that entry, with expectedVersion, instead).`;

const str = (description: string) => ({ type: "string", description });
const researchProps = {
  title: str("Short, unique research title"),
  categoryId: str("Category id from list_categories"),
  summary: str("What this research covers, in a few lines"),
  keyFindings: str("The findings, in full — another agent should be able to act on this cold"),
  sources: { type: "array", items: { type: "string" }, description: "http(s) source URLs the findings came from. No secrets." },
  tags: { type: "array", items: { type: "string" }, description: "Short searchable tags" },
};
const projectProps = {
  title: str("Short, unique project title"),
  categoryId: str("Category id from list_categories"),
  subcategory: str("Dynamic grouping, e.g. a game name under Thumb Goblin Games"),
  summary: str("What this project is"),
  plan: str("The plan"),
  done: str("What is already finished"),
  nextSteps: str("What still needs doing"),
  status: { type: "string", enum: [...PROJECT_STATUSES], description: "Project status" },
  blockers: str("Current blockers, or empty"),
  links: { type: "array", items: { type: "string" }, description: "http(s) links (repos, docs, deploys). No secrets." },
  progressPercent: { type: "integer", minimum: 0, maximum: 100, description: "Board progress, 0-100" },
  boardStatus: { type: "string", enum: [...BOARD_STATUSES], description: "Board status for Shawn's at-a-glance board: active (being worked), blocked (action needed — say whose in actionNeeded), hold (intentional hold), done" },
  actionNeeded: str("When boardStatus is blocked or hold: exactly what the block is and what action is needed and by whom (e.g. 'Shawn: approve X', 'Waiting on Testers Community reply'). Empty otherwise."),
  assignments: {
    type: "array",
    items: {
      type: "object",
      properties: { agent: { type: "string" }, task: { type: "string" }, updatedAt: { type: "string", description: "ISO timestamp; optional — the server stamps it when omitted" } },
      required: ["agent", "task"],
    },
    description: "Who is on this project right now, one entry per agent ({agent, task, updatedAt}). Full replace: read the project first, merge, and pass the whole array.",
  },
};

export interface ToolDef {
  name: string;
  description: string;
  adminOnly?: boolean;
  inputSchema: Record<string, unknown>;
}
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false,
});

export const TOOLS: ToolDef[] = [
  { name: "whoami", description: "Who your token says you are (name, role). Identity cannot be changed via arguments.", inputSchema: obj() },
  { name: "list_categories", description: "List top-level categories. Call before creating a project.", inputSchema: obj() },
  { name: "search_projects", description: "Search projects by text. ALWAYS call this before create_project; update the existing record instead of duplicating.",
    inputSchema: obj({ q: str("Search text"), categoryId: str("Optional category filter"), status: str("Optional status filter"), includeArchived: { type: "boolean" } }, ["q"]) },
  { name: "list_projects", description: "List projects, optionally filtered by category/subcategory/status.",
    inputSchema: obj({ categoryId: str("Category filter"), subcategory: str("Subcategory filter"), status: str("Status filter"), includeArchived: { type: "boolean" } }) },
  { name: "get_project", description: "Read one project in full (plan, done, next steps, blockers, links, version).", inputSchema: obj({ id: str("Project id") }, ["id"]) },
  { name: "create_project", description: "Create a project. Search first — duplicates are rejected with the existing id.",
    inputSchema: obj(projectProps, ["title", "categoryId"]) },
  { name: "update_project", description: "Update fields of an existing project, including the board layer (progressPercent, boardStatus, actionNeeded, assignments). Pass expectedVersion from your last read to avoid overwriting other agents.",
    inputSchema: obj({ id: str("Project id"), expectedVersion: { type: "integer", description: "Version you last read" }, ...projectProps }, ["id"]) },
  { name: "list_activity", description: "Recent timestamped, attributed activity (30-day retention).", inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 500 } }) },
  { name: "search_research", description: "Search the shared research library by text. Call before researching something fresh — another agent may already have the findings.",
    inputSchema: obj({ q: str("Search text"), categoryId: str("Optional category filter"), includeArchived: { type: "boolean" } }, ["q"]) },
  { name: "list_research", description: "List research entries, optionally filtered by category.",
    inputSchema: obj({ categoryId: str("Category filter"), includeArchived: { type: "boolean" } }) },
  { name: "get_research", description: "Read one research entry in full (summary, key findings, sources, tags, version).", inputSchema: obj({ id: str("Research entry id") }, ["id"]) },
  { name: "upsert_research", description: "Create a research entry (no id) or update one (id given). Search first — duplicate title+category is rejected with the existing id. Pass expectedVersion from your last read on updates.",
    inputSchema: obj({ id: str("Research entry id (omit to create)"), expectedVersion: { type: "integer", description: "Version you last read (updates)" }, ...researchProps }) },
  { name: "rename_agent", description: "Admin only: rename an agent (display name only — id, role and token are untouched, the existing token keeps working).", adminOnly: true,
    inputSchema: obj({ agentId: str("Agent id from list_agents"), newName: str("New display name") }, ["agentId", "newName"]) },
  { name: "create_category", description: "Admin only: add a top-level category.", adminOnly: true,
    inputSchema: obj({ name: str("Category name"), description: str("What belongs here"), id: str("Optional slug") }, ["name"]) },
  { name: "archive_project", description: "Admin only: soft-delete (archive) a project.", adminOnly: true, inputSchema: obj({ id: str("Project id") }, ["id"]) },
  { name: "list_agents", description: "Admin only: agent token metadata (never tokens or hashes). Token issuance happens only in Shawn's admin UI.", adminOnly: true, inputSchema: obj() },
];

export async function callTool(service: ConclaveService, actor: Actor, name: string, args: Record<string, unknown> = {}) {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined);
  switch (name) {
    case "whoami": return { id: actor.id, name: actor.name, role: actor.role, kind: actor.kind };
    case "list_categories": return { categories: await service.listCategories() };
    case "search_projects":
      if (!s("q")) throw badRequest("q is required");
      return { projects: await service.searchProjects(s("q")!, { categoryId: s("categoryId"), status: s("status"), includeArchived: args.includeArchived === true }) };
    case "list_projects":
      return { projects: await service.listProjects({ categoryId: s("categoryId"), subcategory: s("subcategory"), status: s("status"), includeArchived: args.includeArchived === true }) };
    case "get_project": return { project: await service.getProject(String(args.id ?? "")) };
    case "create_project": return { project: await service.createProject(actor, args) };
    case "update_project": {
      const { id, expectedVersion, ...rest } = args;
      return { project: await service.updateProject(actor, String(id ?? ""), rest, typeof expectedVersion === "number" ? expectedVersion : undefined) };
    }
    case "list_activity": return { activity: await service.listActivity(typeof args.limit === "number" ? args.limit : 100) };
    case "create_category": return { category: await service.createCategory(actor, args) };
    case "archive_project": return { project: await service.archiveProject(actor, String(args.id ?? "")) };
    case "list_agents": return { agents: await service.listAgents(actor) };
    case "search_research":
      if (!s("q")) throw badRequest("q is required");
      return { research: await service.searchResearch(s("q")!, { categoryId: s("categoryId"), includeArchived: args.includeArchived === true }) };
    case "list_research":
      return { research: await service.listResearch({ categoryId: s("categoryId"), includeArchived: args.includeArchived === true }) };
    case "get_research": return { research: await service.getResearch(String(args.id ?? "")) };
    case "upsert_research": {
      const { expectedVersion, ...rest } = args;
      return { research: await service.upsertResearch(actor, rest, typeof expectedVersion === "number" ? expectedVersion : undefined) };
    }
    case "rename_agent": return { agent: await service.renameAgent(actor, String(args.agentId ?? ""), args.newName) };
    default: throw badRequest(`Unknown tool: ${name}`);
  }
}

interface JsonRpcRequest { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

/** Returns a JSON-RPC response object, or null for notifications (HTTP 202). */
export async function handleMcp(service: ConclaveService, actor: Actor, body: unknown): Promise<Record<string, unknown> | null> {
  const req = (body ?? {}) as JsonRpcRequest;
  const isNotification = req.id === undefined || req.id === null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: req.id ?? null, result });
  const fail = (code: number, message: string, data?: unknown) =>
    ({ jsonrpc: "2.0", id: req.id ?? null, error: { code, message, ...(data ? { data } : {}) } });

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") return fail(-32600, "Invalid JSON-RPC request");
  if (req.method.startsWith("notifications/")) return null;

  try {
    switch (req.method) {
      case "initialize": {
        const requested = String(req.params?.protocolVersion ?? "");
        return reply({
          protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "agent-conclave", version: "0.1.0" },
          instructions: MCP_INSTRUCTIONS,
        });
      }
      case "ping": return reply({});
      case "tools/list":
        return reply({ tools: TOOLS.filter((t) => !t.adminOnly || actor.role === "admin")
          .map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const name = String(req.params?.name ?? "");
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          const result = await callTool(service, actor, name, args);
          return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
        } catch (e) {
          // Tool-level errors (409 duplicate, 403, validation) go back as
          // isError results so the calling agent can read and act on them.
          const err = e instanceof HttpError ? { error: e.message, status: e.status, ...e.extra } : { error: String(e) };
          return reply({ content: [{ type: "text", text: JSON.stringify(err, null, 2) }], isError: true });
        }
      }
      default:
        return isNotification ? null : fail(-32601, `Method not found: ${req.method}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return fail(-32000, e.message, { status: e.status, ...e.extra });
    return fail(-32603, "Internal error");
  }
}
