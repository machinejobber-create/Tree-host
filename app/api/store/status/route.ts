import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/localStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tells the page whether this app keeps its data in the folder on this computer (shared by
// every Chrome profile). Online deployments answer 404, and the page keeps data in the browser.
export async function GET(request: Request) {
  if (!isLocalRequest(request)) return NextResponse.json({ error: "Not available" }, { status: 404 });
  return NextResponse.json({ local: true });
}
