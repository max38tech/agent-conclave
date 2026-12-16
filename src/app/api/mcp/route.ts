export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { authed, jsonError } from "@/lib/http";
import { handleMcp } from "@/lib/mcp";
/** Stateless Streamable HTTP MCP endpoint. Bearer auth required:
 *  an agent token, or the human admin's Firebase ID token. */
export async function POST(r: Request) {
  try {
    const { actor, service } = await authed(r);
    const body = await r.json().catch(() => null);
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((b) => handleMcp(service, actor, b)))).filter(Boolean);
      return out.length ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
    }
    const result = await handleMcp(service, actor, body);
    return result ? NextResponse.json(result) : new NextResponse(null, { status: 202 });
  } catch (e) { return jsonError(e); }
}
export async function GET() {
  return NextResponse.json({ error: "MCP endpoint: POST JSON-RPC with a bearer token. See docs/AGENT_SETUP.md." }, { status: 405 });
}
