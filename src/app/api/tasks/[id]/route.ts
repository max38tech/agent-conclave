export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError, readJson } from "@/lib/http";
export async function GET(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try { const { service } = await authed(r); return NextResponse.json({ task: await service.getTask((await params).id) }); }
  catch (e) { return jsonError(e); }
}
export async function PATCH(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, service } = await authed(r);
    const body = await readJson(r);
    const { expectedVersion, ...rest } = body;
    return NextResponse.json({
      task: await service.updateTask(actor, (await params).id, rest,
        typeof expectedVersion === "number" ? expectedVersion : undefined),
    });
  } catch (e) { return jsonError(e); }
}
