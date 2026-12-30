import { loadAccountUsage, recordAccountCaptions } from "@/lib/accountUsage";
import { isLocalRequest } from "@/lib/localStore";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return new Response(null, { status: 404 });
  return Response.json(await loadAccountUsage(request), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isLocalRequest(request)) return new Response(null, { status: 404 });
  const body = await request.json().catch(() => null);
  const { provider, seconds, ticket } = body ?? {};
  if ((provider !== "assemblyai" && provider !== "deepgram") || !Number.isFinite(seconds) || seconds <= 0 || seconds > 60) {
    return new Response(null, { status: 400 });
  }
  if (!await recordAccountCaptions(request, provider, seconds, ticket)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204 });
}
