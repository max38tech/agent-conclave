export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { readJson, route } from "@/lib/http";
export const GET = route(async (r, { actor, service }) => {
  const q = new URL(r.url).searchParams;
  // Same defaults as the MCP list_tasks tool: agents default to their own
  // tasks, assignedTo=all widens, humans default to everything.
  const requested = q.get("assignedTo") ?? undefined;
  const assignedTo = requested === "all" ? undefined : requested ?? (actor.kind === "agent" ? actor.id : undefined);
  return NextResponse.json({ tasks: await service.listTasks({
    assignedTo,
    status: q.get("status") ?? undefined,
    projectId: q.get("projectId") ?? undefined,
    includeClosed: q.get("includeClosed") === "true",
  }) });
});
export const POST = route(async (r, { actor, service }) => {
  const body = await readJson(r);
  return NextResponse.json({ task: await service.createTask(actor, body) }, { status: 201 });
});
