export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError, readJson } from "@/lib/http";
export async function GET(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try { const { service } = await authed(r); return NextResponse.json({ research: await service.getResearch((await params).id) }); }
  catch (e) { return jsonError(e); }
}
export async function PATCH(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, service } = await authed(r);
    const body = await readJson(r);
    const { expectedVersion, ...rest } = body;
    return NextResponse.json({
      research: await service.upsertResearch(actor, { ...rest, id: (await params).id },
        typeof expectedVersion === "number" ? expectedVersion : undefined),
    });
  } catch (e) { return jsonError(e); }
}
