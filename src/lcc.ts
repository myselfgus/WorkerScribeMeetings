/**
 * Conexão do WSM com o LCC (LinguisticClinicalCorpus) — binding `LCC` → worker `lcc`, entrypoint `LccRPC`.
 * O LCC é a consulta terminológica oficial: CID-10, medicamentos Anvisa, princípios ativos (DCB),
 * posologia (PCDT), interações, normas de prescrição (Portaria 344/RDC), protocolos e referência linguística.
 *
 * O LCC é CONSULTA, não repertório pronto: as consultas viram ferramentas (function calling) dos agentes
 * da nota e dos documentos. Diante de um termo técnico duvidoso — medicamento, dose/posologia de referência,
 * CID, termo técnico, palavra que a transcrição pode ter distorcido — o próprio modelo chama a ferramenta
 * antes de escrever. Nada disso entra no texto do documento.
 */
import type { Env } from "./contracts";

export type LccVerdict = "resolved" | "not_found" | "manual_review_required" | "operational_error";
export interface LccEnvelope { verdict: LccVerdict; domain: string; query: unknown; value?: unknown; results?: unknown[]; candidates?: unknown[]; reason?: string }

export interface LccRpc {
  status(): Promise<Record<string, unknown>>;
  cidVerificar(code: string): Promise<LccEnvelope>;
  cidBuscar(query: string, limit?: number): Promise<LccEnvelope>;
  medicamentoVerificar(nome: string): Promise<LccEnvelope>;
  medicamentoBuscar(query: string, limit?: number): Promise<LccEnvelope>;
  principioAtivo(nome: string): Promise<LccEnvelope>;
  posologiaGet(a: { principio: string; cid?: string; populacao?: string }): Promise<LccEnvelope>;
  posologiaConferir(a: { principio: string; dose_mg_dia: number; cid?: string; populacao?: string }): Promise<LccEnvelope>;
  interacoesGet(a: { principio: string; com?: string }): Promise<LccEnvelope>;
  interacoesPares(principios: string[]): Promise<LccEnvelope>;
  normasGet(a: { principio?: string; lista?: string; tipo_receita?: string }): Promise<LccEnvelope>;
  normasProduto(nome: string): Promise<LccEnvelope>;
  protocolosGet(a: { cid?: string; condicao?: string; principio?: string }): Promise<LccEnvelope>;
  verificarDocumento(texto: string, patientId?: string): Promise<{ itens: Array<Record<string, unknown> & { tipo: string; valor: string; texto_literal: string; verdict: LccVerdict }>; resumo: Record<string, number>; modelo_extracao: string; erro_modelo?: string }>;
  perguntar(pergunta: string, patientId?: string, sessionId?: string): Promise<Record<string, unknown>>;
  linguistica(method: string, args?: Record<string, unknown>): Promise<LccEnvelope>;
}

export function lcc(env: Env): LccRpc | null {
  const b = (env as unknown as { LCC?: unknown }).LCC;
  return b ? (b as LccRpc) : null;
}

/** Ferramentas MCP do WSM que consultam o LCC. */
export const LCC_TOOLS = [
  { name: "lcc_cid_verificar", description: "LCC: CID-10 oficial de um código (ex.: F32.1), com descrição.", inputSchema: { type: "object", required: ["code"], properties: { code: { type: "string" } } } },
  { name: "lcc_cid_buscar", description: "LCC: CID-10 por descrição ou termo clínico.", inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string" }, limit: { type: "number" } } } },
  { name: "lcc_medicamento_verificar", description: "LCC: medicamento pelo nome comercial na base Anvisa.", inputSchema: { type: "object", required: ["nome"], properties: { nome: { type: "string" } } } },
  { name: "lcc_principio_ativo", description: "LCC: princípio ativo (DCB), produtos e controle especial.", inputSchema: { type: "object", required: ["nome"], properties: { nome: { type: "string" } } } },
  { name: "lcc_posologia", description: "LCC: regimes posológicos de referência (PCDT) de um princípio ativo.", inputSchema: { type: "object", required: ["principio"], properties: { principio: { type: "string" }, cid: { type: "string" }, populacao: { type: "string" } } } },
  { name: "lcc_posologia_conferir", description: "LCC: regimes de referência que cobrem uma dose diária em mg/dia.", inputSchema: { type: "object", required: ["principio", "dose_mg_dia"], properties: { principio: { type: "string" }, dose_mg_dia: { type: "number" }, cid: { type: "string" }, populacao: { type: "string" } } } },
  { name: "lcc_interacoes", description: "LCC: interações de um princípio ativo (ou entre vários com `principios`).", inputSchema: { type: "object", properties: { principio: { type: "string" }, com: { type: "string" }, principios: { type: "array", items: { type: "string" } } } } },
  { name: "lcc_normas_prescricao", description: "LCC: lista de controle especial, tipo de receita e regras (Portaria 344/RDC).", inputSchema: { type: "object", properties: { principio: { type: "string" }, produto: { type: "string" }, lista: { type: "string" }, tipo_receita: { type: "string" } } } },
  { name: "lcc_protocolos", description: "LCC: fármacos preconizados em PCDT por CID/condição/princípio.", inputSchema: { type: "object", properties: { cid: { type: "string" }, condicao: { type: "string" }, principio: { type: "string" } } } },
  { name: "lcc_verificar_documento", description: "LCC: menções (CID, medicamentos, princípios, doses) de um texto, com o que a base sabe de cada uma.", inputSchema: { type: "object", required: ["texto"], properties: { texto: { type: "string" }, patientId: { type: "string" } } } },
  { name: "lcc_perguntar", description: "LCC: pergunta livre respondida só com a base; com patientId usa a memória do paciente.", inputSchema: { type: "object", required: ["pergunta"], properties: { pergunta: { type: "string" }, patientId: { type: "string" } } } },
];

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Executa uma ferramenta LCC pelo nome e pelos argumentos que o modelo mandou. */
export async function callLccTool(env: Env, name: string, a: Record<string, unknown>): Promise<unknown> {
  const p = lcc(env);
  if (!p) throw new Error("Binding LCC ausente");
  const need = (k: string) => { const v = str(a[k]); if (!v) throw new Error(`Parâmetro obrigatório: ${k}`); return v; };
  switch (name) {
    case "lcc_cid_verificar": return p.cidVerificar(need("code"));
    case "lcc_cid_buscar": return p.cidBuscar(need("query"), typeof a.limit === "number" ? a.limit : undefined);
    case "lcc_medicamento_verificar": return p.medicamentoVerificar(need("nome"));
    case "lcc_principio_ativo": return p.principioAtivo(need("nome"));
    case "lcc_posologia": return p.posologiaGet({ principio: need("principio"), cid: str(a.cid), populacao: str(a.populacao) });
    case "lcc_posologia_conferir": {
      const dose = Number(a.dose_mg_dia);
      if (!Number.isFinite(dose) || dose <= 0) throw new Error("dose_mg_dia deve ser número positivo");
      return p.posologiaConferir({ principio: need("principio"), dose_mg_dia: dose, cid: str(a.cid), populacao: str(a.populacao) });
    }
    case "lcc_interacoes":
      return Array.isArray(a.principios) && a.principios.length > 1 ? p.interacoesPares(a.principios.map(String)) : p.interacoesGet({ principio: need("principio"), com: str(a.com) });
    case "lcc_normas_prescricao":
      return str(a.produto) ? p.normasProduto(str(a.produto)!) : p.normasGet({ principio: str(a.principio), lista: str(a.lista), tipo_receita: str(a.tipo_receita) });
    case "lcc_protocolos": return p.protocolosGet({ cid: str(a.cid), condicao: str(a.condicao), principio: str(a.principio) });
    case "lcc_verificar_documento": return p.verificarDocumento(need("texto"), str(a.patientId));
    case "lcc_perguntar": return p.perguntar(need("pergunta"), str(a.patientId));
    default: throw new Error(`Ferramenta LCC desconhecida: ${name}`);
  }
}
