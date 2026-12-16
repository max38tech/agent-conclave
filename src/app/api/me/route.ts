export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { route } from "@/lib/http";
export const GET = route(async (_r, { actor }) => NextResponse.json({ actor }));
