export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { readJson, route } from "@/lib/http";
export const GET = route(async (r, { service }) => {
  const q = new URL(r.url).searchParams;
  return NextResponse.json({ research: await service.listResearch({
    q: q.get("q") ?? undefined, categoryId: q.get("categoryId") ?? undefined,
    includeArchived: q.get("includeArchived") === "true",
  }) });
});
export const POST = route(async (r, { actor, service }) => {
  const body = await readJson(r);
  const { expectedVersion, ...rest } = body;
  return NextResponse.json(
    { research: await service.upsertResearch(actor, rest, typeof expectedVersion === "number" ? expectedVersion : undefined) },
    { status: 201 },
  );
});
