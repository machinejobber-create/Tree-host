import { redact } from "./requestKeys";

// The token only has to open the connection; the session itself may run for hours.
const TOKEN_TTL_SECONDS = 60;

export interface TokenResult {
  token?: string;
  status: number;
  error?: string;
}

const REJECTED = "AssemblyAI rejected the API key. Check it in Settings.";

// AssemblyAI answers an unknown key with 404 {"detail": "Invalid API key"}.
function isKeyRejected(status: number, body: { detail?: unknown }) {
  return status === 401 || status === 403 || (typeof body.detail === "string" && /invalid api key/i.test(body.detail));
}

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, cache: "no-store" });
  return { response, body: await response.json().catch(() => ({})) };
}

/**
 * Exchanges an AssemblyAI API key for a short-lived streaming token, so the browser
 * opens the caption connection without holding the key in the WebSocket URL.
 */
export async function assemblyAIToken(apiKey: string): Promise<TokenResult> {
  try {
    let { response, body } = await request("https://token.assemblyai.com/v1/token", {
      method: "POST",
      headers: { Authorization: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ product: "streaming", expires_in_seconds: TOKEN_TTL_SECONDS }),
    });
    // Older API versions mint streaming tokens on the v3 endpoint instead.
    if ((response.status === 404 || response.status === 405) && !isKeyRejected(response.status, body)) {
      ({ response, body } = await request(`https://streaming.assemblyai.com/v3/token?expires_in_seconds=${TOKEN_TTL_SECONDS}`, {
        headers: { Authorization: apiKey },
      }));
    }
    if (response.ok && typeof body.token === "string") return { token: body.token, status: 200 };
    if (isKeyRejected(response.status, body)) return { status: 401, error: REJECTED };
    const detail = typeof body.error === "string" ? body.error : JSON.stringify(body.detail ?? body).slice(0, 200);
    return { status: 502, error: `AssemblyAI token request failed (HTTP ${response.status}): ${redact(detail, apiKey)}` };
  } catch {
    return { status: 502, error: "Could not reach AssemblyAI. Try again." };
  }
}
