import type { ActivityEntry, AgentRecord, Category, Project, ResearchEntry, Task } from "./types";

export type InsertProjectResult = { ok: true } | { ok: false; existingId: string };
export type ReplaceProjectResult =
  | { ok: true }
  | { ok: false; reason: "version" | "notfound" }
  | { ok: false; reason: "duplicate"; existingId: string };
export type InsertResearchResult = InsertProjectResult;
export type ReplaceResearchResult = ReplaceProjectResult;
export type InsertTaskResult = InsertProjectResult;
export type ReplaceTaskResult = ReplaceProjectResult;

/**
 * Persistence boundary. Production uses FirestoreStore (@google-cloud/firestore,
 * server-side only); MemoryStore exists for tests and explicit local dev.
 * Project insert/replace must be atomic with respect to the unique key
 * (non-archived records) and, for replace, the expected version.
 */
export interface Store {
  listCategories(): Promise<Category[]>;
  /** Insert only if the id is absent (idempotent seeding). */
  ensureCategory(category: Category): Promise<void>;
  createCategory(category: Category): Promise<boolean>; // false if id exists

  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  insertProject(project: Project): Promise<InsertProjectResult>;
  replaceProject(project: Project, expectedVersion: number): Promise<ReplaceProjectResult>;

  listResearch(): Promise<ResearchEntry[]>;
  getResearch(id: string): Promise<ResearchEntry | null>;
  insertResearch(entry: ResearchEntry): Promise<InsertResearchResult>;
  replaceResearch(entry: ResearchEntry, expectedVersion: number): Promise<ReplaceResearchResult>;

  listTasks(): Promise<Task[]>;
  getTask(id: string): Promise<Task | null>;
  insertTask(task: Task): Promise<InsertTaskResult>;
  replaceTask(task: Task, expectedVersion: number): Promise<ReplaceTaskResult>;

  listAgents(): Promise<AgentRecord[]>;
  getAgent(id: string): Promise<AgentRecord | null>;
  getAgentByTokenHash(hash: string): Promise<AgentRecord | null>;
  createAgent(agent: AgentRecord): Promise<void>;
  updateAgent(agent: AgentRecord): Promise<void>;

  addActivity(entry: ActivityEntry): Promise<void>;
  listActivity(limit: number): Promise<ActivityEntry[]>;
  /** Delete entries whose expiresAt is at/before `nowIso`; returns count. */
  deleteExpiredActivity(nowIso: string): Promise<number>;
}
