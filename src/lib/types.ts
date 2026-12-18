export type Role = "admin" | "editor";
export const PROJECT_STATUSES = ["idea", "active", "blocked", "paused", "done", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface Actor {
  id: string;
  name: string;
  role: Role;
  kind: "human" | "agent";
}

export interface Category {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  createdBy: string;
  sortOrder: number;
}

export interface Project {
  id: string;
  title: string;
  categoryId: string;
  /** Dynamic grouping under a category, e.g. a game name under a studio. */
  subcategory: string;
  summary: string;
  plan: string;
  done: string;
  nextSteps: string;
  status: ProjectStatus;
  blockers: string;
  links: string[];
  /** Normalized title+category+subcategory; enforced unique for non-archived records. */
  uniqueKey: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ResearchEntry {
  id: string;
  title: string;
  categoryId: string;
  summary: string;
  /** Long-form findings another agent can act on cold. */
  keyFindings: string;
  /** http(s) source URLs the findings came from. */
  sources: string[];
  tags: string[];
  /** Normalized title+category; enforced unique for non-archived records. */
  uniqueKey: string;
  archived: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AgentRecord {
  id: string;
  name: string;
  role: Role;
  /** SHA-256 hex of the bearer token. The plaintext is never stored. */
  tokenHash: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export type AgentPublic = Omit<AgentRecord, "tokenHash">;

export interface ActivityEntry {
  id: string;
  at: string;
  /** at + 30 days; Firestore TTL field (stored as a Timestamp there). */
  expiresAt: string;
  actorId: string;
  actorName: string;
  actorRole: Role;
  action: string;
  entityType: "project" | "category" | "agent" | "research";
  entityId: string;
  summary: string;
  changedFields: string[];
}

export interface ResearchInput {
  id?: unknown;
  title?: unknown;
  categoryId?: unknown;
  summary?: unknown;
  keyFindings?: unknown;
  sources?: unknown;
  tags?: unknown;
  [key: string]: unknown;
}

export interface ProjectInput {
  title?: unknown;
  categoryId?: unknown;
  subcategory?: unknown;
  summary?: unknown;
  plan?: unknown;
  done?: unknown;
  nextSteps?: unknown;
  status?: unknown;
  blockers?: unknown;
  links?: unknown;
  [key: string]: unknown;
}
