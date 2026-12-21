import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveActor } from "@/lib/auth";
import { HttpError } from "@/lib/errors";
import { getStore } from "@/lib/get-store";
import { handleMcp, MCP_INSTRUCTIONS } from "@/lib/mcp";
import { MemoryStore } from "@/lib/memory-store";
import { ConclaveService } from "@/lib/service";
import { hashToken } from "@/lib/tokens";
import type { Actor, Project } from "@/lib/types";

const shawn: Actor = { id: "human-admin", name: "Shawn", role: "admin", kind: "human" };
const noHuman = async () => { throw new Error("no firebase in tests"); };
const status = async (p: Promise<unknown>) => {
  try { await p; return 0; } catch (e) { return e instanceof HttpError ? e.status : -1; }
};

let store: MemoryStore, service: ConclaveService, clock: Date;
beforeEach(async () => {
  store = new MemoryStore();
  clock = new Date("2026-12-16T13:00:00.000Z");
  service = new ConclaveService(store, () => clock);
  await service.ensureSeed();
});
async function makeAgent(name: string, role: "admin" | "editor" = "editor") {
  const { agent, token } = await service.issueAgentToken(shawn, { name, role });
  const actor = await resolveActor(token, store, noHuman, {});
  return { agent, token, actor };
}

describe("seeding", () => {
  it("seeds exactly the three top-level categories, idempotently", async () => {
    await service.ensureSeed(); await service.ensureSeed();
    const cats = await service.listCategories();
    expect(cats.map((c) => c.id)).toEqual(["personal", "iteratori", "thumb-goblin-games"]);
    expect(cats.map((c) => c.name)).toEqual(["Personal", "Iteratori", "Thumb Goblin Games"]);
  });
});

describe("auth", () => {
  it("denies unauthenticated, unknown and revoked tokens", async () => {
    expect(await status(resolveActor(null, store, noHuman, {}))).toBe(401);
    expect(await status(resolveActor("ac_notarealtoken", store, noHuman, {}))).toBe(401);
    const { agent, token } = await makeAgent("Scout");
    expect((await resolveActor(token, store, noHuman, {})).name).toBe("Scout");
    await service.revokeAgent(shawn, agent.id);
    expect(await status(resolveActor(token, store, noHuman, {}))).toBe(401);
  });
  it("human must be on the ADMIN_EMAILS allowlist", async () => {
    const env = { ADMIN_EMAILS: "owner@example.com", ADMIN_DISPLAY_NAME: "Shawn" };
    expect(await status(resolveActor("jwt", store, async () => ({ email: "other@example.com" }), env))).toBe(403);
    const actor = await resolveActor("jwt", store, async () => ({ email: "Owner@example.com" }), env);
    expect(actor).toMatchObject({ name: "Shawn", role: "admin", kind: "human" });
  });
  it("logs human verification code/message without token or email; client error stays generic", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const token = "eyJheader.payload.signature";
    const failure = Object.assign(
      new Error(
        `Firebase ID token has incorrect "aud" (audience) claim. Expected "server-project" but got "client-project". ` +
        `Token ${token} for owner@example.com`,
      ),
      { code: "auth/argument-error" },
    );
    try {
      await expect(resolveActor(
        token,
        store,
        async () => { throw failure; },
        { ADMIN_EMAILS: "owner@example.com" },
      )).rejects.toMatchObject({ status: 401, message: "Invalid or expired sign-in token" });

      expect(log).toHaveBeenCalledTimes(1);
      const logged = String(log.mock.calls[0][0]);
      expect(logged).toContain("[auth] Human sign-in token verification failed (code: auth/argument-error):");
      expect(logged).toContain('Expected "server-project" but got "client-project"');
      expect(logged).not.toContain(token);
      expect(logged).not.toContain("owner@example.com");
    } finally {
      log.mockRestore();
    }
  });
  it("logs a Firebase project ID mismatch without changing sign-in behavior", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const actor = await resolveActor(
        "jwt",
        store,
        async () => ({ email: "owner@example.com" }),
        {
          ADMIN_EMAILS: "owner@example.com",
          FIREBASE_PROJECT_ID: "server-project",
          NEXT_PUBLIC_FIREBASE_PROJECT_ID: "client-project",
        },
      );
      expect(actor).toMatchObject({ role: "admin", kind: "human" });
      expect(log).toHaveBeenCalledWith(
        "[auth] Firebase project ID mismatch: " +
        "FIREBASE_PROJECT_ID=server-project NEXT_PUBLIC_FIREBASE_PROJECT_ID=client-project",
      );
    } finally {
      log.mockRestore();
    }
  });
  it("stores only the token hash, never plaintext (record, listing or activity)", async () => {
    const { token, agent } = await makeAgent("Ares", "admin");
    expect(token.startsWith("ac_")).toBe(true);
    expect(token.length).toBeGreaterThan(40);
    const record = await store.getAgent(agent.id);
    expect(record!.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(record)).not.toContain(token);
    expect(JSON.stringify(await service.listAgents(shawn))).not.toContain(hashToken(token));
    expect(JSON.stringify(await service.listActivity())).not.toContain(token);
    expect(JSON.stringify(await service.listActivity())).not.toContain(hashToken(token));
  });
  it("production without Firebase fails closed; memory refused in production", () => {
    expect(() => getStore({ NODE_ENV: "production" })).toThrowError(expect.objectContaining({ status: 503 }));
    expect(() => getStore({ NODE_ENV: "production", CONCLAVE_STORE: "memory" }))
      .toThrowError(expect.objectContaining({ status: 503 }));
  });
});

describe("roles", () => {
  it("editor can read/create/update but cannot do admin actions", async () => {
    const { actor: editor } = await makeAgent("Scout");
    const p = await service.createProject(editor, { title: "Test widget", categoryId: "iteratori" });
    expect(await service.listProjects()).toHaveLength(1);
    expect(await status(service.createCategory(editor, { name: "Nope" }))).toBe(403);
    expect(await status(service.archiveProject(editor, p.id))).toBe(403);
    expect(await status(service.issueAgentToken(editor, { name: "Evil" }))).toBe(403);
    expect(await status(service.listAgents(editor))).toBe(403);
    expect(await status(service.updateProject(editor, p.id, { status: "archived" }))).toBe(403);
  });
  it("admin-role agents see token metadata but cannot mint or revoke tokens", async () => {
    const { actor: adminAgent } = await makeAgent("Ares", "admin");
    const { agent: other } = await makeAgent("Scout");
    expect((await service.listAgents(adminAgent)).length).toBe(2); // metadata only, no hashes
    expect(await status(service.issueAgentToken(adminAgent, { name: "Sibling" }))).toBe(403);
    expect(await status(service.revokeAgent(adminAgent, other.id))).toBe(403);
  });
  it("identity cannot be spoofed through tool arguments", async () => {
    const { actor } = await makeAgent("Scout");
    const p = await service.createProject(actor, { title: "Spoof attempt", categoryId: "personal", createdBy: "Shawn", author: "Shawn", name: "Shawn" });
    expect(p.createdBy).toBe("Scout");
  });
});

describe("projects", () => {
  it("blocks duplicates with 409 + existing id; search finds the existing record", async () => {
    const { actor } = await makeAgent("Scout");
    const p = await service.createProject(actor, { title: "Hive Dashboard!", categoryId: "iteratori", summary: "Beehive telemetry" });
    let err: HttpError | undefined;
    try { await service.createProject(shawn, { title: "hive dashboard", categoryId: "iteratori" }); }
    catch (e) { err = e as HttpError; }
    expect(err?.status).toBe(409);
    expect(err?.extra.existingId).toBe(p.id);
    expect((await service.searchProjects("beehive")).map((x) => x.id)).toEqual([p.id]);
    // Same title under a different subcategory is a different record.
    await service.createProject(actor, { title: "Hive Dashboard", categoryId: "iteratori", subcategory: "v2" });
    expect(await service.listProjects({ categoryId: "iteratori" })).toHaveLength(2);
  });
  it("create + update are timestamped, attributed, versioned and logged", async () => {
    const { actor } = await makeAgent("Ares", "admin");
    const p = await service.createProject(actor, { title: "Conclave", categoryId: "iteratori", plan: "Build it", links: ["https://example.com/repo"] });
    expect(p).toMatchObject({ version: 1, createdBy: "Ares", createdAt: clock.toISOString() });
    clock = new Date("2026-12-16T15:30:00.000Z");
    const updated = await service.updateProject(shawn, p.id, { done: "Built", nextSteps: "Deploy", status: "blocked" }, 1);
    expect(updated).toMatchObject({ version: 2, updatedBy: "Shawn", updatedAt: clock.toISOString(), status: "blocked" });
    const activity = await service.listActivity();
    const update = activity.find((a) => a.action === "project.update")!;
    expect(update).toMatchObject({ actorName: "Shawn", actorRole: "admin", at: clock.toISOString() });
    expect(update.changedFields.sort()).toEqual(["done", "nextSteps", "status"]);
    expect(activity.some((a) => a.action === "project.create" && a.actorName === "Ares")).toBe(true);
  });
  it("rejects stale expectedVersion with 409", async () => {
    const p = await service.createProject(shawn, { title: "Race", categoryId: "personal" });
    await service.updateProject(shawn, p.id, { done: "one" }, 1);
    expect(await status(service.updateProject(shawn, p.id, { done: "overwrite" }, 1))).toBe(409);
    expect((await service.getProject(p.id)).done).toBe("one");
  });
  it("validates category, status and links; admin archive frees the title", async () => {
    expect(await status(service.createProject(shawn, { title: "X", categoryId: "webysavy" }))).toBe(400);
    expect(await status(service.createProject(shawn, { title: "X", categoryId: "personal", status: "bogus" }))).toBe(400);
    expect(await status(service.createProject(shawn, { title: "X", categoryId: "personal", links: ["javascript:alert(1)"] }))).toBe(400);
    const p = await service.createProject(shawn, { title: "Reusable", categoryId: "personal" });
    await service.archiveProject(shawn, p.id);
    expect(await service.listProjects()).toHaveLength(0);
    expect((await service.createProject(shawn, { title: "Reusable", categoryId: "personal" })).id).not.toBe(p.id);
  });
});

describe("research library", () => {
  it("upsert creates, search finds it, duplicate create is 409 + existing id", async () => {
    const { actor } = await makeAgent("Scout");
    const e = await service.upsertResearch(actor, {
      title: "JP Tutor influencer findings", categoryId: "iteratori",
      summary: "Creator outreach research", keyFindings: "Three creators fit the terms.",
      sources: ["https://example.com/report"], tags: ["jp-tutor", "creators"],
    });
    expect(e).toMatchObject({ version: 1, createdBy: "Scout", archived: false });
    expect((await service.searchResearch("influencer")).map((x) => x.id)).toEqual([e.id]);
    expect((await service.searchResearch("creators")).map((x) => x.id)).toEqual([e.id]);
    let err: HttpError | undefined;
    try { await service.upsertResearch(shawn, { title: "jp tutor influencer FINDINGS", categoryId: "iteratori" }); }
    catch (x) { err = x as HttpError; }
    expect(err?.status).toBe(409);
    expect(err?.extra.existingId).toBe(e.id);
    // Same title in a different category is a different entry.
    await service.upsertResearch(actor, { title: "JP Tutor influencer findings", categoryId: "personal" });
    expect(await service.listResearch()).toHaveLength(2);
  });
  it("update honors expectedVersion, bumps version, attributes and logs", async () => {
    const { actor } = await makeAgent("Scout");
    const e = await service.upsertResearch(actor, { title: "GCP map notes", categoryId: "personal", keyFindings: "v1" });
    clock = new Date("2026-12-16T16:00:00.000Z");
    const updated = await service.upsertResearch(shawn, { id: e.id, keyFindings: "v2", tags: ["gcp"] }, 1);
    expect(updated).toMatchObject({ version: 2, updatedBy: "Shawn", keyFindings: "v2", tags: ["gcp"], updatedAt: clock.toISOString() });
    expect(await status(service.upsertResearch(shawn, { id: e.id, keyFindings: "stale" }, 1))).toBe(409);
    expect((await service.getResearch(e.id)).keyFindings).toBe("v2");
    const activity = await service.listActivity();
    expect(activity.some((a) => a.action === "research.create" && a.entityType === "research" && a.actorName === "Scout")).toBe(true);
    expect(activity.some((a) => a.action === "research.update" && a.changedFields.includes("keyFindings"))).toBe(true);
  });
  it("validates category and sources; unknown id is 404", async () => {
    expect(await status(service.upsertResearch(shawn, { title: "X", categoryId: "nope" }))).toBe(400);
    expect(await status(service.upsertResearch(shawn, { title: "X", categoryId: "personal", sources: ["javascript:alert(1)"] }))).toBe(400);
    expect(await status(service.upsertResearch(shawn, { id: "missing", summary: "x" }))).toBe(404);
    expect(await status(service.getResearch("missing"))).toBe(404);
  });
  it("editors can use research tools over MCP; tool lists grow correctly", async () => {
    const { actor: editor } = await makeAgent("Scout");
    const call = (actor: Actor, name: string, args: object) =>
      handleMcp(service, actor, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } }) as Promise<any>;
    const created = await call(editor, "upsert_research", { title: "MCP research", categoryId: "personal", keyFindings: "found it" });
    expect(created.result.isError).toBe(false);
    const found = await call(editor, "search_research", { q: "MCP research" });
    expect(found.result.structuredContent.research).toHaveLength(1);
    const editorList = await handleMcp(service, editor, { jsonrpc: "2.0", id: 10, method: "tools/list" }) as any;
    expect(editorList.result.tools.map((t: any) => t.name)).toHaveLength(17);
    expect(editorList.result.tools.map((t: any) => t.name)).not.toContain("rename_agent");
    const adminList = await handleMcp(service, shawn, { jsonrpc: "2.0", id: 11, method: "tools/list" }) as any;
    expect(adminList.result.tools.map((t: any) => t.name)).toHaveLength(22);
    expect(adminList.result.tools.map((t: any) => t.name)).toContain("rename_agent");
  });
});

describe("rename agent", () => {
  it("admin renames; id/role/hash untouched, token keeps working under the new name, rename is logged", async () => {
    const { agent, token } = await makeAgent("Urkle");
    const before = await store.getAgent(agent.id);
    const renamed = await service.renameAgent(shawn, agent.id, "Urkel");
    expect(renamed).toMatchObject({ id: agent.id, name: "Urkel", role: "editor" });
    const after = await store.getAgent(agent.id);
    expect(after!.tokenHash).toBe(before!.tokenHash);
    expect(after!.role).toBe(before!.role);
    expect((await resolveActor(token, store, noHuman, {})).name).toBe("Urkel");
    const entry = (await service.listActivity()).find((a) => a.action === "agent.rename")!;
    expect(entry).toMatchObject({ actorName: "Shawn", entityType: "agent", entityId: agent.id });
    expect(entry.summary).toContain("Urkle");
    expect(entry.summary).toContain("Urkel");
  });
  it("editor rename is 403 'Admin role required'; unknown agent is 404; empty name is 400", async () => {
    const { actor: editor, agent } = await makeAgent("Scout");
    let err: HttpError | undefined;
    try { await service.renameAgent(editor, agent.id, "New"); } catch (e) { err = e as HttpError; }
    expect(err?.status).toBe(403);
    expect(err?.message).toBe("Admin role required");
    expect(await status(service.renameAgent(shawn, "missing", "New"))).toBe(404);
    expect(await status(service.renameAgent(shawn, agent.id, "  "))).toBe(400);
  });
  it("rename_agent over MCP: editor denied, admin works", async () => {
    const { actor: editor } = await makeAgent("Scout");
    const { agent: target } = await makeAgent("Target");
    const call = (actor: Actor, args: object) =>
      handleMcp(service, actor, { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "rename_agent", arguments: args } }) as Promise<any>;
    const denied = await call(editor, { agentId: target.id, newName: "Nope" });
    expect(denied.result.isError).toBe(true);
    expect(JSON.parse(denied.result.content[0].text).error).toBe("Admin role required");
    const ok = await call(shawn, { agentId: target.id, newName: "Renamed" });
    expect(ok.result.isError).toBe(false);
    expect(ok.result.structuredContent.agent.name).toBe("Renamed");
  });
});

describe("activity retention", () => {
  it("entries expire 30 days out and cleanup deletes only expired ones", async () => {
    await service.createProject(shawn, { title: "Old news", categoryId: "personal" });
    const [entry] = await service.listActivity();
    expect(entry.expiresAt).toBe("2027-01-15T13:00:00.000Z");
    clock = new Date("2027-01-14T13:00:00.000Z");
    expect((await service.cleanupActivity()).deleted).toBe(0);
    await service.createProject(shawn, { title: "Fresh", categoryId: "personal" });
    clock = new Date("2027-01-16T13:00:00.000Z");
    expect((await service.cleanupActivity()).deleted).toBe(1);
    expect((await service.listActivity()).map((a) => a.summary)).toEqual([expect.stringContaining("Fresh")]);
  });
});

describe("MCP", () => {
  it("initialize negotiates protocol and carries the house rules", async () => {
    const res = await handleMcp(service, shawn, { jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } }) as any;
    expect(res.result.protocolVersion).toBe("2025-03-26");
    expect(res.result.serverInfo.name).toBe("agent-conclave");
    expect(res.result.capabilities.tools).toBeTruthy();
    for (const phrase of ["come from your bearer token", "search before creating", "rather than duplicating",
      "Keep records current", "timestamped", "Never store secrets", "ask Shawn for one"]) {
      expect(MCP_INSTRUCTIONS).toContain(phrase);
    }
    expect(await handleMcp(service, shawn, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });
  it("tools/list hides admin tools from editors; tools/call really works", async () => {
    const { actor: editor } = await makeAgent("Scout");
    const list = await handleMcp(service, editor, { jsonrpc: "2.0", id: 2, method: "tools/list" }) as any;
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["whoami", "list_categories", "search_projects", "list_projects", "get_project", "create_project", "update_project", "list_activity"]));
    expect(names).not.toContain("archive_project");
    expect(names).not.toContain("create_agent_token");
    expect(list.result.tools.every((t: any) => t.inputSchema.type === "object")).toBe(true);

    const adminList = await handleMcp(service, shawn, { jsonrpc: "2.0", id: 3, method: "tools/list" }) as any;
    expect(adminList.result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(["create_category", "archive_project", "list_agents"]));

    const call = (actor: Actor, name: string, args: object) =>
      handleMcp(service, actor, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name, arguments: args } }) as Promise<any>;
    const created = await call(editor, "create_project", { title: "Via MCP", categoryId: "thumb-goblin-games", subcategory: "Example Game", nextSteps: "Ship" });
    expect(created.result.isError).toBe(false);
    expect(created.result.structuredContent.project).toMatchObject({ title: "Via MCP", createdBy: "Scout" });
    expect(JSON.parse(created.result.content[0].text).project.id).toBe(created.result.structuredContent.project.id);
    const dup = await call(editor, "create_project", { title: "Via MCP", categoryId: "thumb-goblin-games", subcategory: "Example Game" });
    expect(dup.result.isError).toBe(true);
    expect(JSON.parse(dup.result.content[0].text).existingId).toBe(created.result.structuredContent.project.id);
    const denied = await call(editor, "archive_project", { id: created.result.structuredContent.project.id });
    expect(denied.result.isError).toBe(true);
    expect((await call(editor, "whoami", {})).result.structuredContent).toMatchObject({ name: "Scout", role: "editor" });
  });
});

describe("board view fields", () => {
  it("create accepts board fields and get/list round-trip them", async () => {
    const p = await service.createProject(shawn, {
      title: "Boarded", categoryId: "iteratori",
      progressPercent: 40, boardStatus: "blocked", actionNeeded: "Shawn: approve the deploy",
      assignments: [{ agent: "Ares", task: "Wiring the board", updatedAt: "2026-12-16T12:00:00.000Z" }],
    });
    expect(p).toMatchObject({ progressPercent: 40, boardStatus: "blocked", actionNeeded: "Shawn: approve the deploy" });
    expect(p.assignments).toEqual([{ agent: "Ares", task: "Wiring the board", updatedAt: "2026-12-16T12:00:00.000Z" }]);
    const got = await service.getProject(p.id);
    expect(got).toMatchObject({ progressPercent: 40, boardStatus: "blocked" });
    expect(got.assignments).toHaveLength(1);
    const listed = await service.listProjects({ categoryId: "iteratori" });
    expect(listed[0]).toMatchObject({ progressPercent: 40, boardStatus: "blocked", actionNeeded: "Shawn: approve the deploy" });
    // Board text is searchable (who is on it / what is needed).
    expect((await service.searchProjects("approve the deploy")).map((x) => x.id)).toEqual([p.id]);
  });
  it("defaults apply on create and on legacy records that lack the fields in storage", async () => {
    const p = await service.createProject(shawn, { title: "Plain", categoryId: "personal" });
    expect(p).toMatchObject({ progressPercent: 0, boardStatus: "active", actionNeeded: "", assignments: [] });
    // Simulate a pre-board record written straight into storage.
    const legacy = {
      id: "legacy-1", title: "Legacy", categoryId: "personal", subcategory: "", summary: "old", plan: "",
      done: "", nextSteps: "", status: "active", blockers: "", links: [], uniqueKey: "personal||legacy",
      createdBy: "Ares", updatedBy: "Ares", createdAt: clock.toISOString(), updatedAt: clock.toISOString(), version: 3,
    } as unknown as Project;
    store.projects.set(legacy.id, legacy);
    const got = await service.getProject("legacy-1");
    expect(got).toMatchObject({ progressPercent: 0, boardStatus: "active", actionNeeded: "", assignments: [], version: 3 });
    expect((await service.listProjects()).find((x) => x.id === "legacy-1"))
      .toMatchObject({ progressPercent: 0, boardStatus: "active", assignments: [] });
    // Updating a legacy record keeps version semantics and persists board fields.
    const upd = await service.updateProject(shawn, "legacy-1", { progressPercent: 25, boardStatus: "hold", actionNeeded: "Waiting on reply" }, 3);
    expect(upd).toMatchObject({ version: 4, progressPercent: 25, boardStatus: "hold" });
    expect((await store.getProject("legacy-1"))!.boardStatus).toBe("hold");
  });
  it("validates percent range, status enum and assignment shape with 400s", async () => {
    const p = await service.createProject(shawn, { title: "Guarded", categoryId: "personal" });
    for (const bad of [-1, 101, 1.5, "50", NaN]) {
      expect(await status(service.updateProject(shawn, p.id, { progressPercent: bad }))).toBe(400);
    }
    expect(await status(service.updateProject(shawn, p.id, { boardStatus: "bogus" }))).toBe(400);
    expect(await status(service.updateProject(shawn, p.id, { assignments: "Ares" }))).toBe(400);
    expect(await status(service.updateProject(shawn, p.id, { assignments: [{ task: "no agent" }] }))).toBe(400);
    expect(await status(service.updateProject(shawn, p.id, { assignments: [{ agent: "Ares" }] }))).toBe(400);
    expect(await status(service.updateProject(shawn, p.id, { assignments: [{ agent: "Ares", task: "x", updatedAt: "not a date" }] }))).toBe(400);
    expect(await status(service.updateProject(shawn, p.id, { actionNeeded: 42 }))).toBe(400);
    expect(await status(service.createProject(shawn, { title: "Bad board", categoryId: "personal", progressPercent: 900 }))).toBe(400);
    // The record is untouched by all the rejected writes.
    expect((await service.getProject(p.id)).version).toBe(1);
  });
  it("update round-trips with expectedVersion, stamps missing assignment times, is attributed and logged; editors allowed", async () => {
    const { actor: editor } = await makeAgent("Gobby");
    const p = await service.createProject(editor, { title: "Round trip", categoryId: "thumb-goblin-games" });
    clock = new Date("2026-12-16T18:00:00.000Z");
    const updated = await service.updateProject(editor, p.id, {
      progressPercent: 65, boardStatus: "active",
      assignments: [{ agent: "Gobby", task: "Playtesting the build" }],
    }, 1);
    expect(updated).toMatchObject({ version: 2, progressPercent: 65, updatedBy: "Gobby", updatedAt: clock.toISOString() });
    expect(updated.assignments).toEqual([{ agent: "Gobby", task: "Playtesting the build", updatedAt: clock.toISOString() }]);
    const entry = (await service.listActivity()).find((a) => a.action === "project.update")!;
    expect(entry.actorName).toBe("Gobby");
    expect(entry.changedFields.sort()).toEqual(["assignments", "progressPercent"]);
    // boardStatus "active" equalled the default, so it is not a change; a real flip logs too.
    const flipped = await service.updateProject(editor, p.id, { boardStatus: "done", progressPercent: 100 }, 2);
    expect(flipped).toMatchObject({ version: 3, boardStatus: "done", progressPercent: 100 });
    expect(await status(service.updateProject(editor, p.id, { progressPercent: 1 }, 2))).toBe(409);
  });
  it("MCP update_project carries board fields in and out; invalid values come back as tool errors", async () => {
    const { actor: editor } = await makeAgent("Scout");
    const call = (actor: Actor, name: string, args: object) =>
      handleMcp(service, actor, { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name, arguments: args } }) as Promise<any>;
    const created = await call(editor, "create_project", { title: "MCP board", categoryId: "personal" });
    const id = created.result.structuredContent.project.id;
    expect(created.result.structuredContent.project).toMatchObject({ progressPercent: 0, boardStatus: "active", assignments: [] });
    const upd = await call(editor, "update_project", {
      id, expectedVersion: 1, boardStatus: "blocked", actionNeeded: "Shawn: pick a date", progressPercent: 10,
      assignments: [{ agent: "Scout", task: "Checking the venue", updatedAt: "2026-12-16T10:00:00.000Z" }],
    });
    expect(upd.result.isError).toBe(false);
    expect(upd.result.structuredContent.project).toMatchObject({ boardStatus: "blocked", progressPercent: 10, version: 2 });
    const got = await call(editor, "get_project", { id });
    expect(got.result.structuredContent.project.assignments).toEqual([
      { agent: "Scout", task: "Checking the venue", updatedAt: "2026-12-16T10:00:00.000Z" }]);
    const bad = await call(editor, "update_project", { id, progressPercent: 250 });
    expect(bad.result.isError).toBe(true);
    expect(JSON.parse(bad.result.content[0].text).error).toContain("progressPercent");
    const list = await handleMcp(service, editor, { jsonrpc: "2.0", id: 22, method: "tools/list" }) as any;
    const updateSchema = list.result.tools.find((t: any) => t.name === "update_project");
    expect(Object.keys(updateSchema.inputSchema.properties)).toEqual(expect.arrayContaining(
      ["progressPercent", "boardStatus", "actionNeeded", "assignments"]));
  });
});

describe("tasks", () => {
  const baseTask = {
    title: "Check the staging deploy", scope: ["read-only-check"], payload: "Open the staging URL and report.",
    stopRules: "Stop if login is required.", evidenceRequired: "HTTP status + screenshot note", etaMinutes: 5,
  };
  it("create computes expiresAt from etaMinutes, stamps identity from the actor, generates a packetId", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby } = await makeAgent("Gobby");
    const t = await service.createTask(ares, { ...baseTask, assignedTo: gobby.id });
    expect(t).toMatchObject({
      status: "open", version: 1, createdBy: "Ares", createdById: ares.id,
      assignedTo: gobby.id, assignedToName: "Gobby", projectId: "", overdue: false,
      acknowledgedAt: null, completedAt: null, result: "",
    });
    expect(t.packetId).toMatch(/^T-[0-9A-F]{8}$/);
    expect(t.createdAt).toBe(clock.toISOString());
    expect(t.expiresAt).toBe("2026-12-16T13:05:00.000Z"); // createdAt + 5 minutes
    // Assignee can also be addressed by exact name.
    const byName = await service.createTask(ares, { ...baseTask, title: "Second", assignedTo: "Gobby" });
    expect(byName.assignedTo).toBe(gobby.id);
    const activity = await service.listActivity();
    expect(activity.some((a) => a.action === "task.create" && a.entityType === "task" && a.actorName === "Ares")).toBe(true);
  });
  it("rejects gated and unknown scopes — a task can never authorize them", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby } = await makeAgent("Gobby");
    for (const gated of ["spending", "posting", "outreach", "credentials", "deletions", "publishing", "anything"]) {
      expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, scope: [gated] }))).toBe(400);
    }
    expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, scope: ["research", "spending"] }))).toBe(400);
    expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, scope: [] }))).toBe(400);
    expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, scope: "research" }))).toBe(400);
    // The full standing-approval enum is accepted.
    const ok = await service.createTask(ares, {
      ...baseTask, assignedTo: gobby.id,
      scope: ["research", "drafting", "staging", "spec-writing", "read-only-check", "local-build"],
    });
    expect(ok.scope).toHaveLength(6);
  });
  it("validates etaMinutes, assignee and project link", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby } = await makeAgent("Gobby");
    for (const bad of [0, -5, 2.5, "5", undefined, 10081]) {
      expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, etaMinutes: bad }))).toBe(400);
    }
    expect(await status(service.createTask(ares, { ...baseTask, assignedTo: "Nobody" }))).toBe(400);
    expect(await status(service.createTask(ares, { ...baseTask, assignedTo: gobby.id, projectId: "missing" }))).toBe(400);
    const p = await service.createProject(ares, { title: "Linked project", categoryId: "personal" });
    const t = await service.createTask(ares, { ...baseTask, assignedTo: gobby.id, projectId: p.id });
    expect(t.projectId).toBe(p.id);
    expect((await service.listTasks({ projectId: p.id })).map((x) => x.id)).toEqual([t.id]);
  });
  it("only admins create tasks — editors cannot task anyone, not even themselves", async () => {
    const { actor: editor, agent } = await makeAgent("Gobby");
    expect(await status(service.createTask(editor, { ...baseTask, assignedTo: agent.id }))).toBe(403);
    expect(await status(service.createTask(editor, { ...baseTask, assignedTo: "Gobby" }))).toBe(403);
    const { actor: ares } = await makeAgent("Ares", "admin");
    await service.createTask(ares, { ...baseTask, assignedTo: agent.id }); // admin agent can
    await service.createTask(shawn, { ...baseTask, title: "From Shawn", assignedTo: agent.id }); // human admin can
    expect(await service.listTasks({ assignedTo: agent.id })).toHaveLength(2);
  });
  it("duplicate open packetId is 409 + existing id; completing frees the packetId", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby, actor: gobbyActor } = await makeAgent("Gobby");
    const t = await service.createTask(ares, { ...baseTask, packetId: "NE-2", assignedTo: gobby.id });
    let err: HttpError | undefined;
    try { await service.createTask(ares, { ...baseTask, packetId: "ne-2", assignedTo: gobby.id }); }
    catch (e) { err = e as HttpError; }
    expect(err?.status).toBe(409);
    expect(err?.extra.existingId).toBe(t.id);
    await service.completeTask(gobbyActor, t.id, { result: "Checked: 200 OK, screenshot in reply." });
    const again = await service.createTask(ares, { ...baseTask, packetId: "NE-2", title: "Round two", assignedTo: gobby.id });
    expect(again.id).not.toBe(t.id);
  });
  it("lifecycle: ack stamps acknowledgedAt, transitions are enforced, complete requires a result", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby, actor: gobbyActor } = await makeAgent("Gobby");
    const { actor: other } = await makeAgent("Donki");
    const t = await service.createTask(ares, { ...baseTask, packetId: "LC-1", assignedTo: gobby.id });
    // A non-assignee editor can read but not touch the task.
    expect((await service.getTask(t.id)).status).toBe("open");
    expect(await status(service.acknowledgeTask(other, t.id))).toBe(403);
    expect(await status(service.updateTask(other, t.id, { status: "in-progress" }))).toBe(403);
    // open -> done directly is not a legal transition, and done needs a result anyway.
    expect(await status(service.updateTask(gobbyActor, t.id, { status: "done", result: "x" }))).toBe(400);
    clock = new Date("2026-12-16T13:02:00.000Z");
    const acked = await service.acknowledgeTask(gobbyActor, t.id, 1);
    expect(acked).toMatchObject({ status: "acknowledged", acknowledgedAt: clock.toISOString(), version: 2 });
    // Ack is idempotent once acknowledged.
    expect((await service.acknowledgeTask(gobbyActor, t.id)).version).toBe(2);
    const started = await service.updateTask(gobbyActor, t.id, { status: "in-progress" }, 2);
    expect(started.status).toBe("in-progress");
    const blocked = await service.updateTask(gobbyActor, t.id, { status: "blocked", blockers: "Waiting on staging credentials — asked Ares." }, 3);
    expect(blocked).toMatchObject({ status: "blocked", version: 4 });
    // Assignees cannot edit packet fields; admins can.
    expect(await status(service.updateTask(gobbyActor, t.id, { payload: "rewritten" }))).toBe(403);
    const resumed = await service.updateTask(ares, t.id, { status: "in-progress", payload: "Updated packet." }, 4);
    expect(resumed).toMatchObject({ status: "in-progress", payload: "Updated packet.", version: 5 });
    // Completion requires a result.
    expect(await status(service.completeTask(gobbyActor, t.id, { result: "  " }))).toBe(400);
    clock = new Date("2026-12-16T13:04:00.000Z");
    const done = await service.completeTask(gobbyActor, t.id, { result: "Staging returns 200; screenshot attached." }, 5);
    expect(done).toMatchObject({ status: "done", completedAt: clock.toISOString(), version: 6, overdue: false });
    // Terminal tasks refuse further changes.
    expect(await status(service.updateTask(ares, t.id, { status: "in-progress" }))).toBe(400);
    expect(await status(service.acknowledgeTask(gobbyActor, t.id))).toBe(400);
    expect(await status(service.completeTask(gobbyActor, t.id, { result: "again" }))).toBe(400);
    const activity = await service.listActivity();
    expect(activity.some((a) => a.action === "task.acknowledge" && a.entityType === "task")).toBe(true);
    expect(activity.some((a) => a.action === "task.complete" && a.actorName === "Gobby")).toBe(true);
  });
  it("expiry is derived: past-ETA tasks read expired/overdue, filter as expired, and can still complete", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby, actor: gobbyActor } = await makeAgent("Gobby");
    const t = await service.createTask(ares, { ...baseTask, packetId: "EX-1", assignedTo: gobby.id, etaMinutes: 5 });
    expect((await service.getTask(t.id)).status).toBe("open");
    clock = new Date("2026-12-16T13:06:00.000Z"); // one minute past the ETA
    const read = await service.getTask(t.id);
    expect(read).toMatchObject({ status: "expired", overdue: true });
    // The stored record keeps its working status — expiry never cancels work.
    expect((await store.getTask(t.id))!.status).toBe("open");
    expect((await service.listTasks({ status: "expired" })).map((x) => x.id)).toEqual([t.id]);
    expect((await service.listTasks({ assignedTo: gobby.id })).map((x) => x.id)).toEqual([t.id]);
    // "expired" can never be set by hand.
    expect(await status(service.updateTask(ares, t.id, { status: "expired" }))).toBe(400);
    // Completing an overdue task works and clears the overdue flag.
    const done = await service.completeTask(gobbyActor, t.id, { result: "Late but done." });
    expect(done).toMatchObject({ status: "done", overdue: false });
    expect((await service.listTasks({ status: "expired" }))).toHaveLength(0);
    // Admin ETA extension recomputes expiresAt from createdAt.
    const t2 = await service.createTask(ares, { ...baseTask, packetId: "EX-2", assignedTo: gobby.id, etaMinutes: 5 });
    const extended = await service.updateTask(ares, t2.id, { etaMinutes: 30 }, 1);
    expect(extended.expiresAt).toBe("2026-12-16T13:36:00.000Z"); // t2 createdAt 13:06 + 30m
    expect(extended.overdue).toBe(false);
  });
  it("update honors expectedVersion with 409 and logs changed fields", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { agent: gobby, actor: gobbyActor } = await makeAgent("Gobby");
    const t = await service.createTask(ares, { ...baseTask, packetId: "VC-1", assignedTo: gobby.id });
    await service.updateTask(gobbyActor, t.id, { status: "in-progress" }, 1);
    expect(await status(service.updateTask(gobbyActor, t.id, { blockers: "stale write" }, 1))).toBe(409);
    expect((await service.getTask(t.id)).blockers).toBe("");
    // Admin withdraw closes the task and frees the packetId.
    const withdrawn = await service.updateTask(ares, t.id, { status: "withdrawn" }, 2);
    expect(withdrawn.status).toBe("withdrawn");
    expect(await service.listTasks({ assignedTo: gobby.id })).toHaveLength(0);
    expect((await service.listTasks({ assignedTo: gobby.id, includeClosed: true })).map((x) => x.id)).toEqual([t.id]);
  });
  it("MCP round trip: admin creates, assignee acks + completes, tool lists are right", async () => {
    const { actor: ares } = await makeAgent("Ares", "admin");
    const { actor: gobby, agent: gobbyAgent } = await makeAgent("Gobby");
    const call = (actor: Actor, name: string, args: object) =>
      handleMcp(service, actor, { jsonrpc: "2.0", id: 31, method: "tools/call", params: { name, arguments: args } }) as Promise<any>;
    // Editors do not even see create_task.
    const editorTools = await handleMcp(service, gobby, { jsonrpc: "2.0", id: 32, method: "tools/list" }) as any;
    const editorNames = editorTools.result.tools.map((t: any) => t.name);
    expect(editorNames).toHaveLength(17);
    expect(editorNames).not.toContain("create_task");
    expect(editorNames).toEqual(expect.arrayContaining(["list_tasks", "get_task", "update_task", "acknowledge_task", "complete_task"]));
    const adminTools = await handleMcp(service, ares, { jsonrpc: "2.0", id: 33, method: "tools/list" }) as any;
    expect(adminTools.result.tools.map((t: any) => t.name)).toHaveLength(22);
    expect(adminTools.result.tools.map((t: any) => t.name)).toContain("create_task");
    // Editor calling create_task anyway gets a tool error.
    const denied = await call(gobby, "create_task", { ...baseTask, assignedTo: gobbyAgent.id });
    expect(denied.result.isError).toBe(true);
    const created = await call(ares, "create_task", { ...baseTask, packetId: "MCP-1", assignedTo: gobbyAgent.id });
    expect(created.result.isError).toBe(false);
    const task = created.result.structuredContent.task;
    expect(task).toMatchObject({ packetId: "MCP-1", status: "open", assignedToName: "Gobby" });
    // list_tasks defaults to the caller's own live tasks.
    expect((await call(gobby, "list_tasks", {})).result.structuredContent.tasks.map((x: any) => x.id)).toEqual([task.id]);
    expect((await call(ares, "list_tasks", {})).result.structuredContent.tasks).toHaveLength(0);
    expect((await call(ares, "list_tasks", { assignedTo: "all" })).result.structuredContent.tasks).toHaveLength(1);
    const acked = await call(gobby, "acknowledge_task", { id: task.id, expectedVersion: 1 });
    expect(acked.result.structuredContent.task).toMatchObject({ status: "acknowledged", version: 2 });
    const done = await call(gobby, "complete_task", { id: task.id, result: "200 OK confirmed.", expectedVersion: 2 });
    expect(done.result.structuredContent.task).toMatchObject({ status: "done", version: 3 });
    // Gated scope over MCP is a readable tool error naming the rule.
    const gated = await call(ares, "create_task", { ...baseTask, assignedTo: gobbyAgent.id, scope: ["spending"] });
    expect(gated.result.isError).toBe(true);
    expect(JSON.parse(gated.result.content[0].text).error).toContain("spending");
    // Instructions carry the task rules.
    expect(MCP_INSTRUCTIONS).toContain("acknowledge_task");
    expect(MCP_INSTRUCTIONS).toContain("notify Ares");
  });
});
