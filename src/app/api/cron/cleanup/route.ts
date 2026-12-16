export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { bearerToken } from "@/lib/auth";
import { notConfigured, unauthorized } from "@/lib/errors";
import { getStore } from "@/lib/get-store";
import { jsonError } from "@/lib/http";
import { ConclaveService } from "@/lib/service";
/** Daily Vercel cron (vercel.json). Requires CRON_SECRET bearer; Vercel
 *  sends it automatically when the env var is set. Fails closed if unset. */
export async function GET(r: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw notConfigured("CRON_SECRET is not set");
    const given = bearerToken(r.headers.get("authorization")) ?? "";
    const a = Buffer.from(given), b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw unauthorized("Bad cron secret");
    return NextResponse.json(await new ConclaveService(getStore()).cleanupActivity());
  } catch (e) { return jsonError(e); }
}
