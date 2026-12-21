export type Role = "admin" | "editor";
export const PROJECT_STATUSES = ["idea", "active", "blocked", "paused", "done", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Board layer (BOARD-VIEW-SPEC): at-a-glance status for Shawn's board.
 *  active = yellow, blocked = red (action needed, usually Shawn's),
 *  hold = gray (intentional hold), done = green. */
export const BOARD_STATUSES = ["active", "blocked", "hold", "done"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

/** Who is on a project RIGHT NOW; one entry per assigned agent. */
export interface ProjectAssignment {
  agent: string;
  task: string;
  updatedAt: string;
}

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
  /** Board layer — see BOARD-VIEW-SPEC. Records written before this layer
   *  existed lack these fields in storage; the service fills defaults
   *  (0 / "active" / "" / []) on every read. */
  progressPercent: number;
  boardStatus: BoardStatus;
  /** When blocked/hold: exactly what the block is and whose action is needed. */
  actionNeeded: string;
  assignments: ProjectAssignment[];
  /** Normalized title+category+subcategory; enforced unique for non-archived records. */
  uniqueKey: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Task scopes — the exact classes in Shawn's standing packet approval.
 *  Gated classes (spending / posting / outreach / credentials / deletions)
 *  are deliberately NOT in this enum, so a task record can never authorize
 *  them, even by accident. Anything outside the enum is rejected at create. */
export const TASK_SCOPES = ["research", "drafting", "staging", "spec-writing", "read-only-check", "local-build"] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];

/** Working statuses are stored. "expired" is never stored: it is derived on
 *  read when a non-terminal task passes its expiresAt (ETA) — expiry does
 *  not kill the task, it flags it overdue for Ares's follow-up diagnosis,
 *  and the assignee can still acknowledge / work / complete it. */
export const TASK_STATUSES = ["open", "acknowledged", "in-progress", "blocked", "done", "expired", "withdrawn"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_TERMINAL_STATUSES = ["done", "withdrawn"] as const;

export interface Task {
  id: string;
  /** Human-readable packet id, e.g. "NE-2". Unique among non-terminal tasks. */
  packetId: string;
  title: string;
  /** Agent id the task is addressed to (resolved from the token registry). */
  assignedTo: string;
  /** Display-name snapshot of the assignee at creation / reassignment. */
  assignedToName: string;
  /** Optional link to a project record; "" when unlinked. */
  projectId: string;
  scope: TaskScope[];
  /** The packet itself: full instructions for the assignee. */
  payload: string;
  stopRules: string;
  evidenceRequired: string;
  /** Stored working status (never "expired" — see TASK_STATUSES note). On
   *  reads the service presents the effective status and `overdue`. */
  status: TaskStatus;
  result: string;
  blockers: string;
  /** Estimated minutes to finish, set at assignment (usually < 10). */
  etaMinutes: number;
  /** createdAt + etaMinutes. Passing it makes a live task read "expired". */
  expiresAt: string;
  acknowledgedAt: string | null;
  completedAt: string | null;
  /** Derived on read: true when a non-terminal task is past expiresAt. */
  overdue: boolean;
  /** Normalized packetId; enforced unique for non-terminal records. */
  uniqueKey: string;
  createdBy: string;
  createdById: string;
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
  entityType: "project" | "category" | "agent" | "research" | "task";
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

export interface TaskInput {
  packetId?: unknown;
  title?: unknown;
  assignedTo?: unknown;
  projectId?: unknown;
  scope?: unknown;
  payload?: unknown;
  instructions?: unknown;
  stopRules?: unknown;
  evidenceRequired?: unknown;
  status?: unknown;
  result?: unknown;
  blockers?: unknown;
  etaMinutes?: unknown;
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
  progressPercent?: unknown;
  boardStatus?: unknown;
  actionNeeded?: unknown;
  assignments?: unknown;
  [key: string]: unknown;
}
