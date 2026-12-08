import { getAgentByName } from "agents";
import {
  type Env,
  acceptedTranscript,
  locate,
  knownPatient,
} from "./contracts";
import type { ScribeAgent } from "./scribe-agent";

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function errorResponse(status: number, error: string, message: string): Response {
  return json({ error, message }, status);
}

export function derivePatientName(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

const RUN_ID_REGEX = /^wsm_[a-f0-9]{48}$/;

async function listAllPrefixes(bucket: R2Bucket, prefix: string): Promise<string[]> {
  let cursor: string | undefined;
  const prefixes: string[] = [];
  do {
    const list = await bucket.list({ prefix, delimiter: "/", cursor });
    if (list.delimitedPrefixes) {
      prefixes.push(...list.delimitedPrefixes);
    }
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return prefixes;
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  try {
    // GET /api/health
    if (method === "GET" && path === "/api/health") {
      return json({
        ok: true,
        service: "wsm",
        model: env.GEMINI_MODEL,
        buckets: ["wai-bucket"],
      });
    }

    // GET /api/patients
    if (method === "GET" && path === "/api/patients") {
      const prefix = "patients/";
      const prefixes = await listAllPrefixes(env.BUCKET, prefix);

      const patients: Array<{ id: string; name: string }> = [];
      const seen = new Set<string>();

      for (const p of prefixes) {
        const id = p.slice(prefix.length).replace(/\/$/, "");
        if (!id || id.startsWith(".") || id === ".trash" || id === "wsm" || seen.has(id)) {
          continue;
        }
        seen.add(id);
        patients.push({
          id,
          name: derivePatientName(id),
        });
      }

      patients.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      return json(patients);
    }

    // GET /api/sessions?patientId=
    if (method === "GET" && path === "/api/sessions") {
      const pIdParam = url.searchParams.get("patientId");
      if (!pIdParam) {
        return errorResponse(400, "missing_patient_id", "Parameter patientId is required");
      }
      let validPatientId: string;
      try {
        validPatientId = await knownPatient(env, pIdParam);
      } catch (err) {
        return errorResponse(400, "invalid_patient_id", (err as Error).message);
      }

      const folderPrefix = `patients/${validPatientId}/`;
      const sessionPrefixes = await listAllPrefixes(env.BUCKET, folderPrefix);

      // Runs existentes do agente
      const agent = await getAgentByName<Env, ScribeAgent>(env.ScribeAgent, validPatientId);
      type RunItem = Awaited<ReturnType<ScribeAgent["listRuns"]>>[number];
      const allRuns: RunItem[] = await agent.listRuns().catch(() => []);

      const sessions: Array<{
        pasta: string;
        data: string;
        textFiles: Array<{ key: string; size: number; uploaded: string }>;
        runs: RunItem[];
      }> = [];

      for (const p of sessionPrefixes) {
        const sessionName = p.slice(folderPrefix.length).replace(/\/$/, "");
        if (!sessionName || sessionName.startsWith(".") || sessionName === ".trash" || sessionName === "wsm") {
          continue;
        }
        const dateMatch = /^\d{4}-\d{2}-\d{2}/.exec(sessionName);
        if (!dateMatch) {
          continue;
        }
        const data = dateMatch[0];

        // Listar arquivos desta pasta de sessão
        let cursor: string | undefined;
        const textFiles: Array<{ key: string; size: number; uploaded: string }> = [];

        do {
          const list = await env.BUCKET.list({ prefix: p, cursor });
          for (const obj of list.objects) {
            const relPath = obj.key.slice(p.length);
            if (relPath.startsWith("wsm/") || relPath.startsWith(".trash/") || relPath.startsWith(".")) {
              continue;
            }
            // Só transcrições da consulta (acceptedTranscript): wtm/transcricao.txt, transcript.txt de
            // normalization-revisions/ e .txt solto na raiz; documentos do WTM, .md, anexos, áudio e
            // saídas do wsm ficam de fora.
            if (!acceptedTranscript(relPath.split("/").filter(Boolean))) continue;
            const uploaded = obj.uploaded ? obj.uploaded.toISOString() : new Date().toISOString();
            textFiles.push({ key: obj.key, size: obj.size, uploaded });
          }
          cursor = list.truncated ? list.cursor : undefined;
        } while (cursor);

        const matchingRuns = allRuns.filter((r) => r.session === sessionName);

        sessions.push({
          pasta: sessionName,
          data,
          textFiles,
          runs: matchingRuns,
        });
      }

      // Mais recente primeiro
      sessions.sort((a, b) => b.pasta.localeCompare(a.pasta));
      return json(sessions);
    }

    // POST /api/runs
    if (method === "POST" && path === "/api/runs") {
      let body: {
        patientId?: string;
        sourceKey?: string;
        patientName?: string;
        request?: string;
        force?: boolean;
      };
      try {
        body = await request.json();
      } catch {
        return errorResponse(400, "invalid_json", "Body must be valid JSON");
      }

      if (!body.patientId) {
        return errorResponse(400, "missing_patient_id", "patientId is required");
      }
      if (!body.sourceKey) {
        return errorResponse(400, "missing_source_key", "sourceKey is required");
      }

      let validPatientId: string;
      try {
        validPatientId = await knownPatient(env, body.patientId);
      } catch (err) {
        return errorResponse(400, "invalid_patient_id", (err as Error).message);
      }

      try {
        locate(validPatientId, body.sourceKey);
      } catch (err) {
        return errorResponse(400, "invalid_source_key", (err as Error).message);
      }

      const agent = await getAgentByName<Env, ScribeAgent>(env.ScribeAgent, validPatientId);
      const runResult = await agent.start({
        sourceKey: body.sourceKey,
        patientName: body.patientName,
        request: body.request,
        force: body.force,
      });

      return json(runResult, 201);
    }

    // GET /api/runs
    if (method === "GET" && path === "/api/runs") {
      const pIdParam = url.searchParams.get("patientId");
      if (!pIdParam) {
        return errorResponse(400, "missing_patient_id", "patientId is required");
      }
      let validPatientId: string;
      try {
        validPatientId = await knownPatient(env, pIdParam);
      } catch (err) {
        return errorResponse(400, "invalid_patient_id", (err as Error).message);
      }

      const agent = await getAgentByName<Env, ScribeAgent>(env.ScribeAgent, validPatientId);
      const runs = await agent.listRuns();
      return json(runs);
    }

    // Rotas com :runId -> /api/runs/:runId ou /api/runs/:runId/result
    const runMatch = /^\/api\/runs\/([^\/]+)(\/result)?$/.exec(path);
    if (runMatch) {
      const runId = runMatch[1];
      const isResult = Boolean(runMatch[2]);

      if (!RUN_ID_REGEX.test(runId)) {
        return errorResponse(400, "invalid_run_id", "Invalid run ID format");
      }

      const pIdParam = url.searchParams.get("patientId");
      if (!pIdParam) {
        return errorResponse(400, "missing_patient_id", "patientId is required");
      }
      let validPatientId: string;
      try {
        validPatientId = await knownPatient(env, pIdParam);
      } catch (err) {
        return errorResponse(400, "invalid_patient_id", (err as Error).message);
      }

      const agent = await getAgentByName<Env, ScribeAgent>(env.ScribeAgent, validPatientId);

      if (!isResult) {
        if (method !== "GET") return errorResponse(405, "method_not_allowed", "Method not allowed");
        const status = await agent.status(runId);
        return json(status);
      }

      // GET /api/runs/:runId/result
      if (method !== "GET") return errorResponse(405, "method_not_allowed", "Method not allowed");
      const res = await agent.result(runId);
      if (!res.ready) {
        return json(res);
      }
      const readyRes = res as unknown as {
        ready: true;
        prefix?: string;
        documents: Array<{ key: string; type: string; ordinal?: number; text: string }>;
        [key: string]: unknown;
      };

      // Validar que nenhum documento está fora do prefixo do run
      const prefix = typeof readyRes.prefix === "string" && readyRes.prefix.endsWith("/" + runId + "/") ? readyRes.prefix : null;
      if (!prefix) {
        return errorResponse(500, "invalid_run_prefix", "Run prefix missing");
      }
      for (const doc of readyRes.documents || []) {
        if (!doc.key.startsWith(prefix)) {
          return errorResponse(403, "forbidden_path", "Document key outside run prefix");
        }
      }

      // Ler classificacao.json do bucket se presente no prefixo do run
      let classificationText: string | null = null;
      let classificationJson: unknown = null;
      if (prefix) {
        const classObj = await env.BUCKET.get(prefix + "classificacao.json").catch(() => null);
        if (classObj) {
          classificationText = await classObj.text();
          try {
            classificationJson = JSON.parse(classificationText);
          } catch {
            // keep raw text
          }
        }
      }

      delete (readyRes as Record<string, unknown>).bucket;

      return json({
        ...readyRes,
        classificationText,
        classificationJson,
      });
    }

    return errorResponse(404, "not_found", "Endpoint not found");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse(500, "internal_error", msg);
  }
}
