import { getAgentByName } from "agents";
import { type Env, knownPatient } from "./contracts";
import type { ScribeAgent } from "./scribe-agent";
import { LCC_TOOLS, callLccTool } from "./lcc";

export class McpJsonRpcError extends Error {
  readonly code: number;

  constructor(
    code: number,
    message: string,
  ) {
    super(message);
    this.name = "McpJsonRpcError";
    this.code = code;
  }
}

const TOOLS = [
  { name: "health", description: "Estado do WSM e modelo.", inputSchema: { type: "object", properties: {} } },
  {
    name: "start",
    description: "Inicia a documentação a partir da transcrição (texto) na pasta da consulta.",
    inputSchema: {
      type: "object",
      required: ["patientId"],
      properties: {
        patientId: { type: "string" },
        patientName: { type: "string" },
        sourceKey: { type: "string" },
        transcriptKey: { type: "string" },
        request: { type: "string" },
        force: { type: "boolean" },
      },
    },
  },
  { name: "status", description: "Estado de um run do paciente.", inputSchema: { type: "object", required: ["patientId", "runId"], properties: { patientId: { type: "string" }, runId: { type: "string" } } } },
  { name: "result", description: "Manifesto e documentos do run, se pronto.", inputSchema: { type: "object", required: ["patientId", "runId"], properties: { patientId: { type: "string" }, runId: { type: "string" } } } },
  { name: "listRuns", description: "Runs recentes do paciente.", inputSchema: { type: "object", required: ["patientId"], properties: { patientId: { type: "string" } } } },
  { name: "consult", description: "Consulta documental, sem iniciar workflow.", inputSchema: { type: "object", required: ["patientId", "message"], properties: { patientId: { type: "string" }, message: { type: "string" }, runId: { type: "string" } } } },
  ...LCC_TOOLS,
];

function requireString(args: Record<string, unknown>, field: string): string {
  const val = args[field];
  if (typeof val !== "string" || !val.trim()) {
    throw new McpJsonRpcError(-32602, `Invalid or missing required parameter: ${field}`);
  }
  return val;
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ba.byteLength; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

async function resolveMcpToken(env: Env): Promise<string | null> {
  if (!env.WSM_MCP_TOKEN) return null;
  if (typeof env.WSM_MCP_TOKEN === "string") return env.WSM_MCP_TOKEN.trim() || null;
  if (typeof env.WSM_MCP_TOKEN.get === "function") {
    const secret = await env.WSM_MCP_TOKEN.get().catch(() => "");
    return secret.trim() || null;
  }
  return null;
}

async function checkAuth(request: Request, env: Env): Promise<boolean> {
  const expected = await resolveMcpToken(env);
  if (!expected) return true;
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) return false;
  const provided = auth.slice(7).trim();
  return Boolean(provided) && constantTimeEqual(provided, expected);
}

async function agent(env: Env, id: string) {
  return getAgentByName<Env, ScribeAgent>(env.ScribeAgent, await knownPatient(env, id));
}

export async function callTool(env: Env, name: string, args: Record<string, unknown>) {
  if (name.startsWith("lcc_")) return callLccTool(env, name, args);
  switch (name) {
    case "health":
      return { ok: true, service: "wsm", model: env.GEMINI_MODEL, buckets: ["wai-bucket"] };
    case "start": {
      const pid = requireString(args, "patientId");
      return (await agent(env, pid)).start({
        sourceKey: typeof args.sourceKey === "string" ? args.sourceKey : undefined,
        transcriptKey: typeof args.transcriptKey === "string" ? args.transcriptKey : undefined,
        request: typeof args.request === "string" ? args.request : undefined,
        patientName: typeof args.patientName === "string" ? args.patientName : undefined,
        force: typeof args.force === "boolean" ? args.force : undefined,
      });
    }
    case "status": {
      const pid = requireString(args, "patientId");
      const rid = requireString(args, "runId");
      return (await agent(env, pid)).status(rid);
    }
    case "result": {
      const pid = requireString(args, "patientId");
      const rid = requireString(args, "runId");
      return (await agent(env, pid)).result(rid);
    }
    case "listRuns": {
      const pid = requireString(args, "patientId");
      return (await agent(env, pid)).listRuns();
    }
    case "consult": {
      const pid = requireString(args, "patientId");
      const msg = requireString(args, "message");
      return (await agent(env, pid)).consult(msg, typeof args.runId === "string" ? args.runId : undefined);
    }
    default:
      throw new McpJsonRpcError(-32601, "Unknown tool");
  }
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (!(await checkAuth(request, env))) {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, { status: 401 });
  }
  if (request.method === "GET") return Response.json({ ok: true, service: "wsm", mcp: "/mcp" });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = (await request.json()) as { id?: unknown; method?: string; params?: Record<string, unknown> };
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  const id = body?.id ?? null;
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
  try {
    if (body.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "wsm", version: "0.2.0" } });
    if (body.method === "notifications/initialized" || body.method === "ping") return reply({});
    if (body.method === "tools/list") return reply({ tools: TOOLS });
    if (body.method === "tools/call") {
      const params = body.params ?? {};
      if (typeof params.name !== "string" || !params.name.trim()) {
        throw new McpJsonRpcError(-32602, "Invalid tool name");
      }
      const data = await callTool(env, params.name, (params.arguments as Record<string, unknown>) ?? {});
      return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
    }
    return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  } catch (error) {
    const code = error instanceof McpJsonRpcError ? error.code : -32603;
    return Response.json({ jsonrpc: "2.0", id, error: { code, message: error instanceof Error ? error.message : String(error) } });
  }
}
