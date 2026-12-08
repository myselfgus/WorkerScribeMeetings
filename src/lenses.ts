import { traceAgent } from "./tracing";
/**
 * Agents do Scribe: cada um é um sub-agent (facet) do ScribeAgent do paciente, com
 * armazenamento próprio e uma única responsabilidade. Todos recebem a mesma fonte
 * (o texto da consulta, lido do snapshot no R2) e são disparados ao mesmo tempo pelo
 * workflow. Cada um devolve o texto gerado.
 */
import { Agent } from "agents";
import { type Env, type LensCall, type LensResult } from "./contracts";
import { generate, type LensInput, type ThinkingLevel, type ToolDeclaration } from "./gemini";
import { LCC_TOOLS, callLccTool } from "./lcc";
import { validateClassification } from "./grounding";
import { geminiConfig, parseJson } from "./model";
import {
  DOCUMENT_SEPARATOR,
  NOTE_END,
  NOT_APPLICABLE,
  derivativeScope,
  derivatives,
  grounding,
  prompts,
  schemas,
} from "./prompts";

/** Remove a sintaxe de marcação e mantém a estrutura: o documento sai como texto puro. */
export function plainText(md: string): string {
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) return null;
      let l = line.replace(/^(\s*)#{1,6}\s+/, "$1");
      l = l.replace(/^(\s*)[-*+]\s+/, "$1");
      l = l.replace(/^(\s*)>\s?/, "$1");
      l = l.replace(/\*\*(.+?)\*\*/g, "$1");
      l = l.replace(/(^|[^*\w])\*(?!\s)([^*]+?)(?<!\s)\*(?!\w)/g, "$1$2");
      l = l.replace(/`+/g, "");
      l = l.replace(/\[\s*CONFIRMAR\s*\]/gi, "________");
      return l.replace(/\s+$/, "");
    })
    .filter((l): l is string => l !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Tira as cercas ``` que o modelo às vezes põe em volta da resposta (igual ao atalho). */
export function stripFences(text: string): string {
  let t = text.trim();
  if (t.startsWith("```")) {
    t = t.includes("\n") ? t.slice(t.indexOf("\n") + 1) : "";
    if (t.trimEnd().endsWith("```")) t = t.trimEnd().slice(0, -3);
  }
  return t.trim();
}

/** Resposta "não se aplica" do agent, tolerando pontuação ou espaços em volta. */
export function isNotApplicable(text: string): boolean {
  return stripFences(text).toUpperCase().replace(/[^A-Z_]/g, "") === NOT_APPLICABLE;
}

/** Documentos de uma resposta de agent derivado (vazio quando não se aplica). */
export function splitDocuments(text: string): string[] {
  if (isNotApplicable(text)) return [];
  return text
    .split(new RegExp("^\\s*" + DOCUMENT_SEPARATOR + "\\s*$", "m"))
    .map((d) => d.trim())
    .filter((d) => d.length > 0 && !isNotApplicable(d));
}

/** A seção final da nota, tolerando travessão, meia-risca ou hífen no título. */
const NOTE_END_RE = new RegExp(NOTE_END.replace(/—/g, "[—–-]"));

export function thinkingLevel(env: Pick<Env, "GEMINI_THINKING_LEVEL">): ThinkingLevel {
  const v = env.GEMINI_THINKING_LEVEL;
  return v === "low" || v === "high" ? v : "medium";
}

const ASK = "Gere a saída desta consulta conforme as instruções do sistema. Responda somente com o texto pedido.";

/**
 * Ferramentas do LCC nos agentes que escrevem a nota e os documentos. `lcc_verificar_documento` fica fora:
 * conferir texto pronto é do MCP, não do agente (não há conferência depois de escrever).
 */
export const LCC_AGENT_TOOLS: ToolDeclaration[] = LCC_TOOLS.filter((t) => t.name !== "lcc_verificar_documento");

/** Instrução de consulta ao LCC (function calling): só diante de dúvida sobre termo técnico. */
export const LCC_CONSULTA =
  "Quando tiver dúvida sobre um termo técnico — nome de medicamento, dose ou posologia de referência, CID, termo técnico, palavra que a transcrição pode ter distorcido — consulte o LCC com as ferramentas antes de escrever e escreva com a grafia e os códigos oficiais. O que está claro na fala não precisa de consulta. Doses e posologias ditas na consulta nunca são trocadas pelas de referência. Nada da consulta ao LCC (ferramentas, resultados, rodadas) aparece no texto do documento.";

abstract class Lens extends Agent<Env> {
  protected abstract prompt(call: LensCall): string;
  protected schema(): Record<string, unknown> | undefined { return undefined; }
  /** Ferramentas que o modelo pode consultar antes de escrever (nenhuma por padrão). */
  protected tools(): ToolDeclaration[] | undefined { return undefined; }
  protected check(text: string): string { return text; }

  async run(call: LensCall & { tracePatientId?: string }): Promise<LensResult> {
    return traceAgent(this.constructor.name, (call.tracePatientId ?? this.name) + ":" + this.name, call.runId, "run", async () => {
      let systemInstruction = grounding;
      const data = call.context.trim() ? "DADOS ADICIONAIS:\n" + call.context.trim() : "";

      // A fonte é sempre o texto da consulta (transcrição/snapshot) lido do R2.
      const o = await this.env.BUCKET.get(call.source.key);
      if (!o) throw new Error("Input snapshot missing");
      const transcriptText = await o.text();
      const material = ["Transcrição da consulta:\n\n" + transcriptText, data, ASK].filter(Boolean).join("\n\n");
      const input: LensInput = [{ type: "text", text: material }];
      // Como no atalho: as instruções do agent vão no system_instruction; o input é a consulta.
      systemInstruction += "\n\n" + this.prompt(call);

      // LCC como consulta: o modelo chama as ferramentas quando tem dúvida sobre um termo, antes de escrever.
      const tools = this.tools();
      const opts = tools
        ? { tools, executor: (name: string, args: Record<string, unknown>) => callLccTool(this.env, name, args) }
        : undefined;
      if (tools) systemInstruction += "\n\n" + LCC_CONSULTA;

      const cfg = await geminiConfig(this.env);
      const r = await generate(cfg, this.env.GEMINI_MODEL, systemInstruction, input, this.schema(), thinkingLevel(this.env), opts);
      const text = this.check(r.text);

      const sql = this.ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS lens_runs (run_id TEXT, at TEXT, interaction_id TEXT, input_tokens INTEGER, output_tokens INTEGER, chars INTEGER)");
      sql.exec("INSERT INTO lens_runs VALUES (?, ?, ?, ?, ?, ?)", call.runId ?? null, new Date().toISOString(), r.id, r.usage.inputTokens, r.usage.outputTokens, text.length);
      return {
        text,
        model: this.env.GEMINI_MODEL,
        interactionId: r.id,
        usage: { ...r.usage },
      };
    });
  }
}

export class ClassificationLens extends Lens {
  protected prompt() { return prompts.classification; }
  protected schema() { return schemas.classification.schema as Record<string, unknown>; }
  protected check(text: string) {
    return JSON.stringify(validateClassification(parseJson(text)), null, 2);
  }
}

/** Nota SOAP com BIRP/DAP e EEM (prompt do atalho ConsultaSOAP). */
export class NotaLens extends Lens {
  protected prompt() { return prompts.nota; }
  protected tools() { return LCC_AGENT_TOOLS; }
  protected check(text: string) {
    const t = stripFences(text);
    // Sem a última seção a nota veio cortada: erro comum → o workflow gera de novo.
    if (!NOTE_END_RE.test(t)) throw new Error("nota incompleta: sem a seção " + NOTE_END);
    return t;
  }
}

/** Uma instância por tipo de documento (prescricao, atestado, laudo...). */
export class DerivativeLens extends Lens {
  protected tools() { return LCC_AGENT_TOOLS; }
  protected prompt(call: LensCall) {
    const p = call.type ? derivatives[call.type] : undefined;
    if (!p || !call.type) throw new Error("Unknown derivative type");
    return derivativeScope(call.type) + "\n\n" + p;
  }
  protected check(text: string) {
    if (isNotApplicable(text)) return NOT_APPLICABLE;
    const docs = splitDocuments(stripFences(text)).map(plainText);
    return docs.length ? docs.join("\n" + DOCUMENT_SEPARATOR + "\n") : NOT_APPLICABLE;
  }
}

// Facet lookup uses constructor.name and must match the exported class name.
Object.defineProperty(ClassificationLens, "name", { value: "ClassificationLens", configurable: true });
Object.defineProperty(NotaLens, "name", { value: "NotaLens", configurable: true });
Object.defineProperty(DerivativeLens, "name", { value: "DerivativeLens", configurable: true });
