import { traceAgent, traceTool } from "./tracing";
import { Agent } from "agents";
import {
  type Env,
  type Job,
  type LensCall,
  type LensKind,
  type LensResult,
  type LensUsage,
  type Manifest,
  formatSessionDate,
  locate,
  patientId,
  runId,
} from "./contracts";
import { ClassificationLens, DerivativeLens, NotaLens } from "./lenses";
import { inferText } from "./model";
import { derivatives, grounding, promptSet } from "./prompts";

const MAX_TEXT_BYTES = 5_000_000;

export class ScribeAgent extends Agent<Env> {
  private async job(id: string): Promise<Job> {
    if (!/^wsm_[a-f0-9]{48}$/.test(id)) throw new Error("Invalid run ID");
    const j = await this.ctx.storage.get<Job>("job:" + id);
    if (!j || j.patientId !== this.name) throw new Error("Run not owned by this patient");
    return j;
  }
  private save(job: Job) { return this.ctx.storage.put("job:" + job.id, job); }

  /** Dispara um run a partir da transcrição (ou de um .txt/.md) da pasta da consulta. */
  async start(input: {
    sourceKey?: string;
    transcriptKey?: string;
    request?: string;
    patientName?: string;
    force?: boolean;
  }) {
    return traceAgent("ScribeAgent", this.name, undefined, "start", async () => {
      patientId(this.name);
      const key = input.sourceKey ?? input.transcriptKey;
      const loc = locate(this.name, key);
      const bucket = this.env.BUCKET;
      const head = await bucket.head(key as string);
      if (!head || head.size === 0) throw new Error("Source missing or empty");
      if (head.size > MAX_TEXT_BYTES) throw new Error("Text source larger than 5 MB");

      // Mesma fonte com outros prompts, outro modelo ou outro nível de raciocínio gera outro run.
      const id = await runId(this.name, key as string, head.etag, [promptSet, this.env.GEMINI_MODEL, this.env.GEMINI_THINKING_LEVEL ?? ""].join("|"));
      const existing = await this.ctx.storage.get<Job>("job:" + id);
      const canReuse =
        existing &&
        !input.force &&
        existing.status !== "preparing" &&
        existing.status !== "errored" &&
        existing.status !== "terminated";
      if (canReuse) return this.status(id);

      const attempt = (existing?.attempt ?? 0) + 1;
      const workflowInstanceId = attempt === 1 ? id : `${id}_r${attempt}`;
      // Pasta fixa por consulta: refazer substitui o resultado anterior (ver workflow, etapa "clear previous").
      const prefix = loc.folder + "wsm/";
      const job: Job = {
        id,
        patientId: this.name,
        ...(input.patientName?.trim() ? { patientName: input.patientName.trim().slice(0, 200) } : existing?.patientName ? { patientName: existing.patientName } : {}),
        session: loc.session,
        sourceKey: key as string,
        sourceKind: loc.kind,
        size: head.size,
        etag: head.etag,
        snapshotKey: prefix + "input.txt",
        prefix,
        request: (input.request ?? existing?.request ?? "Gerar a documentação da consulta.").slice(0, 10000),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        status: "preparing",
        attempt,
        workflowInstanceId,
      };
      await this.save(job);
      // Pasta fixa: o manifest anterior sai já no início, para o resultado aparecer como "gerando"
      // até o novo ficar pronto (os documentos antigos são apagados pelo workflow antes de gravar os novos).
      await bucket.delete(prefix + "manifest.json");
      const source = await bucket.get(job.sourceKey, { onlyIf: { etagMatches: job.etag } });
      if (!source || !("body" in source)) throw new Error("Source changed during start");
      const snapshotKey = job.snapshotKey ?? job.prefix + "input.txt";
      await bucket.put(snapshotKey, await source.text(), {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
        customMetadata: { sourceETag: job.etag },
      });
      try {
        await this.env.WSM_WORKFLOW.create({ id: workflowInstanceId, params: job });
      } catch (error) {
        if (!/already|duplicate|exists/i.test(String(error))) throw error;
      }
      await this.save({ ...job, status: "queued" });
      await this.schedule(30, "reconcile", { id });
      return {
        runId: id,
        status: "queued",
        patientId: this.name,
        session: loc.session,
        sourceKind: loc.kind,
        attempt,
        model: this.env.GEMINI_MODEL,
      };
    });
  }

  /** Contexto determinístico da sessão (histórico anterior, nome completo se disponível e data formatada). */
  async sessionContext(id: string): Promise<{
    hasPreviousDocument: boolean;
    patientName: string;
    formattedDate: string;
  }> {
    const j = await this.job(id);
    const docs = await this.ctx.storage.list({ prefix: "document:", limit: 20 });
    let hasPreviousDocument = false;
    for (const key of docs.keys()) {
      if (key !== "document:" + id) {
        hasPreviousDocument = true;
        break;
      }
    }
    let patientName = j.patientName ?? this.name;
    return {
      hasPreviousDocument,
      patientName,
      formattedDate: formatSessionDate(j.session),
    };
  }

  /** Orientação curta a partir da memória do paciente; entra no contexto das lentes documentais. */
  async prepareBrief(id: string): Promise<string> {
    return traceAgent("ScribeAgent", this.name, id, "prepareBrief", async () => {
      const j = await this.job(id);
      const profile = await this.env.MEMORY.getProfile(this.name);
      const recall = await profile
        .recall("Preferências documentais e contexto longitudinal relevante para " + j.session, { responseLength: "medium" })
        .catch(() => ({ answer: "Memória indisponível; use somente a fonte da consulta." }));
      return inferText(
        this.env,
        grounding +
          " Você é o ScribeAgent dedicado ao paciente " +
          this.name +
          ". Produza uma orientação documental curta. Não gere o documento aqui, não invente fatos nem substitua a fonte da consulta por memória.",
        "Pedido: " + j.request + "\nSessão: " + j.session + "\nMemória histórica do próprio Scribe:\n" + (recall.answer ?? "Sem memória anterior."),
      );
    });
  }

  /** Encaminha uma lente ao sub-agent correspondente deste paciente. */
  async lens(id: string, kind: LensKind, call: LensCall): Promise<LensResult> {
    return traceAgent("ScribeAgent", this.name, id, "lens", async () => {
      await this.job(id);
      const full: LensCall & { tracePatientId: string } = { ...call, runId: id, tracePatientId: this.name };
      switch (kind) {
        case "classificacao":
          return traceTool("subagent." + kind, async () => (await this.subAgent(ClassificationLens, "classificacao")).run(full));
        case "nota":
          return traceTool("subagent." + kind, async () => (await this.subAgent(NotaLens, "nota")).run(full));
        case "derivado": {
          if (!call.type || !derivatives[call.type]) throw new Error("Unknown derivative type");
          const type = call.type;
          return traceTool("subagent." + kind, async () => (await this.subAgent(DerivativeLens, type)).run(full));
        }
        default:
          throw new Error("Unknown lens");
      }
    });
  }

  async persistClassification(id: string, classification: string) {
    const j = await this.job(id);
    const value = JSON.parse(classification);
    await this.ctx.storage.put("classification:" + id, value);
    await this.ctx.storage.put("session:" + j.session + ":classification", value);
    return { ok: true };
  }

  async indexDocument(id: string, documentKey: string, classification: string) {
    const j = await this.job(id);
    if (!documentKey.startsWith(j.prefix)) throw new Error("Document outside run");
    await this.ctx.storage.put("document:" + id, {
      key: documentKey,
      classification: JSON.parse(classification),
      indexedAt: new Date().toISOString(),
    });
    return { ok: true };
  }

  async indexDerivatives(
    id: string,
    derivativesList: Array<{ type: string; key: string; ordinal?: number }>,
    notApplicable: string[] = [],
  ) {
    const j = await this.job(id);
    for (const d of derivativesList) if (!d.key.startsWith(j.prefix)) throw new Error("Derivative outside run");
    await this.ctx.storage.put("derivatives:" + id, {
      derivatives: derivativesList,
      notApplicable,
      indexedAt: new Date().toISOString(),
    });
    return { ok: true };
  }

  async persistModelUsage(id: string, usage: LensUsage[]) {
    await this.job(id);
    await this.ctx.storage.put("usage:" + id, usage);
    return { ok: true };
  }

  async completed(id: string) {
    const j = await this.job(id);
    const manifest = await this.env.BUCKET.get(j.prefix + "manifest.json");
    if (!manifest) throw new Error("Manifest missing");
    const m = await manifest.json<Manifest>();
    if (m.patientId !== this.name) throw new Error("Manifest ownership mismatch");
    // Pasta fixa por consulta: o manifest atual pode ser de outra execução (outro texto da mesma consulta).
    if (m.runId !== id) return { ready: false, replacedBy: m.runId, ...(await this.status(id)) };
    await this.save({ ...j, status: "complete", error: undefined, memoryStatus: j.memoryStatus ?? "pending" });
    if (j.memoryStatus !== "complete") await this.schedule(1, "rememberCompletion", { id });
    return { ok: true };
  }

  async failed(id: string, detail: string) {
    const j = await this.job(id);
    if (j.status !== "complete") await this.save({ ...j, status: "errored", error: String(detail).slice(0, 1000) });
    return { ok: true };
  }

  async rememberCompletion({ id }: { id: string }) {
    return traceAgent("ScribeAgent", this.name, id, "rememberCompletion", async () => {
      const j = await this.job(id);
      if (j.memoryStatus === "complete" || j.memoryStatus === "skipped") return;
      try {
        const bucket = this.env.BUCKET;
        const manifest = await (await bucket.get(j.prefix + "manifest.json"))?.json<Manifest>();
        const notaKey = manifest?.documents.find((d) => d.type === "nota-soap")?.key;
        if (!notaKey) {
          // Run sem nota SOAP (o agent da nota falhou): nada a memorizar.
          await this.save({ ...j, status: "complete", memoryStatus: "skipped" });
          return;
        }
        const doc = await bucket.get(notaKey);
        if (!doc) throw new Error("Document missing");
        let note = await this.ctx.storage.get<string>("memory-note:" + id);
        if (!note) {
          note = await inferText(
            this.env,
            grounding +
              " Extraia uma memória documental concisa, com proveniência, fatos explicitamente registrados, pendências e preferências. Não converta hipótese em diagnóstico confirmado. Máximo 1500 palavras.",
            await doc.text(),
          );
          await this.ctx.storage.put("memory-note:" + id, note);
        }
        const p = await this.env.MEMORY.getProfile(this.name);
        await p.deleteSession?.(id).catch(() => undefined);
        await p.remember({
          content: "WSM run " + id + "; sessão " + j.session + "; fonte " + j.sourceKey + "; nota " + notaKey + "\n" + note,
          sessionId: id,
        });
        await this.save({ ...j, status: "complete", memoryStatus: "complete" });
      } catch {
        await this.save({ ...j, status: "complete", memoryStatus: "pending" });
        await this.schedule(300, "rememberCompletion", { id });
      }
    });
  }

  async reconcile({ id }: { id: string }) {
    const j = await this.job(id);
    if (j.status === "complete") return;
    try {
      const wfId = j.workflowInstanceId ?? id;
      const status = await (await this.env.WSM_WORKFLOW.get(wfId)).status();
      if (status.status === "complete" || (await this.env.BUCKET.head(j.prefix + "manifest.json"))) {
        await this.completed(id);
        return;
      }
      const ended = ["errored", "terminated"].includes(status.status);
      await this.save({
        ...j,
        status: status.status,
        ...(ended && !j.error ? { error: String((status as { error?: unknown }).error ?? "workflow " + status.status).slice(0, 1000) } : {}),
      });
      if (!ended) await this.schedule(60, "reconcile", { id });
    } catch {
      await this.schedule(60, "reconcile", { id });
    }
  }

  async status(id: string) {
    const j = await this.job(id);
    const wfId = j.workflowInstanceId ?? id;
    const workflow = await (await this.env.WSM_WORKFLOW.get(wfId)).status().then((s) => s.status).catch(() => j.status);
    return {
      runId: id,
      patientId: this.name,
      session: j.session,
      status: workflow,
      error: j.error ?? null,
      memoryStatus: j.memoryStatus ?? "pending",
      sourceKey: j.sourceKey,
      sourceKind: j.sourceKind,
      attempt: j.attempt ?? 1,
    };
  }

  async result(id: string) {
    const j = await this.job(id);
    const bucket = this.env.BUCKET;
    const o = await bucket.get(j.prefix + "manifest.json");
    if (!o) return { ready: false, ...(await this.status(id)) };
    const m = await o.json<Manifest>();
    if (m.patientId !== this.name) throw new Error("Manifest ownership mismatch");
    // Pasta fixa por consulta: o manifest atual pode ser de outra execução (outro texto da mesma consulta).
    if (m.runId !== id) return { ready: false, replacedBy: m.runId, ...(await this.status(id)) };
    const { bucket: _unusedBucket, ...cleanManifest } = m as unknown as { bucket?: unknown; [key: string]: unknown };
    return {
      ready: true,
      ...cleanManifest,
      prefix: j.prefix,
      documents: await Promise.all(
        m.documents.map(async (d) => {
          if (!d.key.startsWith(j.prefix)) throw new Error("Document outside run");
          return { ...d, text: (await (await bucket.get(d.key))?.text()) ?? "" };
        }),
      ),
    };
  }

  async listRuns() {
    const jobs = await this.ctx.storage.list<Job>({ prefix: "job:", limit: 1000 });
    return [...jobs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map((j) => ({
        runId: j.id,
        session: j.session,
        status: j.status,
        error: j.error ?? null,
        sourceKey: j.sourceKey,
        sourceKind: j.sourceKind,
        attempt: j.attempt ?? 1,
        createdAt: j.createdAt,
      }));
  }

  async consult(message: string, id?: string) {
    return traceAgent("ScribeAgent", this.name, id, "consult", async () => {
      if (typeof message !== "string" || !message.trim() || message.length > 20000) throw new Error("Invalid message");
      const p = await this.env.MEMORY.getProfile(this.name);
      const memory = await p.recall(message, { responseLength: "medium" }).catch(() => ({ answer: "Memória temporariamente indisponível." }));
      const history = (await this.ctx.storage.get<{ role: string; content: string }[]>("conversation")) ?? [];
      const doc = id ? await this.result(id) : null;
      const answer = await inferText(
        this.env,
        grounding + " Você é o ScribeAgent do paciente " + this.name + ". Responda sobre documentação. Não afirme ter iniciado workflow ou alterado arquivos: esta chamada é consultiva.",
        "MEMÓRIA:\n" + (memory.answer ?? "") + "\nCONVERSA RECENTE:\n" + JSON.stringify(history.slice(-6)) + "\nRESULTADO SELECIONADO:\n" + JSON.stringify(doc) + "\nPEDIDO:\n" + message,
      );
      await this.ctx.storage.put("conversation", [...history, { role: "user", content: message }, { role: "assistant", content: answer }].slice(-12));
      return { patientId: this.name, answer, model: this.env.GEMINI_MODEL };
    });
  }
}

// Root facet bootstrap also resolves the agent by its exported class name.
Object.defineProperty(ScribeAgent, "name", { value: "ScribeAgent", configurable: true });
