/**
 * Validação do payload de classificação da consulta (tipo de consulta, formato recomendado e sinais com
 * citação). Só isso: relatório de grounding e conferência de texto saíram do WSM.
 */
export type EncounterType = "inicial" | "evolucao" | "retorno" | "intercorrencia";
export type DocumentFormat = "SOAP" | "BIRP";

export interface Evidence {
  citacao: string;
  falante: string;
}

export interface Classification {
  tipo: EncounterType;
  formato_recomendado: DocumentFormat;
  presenca_informantes: boolean;
  sinais: Evidence[];
  confianca: number;
  observacao: string;
}

const ENCOUNTER_TYPES: readonly EncounterType[] = ["inicial", "evolucao", "retorno", "intercorrencia"];
const DOCUMENT_FORMATS: readonly DocumentFormat[] = ["SOAP", "BIRP"];

export function validateEvidenceItem(e: unknown): e is Evidence {
  if (!e || typeof e !== "object") return false;
  const item = e as Record<string, unknown>;
  return (
    typeof item.citacao === "string" &&
    item.citacao.trim().length > 0 &&
    typeof item.falante === "string" &&
    item.falante.trim().length > 0
  );
}

export function validateClassification(value: unknown): Classification {
  if (!value || typeof value !== "object") throw new Error("Invalid classification");
  const x = value as Record<string, unknown>;
  if (
    !ENCOUNTER_TYPES.includes(x.tipo as EncounterType) ||
    !DOCUMENT_FORMATS.includes(x.formato_recomendado as DocumentFormat) ||
    typeof x.presenca_informantes !== "boolean" ||
    !Array.isArray(x.sinais) ||
    x.sinais.some((s) => !validateEvidenceItem(s)) ||
    typeof x.confianca !== "number" ||
    !Number.isFinite(x.confianca) ||
    x.confianca < 0 ||
    x.confianca > 1 ||
    typeof x.observacao !== "string"
  ) {
    throw new Error("Invalid classification");
  }
  return x as unknown as Classification;
}
