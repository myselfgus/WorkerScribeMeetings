import type { Env } from "./contracts";

export interface AccessJwtPayload {
  iss: string;
  aud: string | string[];
  exp: number;
  nbf?: number;
  sub?: string;
  email?: string;
  identity_nonce?: string;
  [key: string]: unknown;
}

export type AccessVerificationResult =
  | { ok: true; payload: AccessJwtPayload }
  | { ok: false; status: 401 | 503; error: string; message: string };

interface CachedJwks {
  fetchedAt: number;
  keys: Map<string, JsonWebKey>;
}

let jwksCache: CachedJwks | null = null;

export function _clearJwksCacheForTesting(): void {
  jwksCache = null;
}

export function _setJwksCacheForTesting(keys: Record<string, JsonWebKey>): void {
  jwksCache = {
    fetchedAt: Date.now(),
    keys: new Map(Object.entries(keys)),
  };
}

export function base64UrlToBytes(str: string): Uint8Array {
  let b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4 !== 0) b64 += "=";
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getJwksKeys(certsUrl: string, forceRefresh = false): Promise<Map<string, JsonWebKey>> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && now - jwksCache.fetchedAt < 3_600_000) {
    return jwksCache.keys;
  }
  const res = await fetch(certsUrl, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const map = new Map<string, JsonWebKey>();
  if (Array.isArray(data.keys)) {
    for (const key of data.keys) {
      if (key.kid) map.set(key.kid, key);
    }
  }
  jwksCache = { fetchedAt: now, keys: map };
  return map;
}

export async function verifyAccessJwt(
  request: Request,
  env: Env,
): Promise<AccessVerificationResult> {
  if (!env.ACCESS_AUD || !env.ACCESS_AUD.trim()) {
    return {
      ok: false,
      status: 503,
      error: "access_not_configured",
      message: "Cloudflare Access is not configured",
    };
  }

  const jwt = request.headers.get("cf-access-jwt-assertion")?.trim();
  if (!jwt) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Missing Cloudflare Access assertion header",
    };
  }

  const parts = jwt.split(".");
  if (parts.length !== 3) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Malformed JWT assertion",
    };
  }

  let header: { kid?: string; alg?: string };
  let payload: AccessJwtPayload;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
  } catch {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Could not parse JWT header or payload",
    };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Unsupported JWT algorithm or missing kid",
    };
  }

  const teamDomain = (env.ACCESS_TEAM_DOMAIN || "https://voither.cloudflareaccess.com").replace(/\/+$/, "");
  if (payload.iss !== teamDomain) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Invalid token issuer",
    };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audList.includes(env.ACCESS_AUD)) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Invalid token audience",
    };
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now - 60) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Token has expired",
    };
  }

  if (typeof payload.nbf === "number" && payload.nbf > now + 60) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Token is not yet valid",
    };
  }

  const certsUrl = `${teamDomain}/cdn-cgi/access/certs`;
  let keys: Map<string, JsonWebKey>;
  try {
    keys = await getJwksKeys(certsUrl, false);
    // kid desconhecido: recarrega as chaves no máximo 1x por minuto (não a cada pedido).
    if (!keys.has(header.kid) && jwksCache && Date.now() - jwksCache.fetchedAt > 60_000) {
      keys = await getJwksKeys(certsUrl, true);
    }
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: `Access verification failed: ${(err as Error).message}`,
    };
  }

  const jwk = keys.get(header.kid);
  if (!jwk) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Unknown signing key",
    };
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const dataBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signatureBytes = base64UrlToBytes(parts[2]);
    const isValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes,
      dataBytes,
    );

    if (!isValid) {
      return {
        ok: false,
        status: 401,
        error: "unauthorized",
        message: "Invalid JWT signature",
      };
    }
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: `Signature verification error: ${(err as Error).message}`,
    };
  }

  return { ok: true, payload };
}
