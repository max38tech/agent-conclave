import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden, notFound } from "./errors";
import type { Store } from "./store";
import { generateAgentToken, hashToken } from "./tokens";
import {
  BOARD_STATUSES,
  PROJECT_STATUSES,
  TASK_SCOPES,
  TASK_STATUSES,
  TASK_TERMINAL_STATUSES,
  type Actor,
  type AgentPublic,
  type AgentRecord,
  type BoardStatus,
  type Category,
  type Project,
  type ProjectAssignment,
  type ProjectInput,
  type ProjectStatus,
  type ResearchEntry,
  type ResearchInput,
  type Role,
  type Task,
  type TaskInput,
  type TaskScope,
  type TaskStatus,
} from "./types";

export const ACTIVITY_RETENTION_DAYS = 30;

/** The only seeded top-level categories. Admins can add more later. */
export const SEED_CATEGORIES: Omit<Category, "createdAt" | "createdBy">[] = [
  { id: "personal", name: "Personal", description: "Tasks for Shawn that do not belong in another category.", sortOrder: 1 },
  { id: "iteratori", name: "Iteratori", description: "Software that is not games.", sortOrder: 2 },
  { id: "thumb-goblin-games", name: "Thumb Goblin Games", description: "TGG — games; use subcategory per game.", sortOrder: 3 },
];

export const normalize = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");

export const uniqueKeyFor = (title: string, categoryId: string, subcategory: string) =>
  `${categoryId}|${normalize(subcategory)}|${normalize(title)}`;

const EDITABLE = ["title", "categoryId", "subcategory", "summary", "plan", "done", "nextSteps", "status", "blockers", "links",
  "progressPercent", "boardStatus", "actionNeeded", "assignments"] as const;

/** Board-layer defaults for records written before the layer existed. */
export const BOARD_DEFAULTS = { progressPercent: 0, boardStatus: "active" as BoardStatus, actionNeeded: "", assignments: [] as ProjectAssignment[] };

/** Fill board fields on a stored record; anything missing or malformed in
 *  storage falls back to the defaults so legacy records render sanely. */
export function withBoardDefaults(p: Project): Project {
  const okPercent = typeof p.progressPercent === "number" && Number.isInteger(p.progressPercent) && p.progressPercent >= 0 && p.progressPercent <= 100;
  return {
    ...p,
    progressPercent: okPercent ? p.progressPercent : BOARD_DEFAULTS.progressPercent,
    boardStatus: (BOARD_STATUSES as readonly string[]).includes(p.boardStatus) ? p.boardStatus : BOARD_DEFAULTS.boardStatus,
    actionNeeded: typeof p.actionNeeded === "string" ? p.actionNeeded : BOARD_DEFAULTS.actionNeeded,
    assignments: Array.isArray(p.assignments) ? p.assignments : [],
  };
}

function str(value: unknown, field: string, max = 20000): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw badRequest(`${field} must be a string`);
  if (value.length > max) throw badRequest(`${field} is too long (max ${max} characters)`);
  return value.trim();
}
function links(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw badRequest("links must be an array of at most 50 URLs");
  return value.map((v) => {
    if (typeof v !== "string") throw badRequest("links must be strings");
    let url: URL;
    try { url = new URL(v); } catch { throw badRequest(`Invalid link: ${v.slice(0, 80)}`); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw badRequest("links must be http(s) URLs");
    return v;
  });
}
function sources(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw badRequest("sources must be an array of at most 50 URLs");
  return value.map((v) => {
    if (typeof v !== "string") throw badRequest("sources must be strings");
    let url: URL;
    try { url = new URL(v); } catch { throw badRequest(`Invalid source: ${v.slice(0, 80)}`); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw badRequest("sources must be http(s) URLs");
    return v;
  });
}
function tags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw badRequest("tags must be an array of at most 50 strings");
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string") throw badRequest("tags must be strings");
    const t = v.trim();
    if (!t) continue;
    if (t.length > 80) throw badRequest("tags must be at most 80 characters each");
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
function status(value: unknown, fallback: ProjectStatus): ProjectStatus {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !(PROJECT_STATUSES as readonly string[]).includes(value)) {
    throw badRequest(`status must be one of: ${PROJECT_STATUSES.join(", ")}`);
  }
  return value as ProjectStatus;
}
function progressPercent(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
    throw badRequest("progressPercent must be an integer between 0 and 100");
  }
  return value;
}
function boardStatus(value: unknown, fallback: BoardStatus): BoardStatus {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !(BOARD_STATUSES as readonly string[]).includes(value)) {
    throw badRequest(`boardStatus must be one of: ${BOARD_STATUSES.join(", ")}`);
  }
  return value as BoardStatus;
}
function assignments(value: unknown, nowIso: string): ProjectAssignment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 25) throw badRequest("assignments must be an array of at most 25 entries");
  return value.map((v, i) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      throw badRequest(`assignments[${i}] must be an object like {agent, task, updatedAt}`);
    }
    const a = v as Record<string, unknown>;
    const agent = str(a.agent, `assignments[${i}].agent`, 80);
    if (!agent) throw badRequest(`assignments[${i}].agent is required`);
    const task = str(a.task, `assignments[${i}].task`, 1000);
    if (!task) throw badRequest(`assignments[${i}].task is required`);
    // updatedAt is optional on write; the server stamps it when absent.
    let updatedAt = nowIso;
    if (a.updatedAt !== undefined && a.updatedAt !== null && a.updatedAt !== "") {
      if (typeof a.updatedAt !== "string" || Number.isNaN(Date.parse(a.updatedAt))) {
        throw badRequest(`assignments[${i}].updatedAt must be an ISO timestamp`);
      }
      updatedAt = new Date(a.updatedAt).toISOString();
    }
    return { agent, task, updatedAt };
  });
}
export function slugify(name: string): string {
  return normalize(name).replace(/\s+/g, "-").slice(0, 64);
}

const GATED_SCOPE_NOTE =
  "Gated classes (spending, posting, outreach, credentials, deletions) are never valid task scope — a task can never authorize them.";
function taskScopes(value: unknown): TaskScope[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw badRequest(`scope is required: a non-empty array drawn from: ${TASK_SCOPES.join(", ")}. ${GATED_SCOPE_NOTE}`);
  }
  if (value.length > TASK_SCOPES.length) throw badRequest("scope has too many entries");
  const out: TaskScope[] = [];
  for (const v of value) {
    if (typeof v !== "string" || !(TASK_SCOPES as readonly string[]).includes(v)) {
      throw badRequest(`Invalid scope '${String(v).slice(0, 40)}'. Valid scopes: ${TASK_SCOPES.join(", ")}. ${GATED_SCOPE_NOTE}`);
    }
    if (!out.includes(v as TaskScope)) out.push(v as TaskScope);
  }
  return out;
}
function etaMinutesValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10080) {
    throw badRequest("etaMinutes is required: an integer estimate of the minutes the task should take, 1 to 10080 (most tasks are under 10)");
  }
  return value;
}
/** Allowed stored-status transitions. "expired" is derived, never a target;
 *  "done" additionally requires a result (enforced in update/complete). */
export const TASK_TRANSITIONS: Record<string, readonly TaskStatus[]> = {
  open: ["acknowledged", "in-progress", "blocked", "withdrawn"],
  acknowledged: ["in-progress", "blocked", "withdrawn"],
  "in-progress": ["blocked", "done", "withdrawn"],
  blocked: ["in-progress", "acknowledged", "withdrawn"],
  done: [],
  withdrawn: [],
};
export const taskUniqueKeyFor = (packetId: string) => `task|${normalize(packetId)}`;

export interface ProjectQuery {
  q?: string;
  categoryId?: string;
  subcategory?: string;
  status?: string;
  includeArchived?: boolean;
}

export interface TaskQuery {
  /** Agent id or name. */
  assignedTo?: string;
  /** Effective status, including the derived "expired". */
  status?: string;
  projectId?: string;
  /** Include done/withdrawn tasks (default: live tasks only). */
  includeClosed?: boolean;
}

export class ConclaveService {
  constructor(
    private store: Store,
    private now: () => Date = () => new Date(),
  ) {}

  private iso() { return this.now().toISOString(); }

  private static seeded = new WeakMap<Store, Promise<void>>();
  /** Idempotent; safe to call on every authenticated request (cached per
   *  process/store after the first success, so it is not three Firestore
   *  writes per request). */
  async ensureSeed() {
    let pending = ConclaveService.seeded.get(this.store);
    if (!pending) {
      pending = (async () => {
        for (const c of SEED_CATEGORIES) {
          await this.store.ensureCategory({ ...c, createdAt: this.iso(), createdBy: "system" });
        }
      })().catch((e) => { ConclaveService.seeded.delete(this.store); throw e; });
      ConclaveService.seeded.set(this.store, pending);
    }
    await pending;
  }

  private async log(actor: Actor, action: string, entityType: "project" | "category" | "agent" | "research" | "task",
    entityId: string, summary: string, changedFields: string[] = []) {
    const at = this.now();
    await this.store.addActivity({
      id: randomUUID(),
      at: at.toISOString(),
      expiresAt: new Date(at.getTime() + ACTIVITY_RETENTION_DAYS * 86400_000).toISOString(),
      actorId: actor.id, actorName: actor.name, actorRole: actor.role,
      action, entityType, entityId, summary, changedFields,
    });
  }
  private requireAdmin(actor: Actor) {
    if (actor.role !== "admin") throw forbidden();
  }

  // ---- categories -------------------------------------------------------
  async listCategories() { return this.store.listCategories(); }

  async createCategory(actor: Actor, input: { name?: unknown; description?: unknown; id?: unknown }) {
    this.requireAdmin(actor);
    const name = str(input.name, "name", 120);
    if (!name) throw badRequest("name is required");
    const id = str(input.id, "id", 64) || slugify(name);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw badRequest("id must be a lowercase slug");
    const existing = await this.store.listCategories();
    const category: Category = {
      id, name, description: str(input.description, "description", 1000),
      createdAt: this.iso(), createdBy: actor.name,
      sortOrder: Math.max(0, ...existing.map((c) => c.sortOrder)) + 1,
    };
    if (!(await this.store.createCategory(category))) throw conflict(`Category '${id}' already exists`, { existingId: id });
    await this.log(actor, "category.create", "category", id, `${actor.name} created category "${name}"`);
    return category;
  }

  // ---- projects ---------------------------------------------------------
  async listProjects(query: ProjectQuery = {}): Promise<Project[]> {
    let projects = (await this.store.listProjects()).map(withBoardDefaults);
    if (!query.includeArchived && query.status !== "archived") projects = projects.filter((p) => p.status !== "archived");
    if (query.categoryId) projects = projects.filter((p) => p.categoryId === query.categoryId);
    if (query.subcategory) projects = projects.filter((p) => normalize(p.subcategory) === normalize(query.subcategory!));
    if (query.status) projects = projects.filter((p) => p.status === query.status);
    if (query.q?.trim()) {
      const terms = normalize(query.q).split(" ").filter(Boolean);
      projects = projects.filter((p) => {
        const hay = normalize([p.title, p.subcategory, p.summary, p.plan, p.done, p.nextSteps, p.blockers, p.categoryId, p.status,
          p.actionNeeded, p.assignments.map((a) => `${a.agent} ${a.task}`).join(" ")].join(" "));
        return terms.every((t) => hay.includes(t));
      });
    }
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  /** Search is listProjects with a text query — one code path, no drift. */
  async searchProjects(q: string, rest: Omit<ProjectQuery, "q"> = {}) {
    return this.listProjects({ ...rest, q });
  }
  async getProject(id: string) {
    const p = await this.store.getProject(id);
    if (!p) throw notFound(`Project ${id} not found`);
    return withBoardDefaults(p);
  }
  private async requireCategory(id: string) {
    if (!id) throw badRequest("categoryId is required");
    if (!(await this.store.listCategories()).some((c) => c.id === id)) {
      throw badRequest(`Unknown categoryId '${id}'. Call list_categories first.`);
    }
  }

  async createProject(actor: Actor, input: ProjectInput): Promise<Project> {
    const title = str(input.title, "title", 300);
    if (!title) throw badRequest("title is required");
    const categoryId = str(input.categoryId, "categoryId", 64);
    await this.requireCategory(categoryId);
    const subcategory = str(input.subcategory, "subcategory", 200);
    const at = this.iso();
    // Identity comes from the authenticated actor only — any createdBy /
    // author / name fields in `input` are ignored by construction.
    const project: Project = {
      id: randomUUID(), title, categoryId, subcategory,
      summary: str(input.summary, "summary"), plan: str(input.plan, "plan"),
      done: str(input.done, "done"), nextSteps: str(input.nextSteps, "nextSteps"),
      status: status(input.status, "active"), blockers: str(input.blockers, "blockers"),
      links: links(input.links),
      progressPercent: progressPercent(input.progressPercent, BOARD_DEFAULTS.progressPercent),
      boardStatus: boardStatus(input.boardStatus, BOARD_DEFAULTS.boardStatus),
      actionNeeded: str(input.actionNeeded, "actionNeeded", 2000),
      assignments: assignments(input.assignments, at),
      uniqueKey: uniqueKeyFor(title, categoryId, subcategory),
      createdBy: actor.name, updatedBy: actor.name, createdAt: at, updatedAt: at, version: 1,
    };
    if (project.status === "archived") throw badRequest("Create the project first; archiving is an admin action.");
    const result = await this.store.insertProject(project);
    if (!result.ok) {
      throw conflict(
        `A project with this title already exists in that category/subcategory. Update it instead of duplicating.`,
        { existingId: result.existingId },
      );
    }
    await this.log(actor, "project.create", "project", project.id,
      `${actor.name} created "${title}" (${categoryId}${subcategory ? ` / ${subcategory}` : ""})`, [...EDITABLE]);
    return project;
  }

  async updateProject(actor: Actor, id: string, input: ProjectInput, expectedVersion?: number): Promise<Project> {
    const current = await this.getProject(id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw conflict(`Version conflict: project is at version ${current.version}, you expected ${expectedVersion}. Re-read it and retry.`,
        { currentVersion: current.version });
    }
    const next: Project = { ...current };
    const changed: string[] = [];
    for (const field of EDITABLE) {
      if (!(field in input) || input[field] === undefined) continue;
      const value =
        field === "links" ? links(input.links)
        : field === "status" ? status(input.status, current.status)
        : field === "progressPercent" ? progressPercent(input.progressPercent, current.progressPercent)
        : field === "boardStatus" ? boardStatus(input.boardStatus, current.boardStatus)
        : field === "assignments" ? assignments(input.assignments, this.iso())
        : str(input[field], field, field === "title" ? 300 : field === "categoryId" ? 64 : field === "subcategory" ? 200 : field === "actionNeeded" ? 2000 : 20000);
      if (JSON.stringify(value) !== JSON.stringify(current[field])) {
        (next as unknown as Record<string, unknown>)[field] = value;
        changed.push(field);
      }
    }
    if (!next.title) throw badRequest("title cannot be empty");
    if (changed.includes("categoryId")) await this.requireCategory(next.categoryId);
    if (next.status === "archived" && current.status !== "archived" && actor.role !== "admin") {
      throw forbidden("Only admins can archive projects");
    }
    if (changed.length === 0) return current;
    next.uniqueKey = uniqueKeyFor(next.title, next.categoryId, next.subcategory);
    next.updatedBy = actor.name;
    next.updatedAt = this.iso();
    next.version = current.version + 1;
    const result = await this.store.replaceProject(next, current.version);
    if (!result.ok) {
      if (result.reason === "duplicate") throw conflict("That title already exists in that category/subcategory.", { existingId: result.existingId });
      if (result.reason === "notfound") throw notFound(`Project ${id} not found`);
      throw conflict("Version conflict: the project changed underneath you. Re-read it and retry.");
    }
    await this.log(actor, "project.update", "project", id,
      `${actor.name} updated "${next.title}" (${changed.join(", ")})`, changed);
    return next;
  }

  async archiveProject(actor: Actor, id: string): Promise<Project> {
    this.requireAdmin(actor);
    const current = await this.getProject(id);
    if (current.status === "archived") return current;
    const next: Project = { ...current, status: "archived", updatedBy: actor.name, updatedAt: this.iso(), version: current.version + 1 };
    const result = await this.store.replaceProject(next, current.version);
    if (!result.ok) throw conflict("Version conflict while archiving. Re-read and retry.");
    await this.log(actor, "project.archive", "project", id, `${actor.name} archived "${current.title}"`, ["status"]);
    return next;
  }

  // ---- research library ---------------------------------------------------
  async listResearch(query: { q?: string; categoryId?: string; includeArchived?: boolean } = {}): Promise<ResearchEntry[]> {
    let entries = await this.store.listResearch();
    if (!query.includeArchived) entries = entries.filter((e) => !e.archived);
    if (query.categoryId) entries = entries.filter((e) => e.categoryId === query.categoryId);
    if (query.q?.trim()) {
      const terms = normalize(query.q).split(" ").filter(Boolean);
      entries = entries.filter((e) => {
        const hay = normalize([e.title, e.summary, e.keyFindings, e.categoryId, e.tags.join(" ")].join(" "));
        return terms.every((t) => hay.includes(t));
      });
    }
    return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  /** Search is listResearch with a text query — one code path, no drift. */
  async searchResearch(q: string, rest: { categoryId?: string; includeArchived?: boolean } = {}) {
    return this.listResearch({ ...rest, q });
  }
  async getResearch(id: string) {
    const e = await this.store.getResearch(id);
    if (!e) throw notFound(`Research entry ${id} not found`);
    return e;
  }

  /** Create when no id is given, update when id is given. Mirrors the
   *  project rules: search-before-create duplicates are 409 + existingId,
   *  updates honor expectedVersion. */
  async upsertResearch(actor: Actor, input: ResearchInput, expectedVersion?: number): Promise<ResearchEntry> {
    const id = str(input.id, "id", 64);
    if (!id) {
      const title = str(input.title, "title", 300);
      if (!title) throw badRequest("title is required");
      const categoryId = str(input.categoryId, "categoryId", 64);
      await this.requireCategory(categoryId);
      const at = this.iso();
      const entry: ResearchEntry = {
        id: randomUUID(), title, categoryId,
        summary: str(input.summary, "summary"), keyFindings: str(input.keyFindings, "keyFindings"),
        sources: sources(input.sources), tags: tags(input.tags),
        uniqueKey: uniqueKeyFor(title, categoryId, ""),
        archived: false,
        createdBy: actor.name, updatedBy: actor.name, createdAt: at, updatedAt: at, version: 1,
      };
      const result = await this.store.insertResearch(entry);
      if (!result.ok) {
        throw conflict(
          `A research entry with this title already exists in that category. Update it instead of duplicating.`,
          { existingId: result.existingId },
        );
      }
      await this.log(actor, "research.create", "research", entry.id,
        `${actor.name} created research "${title}" (${categoryId})`,
        ["title", "categoryId", "summary", "keyFindings", "sources", "tags"]);
      return entry;
    }

    const current = await this.getResearch(id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw conflict(`Version conflict: research entry is at version ${current.version}, you expected ${expectedVersion}. Re-read it and retry.`,
        { currentVersion: current.version });
    }
    const next: ResearchEntry = { ...current };
    const changed: string[] = [];
    const fields = ["title", "categoryId", "summary", "keyFindings", "sources", "tags"] as const;
    for (const field of fields) {
      if (!(field in input) || input[field] === undefined) continue;
      const value =
        field === "sources" ? sources(input.sources)
        : field === "tags" ? tags(input.tags)
        : str(input[field], field, field === "title" ? 300 : field === "categoryId" ? 64 : 20000);
      if (JSON.stringify(value) !== JSON.stringify(current[field])) {
        (next as unknown as Record<string, unknown>)[field] = value;
        changed.push(field);
      }
    }
    if (!next.title) throw badRequest("title cannot be empty");
    if (changed.includes("categoryId")) await this.requireCategory(next.categoryId);
    if (changed.length === 0) return current;
    next.uniqueKey = uniqueKeyFor(next.title, next.categoryId, "");
    next.updatedBy = actor.name;
    next.updatedAt = this.iso();
    next.version = current.version + 1;
    const result = await this.store.replaceResearch(next, current.version);
    if (!result.ok) {
      if (result.reason === "duplicate") throw conflict("That title already exists in that category.", { existingId: result.existingId });
      if (result.reason === "notfound") throw notFound(`Research entry ${id} not found`);
      throw conflict("Version conflict: the research entry changed underneath you. Re-read it and retry.");
    }
    await this.log(actor, "research.update", "research", id,
      `${actor.name} updated research "${next.title}" (${changed.join(", ")})`, changed);
    return next;
  }

  // ---- tasks (first-class packets) ---------------------------------------
  /** Present a stored task: derive `overdue` and the effective status. A
   *  non-terminal task past expiresAt reads as "expired" — but expiry never
   *  changes the stored working status, so the assignee can still
   *  acknowledge / work / complete it. */
  private presentTask(t: Task): Task {
    const terminal = (TASK_TERMINAL_STATUSES as readonly string[]).includes(t.status);
    const overdue = !terminal && this.iso() > t.expiresAt;
    return { ...t, overdue, status: overdue ? "expired" : t.status };
  }
  private async rawTask(id: string): Promise<Task> {
    const t = await this.store.getTask(id);
    if (!t) throw notFound(`Task ${id} not found`);
    return t;
  }
  private async resolveAssignee(value: unknown): Promise<AgentRecord> {
    const raw = str(value, "assignedTo", 120);
    if (!raw) throw badRequest("assignedTo is required (an agent id or name — see list_agents)");
    const agents = await this.store.listAgents();
    const agent = agents.find((a) => a.id === raw) ?? agents.find((a) => normalize(a.name) === normalize(raw));
    if (!agent) throw badRequest(`Unknown assignee '${raw}'. Use an agent id or exact name from list_agents.`);
    if (agent.revokedAt) throw badRequest(`Agent '${agent.name}' has been revoked and cannot be assigned tasks.`);
    return agent;
  }
  private async requireProjectLink(projectId: string) {
    if (!projectId) return;
    if (!(await this.store.getProject(projectId))) {
      throw badRequest(`Unknown projectId '${projectId}'. Link a real project id, or omit projectId.`);
    }
  }
  private requireTaskEditor(actor: Actor, task: Task) {
    if (actor.role !== "admin" && actor.id !== task.assignedTo) {
      throw forbidden("Only the task's assignee or an admin can change this task");
    }
  }
  private async replaceTaskOrThrow(actor: Actor, current: Task, next: Task, action: string, summary: string, changed: string[]) {
    const result = await this.store.replaceTask(next, current.version);
    if (!result.ok) {
      if (result.reason === "duplicate") {
        throw conflict(`Packet ${next.packetId} is already open on another task. Update that task instead of duplicating.`, { existingId: result.existingId });
      }
      if (result.reason === "notfound") throw notFound(`Task ${current.id} not found`);
      throw conflict("Version conflict: the task changed underneath you. Re-read it and retry.");
    }
    await this.log(actor, action, "task", current.id, summary, changed);
    return this.presentTask(next);
  }

  /** Admin only (Ares / Shawn): editors cannot task each other. createdBy
   *  comes from the authenticated actor, never from arguments. */
  async createTask(actor: Actor, input: TaskInput): Promise<Task> {
    this.requireAdmin(actor);
    const title = str(input.title, "title", 300);
    if (!title) throw badRequest("title is required");
    const assignee = await this.resolveAssignee(input.assignedTo);
    const projectId = str(input.projectId, "projectId", 64);
    await this.requireProjectLink(projectId);
    const eta = etaMinutesValue(input.etaMinutes);
    const at = this.iso();
    const packetId = str(input.packetId, "packetId", 40) || `T-${randomUUID().slice(0, 8).toUpperCase()}`;
    const task: Task = {
      id: randomUUID(), packetId, title,
      assignedTo: assignee.id, assignedToName: assignee.name, projectId,
      scope: taskScopes(input.scope),
      payload: str(input.payload ?? input.instructions, "payload"),
      stopRules: str(input.stopRules, "stopRules"),
      evidenceRequired: str(input.evidenceRequired, "evidenceRequired"),
      status: "open",
      result: "", blockers: str(input.blockers, "blockers"),
      etaMinutes: eta,
      expiresAt: new Date(new Date(at).getTime() + eta * 60000).toISOString(),
      acknowledgedAt: null, completedAt: null, overdue: false,
      uniqueKey: taskUniqueKeyFor(packetId),
      createdBy: actor.name, createdById: actor.id, updatedBy: actor.name,
      createdAt: at, updatedAt: at, version: 1,
    };
    const result = await this.store.insertTask(task);
    if (!result.ok) {
      throw conflict(
        `Packet ${packetId} is already open (assigned and unfinished). Update that task instead of duplicating it.`,
        { existingId: result.existingId },
      );
    }
    await this.log(actor, "task.create", "task", task.id,
      `${actor.name} created task ${packetId} "${title}" for ${assignee.name} (ETA ${eta}m)`,
      ["packetId", "title", "assignedTo", "projectId", "scope", "payload", "stopRules", "evidenceRequired", "etaMinutes"]);
    return this.presentTask(task);
  }

  async getTask(id: string): Promise<Task> {
    return this.presentTask(await this.rawTask(id));
  }

  async listTasks(query: TaskQuery = {}): Promise<Task[]> {
    let tasks = (await this.store.listTasks()).map((t) => this.presentTask(t));
    if (query.assignedTo) {
      const want = normalize(query.assignedTo);
      tasks = tasks.filter((t) => t.assignedTo === query.assignedTo || normalize(t.assignedToName) === want);
    }
    if (query.projectId) tasks = tasks.filter((t) => t.projectId === query.projectId);
    if (query.status) {
      if (!(TASK_STATUSES as readonly string[]).includes(query.status)) {
        throw badRequest(`status must be one of: ${TASK_STATUSES.join(", ")}`);
      }
      tasks = tasks.filter((t) => t.status === query.status);
    } else if (!query.includeClosed) {
      tasks = tasks.filter((t) => !(TASK_TERMINAL_STATUSES as readonly string[]).includes(t.status));
    }
    // Live tasks first, soonest expiry first (the overdue ones float to the
    // top); closed tasks after, most recently updated first.
    const live = tasks.filter((t) => !(TASK_TERMINAL_STATUSES as readonly string[]).includes(t.status))
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    const closed = tasks.filter((t) => (TASK_TERMINAL_STATUSES as readonly string[]).includes(t.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return [...live, ...closed];
  }

  async updateTask(actor: Actor, id: string, input: TaskInput, expectedVersion?: number): Promise<Task> {
    const current = await this.rawTask(id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw conflict(`Version conflict: task is at version ${current.version}, you expected ${expectedVersion}. Re-read it and retry.`,
        { currentVersion: current.version });
    }
    this.requireTaskEditor(actor, current);
    if ((TASK_TERMINAL_STATUSES as readonly string[]).includes(current.status)) {
      throw badRequest(`Task ${current.packetId} is ${current.status} and can no longer be updated.`);
    }
    const isAdmin = actor.role === "admin";
    const ADMIN_FIELDS = ["packetId", "title", "assignedTo", "projectId", "scope", "payload", "stopRules", "evidenceRequired", "etaMinutes", "status", "blockers", "result"] as const;
    const ASSIGNEE_FIELDS = ["status", "blockers", "result"] as const;
    const allowed: readonly string[] = isAdmin ? ADMIN_FIELDS : ASSIGNEE_FIELDS;
    const next: Task = { ...current };
    const changed: string[] = [];
    for (const field of ADMIN_FIELDS) {
      if (!(field in input) || input[field] === undefined) continue;
      if (!allowed.includes(field)) {
        throw forbidden(`Only an admin can change a task's ${field}; the assignee can change: ${ASSIGNEE_FIELDS.join(", ")}`);
      }
      let value: unknown;
      if (field === "scope") value = taskScopes(input.scope);
      else if (field === "etaMinutes") value = etaMinutesValue(input.etaMinutes);
      else if (field === "assignedTo") {
        const agent = await this.resolveAssignee(input.assignedTo);
        value = agent.id;
        if (agent.id !== current.assignedTo && agent.name !== current.assignedToName) {
          (next as unknown as Record<string, unknown>)["assignedToName"] = agent.name;
          changed.push("assignedToName");
        }
      } else if (field === "projectId") {
        value = str(input.projectId, "projectId", 64);
        await this.requireProjectLink(value as string);
      } else if (field === "status") {
        const target = str(input.status, "status", 40) as TaskStatus;
        if (!(TASK_STATUSES as readonly string[]).includes(target) || target === "expired") {
          throw badRequest(`status must be one of: ${TASK_STATUSES.filter((s) => s !== "expired").join(", ")} (expired is derived from the ETA, never set)`);
        }
        if (target !== current.status && !(TASK_TRANSITIONS[current.status] ?? []).includes(target)) {
          throw badRequest(`Cannot move a task from ${current.status} to ${target}. Allowed: ${(TASK_TRANSITIONS[current.status] ?? []).join(", ") || "none — the task is closed"}.`);
        }
        if (target === "done") {
          const resultText = typeof input.result === "string" ? input.result.trim() : current.result;
          if (!resultText) throw badRequest("Completing a task requires a result. Use complete_task with the result (and the evidence the packet asked for).");
          next.completedAt = this.iso();
          changed.push("completedAt");
        }
        value = target;
      } else {
        value = str(input[field], field, field === "title" ? 300 : field === "packetId" ? 40 : 20000);
      }
      if (JSON.stringify(value) !== JSON.stringify(current[field])) {
        (next as unknown as Record<string, unknown>)[field] = value;
        changed.push(field);
      }
    }
    if (!next.title) throw badRequest("title cannot be empty");
    if (!next.packetId) throw badRequest("packetId cannot be empty");
    if (changed.length === 0) return this.presentTask(current);
    if (changed.includes("etaMinutes")) {
      next.expiresAt = new Date(new Date(next.createdAt).getTime() + next.etaMinutes * 60000).toISOString();
      changed.push("expiresAt");
    }
    next.uniqueKey = taskUniqueKeyFor(next.packetId);
    next.updatedBy = actor.name;
    next.updatedAt = this.iso();
    next.version = current.version + 1;
    return this.replaceTaskOrThrow(actor, current, next, "task.update",
      `${actor.name} updated task ${next.packetId} "${next.title}" (${changed.join(", ")})`, changed);
  }

  /** Assignee (or admin) acknowledges receipt. Idempotent once acknowledged:
   *  calling it on a task already past open returns the task unchanged. */
  async acknowledgeTask(actor: Actor, id: string, expectedVersion?: number): Promise<Task> {
    const current = await this.rawTask(id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw conflict(`Version conflict: task is at version ${current.version}, you expected ${expectedVersion}. Re-read it and retry.`,
        { currentVersion: current.version });
    }
    this.requireTaskEditor(actor, current);
    if ((TASK_TERMINAL_STATUSES as readonly string[]).includes(current.status)) {
      throw badRequest(`Task ${current.packetId} is ${current.status} and can no longer be acknowledged.`);
    }
    if (current.status !== "open") return this.presentTask(current);
    const at = this.iso();
    const next: Task = {
      ...current, status: "acknowledged", acknowledgedAt: at,
      updatedBy: actor.name, updatedAt: at, version: current.version + 1,
    };
    return this.replaceTaskOrThrow(actor, current, next, "task.acknowledge",
      `${actor.name} acknowledged task ${current.packetId} "${current.title}"`, ["status", "acknowledgedAt"]);
  }

  /** Assignee (or admin) completes the task. A result is required — "done"
   *  still means the live result was checked with the evidence the packet
   *  asked for (evidenceRequired). Works on overdue tasks too. */
  async completeTask(actor: Actor, id: string, input: { result?: unknown; blockers?: unknown }, expectedVersion?: number): Promise<Task> {
    const current = await this.rawTask(id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw conflict(`Version conflict: task is at version ${current.version}, you expected ${expectedVersion}. Re-read it and retry.`,
        { currentVersion: current.version });
    }
    this.requireTaskEditor(actor, current);
    if ((TASK_TERMINAL_STATUSES as readonly string[]).includes(current.status)) {
      throw badRequest(`Task ${current.packetId} is already ${current.status}.`);
    }
    const result = str(input.result, "result") || current.result;
    if (!result) throw badRequest("complete_task requires a result: what was done and the evidence for it (see the task's evidenceRequired).");
    const at = this.iso();
    const changed = ["status", "result", "completedAt"];
    const next: Task = {
      ...current, status: "done", result,
      blockers: input.blockers !== undefined ? str(input.blockers, "blockers") : current.blockers,
      completedAt: at, updatedBy: actor.name, updatedAt: at, version: current.version + 1,
    };
    if (next.blockers !== current.blockers) changed.push("blockers");
    return this.replaceTaskOrThrow(actor, current, next, "task.complete",
      `${actor.name} completed task ${current.packetId} "${current.title}"`, changed);
  }

  // ---- agents / tokens (admin UI only for issuance) ---------------------
  async listAgents(actor: Actor): Promise<AgentPublic[]> {
    this.requireAdmin(actor);
    return (await this.store.listAgents())
      .map(({ tokenHash: _hash, ...rest }) => rest)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Returns the plaintext token exactly once; only its hash is stored. */
  async issueAgentToken(actor: Actor, input: { name?: unknown; role?: unknown }) {
    // Human admin only: an admin-role agent can see token metadata
    // (list_agents) but can never mint or revoke tokens.
    if (actor.kind !== "human" || actor.role !== "admin") throw forbidden("Token issuance is available only to the human admin in the UI");
    const name = str(input.name, "name", 80);
    if (!name) throw badRequest("Agent name is required. Unnamed agents must ask Shawn for a name first.");
    const role = (input.role ?? "editor") as Role;
    if (role !== "admin" && role !== "editor") throw badRequest("role must be 'admin' or 'editor'");
    const token = generateAgentToken();
    const record = {
      id: randomUUID(), name, role, tokenHash: hashToken(token),
      createdAt: this.iso(), createdBy: actor.name, lastUsedAt: null, revokedAt: null,
    };
    await this.store.createAgent(record);
    // Never log the token or its hash.
    await this.log(actor, "agent.token.create", "agent", record.id, `${actor.name} issued a ${role} token for agent "${name}"`);
    const { tokenHash: _hash, ...agent } = record;
    return { agent, token };
  }

  async revokeAgent(actor: Actor, id: string): Promise<AgentPublic> {
    if (actor.kind !== "human" || actor.role !== "admin") throw forbidden("Token revocation is available only to the human admin in the UI");
    const record = await this.store.getAgent(id);
    if (!record) throw notFound("Agent not found");
    if (!record.revokedAt) {
      record.revokedAt = this.iso();
      await this.store.updateAgent(record);
      await this.log(actor, "agent.token.revoke", "agent", id, `${actor.name} revoked agent "${record.name}"`);
    }
    const { tokenHash: _hash, ...agent } = record;
    return agent;
  }

  /** Rename an agent's display name. Admin only (human or admin agent);
   *  id, role and token hash are untouched, so the agent's existing token
   *  keeps working — only the name it resolves to changes. */
  async renameAgent(actor: Actor, id: string, newName: unknown): Promise<AgentPublic> {
    this.requireAdmin(actor);
    const name = str(newName, "newName", 80);
    if (!name) throw badRequest("newName is required");
    const record = await this.store.getAgent(id);
    if (!record) throw notFound("Agent not found");
    if (record.name !== name) {
      const oldName = record.name;
      record.name = name;
      await this.store.updateAgent(record);
      await this.log(actor, "agent.rename", "agent", id, `${actor.name} renamed agent "${oldName}" to "${name}"`);
    }
    const { tokenHash: _hash, ...agent } = record;
    return agent;
  }

  // ---- activity ---------------------------------------------------------
  async listActivity(limit = 200) {
    return this.store.listActivity(Math.min(Math.max(1, limit || 200), 500));
  }
  /** 30-day retention sweep (also covered by Firestore TTL). */
  async cleanupActivity() {
    return { deleted: await this.store.deleteExpiredActivity(this.iso()) };
  }
}
