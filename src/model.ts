import type { Env } from "./contracts";
import { generate, type GeminiConfig } from "./gemini";

/** Lê um binding de segredo (Secrets Store) sem quebrar quando ele falta. */
async function secret(binding?: { get(): Promise<string> }): Promise<string | null> {
  return binding ? binding.get().catch(() => null) : null;
}

/**
 * Reserva do Vertex: Google AI Studio (chamada direta), com o MESMO modelo.
 * Só existe quando o segredo GEMINI_API_KEY está configurado.
 */
export async function studioConfig(env: Env): Promise<GeminiConfig | undefined> {
  const apiKey = await secret(env.GEMINI_API_KEY);
  if (!apiKey) return undefined;
  return { base: "https://generativelanguage.googleapis.com", apiKey };
}

export async function geminiConfig(env: Env): Promise<GeminiConfig> {
  const [sa, reserve] = await Promise.all([secret(env.GCP_SERVICE_ACCOUNT), studioConfig(env)]);
  return {
    base: env.GEMINI_API_BASE || "https://aiplatform.googleapis.com",
    apiKey: reserve?.apiKey || undefined,
    serviceAccount: sa || undefined,
    projectId: env.GCP_PROJECT_ID || "zerozero44",
    ...(reserve ? { reserve } : {}),
  };
}
/** Chamada só de texto (brief, consulta, nota de memória) no mesmo modelo das lentes. */
export async function inferText(env: Env, instructions: string, content: string): Promise<string> {
  const r = await generate(await geminiConfig(env), env.GEMINI_MODEL, instructions, [{ type: "text", text: content }]);
  return r.text;
}
export function parseJson(text: string): any {
  const clean = text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
  return JSON.parse(clean);
}
