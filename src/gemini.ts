import { traceModel } from "./tracing";
/**
 * Cliente da Gemini API (Interactions API em stream, só texto).
 * Suporta Google Cloud Vertex AI (OAuth2 Service Account) e Google AI Studio.
 */

export class GeminiError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    status: number,
    retryable: boolean,
  ) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
    this.retryable = retryable;
  }
}

export const CONTROL_TIMEOUT_MS = 60_000;
export const STREAM_START_TIMEOUT_MS = 120_000;
/** Sem evento no stream por este tempo = conexão presa (o modelo pensa antes de escrever; medium/high demora). */
export const STREAM_IDLE_TIMEOUT_MS = 600_000;

async function fail(res: Response, stage: string): Promise<never> {
  const body = (await res.text().catch(() => "")).slice(0, 400);
  const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
  throw new GeminiError(`${stage}: HTTP ${res.status} ${body}`, res.status, retryable);
}

/** Algumas respostas trazem caracteres de controle crus. */
export function parseJsonLenient<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return JSON.parse(text.replace(/[\u0000-\u001F]/g, " ")) as T;
  }
}

/** Remove `additionalProperties` recursivamente antes de enviar o JSON Schema ao Gemini. */
export function sanitizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties") continue;
    if (Array.isArray(v)) {
      out[k] = v.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? sanitizeSchema(item as Record<string, unknown>) : item));
    } else if (v && typeof v === "object") {
      out[k] = sanitizeSchema(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export type GeminiConfig = {
  base: string;
  apiKey?: string;
  serviceAccount?: string;
  projectId?: string;
  /** Reserva (Google AI Studio): só entra quando o principal responde 429/RESOURCE_EXHAUSTED. */
  reserve?: GeminiConfig;
};

type Config = GeminiConfig;

let cachedOAuthToken: { token: string; expiresAt: number; email: string } | null = null;

/** Gera token de acesso OAuth2 a partir do Service Account JSON usando Web Crypto (nativo em Cloudflare Workers). */
export async function getGoogleOAuthToken(saJson: string): Promise<string> {
  const sa = typeof saJson === "string" ? JSON.parse(saJson) : saJson;
  if (!sa.client_email || !sa.private_key) throw new GeminiError("Invalid service account JSON", 500, false);
  if (cachedOAuthToken && cachedOAuthToken.email === sa.client_email && cachedOAuthToken.expiresAt > Date.now() + 60_000) {
    return cachedOAuthToken.token;
  }

  const pem = sa.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");
  const binaryDer = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));

  const key = await crypto.subtle.importKey(
    "pkcs8",
    binaryDer.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const now = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const toB64Url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  const header = toB64Url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = toB64Url(enc.encode(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now,
  })));

  const signInput = enc.encode(`${header}.${payload}`);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, signInput);
  const jwt = `${header}.${payload}.${toB64Url(new Uint8Array(sig))}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
  });
  if (!res.ok) await fail(res, "oauth.token");
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedOAuthToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in - 120) * 1000,
    email: sa.client_email,
  };
  return cachedOAuthToken.token;
}

export async function getAuthHeaders(cfg: GeminiConfig): Promise<Record<string, string>> {
  if (cfg.serviceAccount) {
    const token = await getGoogleOAuthToken(cfg.serviceAccount);
    return { Authorization: `Bearer ${token}` };
  }
  if (cfg.apiKey) {
    const k = cfg.apiKey.trim();
    if (k.startsWith("{")) {
      const token = await getGoogleOAuthToken(k);
      return { Authorization: `Bearer ${token}` };
    }
    if (k.startsWith("cfut_")) {
      return { "cf-aig-authorization": `Bearer ${k}` };
    }
    if (k.startsWith("ya29.")) {
      return { Authorization: `Bearer ${k}` };
    }
    return { "x-goog-api-key": k };
  }
  return {};
}

type InteractionContent = { type?: string; text?: string };
type InteractionStep = { type?: string; content?: InteractionContent[] };
export type InteractionResponse = {
  id?: string;
  status?: string;
  steps?: InteractionStep[];
  outputs?: InteractionContent[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
};

/** Chamada de ferramenta que o modelo pediu (passo `function_call`: id, name, arguments). */
export type FunctionCall = { id?: string; name: string; args: Record<string, unknown> };
/** Resultado devolvido ao modelo na rodada seguinte (item de input `function_result`). */
export type FunctionResponsePart = { type: "function_result"; name: string; call_id?: string; result: Array<{ type: "text"; text: string }> };
export type ToolExecutor = (name: string, args: Record<string, unknown>) => Promise<unknown>;
/** Ferramenta declarada ao modelo (mesmo formato do MCP: name/description/inputSchema). */
export type ToolDeclaration = { name: string; description?: string; inputSchema?: Record<string, unknown> };

export type InteractionResult = {
  id: string | null;
  status: string;
  text: string;
  usage: { inputTokens: number | null; outputTokens: number | null; thoughtTokens: number | null };
  /** Pedidos de ferramenta da resposta (vazio quando não houve function calling). */
  calls: FunctionCall[];
  /**
   * Passos do modelo remontados do stream (thought com signature, function_call, model_output), na ordem.
   * Com store:false não há interação guardada para continuar: a rodada seguinte reenvia o histórico com eles.
   */
  steps: ModelStep[];
};

/** Passo do modelo no formato de item de `input` da Interactions API (histórico sem estado). */
export type ModelStep = Record<string, unknown> & { type: string };

/** Estado de ferramenta: o stream termina e o modelo espera o resultado das chamadas. */
export const TOOL_STATUS = "requires_action";
export const DONE_STATUSES = new Set(["completed", "incomplete"]);
export const FAILED_STATUSES = new Set(["failed", "cancelled"]);
/** Teto de rodadas de ferramenta por resposta: ao atingir, termina com o que tem (sem erro de run). */
export const MAX_TOOL_ROUNDS = 50;

const CALL_KEYS = ["functionCall", "function_call"] as const;

function parseArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = parseJsonLenient<unknown>(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Acha as chamadas de ferramenta em qualquer parte da resposta (parts, steps, outputs). */
export function collectFunctionCalls(value: unknown, out: FunctionCall[] = []): FunctionCall[] {
  if (Array.isArray(value)) {
    for (const item of value) collectFunctionCalls(item, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  const obj = value as Record<string, any>;
  let consumed = false;
  for (const key of CALL_KEYS) {
    const call = obj[key];
    if (call && typeof call === "object" && typeof call.name === "string" && call.name) {
      out.push({ name: call.name, args: parseArgs(call.args ?? call.arguments), ...(typeof call.id === "string" && call.id ? { id: call.id } : {}) });
      consumed = true;
    }
  }
  if (!consumed && (obj.type === "function_call" || obj.type === "functionCall") && typeof obj.name === "string" && obj.name) {
    out.push({ name: obj.name, args: parseArgs(obj.args ?? obj.arguments), ...(typeof obj.id === "string" && obj.id ? { id: obj.id } : {}) });
    consumed = true;
  }
  for (const [key, item] of Object.entries(obj)) {
    if ((CALL_KEYS as readonly string[]).includes(key)) continue;
    if (consumed && (key === "name" || key === "args" || key === "arguments" || key === "type")) continue;
    collectFunctionCalls(item, out);
  }
  return out;
}

/** Declaração das ferramentas no pedido da interação (cada item de `tools`: `{ type: "function", name, description, parameters }`). */
export function functionDeclarations(tools: ToolDeclaration[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    type: "function",
    name: t.name,
    description: t.description ?? "",
    parameters: sanitizeSchema(t.inputSchema ?? { type: "object", properties: {} }),
  }));
}

export type ToolLoopState = { status: string; calls: FunctionCall[]; rounds: number };
export type ToolLoopDecision =
  | { action: "finish"; reason: "status" | "no_calls" | "no_executor" | "round_limit" }
  | { action: "continue"; rounds: number; responses: FunctionResponsePart[] };

function shortError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.replace(/\s+/g, " ").trim().slice(0, 200) || "tool error";
}

/** Objeto devolvido ao modelo: o resultado como veio; primitivo vira `{ result }`. */
function toolResponse(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return { result: value ?? null };
}

/**
 * Decide a próxima ação depois de um stream: se o modelo pediu ferramentas (requires_action), executa cada
 * chamada com o executor injetado e devolve os itens de input `function_result`; senão, termina. Executor que lança erro
 * vira `{ error: "mensagem curta" }` — o modelo segue escrevendo com o que tem, sem quebrar o stream.
 */
export async function decideToolStep(state: ToolLoopState, executor?: ToolExecutor): Promise<ToolLoopDecision> {
  if (state.status !== TOOL_STATUS) return { action: "finish", reason: "status" };
  if (state.calls.length === 0) return { action: "finish", reason: "no_calls" };
  if (state.rounds >= MAX_TOOL_ROUNDS) return { action: "finish", reason: "round_limit" };
  if (!executor) return { action: "finish", reason: "no_executor" };
  const responses: FunctionResponsePart[] = [];
  for (const call of state.calls) {
    let response: Record<string, unknown>;
    try {
      response = toolResponse(await executor(call.name, call.args));
    } catch (error) {
      response = { error: shortError(error) };
    }
    responses.push({
      type: "function_result",
      name: call.name,
      ...(call.id ? { call_id: call.id } : {}),
      result: [{ type: "text", text: JSON.stringify(response) }],
    });
  }
  return { action: "continue", rounds: state.rounds + 1, responses };
}

/**
 * Acumula o SSE da Interactions API (stream: true): guarda só o texto dos passos model_output.
 * Eventos: interaction.created → step.start/step.delta/step.stop → interaction.completed.
 */
export class InteractionStreamAccumulator {
  private id: string | null = null;
  private status = "in_progress";
  private usage: InteractionResponse["usage"];
  private readonly stepTypes = new Map<number, string>();
  private readonly texts = new Map<number, string>();
  private readonly calls: FunctionCall[] = [];
  private readonly callKeys = new Set<string>();
  /** Args de functionCall que chegam em pedaços no stream: junta por passo e fecha no fim do passo. */
  private readonly partialCalls = new Map<number, { id: string; name: string; args: string }>();
  /** Passos do modelo por índice (para o histórico da rodada seguinte). */
  private readonly rawSteps = new Map<number, Record<string, any>>();
  private error: string | null = null;

  private addCalls(calls: FunctionCall[]): void {
    for (const call of calls) {
      const key = call.id ?? call.name + "\u0000" + JSON.stringify(call.args);
      if (this.callKeys.has(key)) continue;
      this.callKeys.add(key);
      this.calls.push(call);
    }
  }

  private flushPartial(index: number): void {
    const partial = this.partialCalls.get(index);
    if (!partial) return;
    this.partialCalls.delete(index);
    if (!partial.name) return;
    const raw = partial.args.trim();
    let args: Record<string, unknown> = {};
    if (raw) {
      try {
        const parsed = parseJsonLenient<unknown>(raw);
        args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      } catch {
        return; // args incompletos: a chamada completa vem no evento final
      }
    }
    this.addCalls([{ ...(partial.id ? { id: partial.id } : {}), name: partial.name, args }]);
  }

  push(event: Record<string, any>): void {
    switch (event.event_type) {
      case "interaction.created":
        this.id = event.interaction?.id ?? this.id;
        this.status = event.interaction?.status ?? this.status;
        break;
      case "interaction.status_update":
        this.status = event.status ?? this.status;
        break;
      case "step.start": {
        this.stepTypes.set(event.index, event.step?.type);
        const step = event.step ?? {};
        if (typeof step.type === "string") this.rawSteps.set(event.index, { ...step });
        if (step.type === "function_call" || step.type === "functionCall") {
          // Passo de chamada: id e nome chegam no start; os arguments vêm em pedaços nos deltas.
          const current = this.partialCalls.get(event.index) ?? { id: "", name: "", args: "" };
          if (typeof step.id === "string" && step.id) current.id = step.id;
          if (typeof step.name === "string" && step.name) current.name = step.name;
          if (typeof step.arguments === "string") current.args += step.arguments;
          this.partialCalls.set(event.index, current);
        } else {
          this.addCalls(collectFunctionCalls(step));
        }
        break;
      }
      case "step.delta": {
        const type = this.stepTypes.get(event.index);
        const delta = event.delta;
        const raw = this.rawSteps.get(event.index);
        if (delta?.type === "thought_signature" && typeof delta.signature === "string") {
          if (raw) raw.signature = (typeof raw.signature === "string" ? raw.signature : "") + delta.signature;
        } else if (delta?.type === "thought_summary") {
          if (raw) {
            const items = Array.isArray(delta.content) ? delta.content : delta.content ? [delta.content] : [];
            raw.summary = [...(Array.isArray(raw.summary) ? raw.summary : []), ...items];
          }
        } else if (delta?.type === "arguments_delta" && typeof delta.arguments === "string") {
          // Arguments da chamada em pedaços de JSON (formato atual do stream): junta e fecha no step.stop.
          const current = this.partialCalls.get(event.index) ?? { id: "", name: "", args: "" };
          current.args += delta.arguments;
          this.partialCalls.set(event.index, current);
        } else if (delta?.type === "text" && typeof delta.text === "string" && (type === "model_output" || type === undefined)) {
          this.texts.set(event.index, (this.texts.get(event.index) ?? "") + delta.text);
        } else if (delta?.type === "text" && typeof delta.text === "string" && (type === "function_call" || type === "functionCall")) {
          // Arguments da chamada vêm em pedaços de texto: junta antes de interpretar.
          const current = this.partialCalls.get(event.index) ?? { id: "", name: "", args: "" };
          current.args += delta.text;
          this.partialCalls.set(event.index, current);
        } else if (delta?.type === "function_call" || delta?.type === "functionCall" || delta?.functionCall || delta?.function_call) {
          const part = delta.functionCall ?? delta.function_call ?? delta;
          const raw = part.args ?? part.arguments ?? {};
          const current = this.partialCalls.get(event.index) ?? { id: "", name: "", args: "" };
          if (typeof part.id === "string" && part.id) current.id = part.id;
          current.name = typeof part.name === "string" && part.name ? part.name : current.name;
          current.args += typeof raw === "string" ? raw : JSON.stringify(raw);
          this.partialCalls.set(event.index, current);
        }
        break;
      }
      case "step.stop":
        this.flushPartial(event.index);
        this.addCalls(collectFunctionCalls(event.step));
        break;
      case "interaction.completed":
        this.id = event.interaction?.id ?? this.id;
        this.status = event.interaction?.status ?? "completed";
        this.usage = event.interaction?.usage;
        this.addCalls(collectFunctionCalls(event.interaction));
        break;
      case "error":
        this.status = "failed";
        this.error = event.error?.message ?? "stream error";
        break;
    }
  }

  get finished(): boolean {
    return DONE_STATUSES.has(this.status) || FAILED_STATUSES.has(this.status) || this.status === TOOL_STATUS;
  }

  get errorMessage(): string | null {
    return this.error;
  }

  result(): InteractionResult {
    for (const index of [...this.partialCalls.keys()]) this.flushPartial(index);
    const text = [...this.texts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, t]) => t)
      .filter((t) => t.length > 0)
      .join("\n\n")
      .trim();
    return {
      id: this.id,
      status: this.status,
      text,
      usage: {
        inputTokens: this.usage?.total_input_tokens ?? null,
        outputTokens: this.usage?.total_output_tokens ?? null,
        thoughtTokens: this.usage?.total_thought_tokens ?? null,
      },
      calls: [...this.calls],
      steps: this.modelSteps(),
    };
  }

  /** Passos do modelo na ordem, como itens de input: thought, function_call (arguments em objeto), model_output. */
  private modelSteps(): ModelStep[] {
    const out: ModelStep[] = [];
    const callsById = new Map(this.calls.filter((c) => c.id).map((c) => [c.id as string, c]));
    for (const index of [...this.rawSteps.keys()].sort((a, b) => a - b)) {
      const raw = this.rawSteps.get(index)!;
      if (raw.type === "thought") {
        const step: ModelStep = { type: "thought" };
        if (typeof raw.signature === "string" && raw.signature) step.signature = raw.signature;
        if (Array.isArray(raw.summary) && raw.summary.length > 0) step.summary = raw.summary;
        if (step.signature || step.summary) out.push(step);
      } else if (raw.type === "function_call" || raw.type === "functionCall") {
        const call = typeof raw.id === "string" ? callsById.get(raw.id) : undefined;
        const name = call?.name ?? raw.name;
        if (typeof name !== "string" || !name) continue;
        out.push({
          type: "function_call",
          ...(typeof raw.id === "string" && raw.id ? { id: raw.id } : {}),
          name,
          arguments: call?.args ?? parseArgs(raw.arguments),
        });
      } else if (raw.type === "model_output") {
        const text = this.texts.get(index) ?? "";
        if (text) out.push({ type: "model_output", content: [{ type: "text", text }] });
      }
    }
    return out;
  }
}

/** Alimenta o acumulador com um bloco SSE ("event: …\ndata: {…}"). */
export function feedSseBlock(block: string, acc: InteractionStreamAccumulator): void {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data || data === "[DONE]") return;
  acc.push(parseJsonLenient<Record<string, unknown>>(data));
}

async function readChunkWithTimeout(
  reader: ReadableStreamDefaultReader<string>,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<string>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GeminiError("interactions.stream: idle timeout", 504, true)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type LensInput = Array<{ type: "text"; text: string }>;
export type ThinkingLevel = "low" | "medium" | "high";

/**
 * Chamada da Interactions API em stream, com system_instruction e input da lente.
 * Roteia para o Vertex AI (aiplatform.googleapis.com) ou Google AI Studio.
 */
/** Um stream da Interactions API: manda o pedido e acumula o SSE até o fim do stream. */
async function streamInteraction(
  url: string,
  authHeaders: Record<string, string>,
  request: Record<string, unknown>,
): Promise<InteractionResult> {
  const startAbort = new AbortController();
  const startTimer = setTimeout(() => startAbort.abort(new GeminiError("interactions.stream: start timeout", 504, true)), STREAM_START_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...authHeaders,
      },
      body: JSON.stringify(request),
      signal: startAbort.signal,
    });
  } finally {
    clearTimeout(startTimer);
  }
  if (!res.ok) await fail(res, "interactions.stream");
  if (!res.body) throw new GeminiError("interactions.stream: empty body", 502, true);

  const acc = new InteractionStreamAccumulator();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await readChunkWithTimeout(reader, STREAM_IDLE_TIMEOUT_MS);
      if (value) buffer += value;
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        feedSseBlock(buffer.slice(0, match.index), acc);
        buffer = buffer.slice(match.index + match[0].length);
      }
      if (done) break;
    }
    if (buffer.trim()) feedSseBlock(buffer, acc);
  } finally {
    reader.releaseLock();
    await res.body.cancel().catch(() => undefined);
  }
  const result = acc.result();
  if (acc.errorMessage) throw new GeminiError("interactions.stream: " + acc.errorMessage, 502, true);
  if (!acc.finished) throw new GeminiError("interactions.stream: ended before completion (status " + result.status + ")", 502, true);
  if (result.status === "incomplete") throw new GeminiError("interactions.stream: output truncated", 422, false);
  if (FAILED_STATUSES.has(result.status)) throw new GeminiError("interactions.stream: status " + result.status, 502, result.status === "failed");
  return result;
}

export type GenerateOptions = {
  /** Ferramentas que o modelo pode chamar (function calling). */
  tools?: ToolDeclaration[];
  /** Executor injetado das chamadas (o gemini.ts não conhece env). */
  executor?: ToolExecutor;
};

/** Erro de cota do provedor: única condição que troca para a reserva (AI Studio). */
const QUOTA_ERROR = /HTTP 429|RESOURCE_EXHAUSTED|resource exhausted/i;

function isQuotaError(error: unknown): boolean {
  return QUOTA_ERROR.test(error instanceof Error ? error.message : String(error));
}

/**
 * Chamada da Interactions API em stream, com system_instruction e input da lente.
 * Roteia para o Vertex AI (aiplatform.googleapis.com) ou Google AI Studio.
 *
 * Com `tools` + `executor`, o laço de function calling: o modelo pede ferramentas (requires_action), cada
 * chamada roda no executor e a rodada seguinte manda o histórico inteiro (input original como `user_input`,
 * passos do modelo e itens `function_result` com `call_id`), até o modelo escrever. Sem estado no Google
 * (store:false), então sem `previous_interaction_id`. Sem ferramentas nada muda.
 */
export async function generate(
  cfg: Config,
  model: string,
  systemInstruction: string,
  input: LensInput,
  schema?: Record<string, unknown>,
  thinkingLevel: ThinkingLevel = "low",
  opts: GenerateOptions = {},
): Promise<InteractionResult> {
  return traceModel(model, async () => {
    /**
     * Uma tentativa inteira num provedor: monta o pedido (modelo normalizado pelo provedor), autentica com as
     * credenciais do provedor e roda o laço de ferramentas. Interação começada na Vertex nunca continua no AI Studio.
     */
    const attempt = async (provider: Config): Promise<InteractionResult> => {
      const isVertex = provider.base.includes("aiplatform.googleapis.com") || provider.base.includes("google-vertex-ai");
      const normalizedModel = isVertex ? model.replace(/^models\//, "") : model;

      const request: Record<string, unknown> = {
        model: normalizedModel,
        input,
        generation_config: { max_output_tokens: 65536, thinking_level: thinkingLevel },
        stream: true,
        // Dado de paciente: a interação não fica guardada no Google (igual ao atalho ConsultaSOAP).
        store: false,
      };
      if (systemInstruction) request.system_instruction = systemInstruction;
      if (schema) {
        request.response_format = { type: "text", mime_type: "application/json", schema: sanitizeSchema(schema) };
      }
      if (opts.tools && opts.tools.length > 0) request.tools = functionDeclarations(opts.tools);

      let interactionsUrl: string;
      if (provider.base.includes("aiplatform.googleapis.com")) {
        interactionsUrl = `${provider.base.replace(/\/+$/, "")}/v1beta1/projects/${provider.projectId || "zerozero44"}/locations/global/interactions`;
      } else if (provider.base.includes("gateway.ai.cloudflare.com")) {
        interactionsUrl = `${provider.base.replace(/\/+$/, "")}/interactions`;
      } else {
        interactionsUrl = `${provider.base.replace(/\/+$/, "")}/v1beta/interactions`;
      }

      const authHeaders = await getAuthHeaders(provider);

      // Rodadas de ferramenta: cada requires_action executa as chamadas e manda de novo o histórico inteiro.
      // Com store:false o Google não guarda a interação (o id vem vazio) e previous_interaction_id não vale:
      // o histórico é o input original + os passos do modelo (thought com signature, function_call) + os function_result.
      const texts: string[] = [];
      const history: Array<Record<string, unknown>> = [{ type: "user_input", content: input }];
      let current = request;
      let rounds = 0;
      for (;;) {
        const result = await streamInteraction(interactionsUrl, authHeaders, current);
        if (result.text) texts.push(result.text);
        const decision = await decideToolStep({ status: result.status, calls: result.calls, rounds }, opts.executor);
        if (decision.action === "continue") {
          rounds = decision.rounds;
          history.push(...result.steps, ...decision.responses);
          current = { ...request, input: [...history] };
          continue;
        }
        // Teto de rodadas (ou estado de ferramenta sem como continuar): termina com o que já veio.
        const text = texts.filter((t) => t.length > 0).pop() ?? "";
        if (result.status === TOOL_STATUS) return { ...result, text };
        if (!result.text) throw new GeminiError("interactions.stream: model returned no text", 502, true);
        return { ...result, text };
      }
    };

    try {
      return await attempt(cfg);
    } catch (error) {
      // Única exceção de fallback: cota esgotada no principal recomeça do zero na reserva.
      if (!cfg.reserve || !isQuotaError(error)) throw error;
      console.error("vertex indisponível (429); usando o AI Studio como reserva");
      return attempt(cfg.reserve);
    }
  });
}
