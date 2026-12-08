/**
 * Quais documentos aconteceram na consulta: uma pergunta de sim/não por tipo de documento ao Clef
 * (@cf/cloudflare/clef, modelo de decisão do Workers AI, janela de 64K tokens). O Clef não escreve:
 * devolve a probabilidade de cada resposta. Só os tipos com probabilidade >= LIMIAR vão para o Gemini
 * escrever. O limiar é baixo de propósito: um documento a mais custa uma chamada (e o agente ainda pode
 * responder NAO_SE_APLICA); um documento perdido é pior.
 */
import type { Env } from "./contracts";
import { derivativeCriteria, derivativeTitles } from "./prompts";

export const LIMIAR = 0.3;

/** Transcrição muito longa: começo + fim (receitas, ajustes e retorno costumam estar no fim). */
const MAX_ESTADO = 150_000;
const INICIO = 30_000;

export function recortar(transcricao: string): string {
  if (transcricao.length <= MAX_ESTADO) return transcricao;
  return transcricao.slice(0, INICIO) + "\n\n[…]\n\n" + transcricao.slice(-(MAX_ESTADO - INICIO));
}

export type Decisao = { probabilidades: Record<string, number>; escolhidos: string[] };

export async function decidirDocumentos(env: Env, transcricao: string): Promise<Decisao> {
  if (!env.AI) throw new Error("Binding AI ausente");
  const questions: Record<string, { type: "noul"; instructions: string }> = {};
  for (const [tipo, criterio] of Object.entries(derivativeCriteria)) {
    questions[tipo] = {
      type: "noul",
      instructions:
        `Nesta consulta houve ${derivativeTitles[tipo]}? Conta: ${criterio} ` +
        `Hipóteses e cogitações não contam; compromissos ditos pelo médico contam ("semana que vem te dou o relatório").`,
    };
  }
  const r = (await env.AI.run(
    "@cf/cloudflare/clef" as never,
    {
      model: "clef",
      state: "Transcrição integral de uma consulta psiquiátrica (Médico = profissional; Paciente = pessoa atendida):\n\n" + recortar(transcricao),
      questions,
    } as never,
  )) as unknown as { answers?: Record<string, { noul?: number }> };
  if (!r?.answers) throw new Error("Clef sem respostas");
  const probabilidades: Record<string, number> = {};
  for (const tipo of Object.keys(derivativeCriteria)) probabilidades[tipo] = Math.round((r.answers[tipo]?.noul ?? 0) * 1000) / 1000;
  const escolhidos = Object.keys(probabilidades).filter((t) => (probabilidades[t] ?? 0) >= LIMIAR);
  return { probabilidades, escolhidos };
}
