export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { forbidden } from "@/lib/errors";
import { readJson, route } from "@/lib/http";
export const GET = route(async (_r, { actor, service }) => NextResponse.json({ agents: await service.listAgents(actor) }));
/** Token issuance: human admin UI only — agent tokens (even admin agents)
 *  cannot mint new tokens, here or via MCP. Plaintext returned once. */
export const POST = route(async (r, { actor, service }) => {
  if (actor.kind !== "human" || actor.role !== "admin") throw forbidden("Token issuance is available only to the human admin in the UI");
  return NextResponse.json(await service.issueAgentToken(actor, await readJson(r)), { status: 201 });
});
