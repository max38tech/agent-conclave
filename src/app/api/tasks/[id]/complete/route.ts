export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError, readJson } from "@/lib/http";
export async function POST(r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { actor, service } = await authed(r);
    const body = await readJson(r);
    return NextResponse.json({
      task: await service.completeTask(actor, (await params).id,
        { result: body.result, blockers: body.blockers },
        typeof body.expectedVersion === "number" ? body.expectedVersion : undefined),
    });
  } catch (e) { return jsonError(e); }
}
