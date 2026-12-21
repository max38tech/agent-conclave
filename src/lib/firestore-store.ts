import { createHash } from "node:crypto";
import { Timestamp, type Firestore } from "@google-cloud/firestore";
import { getFirestoreDb } from "./firebase-admin";
import type { ActivityEntry, AgentRecord, Category, Project, ResearchEntry, Task } from "./types";
import { TASK_TERMINAL_STATUSES } from "./types";
import type { InsertProjectResult, InsertResearchResult, InsertTaskResult, ReplaceProjectResult, ReplaceResearchResult, ReplaceTaskResult, Store } from "./store";

const isTerminalTask = (t: Task) => (TASK_TERMINAL_STATUSES as readonly string[]).includes(t.status);

const keyDocId = (uniqueKey: string) => createHash("sha256").update(uniqueKey).digest("hex");

/**
 * Production store. Firestore is reached only from the server, keylessly
 * (Vercel OIDC -> Workload Identity Federation, see firebase-admin.ts);
 * firestore.rules denies every direct client request.
 * The board is intentionally small (one person's agents), so list/search
 * read the collection and filter in the service layer — simple, correct,
 * and well inside free-tier quotas. Revisit with indexed queries if the
 * board ever grows to thousands of projects.
 */
export class FirestoreStore implements Store {
  private db: Firestore;
  constructor(db?: Firestore) {
    this.db = db ?? getFirestoreDb();
  }
  private col(name: string) {
    return this.db.collection(name);
  }

  async listCategories(): Promise<Category[]> {
    const snap = await this.col("categories").get();
    return snap.docs
      .map((d) => d.data() as Category)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }
  async ensureCategory(c: Category) {
    // create() fails if present — exactly the idempotent-seed semantics.
    await this.col("categories").doc(c.id).create(c).catch(() => undefined);
  }
  async createCategory(c: Category) {
    try {
      await this.col("categories").doc(c.id).create(c);
      return true;
    } catch {
      return false;
    }
  }

  async listProjects(): Promise<Project[]> {
    const snap = await this.col("projects").get();
    return snap.docs.map((d) => d.data() as Project);
  }
  async getProject(id: string): Promise<Project | null> {
    const d = await this.col("projects").doc(id).get();
    return d.exists ? (d.data() as Project) : null;
  }
  async insertProject(p: Project): Promise<InsertProjectResult> {
    const projectRef = this.col("projects").doc(p.id);
    const keyRef = this.col("projectUniqueKeys").doc(keyDocId(p.uniqueKey));
    return this.db.runTransaction(async (tx) => {
      if (p.status !== "archived") {
        const key = await tx.get(keyRef);
        if (key.exists) return { ok: false as const, existingId: String(key.data()!.projectId) };
        tx.set(keyRef, { projectId: p.id, uniqueKey: p.uniqueKey });
      }
      tx.set(projectRef, p);
      return { ok: true as const };
    });
  }
  async replaceProject(p: Project, expectedVersion: number): Promise<ReplaceProjectResult> {
    const projectRef = this.col("projects").doc(p.id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(projectRef);
      if (!snap.exists) return { ok: false as const, reason: "notfound" as const };
      const current = snap.data() as Project;
      if (current.version !== expectedVersion) return { ok: false as const, reason: "version" as const };

      const oldKeyRef = this.col("projectUniqueKeys").doc(keyDocId(current.uniqueKey));
      const newKeyRef = this.col("projectUniqueKeys").doc(keyDocId(p.uniqueKey));
      const keyChanged = current.uniqueKey !== p.uniqueKey;
      // All reads before any writes (Firestore transaction rule).
      const oldKey = current.status !== "archived" ? await tx.get(oldKeyRef) : null;
      const newKey =
        p.status !== "archived" && (keyChanged || current.status === "archived")
          ? await tx.get(newKeyRef)
          : null;
      if (newKey?.exists && newKey.data()!.projectId !== p.id) {
        return { ok: false as const, reason: "duplicate" as const, existingId: String(newKey.data()!.projectId) };
      }
      if (oldKey?.exists && oldKey.data()!.projectId === p.id && (keyChanged || p.status === "archived")) {
        tx.delete(oldKeyRef);
      }
      if (p.status !== "archived" && (keyChanged || current.status === "archived")) {
        tx.set(newKeyRef, { projectId: p.id, uniqueKey: p.uniqueKey });
      }
      tx.set(projectRef, p);
      return { ok: true as const };
    });
  }

  async listResearch(): Promise<ResearchEntry[]> {
    const snap = await this.col("research").get();
    return snap.docs.map((d) => d.data() as ResearchEntry);
  }
  async getResearch(id: string): Promise<ResearchEntry | null> {
    const d = await this.col("research").doc(id).get();
    return d.exists ? (d.data() as ResearchEntry) : null;
  }
  async insertResearch(e: ResearchEntry): Promise<InsertResearchResult> {
    const entryRef = this.col("research").doc(e.id);
    const keyRef = this.col("researchUniqueKeys").doc(keyDocId(e.uniqueKey));
    return this.db.runTransaction(async (tx) => {
      if (!e.archived) {
        const key = await tx.get(keyRef);
        if (key.exists) return { ok: false as const, existingId: String(key.data()!.entryId) };
        tx.set(keyRef, { entryId: e.id, uniqueKey: e.uniqueKey });
      }
      tx.set(entryRef, e);
      return { ok: true as const };
    });
  }
  async replaceResearch(e: ResearchEntry, expectedVersion: number): Promise<ReplaceResearchResult> {
    const entryRef = this.col("research").doc(e.id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(entryRef);
      if (!snap.exists) return { ok: false as const, reason: "notfound" as const };
      const current = snap.data() as ResearchEntry;
      if (current.version !== expectedVersion) return { ok: false as const, reason: "version" as const };

      const oldKeyRef = this.col("researchUniqueKeys").doc(keyDocId(current.uniqueKey));
      const newKeyRef = this.col("researchUniqueKeys").doc(keyDocId(e.uniqueKey));
      const keyChanged = current.uniqueKey !== e.uniqueKey;
      // All reads before any writes (Firestore transaction rule).
      const oldKey = !current.archived ? await tx.get(oldKeyRef) : null;
      const newKey =
        !e.archived && (keyChanged || current.archived)
          ? await tx.get(newKeyRef)
          : null;
      if (newKey?.exists && newKey.data()!.entryId !== e.id) {
        return { ok: false as const, reason: "duplicate" as const, existingId: String(newKey.data()!.entryId) };
      }
      if (oldKey?.exists && oldKey.data()!.entryId === e.id && (keyChanged || e.archived)) {
        tx.delete(oldKeyRef);
      }
      if (!e.archived && (keyChanged || current.archived)) {
        tx.set(newKeyRef, { entryId: e.id, uniqueKey: e.uniqueKey });
      }
      tx.set(entryRef, e);
      return { ok: true as const };
    });
  }

  async listTasks(): Promise<Task[]> {
    const snap = await this.col("tasks").get();
    return snap.docs.map((d) => d.data() as Task);
  }
  async getTask(id: string): Promise<Task | null> {
    const d = await this.col("tasks").doc(id).get();
    return d.exists ? (d.data() as Task) : null;
  }
  async insertTask(t: Task): Promise<InsertTaskResult> {
    const taskRef = this.col("tasks").doc(t.id);
    const keyRef = this.col("taskUniqueKeys").doc(keyDocId(t.uniqueKey));
    return this.db.runTransaction(async (tx) => {
      if (!isTerminalTask(t)) {
        const key = await tx.get(keyRef);
        if (key.exists) return { ok: false as const, existingId: String(key.data()!.taskId) };
        tx.set(keyRef, { taskId: t.id, uniqueKey: t.uniqueKey });
      }
      tx.set(taskRef, t);
      return { ok: true as const };
    });
  }
  async replaceTask(t: Task, expectedVersion: number): Promise<ReplaceTaskResult> {
    const taskRef = this.col("tasks").doc(t.id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(taskRef);
      if (!snap.exists) return { ok: false as const, reason: "notfound" as const };
      const current = snap.data() as Task;
      if (current.version !== expectedVersion) return { ok: false as const, reason: "version" as const };

      const oldKeyRef = this.col("taskUniqueKeys").doc(keyDocId(current.uniqueKey));
      const newKeyRef = this.col("taskUniqueKeys").doc(keyDocId(t.uniqueKey));
      const keyChanged = current.uniqueKey !== t.uniqueKey;
      // All reads before any writes (Firestore transaction rule).
      const oldKey = !isTerminalTask(current) ? await tx.get(oldKeyRef) : null;
      const newKey =
        !isTerminalTask(t) && (keyChanged || isTerminalTask(current))
          ? await tx.get(newKeyRef)
          : null;
      if (newKey?.exists && newKey.data()!.taskId !== t.id) {
        return { ok: false as const, reason: "duplicate" as const, existingId: String(newKey.data()!.taskId) };
      }
      if (oldKey?.exists && oldKey.data()!.taskId === t.id && (keyChanged || isTerminalTask(t))) {
        tx.delete(oldKeyRef);
      }
      if (!isTerminalTask(t) && (keyChanged || isTerminalTask(current))) {
        tx.set(newKeyRef, { taskId: t.id, uniqueKey: t.uniqueKey });
      }
      tx.set(taskRef, t);
      return { ok: true as const };
    });
  }

  async listAgents(): Promise<AgentRecord[]> {
    const snap = await this.col("agents").get();
    return snap.docs.map((d) => d.data() as AgentRecord);
  }
  async getAgent(id: string): Promise<AgentRecord | null> {
    const d = await this.col("agents").doc(id).get();
    return d.exists ? (d.data() as AgentRecord) : null;
  }
  async getAgentByTokenHash(hash: string): Promise<AgentRecord | null> {
    const snap = await this.col("agents").where("tokenHash", "==", hash).limit(1).get();
    return snap.empty ? null : (snap.docs[0].data() as AgentRecord);
  }
  async createAgent(a: AgentRecord) {
    await this.col("agents").doc(a.id).create(a);
  }
  async updateAgent(a: AgentRecord) {
    await this.col("agents").doc(a.id).set(a);
  }

  async addActivity(e: ActivityEntry) {
    // expiresAt must be a real Timestamp for the Firestore TTL policy.
    await this.col("activity").doc(e.id).set({ ...e, expiresAt: Timestamp.fromDate(new Date(e.expiresAt)) });
  }
  async listActivity(limit: number): Promise<ActivityEntry[]> {
    const snap = await this.col("activity").orderBy("at", "desc").limit(limit).get();
    return snap.docs.map((d) => {
      const data = d.data();
      const exp = data.expiresAt as Timestamp | string;
      return { ...data, expiresAt: typeof exp === "string" ? exp : exp.toDate().toISOString() } as ActivityEntry;
    });
  }
  async deleteExpiredActivity(nowIso: string): Promise<number> {
    let deleted = 0;
    for (;;) {
      const snap = await this.col("activity")
        .where("expiresAt", "<=", Timestamp.fromDate(new Date(nowIso)))
        .limit(400)
        .get();
      if (snap.empty) return deleted;
      const batch = this.db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      deleted += snap.size;
      if (snap.size < 400) return deleted;
    }
  }
}
