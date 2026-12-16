export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { readJson, route } from "@/lib/http";
export const GET = route(async (r, { service }) => {
  const q = new URL(r.url).searchParams;
  return NextResponse.json({ projects: await service.listProjects({
    q: q.get("q") ?? undefined, categoryId: q.get("categoryId") ?? undefined,
    subcategory: q.get("subcategory") ?? undefined, status: q.get("status") ?? undefined,
    includeArchived: q.get("includeArchived") === "true",
  }) });
});
export const POST = route(async (r, { actor, service }) =>
  NextResponse.json({ project: await service.createProject(actor, await readJson(r)) }, { status: 201 }));
