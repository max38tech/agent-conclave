import type { ActivityEntry, AgentRecord, Category, Project } from "./types";
import type { InsertProjectResult, ReplaceProjectResult, Store } from "./store";

const clone = <T>(v: T): T => structuredClone(v);

/** In-memory Store for tests and explicitly-enabled local development only.
 *  get-store.ts refuses to select it in production. */
export class MemoryStore implements Store {
  categories = new Map<string, Category>();
  projects = new Map<string, Project>();
  agents = new Map<string, AgentRecord>();
  activity: ActivityEntry[] = [];

  async listCategories() {
    return [...this.categories.values()].map(clone).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }
  async ensureCategory(c: Category) {
    if (!this.categories.has(c.id)) this.categories.set(c.id, clone(c));
  }
  async createCategory(c: Category) {
    if (this.categories.has(c.id)) return false;
    this.categories.set(c.id, clone(c));
    return true;
  }
  async listProjects() {
    return [...this.projects.values()].map(clone);
  }
  async getProject(id: string) {
    const p = this.projects.get(id);
    return p ? clone(p) : null;
  }
  private duplicateOf(p: Project): Project | undefined {
    if (p.status === "archived") return undefined;
    return [...this.projects.values()].find(
      (x) => x.id !== p.id && x.status !== "archived" && x.uniqueKey === p.uniqueKey,
    );
  }
  async insertProject(p: Project): Promise<InsertProjectResult> {
    const dup = this.duplicateOf(p);
    if (dup) return { ok: false, existingId: dup.id };
    this.projects.set(p.id, clone(p));
    return { ok: true };
  }
  async replaceProject(p: Project, expectedVersion: number): Promise<ReplaceProjectResult> {
    const current = this.projects.get(p.id);
    if (!current) return { ok: false, reason: "notfound" };
    if (current.version !== expectedVersion) return { ok: false, reason: "version" };
    const dup = this.duplicateOf(p);
    if (dup) return { ok: false, reason: "duplicate", existingId: dup.id };
    this.projects.set(p.id, clone(p));
    return { ok: true };
  }
  async listAgents() {
    return [...this.agents.values()].map(clone);
  }
  async getAgent(id: string) {
    const a = this.agents.get(id);
    return a ? clone(a) : null;
  }
  async getAgentByTokenHash(hash: string) {
    const a = [...this.agents.values()].find((x) => x.tokenHash === hash);
    return a ? clone(a) : null;
  }
  async createAgent(a: AgentRecord) {
    this.agents.set(a.id, clone(a));
  }
  async updateAgent(a: AgentRecord) {
    this.agents.set(a.id, clone(a));
  }
  async addActivity(e: ActivityEntry) {
    this.activity.push(clone(e));
  }
  async listActivity(limit: number) {
    return [...this.activity].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit).map(clone);
  }
  async deleteExpiredActivity(nowIso: string) {
    const before = this.activity.length;
    this.activity = this.activity.filter((e) => e.expiresAt > nowIso);
    return before - this.activity.length;
  }
}
