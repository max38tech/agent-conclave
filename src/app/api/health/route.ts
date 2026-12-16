export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { backendConfigured } from "@/lib/get-store";
/** Unauthenticated, content-free: only whether setup is complete. */
export async function GET() {
  const configured = backendConfigured();
  return NextResponse.json({ ok: configured, configured }, { status: configured ? 200 : 503 });
}
