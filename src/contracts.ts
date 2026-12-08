/** A fonte da consulta é sempre texto: a transcrição da consulta (ver acceptedTranscript). */
export type SourceKind = "text";
const DATE = /^\d{4}-\d{2}-\d{2}/;

export function patientId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 200 || value === "." || value === ".." || /[\\/\u0000-\u001f\u007f]/.test(value)) throw new Error("Invalid patient ID");
  return value;
}

export interface Location { session: string; folder: string; kind: SourceKind }

/**
 * Fonte aceita — SÓ a transcrição da consulta (mesma regra da conferência do wsk):
 *   patients/<id>/<AAAA-MM-DD...>/wtm/transcricao.txt                     (transcrição do WTM)
 *   patients/<id>/<AAAA-MM-DD...>/normalization-revisions/…/transcript.txt (consultas antigas)
 *   patients/<id>/<AAAA-MM-DD...>/<arquivo>.txt                            (.txt solto na raiz da consulta)
 * Documentos antigos do WTM (wtm/documentos.*), .md, anexos e saídas do wsm não são fonte.
 */
export function locate(id: string, key: unknown): Location {
  patientId(id);
  if (typeof key !== "string" || key.length > 1000) throw new Error("Invalid source key");
  const parts = key.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[\\\u0000-\u001f\u007f]/.test(p))) throw new Error("Invalid source path");
  let sessionIndex: number;
  if (parts[0] === "patients" && parts[1] === id) { sessionIndex = 2; }
  else throw new Error("Source outside patient");
  const session = parts[sessionIndex];
  if (parts.length < sessionIndex + 2 || !session || !DATE.test(session)) throw new Error("Invalid session source");
  const rest = parts.slice(sessionIndex + 1);
  if (!acceptedTranscript(rest)) throw new Error("Not a consultation transcript");
  const folder = parts.slice(0, sessionIndex + 1).join("/") + "/";
  return { session, folder, kind: "text" };
}

/** Aceita apenas a transcrição da consulta: wtm/transcricao.txt, transcript.txt de normalization-revisions/ ou .txt solto na raiz. */
export function acceptedTranscript(rest: string[]): boolean {
  const file = rest[rest.length - 1] ?? "";
  if (rest.length === 2 && rest[0] === "wtm" && file === "transcricao.txt") return true;
  if (rest.length >= 2 && rest[0] === "normalization-revisions" && file === "transcript.txt") return true;
  return rest.length === 1 && file.toLowerCase().endsWith(".txt");
}

/** O literal "wai" é mantido na 2ª posição do hash para os ids dos runs já existentes continuarem iguais. */
export async function runId(id: string, key: string, etag: string, promptSet = ""): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([id, "wai", key, etag, promptSet])));
  return "wsm_" + Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

export interface Job {
  id: string; patientId: string; patientName?: string; session: string;
  sourceKey: string; sourceKind: SourceKind; size: number; etag: string;
  snapshotKey: string | null; prefix: string; request: string; createdAt: string;
  status: string; error?: string; memoryStatus?: string;
  attempt?: number; workflowInstanceId?: string;
}

export type Source = { kind: "text"; key: string };
export type LensKind = "classificacao" | "nota" | "derivado";
export interface LensCall {
  runId?: string;
  source: Source;
  context: string;
  /** Tipo do documento, para a lente derivado (prescricao, atestado...). */
  type?: string;
}
export interface Usage { inputTokens: number | null; outputTokens: number | null; thoughtTokens: number | null }
export interface LensResult {
  text: string;
  model: string;
  interactionId: string | null;
  usage: Usage;
}

export interface Env {
  BUCKET: R2Bucket;
  ScribeAgent: DurableObjectNamespace<import("./scribe-agent").ScribeAgent>;
  WSM_WORKFLOW: Workflow<Job>;
  MEMORY: {
    getProfile(id: string): Promise<{
      recall(q: string, o?: unknown): Promise<{ answer?: string }>;
      remember(i: { content: string; sessionId?: string }): Promise<unknown>;
      deleteSession?(sessionId: string): Promise<unknown>;
    }>;
  };
  GEMINI_API_KEY?: { get(): Promise<string> };
  GCP_SERVICE_ACCOUNT?: { get(): Promise<string> };
  GCP_PROJECT_ID?: string;
  GCS_BUCKET?: string;
  GEMINI_API_BASE: string;
  GEMINI_MODEL: string;
  /** low | medium | high — mesmo nível para todos os agents. */
  GEMINI_THINKING_LEVEL?: string;
  WSM_MCP_TOKEN?: string | { get(): Promise<string> };
  PROFESSIONAL_NAME?: string;
  PROFESSIONAL_CRM?: string;
  CLINIC_CITY?: string;
  ASSETS?: Fetcher;
  ACCESS_AUD?: string;
  ACCESS_TEAM_DOMAIN?: string;
  /** LCC — consulta terminológica oficial (worker lcc, entrypoint LccRPC). */
  LCC?: Fetcher;
  /** Workers AI: Clef decide quais documentos aconteceram na consulta. */
  AI?: Ai;
}

export interface DocumentRef {
  type: string;
  key: string;
  ordinal?: number;
}
export interface LensUsage { lens: string; interactionId: string | null; usage: Usage }
export interface Manifest {
  runId: string; patientId: string; session: string;
  sourceKey: string; sourceKind: SourceKind; sourceETag: string;
  model: string; documents: DocumentRef[]; usage: LensUsage[];
  /** Nome que a nota trouxe na linha PACIENTE: (pode diferir do cadastro). */
  patientNameInAudio?: string;
  /** Tipos de documento que não saíram nesta consulta (o Clef não indicou, ou o agente respondeu que não se aplica). */
  notApplicable?: string[];
  /** Decisão do Clef: probabilidade de cada tipo de documento ter acontecido e os escolhidos. */
  decisao?: { probabilidades: Record<string, number>; escolhidos: string[] } | { erro: string };
  /** Consulta anterior usada como contexto de continuidade. */
  consultaAnterior?: { sessao: string; fonte: string } | null;
  completedAt: string;
}

export function formatSessionDate(session: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(session);
  if (!m) return session;
  const [, yyyy, mm, dd, rest] = m;
  return `${dd}/${mm}/${yyyy}${rest ? ` (${session})` : ""}`;
}

/**
 * Paciente conhecido: tem pasta no wai-bucket — patients/<id>/.
 * Um id bem formado mas sem pasta não cria agente nem perfil de memória.
 * Se a listagem do R2 falhar, a chamada segue (a conferência não derruba o serviço).
 */
export async function knownPatient(env: Pick<Env, "BUCKET">, value: unknown): Promise<string> {
  const id = patientId(value);
  const has = async (bucket: R2Bucket | undefined, prefix: string) =>
    !!bucket && (await bucket.list({ prefix, limit: 1 })).objects.length > 0;
  let exists: boolean;
  try {
    exists = await has(env.BUCKET, `patients/${id}/`);
  } catch {
    return id;
  }
  if (!exists) throw new Error("Unknown patient");
  return id;
}
