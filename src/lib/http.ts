import { NextResponse } from "next/server";
import { bearerToken, resolveActor, verifyFirebaseIdToken } from "./auth";
import { HttpError } from "./errors";
import { getStore } from "./get-store";
import { ConclaveService } from "./service";
import type { Actor } from "./types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function jsonError(e: unknown): NextResponse {
  if (e instanceof HttpError) {
    return NextResponse.json({ error: e.message, ...e.extra }, { status: e.status });
  }
  console.error("Agent Conclave API error:", e);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

/** Authenticate, ensure seed categories, and hand the route a service. */
export async function authed(request: Request): Promise<{ actor: Actor; service: ConclaveService }> {
  const store = getStore(); // throws 503 when unconfigured (fail closed)
  const actor = await resolveActor(bearerToken(request.headers.get("authorization")), store, verifyFirebaseIdToken);
  const service = new ConclaveService(store);
  await service.ensureSeed();
  return { actor, service };
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => ({}));
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

export function route(handler: (request: Request, ctx: { actor: Actor; service: ConclaveService }) => Promise<Response>) {
  return async (request: Request) => {
    try {
      return await handler(request, await authed(request));
    } catch (e) {
      return jsonError(e);
    }
  };
}
