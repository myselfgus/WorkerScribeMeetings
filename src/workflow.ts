import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { getAgentByName } from "agents";
import {
  type DocumentRef,
  type Env,
  type Job,
  type LensKind,
  type LensResult,
  type LensUsage,
  type Manifest,
  type Source,
  formatSessionDate,
  locate,
} from "./contracts";
import { consultaAnterior } from "./anterior";
import { type Decisao, decidirDocumentos } from "./decidir";
import { splitDocuments } from "./lenses";
import { finalizeNote } from "./note";
import { derivatives } from "./prompts";
import type { ScribeAgent } from "./scribe-agent";

const IO = { retries: { limit: 5, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;
// Escrita no Gemini: o erro mais comum é 429 (cota por minuto). Seis novas tentativas a partir de 1 min, dobrando
// (1, 2, 4, 8, 16, 32 min): o run atravessa uma janela de cota cheia em vez de falhar em poucos minutos.
const MODEL = { retries: { limit: 6, delay: "1 minute", backoff: "exponential" }, timeout: "30 minutes" } as const;

/** Erros 4xx do Gemini (exceto 408/429), truncamento e erros de posse/validação não melhoram com retry. */
export function terminal(error: unknown): never {
  if (error instanceof NonRetryableError) throw error;
  const m = error instanceof Error ? error.message : String(error);
  if (
    /HTTP 4(?!08|29)\d\d/.test(m) ||
    /Invalid run ID|not owned|Unknown derivative|Unknown lens|Input snapshot missing|output truncated/.test(m)
  ) {
    throw new NonRetryableError(m);
  }
  throw error;
}

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, " ").slice(0, 300);
}

/** Resultado de um agent: o texto, ou o erro depois de esgotadas as tentativas do passo. */
type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
async function settle<T>(p: Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await p };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

/**
 * Transcrição da consulta (o WTM chama o WSM com <consulta>/wtm/transcricao.txt quando ela fica pronta) →
 * o Clef decide quais documentos aconteceram (sim/não por tipo) → o Gemini escreve a nota SOAP e só os
 * documentos escolhidos, cada agente com seu prompt e a consulta anterior no contexto.
 * O LCC é consulta: cada agente chama as ferramentas do LCC (function calling) quando tem dúvida sobre um
 * termo técnico, antes de escrever. Nada da consulta ao LCC entra nos documentos.
 * Os documentos são gravados na pasta da consulta, em wsm/
 * com nomes fixos (nota-soap.md, receitas/receita-N.md, <tipo>.md, manifest.json). Refazer substitui o
 * anterior. A fonte é sempre texto: o snapshot de <consulta>/wsm/input.txt, copiado da transcrição (ou do
 * .txt/.md indicado) no início do run.
 */
export class MeetingWorkflow extends WorkflowEntrypoint<Env, Job> {
  async run(event: WorkflowEvent<Job>, step: WorkflowStep) {
    const job = event.payload;
    locate(job.patientId, job.sourceKey);
    const env = this.env;
    const bucket = env.BUCKET;
    const agent = await getAgentByName<Env, ScribeAgent>(env.ScribeAgent, job.patientId);

    const put = async (name: string, value: string) => {
      const key = job.prefix + name;
      await bucket.put(key, value, {
        httpMetadata: { contentType: name.endsWith(".json") ? "application/json" : "text/markdown; charset=utf-8" },
        customMetadata: { patientId: job.patientId, runId: job.id, sourceETag: job.etag },
      });
      return key;
    };

    try {
      const sessionCtx = await step.do("00 register session", IO, async () => {
        const ctx = await agent.sessionContext(job.id);
        return {
          hasPreviousDocument: ctx.hasPreviousDocument,
          patientName: ctx.patientName,
          formattedDate: ctx.formattedDate,
        };
      });

      // A fonte do run é sempre o snapshot de texto gravado em <consulta>/wsm/input.txt.
      const source: Source = { kind: "text", key: job.snapshotKey ?? job.prefix + "input.txt" };
      const anteriorJson = await step.do("00 consulta anterior", IO, async () =>
        JSON.stringify(await consultaAnterior(bucket, job.patientId, job.session).catch(() => null)),
      );
      const anterior = JSON.parse(anteriorJson) as { sessao: string; fonte: string; texto: string } | null;

      const professionalName = env.PROFESSIONAL_NAME || "Dr. Gustavo Mendes e Silva";
      const professionalCrm = env.PROFESSIONAL_CRM || "CRM 218133/SP";
      const clinicCity = env.CLINIC_CITY || "Jundiaí/SP";
      const contextLines = [
        "CONTEXTO CONHECIDO:",
        "Paciente: " + sessionCtx.patientName,
        "Referência do paciente: " + job.patientId,
        "Data da consulta: " + sessionCtx.formattedDate,
        `Médico responsável: ${professionalName} — ${professionalCrm}`,
        "Cidade: " + clinicCity,
      ];
      if (anterior) {
        contextLines.push(
          "",
          `CONSULTA ANTERIOR (${formatSessionDate(anterior.sessao)}, ${anterior.fonte}) — só para continuidade; não é fato desta consulta:`,
          anterior.texto,
        );
      }
      const context = contextLines.join("\n");

      const runLens = async (kind: LensKind, extra: { context: string; type?: string }): Promise<LensResult> => {
        const r = await agent.lens(job.id, kind, { source, ...extra }).catch(terminal);
        return {
          text: r.text,
          model: r.model,
          interactionId: r.interactionId,
          usage: { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, thoughtTokens: r.usage.thoughtTokens },
        };
      };

      // Quais documentos aconteceram: o Clef lê a transcrição e responde sim/não por tipo. Sem decisão
      // (Clef indisponível), todos os agentes de documento rodam e cada um decide sozinho.
      const types = Object.keys(derivatives);
      const decisao = await step.do("01 decidir documentos (Clef)", IO, async (): Promise<Decisao | { erro: string }> => {
        const o = await bucket.get(source.key);
        if (!o) return { erro: "transcrição ausente" };
        try {
          return await decidirDocumentos(env, await o.text());
        } catch (e) {
          return { erro: message(e) };
        }
      });
      const escolhidos = "escolhidos" in decisao ? decisao.escolhidos.filter((t) => types.includes(t)) : types;

      const [nota, derived] = await Promise.all([
        settle(step.do("02 agent nota soap", MODEL, () => runLens("nota", { context }))),
        Promise.all(
          escolhidos.map(async (type) => ({
            type,
            outcome: await settle(step.do("03 agent " + type, MODEL, () => runLens("derivado", { context, type }))),
          })),
        ),
      ]);

      // Erros de passo (Clef, agente de documento) ficam só no console: nada de aviso no manifest, nos
      // documentos ou no resultado.
      if ("erro" in decisao) console.error("decisão dos documentos (Clef) não feita: " + decisao.erro + " — todos os tipos foram tentados.");
      for (const d of derived) if (!d.outcome.ok) console.error(`documento ${d.type} não gerado: ${d.outcome.error}`);
      // A nota SOAP é obrigatória: sem ela o run falha (e aparece como falha para ser refeito) em vez de concluir sem nota.
      if (!nota.ok) throw new NonRetryableError(("Nota SOAP não gerada: " + nota.error).slice(0, 800));

      // Gravação: nota e um arquivo por documento.
      const finalNote = nota.ok ? finalizeNote(nota.value.text, sessionCtx.formattedDate) : null;
      const notApplicable: string[] = types.filter((t) => !escolhidos.includes(t));
      const pending: Array<{ ordinal: number; type: string; text: string }> = [];
      for (const d of derived) {
        if (!d.outcome.ok) continue;
        const docs = splitDocuments(d.outcome.value.text);
        if (!docs.length) notApplicable.push(d.type);
        for (const text of docs) pending.push({ ordinal: pending.length + 1, type: d.type, text });
      }

      // Refazer substitui: apaga o resultado anterior em wsm/ (menos input.txt e as pastas antigas wsm_<id>/).
      await step.do("02a clear previous", IO, async () => {
        let cursor: string | undefined;
        do {
          const page = await bucket.list({ prefix: job.prefix, cursor, limit: 1000 });
          const stale = page.objects
            .map((o) => o.key)
            .filter((k) => {
              const rel = k.slice(job.prefix.length);
              return rel !== "input.txt" && !rel.startsWith("wsm_");
            });
          if (stale.length) await bucket.delete(stale);
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return true;
      });

      const counts = new Map<string, number>();
      for (const p of pending) counts.set(p.type, (counts.get(p.type) ?? 0) + 1);
      const seen = new Map<string, number>();
      const fileName = (type: string) => {
        const n = (seen.get(type) ?? 0) + 1;
        seen.set(type, n);
        if (type === "prescricao") return `receitas/receita-${n}.md`;
        return (counts.get(type) ?? 0) > 1 ? `${type}-${n}.md` : `${type}.md`;
      };
      const named = pending.map((p) => ({ ...p, file: fileName(p.type) }));

      const [notaKey, , derivativeRefs] = await Promise.all([
        finalNote ? step.do("02 store nota soap", IO, () => put("nota-soap.md", finalNote.note)) : Promise.resolve(null),
        Promise.resolve(null),
        Promise.all(
          named.map((p) =>
            step.do("03 store " + p.file, IO, async () => ({
              type: p.type,
              ordinal: p.ordinal,
              key: await put(p.file, p.text),
            })),
          ),
        ),
      ]);

      const documents: DocumentRef[] = [];
      if (notaKey) documents.push({ type: "nota-soap", key: notaKey, ordinal: 0 });
      for (const r of derivativeRefs) documents.push(r);

      const usage: LensUsage[] = [];
      if (nota.ok) usage.push({ lens: "nota-soap", interactionId: nota.value.interactionId, usage: nota.value.usage });
      for (const d of derived) if (d.outcome.ok) usage.push({ lens: d.type, interactionId: d.outcome.value.interactionId, usage: d.outcome.value.usage });

      const manifestKey = job.prefix + "manifest.json";
      await Promise.all([
        step.do("90 write manifest", IO, async () => {
          const manifest: Manifest = {
            runId: job.id,
            patientId: job.patientId,
            session: job.session,
            sourceKey: job.sourceKey,
            sourceKind: job.sourceKind,
            sourceETag: job.etag,
            model: env.GEMINI_MODEL,
            documents,
            usage,
            ...(finalNote?.patientName ? { patientNameInAudio: finalNote.patientName } : {}),
            notApplicable,
            ...("escolhidos" in decisao ? { decisao } : {}),
            consultaAnterior: anterior ? { sessao: anterior.sessao, fonte: anterior.fonte } : null,
            completedAt: new Date().toISOString(),
          };
          await put("manifest.json", JSON.stringify(manifest, null, 2));
          return true;
        }),
        notaKey
          ? step.do("90 index nota", IO, async () => {
              await agent.indexDocument(job.id, notaKey, "null");
              return true;
            })
          : Promise.resolve(true),
        step.do("90 index documents", IO, async () => {
          await agent.indexDerivatives(job.id, derivativeRefs, notApplicable);
          return true;
        }),
        step.do("90 persist model usage", IO, async () => {
          await agent.persistModelUsage(job.id, usage);
          return true;
        }),
      ]);

      await step.do("99 complete session", IO, async () => {
        await agent.completed(job.id);
        return true;
      });

      return {
        runId: job.id,
        manifestKey,
        documents,
        notApplicable,
        texts: {
          classificacao: null,
          nota: finalNote?.note ?? null,
          documentos: pending.map((p) => ({ type: p.type, ordinal: p.ordinal, text: p.text })),
        },
      };
    } catch (error) {
      const detail = message(error);
      await step
        .do("99 mark session failed", IO, async () => {
          await agent.failed(job.id, detail);
          return true;
        })
        .catch(() => undefined);
      throw error;
    }
  }
}
