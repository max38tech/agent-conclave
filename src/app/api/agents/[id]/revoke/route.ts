export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError } from "@/lib/http";
export async function POST(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try { const { actor, service } = await authed(r); return NextResponse.json({ agent: await service.revokeAgent(actor, (await params).id) }); }
  catch (e) { return jsonError(e); }
}
