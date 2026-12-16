export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError, readJson } from "@/lib/http";
type Ctx = { params: Promise<{ id: string }> };
export async function GET(r: Request, { params }: Ctx) {
  try { const { service } = await authed(r); return NextResponse.json({ project: await service.getProject((await params).id) }); }
  catch (e) { return jsonError(e); }
}
export async function PATCH(r: Request, { params }: Ctx) {
  try {
    const { actor, service } = await authed(r);
    const { expectedVersion, ...rest } = await readJson(r);
    return NextResponse.json({ project: await service.updateProject(actor, (await params).id, rest,
      typeof expectedVersion === "number" ? expectedVersion : undefined) });
  } catch (e) { return jsonError(e); }
}
/** Soft delete (admin only). */
export async function DELETE(r: Request, { params }: Ctx) {
  try { const { actor, service } = await authed(r); return NextResponse.json({ project: await service.archiveProject(actor, (await params).id) }); }
  catch (e) { return jsonError(e); }
}
