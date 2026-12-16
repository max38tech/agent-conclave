export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { route } from "@/lib/http";
export const GET = route(async (r, { service }) =>
  NextResponse.json({ activity: await service.listActivity(Number(new URL(r.url).searchParams.get("limit") ?? 200)) }));
