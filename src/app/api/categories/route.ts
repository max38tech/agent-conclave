export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { readJson, route } from "@/lib/http";
export const GET = route(async (_r, { service }) => NextResponse.json({ categories: await service.listCategories() }));
export const POST = route(async (r, { actor, service }) =>
  NextResponse.json({ category: await service.createCategory(actor, await readJson(r)) }, { status: 201 }));
