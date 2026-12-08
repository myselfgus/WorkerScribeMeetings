import { WorkerEntrypoint } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { ScribeAgent } from "./scribe-agent";
import { type Env, knownPatient } from "./contracts";
import { handleMcp } from "./mcp";
import { handleApi } from "./api";
import { callLccTool, lcc } from "./lcc";

export { ScribeAgent };
export { ClassificationLens, NotaLens, DerivativeLens } from "./lenses";
export { MeetingWorkflow } from "./workflow";

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export class WsmRPC extends WorkerEntrypoint<Env> {
  private async agent(id: string) { return getAgentByName<Env, ScribeAgent>(this.env.ScribeAgent, await knownPatient(this.env, id)); }
  async health() { return { ok: true, service: "wsm", model: this.env.GEMINI_MODEL, buckets: ["wai-bucket"] }; }
  async siblings() {
    const probe = async (name: string, fn: (() => Promise<unknown>) | null) => {
      if (!fn) return { ok: false, error: `binding ${name} ausente` };
      try { return { ok: true, detail: await fn() }; } catch (e) { return { ok: false, error: String(e).slice(0, 300) }; }
    };
    const port = lcc(this.env);
    const l = await probe("LCC", port ? () => port.status() : null);
    return { lcc: l };
  }
  /** Consulta direta ao LCC (mesmas ferramentas do MCP: lcc_*). */
  async lcc(input: { tool: string; args?: Record<string, unknown> }) { return callLccTool(this.env, input.tool, input.args ?? {}); }
  /** sourceKey: transcrição/texto na pasta da consulta. transcriptKey continua aceito. */
  async start(input: {
    patientId: string;
    patientName?: string;
    sourceKey?: string;
    transcriptKey?: string;
    request?: string;
    force?: boolean;
  }) {
    return (await this.agent(input.patientId)).start(input);
  }
  async status(input: { patientId: string; runId: string }) { return (await this.agent(input.patientId)).status(input.runId); }
  async result(input: { patientId: string; runId: string }) { return (await this.agent(input.patientId)).result(input.runId); }
  async listRuns(input: { patientId: string }) { return (await this.agent(input.patientId)).listRuns(); }
  async consult(input: { patientId: string; message: string; runId?: string }) { return (await this.agent(input.patientId)).consult(input.message, input.runId); }
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname === "/mcp/") return handleMcp(request, env);
    if (url.pathname === "/app" || url.pathname === "/app/" || url.pathname === "/app/index.html") {
      const to = new URL("/", request.url);
      to.search = url.search;
      return Response.redirect(to.toString(), 302);
    }
    if (url.pathname.startsWith("/api/")) return withSecurityHeaders(await handleApi(request, env));
    if (!env.ASSETS) return new Response("Static assets binding not found", { status: 500, headers: SECURITY_HEADERS });
    let res = await env.ASSETS.fetch(request);
    if (res.status === 404 && !url.pathname.includes(".")) {
      res = await env.ASSETS.fetch(new Request(new URL("/", request.url), request));
    }
    return withSecurityHeaders(res);
  },
};
