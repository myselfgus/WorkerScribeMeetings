import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatSessionDate, knownPatient, locate, patientId, runId } from "../src/contracts";
import {
  InteractionStreamAccumulator,
  MAX_TOOL_ROUNDS,
  type ToolExecutor,
  decideToolStep,
  feedSseBlock,
  functionDeclarations,
  generate,
  parseJsonLenient,
  sanitizeSchema,
} from "../src/gemini";
import { validateClassification } from "../src/grounding";
import { ClassificationLens, DerivativeLens, LCC_AGENT_TOOLS, LCC_CONSULTA, NotaLens, isNotApplicable, plainText, splitDocuments, stripFences, thinkingLevel } from "../src/lenses";
import { finalizeNote } from "../src/note";
import { handleMcp } from "../src/mcp";
import { DOCUMENT_SEPARATOR, NOTE_END, NOT_APPLICABLE, derivativeScope, derivatives, grounding, promptSet, prompts, schemas } from "../src/prompts";
import { terminal } from "../src/workflow";

describe("WSM contracts & path validation", () => {
  it("validates patientId and rejects traversal/invalid characters", () => {
    assert.equal(patientId("joao-silva"), "joao-silva");
    assert.throws(() => patientId(""), /Invalid patient ID/);
    assert.throws(() => patientId(".."), /Invalid patient ID/);
    assert.throws(() => patientId("a/b"), /Invalid patient ID/);
  });

  it("locates only consultation transcripts in the wai-bucket layout and rejects anything else", () => {
    const waiTxt = locate("pac-1", "patients/pac-1/2026-10-01_1400/transcricao.txt");
    assert.equal(waiTxt.kind, "text");
    assert.equal(waiTxt.session, "2026-10-01_1400");
    assert.equal(waiTxt.folder, "patients/pac-1/2026-10-01_1400/");

    // A transcrição do WTM fica em <consulta>/wtm/transcricao.txt.
    const wtm = locate("pac-1", "patients/pac-1/2026-10-01_1400/wtm/transcricao.txt");
    assert.equal(wtm.kind, "text");
    assert.equal(wtm.session, "2026-10-01_1400");
    assert.equal(wtm.folder, "patients/pac-1/2026-10-01_1400/");

    // Consultas antigas: transcript.txt de normalization-revisions/.
    const norm = locate("pac-1", "patients/pac-1/2026-10-01_1400/normalization-revisions/transcript.txt");
    assert.equal(norm.kind, "text");
    assert.equal(norm.session, "2026-10-01_1400");

    // Documentos antigos do WTM, .md, áudio, anexos e saídas do wsm não são fonte.
    assert.throws(() => locate("pedro-ramos-garcia", "patients/pedro-ramos-garcia/2026-11-26_1/wtm/documentos.md"), /Not a consultation transcript/);
    assert.throws(() => locate("pac-1", "patients/pac-1/2026-10-01_1400/notas.md"), /Not a consultation transcript/);
    assert.throws(() => locate("pac-1", "patients/pac-1/2026-10-01_1400/consulta.m4a"), /Not a consultation transcript/);
    assert.throws(() => locate("pac-1", "patients/pac-1/2026-10-01_1400/anexos/exame.txt"), /Not a consultation transcript/);
    assert.throws(() => locate("pac-1", "patients/pac-1/2026-10-01_1400/wtm/outro.txt"), /Not a consultation transcript/);
    assert.throws(() => locate("pac-1", "patients/pac-1/2026-10-01_1400/wtm/transcricao.md"), /Not a consultation transcript/);

    assert.throws(
      () => locate("maria-souza", "user/maria-souza/consultas/2026-10-02/transcricao.txt"),
      /Source outside patient/,
    );
    assert.throws(
      () => locate("pac-1", "patients/pac-1/2026-10-01/wsm/wsm_123/documento.md"),
      /Not a consultation transcript/,
    );
  });

  it("computes deterministic runId sensitive to promptSet, keeps 'wai' in hash, and formats session dates", async () => {
    // Hash com o literal 'wai' fixo: garante que o id calculado é idêntico ao gerado com o contrato antigo
    const legacyExpectedId = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(JSON.stringify(["p1", "wai", "patients/p1/2026-10-01/a.txt", "etag1", promptSet])),
        ),
      ),
      (x) => x.toString(16).padStart(2, "0"),
    )
      .join("")
      .slice(0, 48);

    const id1 = await runId("p1", "patients/p1/2026-10-01/a.txt", "etag1", promptSet);
    const id2 = await runId("p1", "patients/p1/2026-10-01/a.txt", "etag1", promptSet);
    const id3 = await runId("p1", "patients/p1/2026-10-01/a.txt", "etag1", "other");
    assert.equal(id1, "wsm_" + legacyExpectedId);
    assert.equal(id1, id2);
    assert.notEqual(id1, id3);
    assert.match(id1, /^wsm_[a-f0-9]{48}$/);

    assert.equal(formatSessionDate("2026-10-02"), "02/10/2026");
    assert.equal(formatSessionDate("2026-10-02_consulta2"), "02/10/2026 (2026-10-02_consulta2)");
  });
});

describe("WSM prompts, plainText & Scribe fidelity", () => {
  it("uses the ConsultaSOAP note prompt and one scoped agent per document type", () => {
    assert.match(prompts.nota, /Esqueleto da nota/);
    assert.doesNotMatch(prompts.nota, /inferido por áudio/);
    assert.doesNotMatch(prompts.nota, /\[verificar\]/);
    assert.doesNotMatch(prompts.nota, /OBSERVAÇÕES/);
    assert.equal(NOTE_END, "P — PLANO");
    const parsedPromptSet = JSON.parse(promptSet) as unknown[];
    assert.ok(parsedPromptSet.includes(grounding));
    assert.deepEqual(Object.keys(derivatives).sort(), ["atestado", "encaminhamento", "laudo", "prescricao", "relatorio", "solicitacao_exames"]);
    for (const type of Object.keys(derivatives)) {
      const scope = derivativeScope(type);
      assert.ok(scope.includes(NOT_APPLICABLE));
      assert.ok(scope.includes(DOCUMENT_SEPARATOR));
    }
    assert.throws(() => derivativeScope("receita"), /Unknown derivative type/);
    assert.match(derivatives.prescricao, /documentos separados/);
  });

  it("uses one thinking level for all agents, medium by default", () => {
    assert.equal(thinkingLevel({}), "medium");
    assert.equal(thinkingLevel({ GEMINI_THINKING_LEVEL: "high" }), "high");
    assert.equal(thinkingLevel({ GEMINI_THINKING_LEVEL: "x" }), "medium");
  });

  it("accepts the SOAP note only when it reaches the last section (P — PLANO) and keeps its list markers", () => {
    const nota = new NotaLens({} as any, {} as any) as any;
    const full = "```\nPACIENTE: Maria\nRetorno — ajuste\n\nS — SUBJETIVO\n- Sono: ruim\n\nP — PLANO\nMedicações:\n- sertralina 100 mg\n```";
    assert.equal(nota.check(full), "PACIENTE: Maria\nRetorno — ajuste\n\nS — SUBJETIVO\n- Sono: ruim\n\nP — PLANO\nMedicações:\n- sertralina 100 mg");
    // Tolerância de travessão: hífen no título não conta como nota cortada.
    assert.ok(nota.check("PACIENTE: X\nTítulo\nS — SUBJETIVO\n- x\nP - PLANO\n- y"));
    assert.throws(() => nota.check("PACIENTE: Maria\nRetorno\nS — SUBJETIVO"), /nota incompleta/);
    const cls = new ClassificationLens({} as any, {} as any) as any;
    assert.ok(cls.schema());
  });

  it("splits derivative answers into documents and recognizes não se aplica", () => {
    const deriv = new DerivativeLens({} as any, {} as any) as any;
    assert.equal(deriv.check(" NAO_SE_APLICA. "), NOT_APPLICABLE);
    assert.equal(isNotApplicable("```\nNAO_SE_APLICA\n```"), true);
    const two = "# RECEITUÁRIO\n**1. Sertralina 100 mg** [CONFIRMAR]\n" + DOCUMENT_SEPARATOR + "\nRECEITUÁRIO\n1. Quetiapina 25 mg";
    const checked = deriv.check(two);
    assert.deepEqual(splitDocuments(checked), ["RECEITUÁRIO\n1. Sertralina 100 mg ________", "RECEITUÁRIO\n1. Quetiapina 25 mg"]);
    assert.deepEqual(splitDocuments(NOT_APPLICABLE), []);
    assert.equal(stripFences("```text\nabc\n```"), "abc");
  });

  it("finishes the note like the shortcut: removes PACIENTE, dates the title and fills Data", () => {
    const r = finalizeNote("PACIENTE: Maria Clara\n\nRetorno — ajuste de sertralina\n\nTipo de consulta: retorno\nData:\nFonte: x", "02/10/2026");
    assert.equal(r.patientName, "Maria Clara");
    assert.equal(r.note, "02/10/2026 — Retorno — ajuste de sertralina\n\nTipo de consulta: retorno\nData: 02/10/2026\nFonte: x");
    const comPendencias = finalizeNote("PACIENTE: X\n\nRetorno\n\nData:\n\nP — PLANO\nPendências:\n- trazer exames", "02/10/2026");
    assert.match(comPendencias.note, /P — PLANO\nPendências:\n- trazer exames$/);
    const noData = finalizeNote("PACIENTE:\nTítulo\nResto", "03/10/2026 (2026-10-03_2)");
    assert.equal(noData.patientName, "");
    assert.equal(noData.note, "03/10/2026 — Título\nData: 03/10/2026\nResto");
  });

  it("strips markdown formatting and [CONFIRMAR] markers via plainText()", () => {
    const md = "# CABEÇALHO\n\n**Subjetivo:** Paciente relata *melhora*.\n- Item 1\n- Item 2\n---\nDose: [CONFIRMAR]";
    const clean = plainText(md);
    assert.equal(clean, "CABEÇALHO\n\nSubjetivo: Paciente relata melhora.\nItem 1\nItem 2\nDose: ________");
  });
});

describe("WSM schema validation", () => {
  it("validates classification payloads strictly", () => {
    const validClass = validateClassification({
      tipo: "evolucao",
      formato_recomendado: "SOAP",
      presenca_informantes: false,
      sinais: [{ citacao: "desde a última consulta dormi melhor", falante: "Paciente" }],
      confianca: 0.95,
      observacao: "",
    });
    assert.equal(validClass.tipo, "evolucao");

    assert.throws(
      () =>
        validateClassification({
          tipo: "evolucao",
          formato_recomendado: "SOAP",
          presenca_informantes: false,
          sinais: [],
          confianca: 1.5,
          observacao: "",
        }),
      /Invalid classification/,
    );
  });
});

describe("WSM Gemini client helpers & workflow error classification", () => {
  it("strips additionalProperties recursively from JSON schemas", () => {
    const clean = sanitizeSchema(schemas.classification.schema as Record<string, unknown>);
    assert.equal("additionalProperties" in clean, false);
    const json = JSON.stringify(clean);
    assert.ok(!json.includes("additionalProperties"));
  });

  it("accumulates SSE stream blocks and parses lenient JSON", () => {
    const acc = new InteractionStreamAccumulator();
    feedSseBlock('event: message\ndata: {"event_type":"interaction.created","interaction":{"id":"int_1","status":"in_progress"}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"step.start","index":0,"step":{"type":"thought"}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"thinking..."}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"step.start","index":1,"step":{"type":"model_output"}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"step.delta","index":1,"delta":{"type":"text","text":"Olá "}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"step.delta","index":1,"delta":{"type":"text","text":"mundo"}}', acc);
    feedSseBlock('event: message\ndata: {"event_type":"interaction.completed","interaction":{"id":"int_1","status":"completed","usage":{"total_input_tokens":10,"total_output_tokens":5,"total_thought_tokens":3}}}', acc);

    assert.equal(acc.finished, true);
    const res = acc.result();
    assert.equal(res.id, "int_1");
    assert.equal(res.text, "Olá mundo");
    assert.deepEqual(res.usage, { inputTokens: 10, outputTokens: 5, thoughtTokens: 3 });

    assert.deepEqual(parseJsonLenient<{ a: string }>('{"a":"linha\nquebrada"}'), { a: "linha quebrada" });
  });

  it("classifies terminal errors vs retryable errors", () => {
    assert.throws(() => terminal(new Error("interactions.stream: HTTP 400 Bad Request")), { name: "NonRetryableError" });
    assert.throws(() => terminal(new Error("interactions.stream: output truncated")), { name: "NonRetryableError" });
    assert.throws(() => terminal(new Error("Input snapshot missing")), { name: "NonRetryableError" });
    assert.throws(() => terminal(new Error("interactions.stream: HTTP 429 Too Many Requests")), { name: "Error" });
    assert.throws(() => terminal(new Error("interactions.stream: HTTP 503 Unavailable")), { name: "Error" });
  });
});

describe("WSM LCC como consulta (function calling)", () => {
  const sse = (...events: string[]) => events.map((e) => "data: " + e).join("\n\n") + "\n\n";

  it("captura as chamadas (passo function_call com id, arguments em pedaços) e trata requires_action como ferramenta", () => {
    const acc = new InteractionStreamAccumulator();
    feedSseBlock('data: {"event_type":"step.start","index":0,"step":{"type":"function_call","id":"call_1","name":"lcc_cid_verificar","arguments":""}}', acc);
    feedSseBlock('data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"{\\"code\\":"}}', acc);
    feedSseBlock('data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"\\"F32.1\\"}"}}', acc);
    feedSseBlock('data: {"event_type":"step.stop","index":0}', acc);
    feedSseBlock('data: {"event_type":"step.start","index":1,"step":{"type":"function_call","id":"call_2","name":"lcc_posologia","arguments":"{\\"principio\\":\\"sertralina\\"}"}}', acc);
    feedSseBlock('data: {"event_type":"step.stop","index":1}', acc);
    feedSseBlock('data: {"event_type":"interaction.completed","interaction":{"id":"int_2","status":"requires_action"}}', acc);

    assert.equal(acc.finished, true);
    const res = acc.result();
    assert.equal(res.status, "requires_action");
    assert.equal(res.id, "int_2");
    // id guardado; arguments em pedaços juntados antes de interpretar
    assert.deepEqual(res.calls, [
      { id: "call_1", name: "lcc_cid_verificar", args: { code: "F32.1" } },
      { id: "call_2", name: "lcc_posologia", args: { principio: "sertralina" } },
    ]);
  });

  it("declara as ferramentas no formato da Interactions API (item type function)", () => {
    const decl = functionDeclarations([
      { name: "lcc_cid_verificar", description: "CID-10", inputSchema: { type: "object", additionalProperties: false, properties: { code: { type: "string" } } } },
    ]);
    assert.deepEqual(decl, [
      { type: "function", name: "lcc_cid_verificar", description: "CID-10", parameters: { type: "object", properties: { code: { type: "string" } } } },
    ]);
  });

  it("executa a chamada com (name, args) e devolve o resultado ao modelo", async () => {
    const seen: Array<{ name: string; args: Record<string, unknown> }> = [];
    const executor: ToolExecutor = async (name, args) => {
      seen.push({ name, args });
      return { verdict: "resolved", domain: "cid", value: { codigo: "F32.1" } };
    };
    const d = await decideToolStep({ status: "requires_action", calls: [{ id: "call_1", name: "lcc_cid_verificar", args: { code: "F32.1" } }], rounds: 0 }, executor);
    assert.equal(d.action, "continue");
    if (d.action !== "continue") return;
    assert.equal(d.rounds, 1);
    assert.deepEqual(seen, [{ name: "lcc_cid_verificar", args: { code: "F32.1" } }]);
    assert.deepEqual(d.responses, [
      { type: "function_result", name: "lcc_cid_verificar", call_id: "call_1", result: [{ type: "text", text: JSON.stringify({ verdict: "resolved", domain: "cid", value: { codigo: "F32.1" } }) }] },
    ]);
  });

  it("executor que lança vira { error } para o modelo, sem throw", async () => {
    const d = await decideToolStep(
      { status: "requires_action", calls: [{ id: "call_e", name: "lcc_medicamento_verificar", args: { nome: "venvance" } }], rounds: 0 },
      async () => {
        throw new Error("Binding LCC ausente");
      },
    );
    assert.equal(d.action, "continue");
    if (d.action !== "continue") return;
    assert.deepEqual(d.responses, [
      { type: "function_result", name: "lcc_medicamento_verificar", call_id: "call_e", result: [{ type: "text", text: JSON.stringify({ error: "Binding LCC ausente" }) }] },
    ]);
  });

  it("teto de rodadas termina com o que tem, sem chamar o executor", async () => {
    let called = 0;
    const d = await decideToolStep(
      { status: "requires_action", calls: [{ name: "lcc_cid_buscar", args: { query: "pânico" } }], rounds: MAX_TOOL_ROUNDS },
      async () => {
        called++;
        return {};
      },
    );
    assert.deepEqual(d, { action: "finish", reason: "round_limit" });
    assert.equal(called, 0);
  });

  it("resposta sem ferramentas (completed) termina o laço", async () => {
    assert.deepEqual(await decideToolStep({ status: "completed", calls: [], rounds: 0 }), { action: "finish", reason: "status" });
    assert.deepEqual(
      await decideToolStep({ status: "requires_action", calls: [{ name: "x", args: {} }], rounds: 0 }),
      { action: "finish", reason: "no_executor" },
    );
  });

  it("generate declara as ferramentas, executa a chamada e reenvia o histórico inteiro (store:false, sem previous_interaction_id)", async () => {
    const bodies: any[] = [];
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      const body =
        bodies.length === 1
          ? sse(
              // formato real do stream com store:false: id vazio, thought com signature, arguments_delta
              '{"event_type":"interaction.created","interaction":{"id":"","status":"in_progress"}}',
              '{"event_type":"step.start","index":0,"step":{"type":"thought"}}',
              '{"event_type":"step.delta","index":0,"delta":{"type":"thought_signature","signature":"sig_abc"}}',
              '{"event_type":"step.stop","index":0}',
              '{"event_type":"step.start","index":1,"step":{"id":"call_9","type":"function_call","name":"lcc_cid_verificar","arguments":{}}}',
              '{"event_type":"step.delta","index":1,"delta":{"type":"arguments_delta","arguments":"{\\"code\\":"}}',
              '{"event_type":"step.delta","index":1,"delta":{"type":"arguments_delta","arguments":"\\"F32.1\\"}"}}',
              '{"event_type":"step.stop","index":1}',
              '{"event_type":"interaction.completed","interaction":{"id":"","status":"requires_action"}}',
            )
          : sse(
              '{"event_type":"step.start","index":0,"step":{"type":"model_output"}}',
              '{"event_type":"step.delta","index":0,"delta":{"type":"text","text":"Nota pronta"}}',
              '{"event_type":"interaction.completed","interaction":{"id":"","status":"completed","usage":{"total_input_tokens":10,"total_output_tokens":4}}}',
            );
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as any;
    try {
      const r = await generate(
        { base: "https://aiplatform.googleapis.com" },
        "models/gemini-3.8-flash",
        "sys",
        [{ type: "text", text: "consulta" }],
        undefined,
        "low",
        {
          tools: [{ name: "lcc_cid_verificar", description: "CID-10", inputSchema: { type: "object", properties: { code: { type: "string" } } } }],
          executor: async (name, args) => {
            seen.push(name + ":" + JSON.stringify(args));
            return { verdict: "resolved" };
          },
        },
      );
      assert.equal(r.text, "Nota pronta");
      assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 4, thoughtTokens: null });
      assert.deepEqual(seen, ['lcc_cid_verificar:{"code":"F32.1"}']);
      assert.equal(bodies.length, 2);
      assert.equal(bodies[0].store, false);
      assert.equal(bodies[0].tools[0].type, "function");
      assert.equal(bodies[0].tools[0].name, "lcc_cid_verificar");
      assert.equal("previous_interaction_id" in bodies[1], false);
      assert.equal(bodies[1].store, false);
      assert.deepEqual(bodies[1].input, [
        { type: "user_input", content: [{ type: "text", text: "consulta" }] },
        { type: "thought", signature: "sig_abc" },
        { type: "function_call", id: "call_9", name: "lcc_cid_verificar", arguments: { code: "F32.1" } },
        { type: "function_result", name: "lcc_cid_verificar", call_id: "call_9", result: [{ type: "text", text: JSON.stringify({ verdict: "resolved" }) }] },
      ]);
      // a continuação reenvia tools e system_instruction (o histórico vai inteiro no input)
      assert.equal(bodies[1].tools[0].name, "lcc_cid_verificar");
      assert.equal(bodies[1].system_instruction, "sys");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("429 da Vertex cai para o AI Studio na mesma chamada", async () => {
    const bodies: any[] = [];
    const urls: string[] = [];
    const headers: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: any) => {
      urls.push(String(url));
      headers.push(init.headers);
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        return new Response('{"error":{"code":429,"message":"Resource exhausted","status":"RESOURCE_EXHAUSTED"}}', {
          status: 429,
          statusText: "Too Many Requests",
        });
      }
      return new Response(
        sse(
          '{"event_type":"step.start","index":0,"step":{"type":"model_output"}}',
          '{"event_type":"step.delta","index":0,"delta":{"type":"text","text":"Nota pela reserva"}}',
          '{"event_type":"interaction.completed","interaction":{"id":"int_studio","status":"completed"}}',
        ),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }) as any;
    try {
      const r = await generate(
        {
          base: "https://aiplatform.googleapis.com",
          projectId: "zerozero44",
          reserve: { base: "https://generativelanguage.googleapis.com", apiKey: "studio-key" },
        },
        "models/gemini-3.8-flash",
        "sys",
        [{ type: "text", text: "consulta" }],
      );
      assert.equal(r.text, "Nota pela reserva");
      assert.equal(bodies.length, 2);
      // #1: Vertex, modelo sem o prefixo models/
      assert.match(urls[0], /^https:\/\/aiplatform\.googleapis\.com\/v1beta1\/projects\/zerozero44\/locations\/global\/interactions$/);
      assert.equal(bodies[0].model, "gemini-3.8-flash");
      // #2: AI Studio direto, chave de API, mesma interação do zero
      assert.equal(urls[1], "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal(headers[1]["x-goog-api-key"], "studio-key");
      assert.equal(bodies[1].model, "models/gemini-3.8-flash");
      assert.deepEqual(bodies[1].input, [{ type: "text", text: "consulta" }]);
      assert.equal("previous_interaction_id" in bodies[1], false);
      assert.equal(bodies[1].system_instruction, "sys");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("erro que não é 429 não cai para a reserva", async () => {
    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('{"error":{"code":400,"message":"Invalid argument"}}', { status: 400, statusText: "Bad Request" });
    }) as any;
    try {
      await assert.rejects(
        () =>
          generate(
            { base: "https://aiplatform.googleapis.com", reserve: { base: "https://generativelanguage.googleapis.com", apiKey: "studio-key" } },
            "models/gemini-3.8-flash",
            "sys",
            [{ type: "text", text: "consulta" }],
          ),
        /HTTP 400/,
      );
      assert.equal(bodies.length, 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("429 numa rodada de ferramenta recomeça na reserva do zero", async () => {
    const bodies: any[] = [];
    const urls: string[] = [];
    let called = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: any) => {
      urls.push(String(url));
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        return new Response(
          sse(
            '{"event_type":"step.start","index":0,"step":{"type":"function_call","id":"call_7","name":"lcc_cid_verificar","arguments":""}}',
            '{"event_type":"step.delta","index":0,"delta":{"type":"text","text":"{\\"code\\":\\"F32.1\\"}"}}',
            '{"event_type":"step.stop","index":0}',
            '{"event_type":"interaction.completed","interaction":{"id":"int_vertex","status":"requires_action"}}',
          ),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (bodies.length === 2) {
        return new Response('{"error":{"code":429,"message":"Resource exhausted","status":"RESOURCE_EXHAUSTED"}}', {
          status: 429,
          statusText: "Too Many Requests",
        });
      }
      return new Response(
        sse(
          '{"event_type":"step.start","index":0,"step":{"type":"model_output"}}',
          '{"event_type":"step.delta","index":0,"delta":{"type":"text","text":"Nota pela reserva"}}',
          '{"event_type":"interaction.completed","interaction":{"id":"int_studio","status":"completed"}}',
        ),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }) as any;
    try {
      const r = await generate(
        {
          base: "https://aiplatform.googleapis.com",
          projectId: "zerozero44",
          reserve: { base: "https://generativelanguage.googleapis.com", apiKey: "studio-key" },
        },
        "models/gemini-3.8-flash",
        "sys",
        [{ type: "text", text: "consulta" }],
        undefined,
        "low",
        {
          tools: [{ name: "lcc_cid_verificar", description: "CID-10", inputSchema: { type: "object", properties: { code: { type: "string" } } } }],
          executor: async () => {
            called++;
            return { verdict: "resolved" };
          },
        },
      );
      assert.equal(r.text, "Nota pela reserva");
      assert.equal(r.id, "int_studio");
      assert.equal(called, 1);
      assert.equal(bodies.length, 3);
      // #2 é a continuação na Vertex (histórico inteiro, sem previous_interaction_id) e leva 429.
      assert.equal("previous_interaction_id" in bodies[1], false);
      assert.equal(bodies[1].input[0].type, "user_input");
      // #3 é a PRIMEIRA chamada da reserva: interação nova, com tools e o input original.
      assert.equal(urls[2], "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal("previous_interaction_id" in bodies[2], false);
      assert.equal(bodies[2].model, "models/gemini-3.8-flash");
      assert.deepEqual(bodies[2].input, [{ type: "text", text: "consulta" }]);
      assert.equal(bodies[2].tools[0].name, "lcc_cid_verificar");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("sem reserve configurado, 429 propaga como hoje", async () => {
    const bodies: any[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response('{"error":{"code":429,"message":"Resource exhausted"}}', { status: 429, statusText: "Too Many Requests" });
    }) as any;
    try {
      await assert.rejects(
        () => generate({ base: "https://aiplatform.googleapis.com" }, "models/gemini-3.8-flash", "sys", [{ type: "text", text: "consulta" }]),
        /HTTP 429/,
      );
      assert.equal(bodies.length, 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("nota e documentos recebem as ferramentas do LCC (menos verificar_documento); classificação não", () => {
    assert.ok(LCC_AGENT_TOOLS.some((t) => t.name === "lcc_cid_verificar"));
    assert.equal(LCC_AGENT_TOOLS.some((t) => t.name === "lcc_verificar_documento"), false);
    assert.match(LCC_CONSULTA, /consulte o LCC com as ferramentas antes de escrever/);
    assert.equal((NotaLens.prototype as any).tools(), LCC_AGENT_TOOLS);
    assert.equal((DerivativeLens.prototype as any).tools(), LCC_AGENT_TOOLS);
    assert.equal((ClassificationLens.prototype as any).tools(), undefined);
  });
});

describe("WSM MCP handler & auth", () => {
  const baseEnv = {
    GEMINI_MODEL: "models/gemini-3.8-flash",
  } as any;

  it("handles parse errors, missing parameters, and optional bearer token auth", async () => {
    const badJson = await handleMcp(new Request("https://wsm.exemplo.dev/mcp", { method: "POST", body: "{bad" }), baseEnv);
    assert.equal(badJson.status, 400);
    const badBody = (await badJson.json()) as any;
    assert.equal(badBody.error.code, -32700);

    const missingParam = await handleMcp(
      new Request("https://wsm.exemplo.dev/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: { patientId: "p1" } } }),
      }),
      baseEnv,
    );
    const missingBody = (await missingParam.json()) as any;
    assert.equal(missingBody.error.code, -32602);
    assert.match(missingBody.error.message, /runId/);

    const protectedEnv = { ...baseEnv, WSM_MCP_TOKEN: "secret-token-123" };
    const unauth = await handleMcp(new Request("https://wsm.exemplo.dev/mcp", { method: "GET" }), protectedEnv);
    assert.equal(unauth.status, 401);

    const authOk = await handleMcp(
      new Request("https://wsm.exemplo.dev/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer secret-token-123" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "health", arguments: {} } }),
      }),
      protectedEnv,
    );
    assert.equal(authOk.status, 200);
    const healthBody = (await authOk.json()) as any;
    assert.equal(healthBody.result.structuredContent.ok, true);
  });
});

describe("WSM Cloudflare Access JWT verification", () => {
  const TEAM_DOMAIN = "https://voither.cloudflareaccess.com";
  const AUDIENCE = "test-aud-wsm-123";

  let keyPair: CryptoKeyPair;
  let publicJwk: JsonWebKey;

  async function createJwt(
    header: Record<string, unknown>,
    payload: Record<string, unknown>,
    key: CryptoKey,
  ): Promise<string> {
    const enc = new TextEncoder();
    const { bytesToBase64Url } = await import("../src/access");
    const hB64 = bytesToBase64Url(enc.encode(JSON.stringify(header)));
    const pB64 = bytesToBase64Url(enc.encode(JSON.stringify(payload)));
    const unsigned = `${hB64}.${pB64}`;
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(unsigned));
    const sB64 = bytesToBase64Url(new Uint8Array(sig));
    return `${unsigned}.${sB64}`;
  }

  it("verifies Access JWT: valid, wrong aud, expired, missing header, missing config", async () => {
    const { verifyAccessJwt, _setJwksCacheForTesting, _clearJwksCacheForTesting } = await import("../src/access");

    keyPair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
    (publicJwk as any).kid = "test-key-1";

    _setJwksCacheForTesting({ "test-key-1": publicJwk });

    const baseEnv = {
      ACCESS_AUD: AUDIENCE,
      ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    } as any;

    // 1. Sem ACCESS_AUD -> 503
    const noConfigRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health"),
      { ...baseEnv, ACCESS_AUD: "" } as any,
    );
    assert.equal(noConfigRes.ok, false);
    if (!noConfigRes.ok) {
      assert.equal(noConfigRes.status, 503);
      assert.equal(noConfigRes.error, "access_not_configured");
    }

    // 2. Sem cabeçalho Cf-Access-Jwt-Assertion -> 401
    const noHeaderRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health"),
      baseEnv,
    );
    assert.equal(noHeaderRes.ok, false);
    if (!noHeaderRes.ok) {
      assert.equal(noHeaderRes.status, 401);
      assert.equal(noHeaderRes.error, "unauthorized");
    }

    // 3. JWT válido
    const now = Math.floor(Date.now() / 1000);
    const validToken = await createJwt(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: TEAM_DOMAIN,
        aud: AUDIENCE,
        sub: "user-123",
        email: "doctor@example.com",
        exp: now + 3600,
        nbf: now - 10,
      },
      keyPair.privateKey,
    );
    const validRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health", {
        headers: { "cf-access-jwt-assertion": validToken },
      }),
      baseEnv,
    );
    assert.equal(validRes.ok, true);
    if (validRes.ok) {
      assert.equal(validRes.payload.email, "doctor@example.com");
    }

    // 4. aud errado (também suporta lista)
    const wrongAudToken = await createJwt(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: TEAM_DOMAIN,
        aud: "wrong-audience",
        exp: now + 3600,
      },
      keyPair.privateKey,
    );
    const wrongAudRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health", {
        headers: { "cf-access-jwt-assertion": wrongAudToken },
      }),
      baseEnv,
    );
    assert.equal(wrongAudRes.ok, false);
    if (!wrongAudRes.ok) {
      assert.equal(wrongAudRes.status, 401);
    }

    // 5. Token expirado
    const expiredToken = await createJwt(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: TEAM_DOMAIN,
        aud: AUDIENCE,
        exp: now - 300,
      },
      keyPair.privateKey,
    );
    const expiredRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health", {
        headers: { "cf-access-jwt-assertion": expiredToken },
      }),
      baseEnv,
    );
    assert.equal(expiredRes.ok, false);
    if (!expiredRes.ok) {
      assert.equal(expiredRes.status, 401);
      assert.match(expiredRes.message, /expired/i);
    }

    // 6. Assinatura adulterada
    const tampered = validToken.slice(0, -6) + "xxxxxx";
    const tamperedRes = await verifyAccessJwt(
      new Request("https://wsm.exemplo.dev/api/health", {
        headers: { "cf-access-jwt-assertion": tampered },
      }),
      baseEnv,
    );
    assert.equal(tamperedRes.ok, false);
    if (!tamperedRes.ok) {
      assert.equal(tamperedRes.status, 401);
    }

    _clearJwksCacheForTesting();
  });
});

describe("WSM Routing, SPA Assets fallback & Security Headers", () => {
  it("serves the page at /, keeps /mcp, and does not require Access for the page routes", async () => {
    const worker = (await import("../src/index")).default;

    const mockAssets = {
      async fetch(req: Request) {
        const u = new URL(req.url);
        if (u.pathname === "/app/fonts.css") {
          return new Response("/* fonts */", { status: 200, headers: { "Content-Type": "text/css" } });
        }
        // Igual ao servidor de assets real: o diretório devolve index.html; /app/index.html redireciona para /app/.
        if (u.pathname === "/" || u.pathname === "/index.html" || u.pathname === "/app/") {
          return new Response("<!DOCTYPE html><html><body>WSM SPA</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        if (u.pathname === "/app/index.html") {
          return new Response(null, { status: 307, headers: { Location: "/app/" } });
        }
        return new Response("Not found in assets", { status: 404 });
      },
    };

    const env = {
      GEMINI_MODEL: "models/gemini-3.8-flash",
      ACCESS_AUD: "test-aud",
      ACCESS_TEAM_DOMAIN: "https://voither.cloudflareaccess.com",
      ASSETS: mockAssets,
    } as any;

    // 1. "/" serve a página, como o WTM
    const rootRes = await worker.fetch(new Request("https://wsm.exemplo.dev/"), env, {} as any);
    assert.equal(rootRes.status, 200);
    assert.match(await rootRes.text(), /WSM SPA/);

    // 2. "/mcp" intacto
    const mcpRes = await worker.fetch(new Request("https://wsm.exemplo.dev/mcp", { method: "POST", body: "{bad" }), env, {} as any);
    assert.equal(mcpRes.status, 400);

    // 3. A página fala com o worker sem Access
    const apiRes = await worker.fetch(new Request("https://wsm.exemplo.dev/api/health"), env, {} as any);
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get("Cache-Control"), "no-store");
    assert.ok(apiRes.headers.get("Content-Security-Policy"));
    assert.equal(apiRes.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(apiRes.headers.get("Referrer-Policy"), "no-referrer");

    // 4. "/app" e rotas filhas como "/app/pacientes/xyz" devolvem index.html e headers de segurança
    const spaRes = await worker.fetch(new Request("https://wsm.exemplo.dev/app/pacientes/xyz"), env, {} as any);
    assert.equal(spaRes.status, 200);
    const spaHtml = await spaRes.text();
    assert.match(spaHtml, /WSM SPA/);
    assert.ok(spaRes.headers.get("Content-Security-Policy"));
    assert.equal(spaRes.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(spaRes.headers.get("Referrer-Policy"), "no-referrer");

    // 4b. O endereço antigo /app volta para a raiz e preserva a query
    const appRes = await worker.fetch(new Request("https://wsm.exemplo.dev/app?patient=x"), env, {} as any);
    assert.equal(appRes.status, 302);
    assert.equal(appRes.headers.get("location"), "https://wsm.exemplo.dev/?patient=x");

    // 5. Arquivo estático direto existente
    const fontRes = await worker.fetch(new Request("https://wsm.exemplo.dev/app/fonts.css"), env, {} as any);
    assert.equal(fontRes.status, 200);
    assert.match(await fontRes.text(), /fonts/);
  });
});

describe("WSM API: sessions listing & result path safety", () => {
  it("filters out wsm/ and .trash/ when listing sessions and offers only text sources", async () => {
    const { handleApi } = await import("../src/api");

    const mockBucket = {
      async list(options: any) {
        if (options.delimiter === "/") {
          // Listagem de pastas de sessão em patients/p1/
          return {
            delimitedPrefixes: [
              "patients/p1/2026-10-01_1400/",
              "patients/p1/2026-10-02_1000/",
              "patients/p1/wsm/",
              "patients/p1/.trash/",
            ],
            truncated: false,
          };
        }
        // Listagem de arquivos dentro da pasta
        return {
          objects: [
            { key: options.prefix + "consulta.m4a", size: 1048576, uploaded: new Date("2026-10-01T14:00:00Z") },
            { key: options.prefix + "transcricao.txt", size: 1024, uploaded: new Date("2026-10-01T14:05:00Z") },
            { key: options.prefix + "wtm/documentos.md", size: 4096, uploaded: new Date("2026-10-01T14:04:00Z") },
            { key: options.prefix + "wtm/transcricao.txt", size: 2048, uploaded: new Date("2026-10-01T14:06:00Z") },
            { key: options.prefix + "normalization-revisions/transcript.txt", size: 512, uploaded: new Date("2026-10-01T14:07:00Z") },
            { key: options.prefix + "wsm/wsm_123/manifest.json", size: 500, uploaded: new Date("2026-10-01T14:10:00Z") },
            { key: options.prefix + ".trash/audio_antigo.m4a", size: 5000, uploaded: new Date("2026-10-01T13:00:00Z") },
          ],
          truncated: false,
        };
      },
    };

    const mockAgent = {
      async listRuns() {
        return [
          { runId: "wsm_111111111111111111111111111111111111111111111111", session: "2026-10-02_1000", status: "complete" },
        ];
      },
    };

    const env = {
      BUCKET: mockBucket,
      ScribeAgent: {
        getByName() {
          return mockAgent;
        },
      },
    } as any;

    const res = await handleApi(new Request("https://wsm.exemplo.dev/api/sessions?patientId=p1"), env);
    assert.equal(res.status, 200);
    const sessions = (await res.json()) as any[];

    // Deve conter apenas as 2 pastas válidas, ignorando wsm/ e .trash/
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].pasta, "2026-10-02_1000");
    assert.equal(sessions[1].pasta, "2026-10-01_1400");

    // Só transcrições: .txt solto na raiz, wtm/transcricao.txt e transcript.txt de normalization-revisions/;
    // documentos do WTM (wtm/documentos.md), áudio, wsm/ e .trash/ ficam de fora
    assert.equal((sessions[0] as any).audioFiles, undefined);
    assert.deepEqual(
      sessions[0].textFiles.map((f: any) => f.key),
      [
        "patients/p1/2026-10-02_1000/transcricao.txt",
        "patients/p1/2026-10-02_1000/wtm/transcricao.txt",
        "patients/p1/2026-10-02_1000/normalization-revisions/transcript.txt",
      ],
    );
  });

  it("rejects result documents whose keys are outside the run prefix with 403", async () => {
    const { handleApi } = await import("../src/api");

    const validRunId = "wsm_111111111111111111111111111111111111111111111111";
    const mockAgent = {
      async result(id: string) {
        return {
          ready: true,
          runId: id,
          patientId: "pac-1",
          session: "2026-10-01",
          prefix: "patients/pac-1/2026-10-01/wsm/" + id + "/",
          documents: [
            // Tentativa de path traversal para ler documento de outro paciente
            { type: "nota-soap", key: "patients/outro-paciente/segredo.txt", text: "vazamento" },
          ],
        };
      },
    };

    const env = {
      BUCKET: {},
      ScribeAgent: {
        getByName() {
          return mockAgent;
        },
      },
    } as any;

    const res = await handleApi(
      new Request(`https://wsm.exemplo.dev/api/runs/${validRunId}/result?patientId=pac-1`),
      env,
    );
    assert.equal(res.status, 403);
    const body = (await res.json()) as any;
    assert.equal(body.error, "forbidden_path");
  });
});

describe("knownPatient", () => {
  const bucket = (keys: string[]) => ({
    list: async ({ prefix }: { prefix: string }) => ({ objects: keys.filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
  });

  it("aceita id com pasta no wai-bucket e recusa id sem pasta", async () => {
    const env = { BUCKET: bucket(["patients/joao-silva/2026-05-04/a.m4a", "patients/maria-lima/2026-06-01/b.m4a"]) } as any;
    assert.equal(await knownPatient(env, "joao-silva"), "joao-silva");
    assert.equal(await knownPatient(env, "maria-lima"), "maria-lima");
    await assert.rejects(() => knownPatient(env, "joao"), /Unknown patient/);
    await assert.rejects(() => knownPatient(env, "ninguem"), /Unknown patient/);
    await assert.rejects(() => knownPatient(env, "a/b"), /Invalid patient ID/);
  });

  it("falha na listagem do R2 não bloqueia a chamada", async () => {
    const env = { BUCKET: { list: async () => { throw new Error("R2 fora do ar"); } } } as any;
    assert.equal(await knownPatient(env, "joao-silva"), "joao-silva");
  });
});

describe("WsmRPC siblings", () => {
  it("sonda apenas o LCC e não retorna chave wla", async () => {
    const { WsmRPC } = await import("../src/index");

    // Sem LCC
    const rpcSemLcc = new WsmRPC({} as any, {} as any);
    const resSemLcc = await rpcSemLcc.siblings();
    assert.deepEqual(Object.keys(resSemLcc), ["lcc"]);
    assert.equal(resSemLcc.lcc.ok, false);
    assert.match(resSemLcc.lcc.error ?? "", /binding LCC ausente/);
    assert.equal("wla" in resSemLcc, false);

    // Com LCC
    const mockLcc = {
      status: async () => ({ status: "ok", service: "lcc" }),
    };
    const rpcComLcc = new WsmRPC({} as any, { LCC: mockLcc } as any);
    const resComLcc = await rpcComLcc.siblings();
    assert.deepEqual(Object.keys(resComLcc), ["lcc"]);
    assert.equal(resComLcc.lcc.ok, true);
    assert.deepEqual((resComLcc.lcc as any).detail, { status: "ok", service: "lcc" });
    assert.equal("wla" in resComLcc, false);
  });
});

