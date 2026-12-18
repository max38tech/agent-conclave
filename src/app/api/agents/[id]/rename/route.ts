export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError, readJson } from "@/lib/http";
export async function POST(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, service } = await authed(r);
    const body = await readJson(r);
    return NextResponse.json({ agent: await service.renameAgent(actor, (await params).id, body.newName) });
  } catch (e) { return jsonError(e); }
}
