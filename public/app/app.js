import { renderIcon } from "./icons.js";

// Estado global da aplicação
const state = {
  patientId: null,
  session: null,
  runId: null,
  patients: [],
  sessions: [],
  currentRun: null,
  currentResult: null,
  pollTimer: null,
  view: "patients", // 'patients' | 'sessions' | 'detail'
  accessError: null,
  health: null,
};

// Dicionário de rótulos de documentos em português
const DOC_TITLES = {
  "nota-soap": "Nota SOAP",
  "prescricao": "Prescrição médica",
  "atestado": "Atestado médico",
  "encaminhamento": "Encaminhamento",
  "solicitacao_exames": "Solicitação de exames",
  "solicitacao-exames": "Solicitação de exames",
  "relatorio": "Relatório médico",
  "laudo": "Laudo médico",
};

const STATUS_LABELS = {
  queued: "na fila",
  running: "em andamento",
  waiting: "em andamento",
  paused: "pausado",
  complete: "concluído",
  errored: "falhou",
  failed: "falhou",
  terminated: "interrompido",
  unknown: "desconhecido",
};
const FINISHED = new Set(["complete", "errored", "failed", "terminated"]);
const FAILED = new Set(["errored", "failed", "terminated"]);

function statusLabel(status) {
  return STATUS_LABELS[status] || status || "—";
}

function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

function formatDocTitle(type, ordinal) {
  const base = DOC_TITLES[type] || type.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return ordinal && ordinal > 1 ? `${base} #${ordinal}` : base;
}

// Helpers de utilidade e acessibilidade
function announce(msg) {
  const el = document.getElementById("live-announcer");
  if (el) el.textContent = msg;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

// Sincronização de URL
function readUrlParams() {
  const p = new URLSearchParams(window.location.search);
  state.patientId = p.get("patient") || null;
  state.session = p.get("session") || null;
  state.runId = p.get("run") || null;

  if (state.runId) {
    state.view = "detail";
  } else if (state.patientId) {
    state.view = "sessions";
  } else {
    state.view = "patients";
  }
}

function updateUrlParams() {
  const p = new URLSearchParams();
  if (state.patientId) p.set("patient", state.patientId);
  if (state.session) p.set("session", state.session);
  if (state.runId) p.set("run", state.runId);

  const newUrl = `${window.location.pathname}?${p.toString()}`;
  if (window.location.search !== `?${p.toString()}`) {
    window.history.pushState(null, "", newUrl);
  }
}

// Chamadas de API seguras
async function apiFetch(endpoint, options = {}) {
  try {
    const res = await fetch(endpoint, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });

    if (res.status === 401 || res.status === 503) {
      const errData = await res.json().catch(() => ({}));
      handleAccessError(res.status, errData.error);
      throw new Error(errData.message || `Acesso negado (${res.status})`);
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `Erro da API (HTTP ${res.status})`);
    }

    // Limpar erro de acesso se sucesso
    if (state.accessError) {
      state.accessError = null;
      renderAccessBanner();
    }

    return await res.json();
  } catch (err) {
    console.error(`API Error on ${endpoint}:`, err);
    throw err;
  }
}

function handleAccessError(status, errorKey) {
  stopPolling();
  state.accessError = { status, errorKey };
  renderAccessBanner();
}

function renderAccessBanner() {
  const banner = document.getElementById("access-banner");
  if (!state.accessError) {
    banner.hidden = true;
    banner.innerHTML = "";
    return;
  }

  banner.hidden = false;
  if (state.accessError.status === 503) {
    banner.innerHTML = `
      <div class="dg-notch wsm-access-notch" aria-hidden="true">
        ${renderIcon("danger-triangle")}
      </div>
      <h2>Acesso não configurado</h2>
      <p class="dg-text">A proteção de acesso desta página ainda não foi ligada. Enquanto isso, nenhum dado de consulta é mostrado.</p>
      <button type="button" class="dg-btn dg-btn--glass dg-glass dg-size-sm dg-press" id="btn-retry-access">
        ${renderIcon("refresh")}
        <span>Tentar novamente</span>
      </button>
    `;
  } else {
    banner.innerHTML = `
      <div class="dg-notch wsm-access-notch" aria-hidden="true">
        ${renderIcon("users-group-rounded")}
      </div>
      <h2>Entre pelo Cloudflare Access</h2>
      <p class="dg-text">Esta página mostra documentos de consultas. Entre com a sua conta para continuar.</p>
      <button type="button" class="dg-btn dg-btn--default dg-size-sm dg-press" id="btn-login-access">
        <span>Entrar</span>
      </button>
    `;
  }

  const retryBtn = document.getElementById("btn-retry-access");
  if (retryBtn) {
    retryBtn.addEventListener("click", () => {
      state.accessError = null;
      renderAccessBanner();
      loadHealth().then(syncUIWithState);
    });
  }

  const loginBtn = document.getElementById("btn-login-access");
  if (loginBtn) {
    loginBtn.addEventListener("click", () => {
      window.location.reload();
    });
  }
}

// Inicialização de status do serviço
async function loadHealth() {
  try {
    const data = await apiFetch("/api/health");
    state.health = data;
    const modelEl = document.getElementById("service-model");
    const dotEl = document.getElementById("service-dot");
    if (modelEl) {
      const cleanModel = (data.model || "").replace(/^models\//, "");
      modelEl.textContent = cleanModel || "online";
    }
    if (dotEl) {
      dotEl.className = "wsm-status-dot wsm-online";
    }
  } catch {
    const modelEl = document.getElementById("service-model");
    const dotEl = document.getElementById("service-dot");
    if (modelEl) modelEl.textContent = "indisponível";
    if (dotEl) dotEl.className = "wsm-status-dot wsm-offline";
  }
}

// Gestão de visualizações e responsividade
function setView(view) {
  state.view = view;
  document.body.setAttribute("data-view", view);

  const mobileNav = document.getElementById("mobile-nav");
  const titleEl = document.getElementById("mobile-view-title");
  const colPatients = document.getElementById("col-patients");
  const colSessions = document.getElementById("col-sessions");
  const colDetail = document.getElementById("col-detail");

  if (mobileNav) {
    if (view === "patients") {
      mobileNav.hidden = true;
    } else {
      mobileNav.hidden = false;
      if (view === "sessions") {
        titleEl.textContent = state.patientId ? (state.patients.find((p) => p.id === state.patientId)?.name || state.patientId) : "Consultas";
      } else if (view === "detail") {
        titleEl.textContent = "Documentos";
      }
    }
  }

  if (colPatients) colPatients.setAttribute("aria-hidden", String(view !== "patients"));
  if (colSessions) colSessions.setAttribute("aria-hidden", String(view !== "sessions"));
  if (colDetail) colDetail.setAttribute("aria-hidden", String(view !== "detail"));
}

function handleBack() {
  if (state.view === "detail") {
    state.runId = null;
    updateUrlParams();
    if (state.patientId) {
      setView("sessions");
    } else {
      setView("patients");
    }
  } else if (state.view === "sessions") {
    state.patientId = null;
    state.session = null;
    state.runId = null;
    updateUrlParams();
    setView("patients");
    renderSessions();
  }
}

// Carregamento de Pacientes
async function loadPatients() {
  const listEl = document.getElementById("patient-list");
  if (!listEl) return;

  listEl.innerHTML = '<div class="wsm-loading-msg">Carregando pacientes…</div>';

  try {
    const data = await apiFetch("/api/patients");
    state.patients = Array.isArray(data) ? data : (data.patients || []);
    renderPatients();

    if (state.patientId) {
      const match = state.patients.find((p) => p.id === state.patientId);
      if (match) {
        selectPatient(match.id, false);
      }
    }
  } catch (err) {
    if (!state.accessError) {
      listEl.innerHTML = `<div class="wsm-empty-msg">Não foi possível carregar os pacientes: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderPatients() {
  const listEl = document.getElementById("patient-list");
  const searchInput = document.getElementById("patient-search");
  const query = (searchInput?.value || "").trim().toLowerCase();

  const filtered = state.patients.filter((p) => {
    return p.name.toLowerCase().includes(query) || p.id.toLowerCase().includes(query);
  });

  listEl.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "wsm-empty-msg";
    empty.textContent = query ? "Nenhum paciente encontrado para a busca." : "Nenhum paciente registrado neste repositório.";
    listEl.appendChild(empty);
    return;
  }

  for (const p of filtered) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wsm-patient-item dg-press";
    btn.role = "option";
    const isSelected = p.id === state.patientId;
    if (isSelected) {
      btn.setAttribute("aria-current", "page");
      btn.setAttribute("aria-selected", "true");
    } else {
      btn.setAttribute("aria-selected", "false");
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "wsm-patient-name";
    nameSpan.textContent = p.name;

    const slugSpan = document.createElement("span");
    slugSpan.className = "wsm-patient-slug";
    slugSpan.textContent = p.id;

    btn.appendChild(nameSpan);
    btn.appendChild(slugSpan);

    btn.addEventListener("click", () => selectPatient(p.id, true));
    listEl.appendChild(btn);
  }
}

async function selectPatient(id, navigate = true) {
  // navigate=false: restauração pela URL — mantém consulta e run escolhidos.
  if (navigate || state.patientId !== id) {
    state.session = null;
    state.runId = null;
    stopPolling();
  }
  state.patientId = id;

  const patient = state.patients.find((p) => p.id === id);
  const titleEl = document.getElementById("selected-patient-title");
  if (titleEl) {
    titleEl.textContent = patient ? patient.name : id;
  }

  updateUrlParams();
  renderPatients();

  if (navigate) {
    setView("sessions");
  }

  await loadSessions(id);
}

// Carregamento de Consultas
async function loadSessions(pId) {
  const listEl = document.getElementById("sessions-list");
  if (!listEl) return;

  listEl.innerHTML = '<div class="wsm-loading-msg">Carregando consultas…</div>';

  try {
    const data = await apiFetch(`/api/sessions?patientId=${encodeURIComponent(pId)}`);
    state.sessions = Array.isArray(data) ? data : [];
    renderSessions();

  } catch (err) {
    if (!state.accessError) {
      listEl.innerHTML = `<div class="wsm-empty-msg">Não foi possível carregar as consultas: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderSessions() {
  const listEl = document.getElementById("sessions-list");
  if (!listEl) return;
  listEl.innerHTML = "";

  if (!state.patientId) {
    listEl.innerHTML = '<div class="wsm-empty-msg">Escolha um paciente na lista para ver as consultas gravadas.</div>';
    return;
  }

  if (state.sessions.length === 0) {
    listEl.innerHTML = '<div class="wsm-empty-msg">Nenhuma pasta de consulta com data encontrada para este paciente.</div>';
    return;
  }

  for (const session of state.sessions) {
    const card = document.createElement("article");
    card.className = "dg-paper dg-paper--pad wsm-session-card";

    // Header da sessão
    const header = document.createElement("div");
    header.className = "wsm-session-header";

    const meta = document.createElement("div");
    meta.className = "wsm-session-meta";

    const dateSpan = document.createElement("span");
    dateSpan.className = "wsm-session-date";
    dateSpan.textContent = formatDate(session.data);

    meta.appendChild(dateSpan);
    header.appendChild(meta);

    const folderSpan = document.createElement("span");
    folderSpan.className = "wsm-session-folder";
    folderSpan.textContent = session.pasta;
    header.appendChild(folderSpan);

    card.appendChild(header);

    // Fonte da consulta: a transcrição (texto)
    const fonte = session.textFiles && session.textFiles.length > 0 ? session.textFiles[0] : null;

    if (fonte) {
      const fonteInfo = document.createElement("div");
      fonteInfo.className = "wsm-session-source-info";
      fonteInfo.innerHTML = `
        <span aria-hidden="true">${renderIcon("document-text")}</span>
        <span>Transcrição: ${escapeHtml(fonte.key.split("/").pop())} (${formatBytes(fonte.size)})</span>
      `;
      card.appendChild(fonteInfo);
    }

    // Runs existentes
    if (session.runs && session.runs.length > 0) {
      const runsWrap = document.createElement("div");
      runsWrap.className = "wsm-session-runs";

      for (const run of session.runs) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "wsm-run-pill dg-pill dg-glass dg-pill--link dg-press";
        pill.setAttribute("data-status", run.status);
        pill.title = `Documentação de ${formatDate(run.createdAt)} — ${statusLabel(run.status)}`;

        let iconName = "clock-circle";
        if (run.status === "complete") iconName = "check-circle";
        if (FAILED.has(run.status)) iconName = "danger-triangle";

        pill.innerHTML = `
          <span aria-hidden="true">${renderIcon(iconName)}</span>
          <span>${escapeHtml(statusLabel(run.status))}</span>
        `;
        pill.addEventListener("click", () => {
          state.session = session.pasta;
          selectRun(run.runId, true);
        });

        runsWrap.appendChild(pill);
      }
      card.appendChild(runsWrap);
    }

    // Ações
    const completedRun = session.runs ? session.runs.find((r) => r.status === "complete") : null;
    const actions = document.createElement("div");
    actions.className = "wsm-session-card-actions";

    if (fonte) {
      if (completedRun) {
        // Já tem run concluído: botão vidro "Abrir documentos" e discreto "Gerar de novo"
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "dg-btn dg-btn--glass dg-glass dg-size-sm dg-press";
        openBtn.innerHTML = `
          <span aria-hidden="true">${renderIcon("document-text")}</span>
          <span>Abrir documentos</span>
        `;
        openBtn.addEventListener("click", () => {
          state.session = session.pasta;
          selectRun(completedRun.runId, true);
        });
        actions.appendChild(openBtn);

        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "dg-btn dg-btn--ghost dg-size-sm dg-press";
        retryBtn.innerHTML = `
          <span aria-hidden="true">${renderIcon("refresh")}</span>
          <span>Gerar de novo</span>
        `;
        retryBtn.addEventListener("click", () => {
          if (window.confirm("Deseja gerar a documentação novamente para esta consulta?")) {
            startRun(session.pasta, fonte.key, true);
          }
        });
        actions.appendChild(retryBtn);
      } else {
        // Sem run concluído: botão principal sólido
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "dg-btn dg-btn--default dg-size-sm dg-press";
        startBtn.innerHTML = `
          <span aria-hidden="true">${renderIcon("magic-stick")}</span>
          <span>Gerar documentos</span>
        `;
        startBtn.addEventListener("click", () => {
          startRun(session.pasta, fonte.key, false);
        });
        actions.appendChild(startBtn);
      }
    } else {
      const semFonte = document.createElement("span");
      semFonte.className = "dg-index";
      semFonte.textContent = "Sem transcrição na pasta da consulta.";
      actions.appendChild(semFonte);
    }

    card.appendChild(actions);
    listEl.appendChild(card);
  }
}

// Disparo de Run
async function startRun(sessionName, sourceKey, force = false) {
  try {
    announce("Iniciando geração de documentos…");
    const data = await apiFetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientId: state.patientId,
        sourceKey,
        force,
      }),
    });

    state.session = sessionName;
    state.runId = data.runId;
    updateUrlParams();
    setView("detail");
    await loadSessions(state.patientId);
    selectRun(data.runId, true);
  } catch (err) {
    alert(`Erro ao iniciar geração: ${err.message}`);
  }
}

// Seleção e Polling de Run
async function selectRun(runId, navigate = true) {
  state.runId = runId;
  updateUrlParams();

  if (navigate) {
    setView("detail");
  }

  const detailTitle = document.getElementById("detail-title");
  if (detailTitle) {
    detailTitle.textContent = state.session ? `Consulta de ${formatDate(state.session)}` : "Documentos da consulta";
  }
  // Não deixar à mostra documentos de outro run enquanto este carrega.
  state.currentRun = null;
  state.currentResult = null;
  const docs = document.getElementById("documents-container");
  if (docs) docs.innerHTML = '<div class="wsm-loading-msg">Carregando…</div>';

  await pollRunStatus();
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

async function pollRunStatus() {
  stopPolling();
  const runId = state.runId;
  const pid = state.patientId;
  if (!runId || !pid) return;

  try {
    const statusData = await apiFetch(`/api/runs/${runId}?patientId=${encodeURIComponent(pid)}`);
    if (state.runId !== runId) return; // outro run foi escolhido enquanto este carregava
    state.currentRun = statusData;
    renderRunProgress(statusData);

    const isFinished = FINISHED.has(statusData.status);

    if (statusData.status === "complete") {
      announce("Documentação concluída com sucesso.");
      await loadRunResult(runId, pid);
      return;
    }

    if (isFinished) {
      announce("A geração dos documentos falhou.");
      const docs = document.getElementById("documents-container");
      if (docs) docs.innerHTML = "";
      return;
    }

    // Polling a cada 5s somente com a página visível
    if (!document.hidden) {
      state.pollTimer = setTimeout(pollRunStatus, 5000);
    }
  } catch (err) {
    console.error("Status polling error:", err);
  }
}

function renderRunProgress(run) {
  const section = document.getElementById("run-progress-section");
  const badge = document.getElementById("run-badge");
  const runIdDisp = document.getElementById("run-id-display");
  const errorBox = document.getElementById("run-error-box");

  if (!section) return;
  section.hidden = false;

  if (badge) badge.textContent = statusLabel(run.status).toUpperCase();
  if (runIdDisp) runIdDisp.textContent = run.runId;

  // Atualizar etapas
  const step1 = document.getElementById("step-1");
  const step2 = document.getElementById("step-2");
  const step3 = document.getElementById("step-3");
  const step4 = document.getElementById("step-4");

  [step1, step2, step3, step4].forEach((s) => {
    s?.classList.remove("dg-step--current");
    s?.removeAttribute("aria-current");
  });

  // queued → 1; running → 2; complete com a memória do paciente ainda sendo atualizada → 3; complete → 4.
  let current = null;
  if (run.status === "queued") current = step1;
  else if (run.status === "running" || run.status === "waiting") current = step2;
  else if (run.status === "complete") current = run.memoryStatus === "pending" ? step3 : step4;
  current?.classList.add("dg-step--current");
  current?.setAttribute("aria-current", "step");

  // Tratamento de erro
  if (FAILED.has(run.status)) {
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.innerHTML = `
        <span aria-hidden="true">${renderIcon("danger-triangle")}</span>
        <div class="wsm-error-text">${escapeHtml(run.error || "Ocorreu uma falha no processamento deste run.")}</div>
      `;
    }
  } else if (errorBox) {
    errorBox.hidden = true;
    errorBox.innerHTML = "";
  }
}

// Carregamento e renderização do Resultado
async function loadRunResult(runId, pid) {
  const docsContainer = document.getElementById("documents-container");
  if (!docsContainer) return;

  try {
    const result = await apiFetch(`/api/runs/${runId}/result?patientId=${encodeURIComponent(pid)}`);
    if (state.runId !== runId) return;
    state.currentResult = result;
    renderResult(result);
  } catch (err) {
    docsContainer.innerHTML = `<div class="wsm-empty-msg">Não foi possível carregar os documentos: ${escapeHtml(err.message)}</div>`;
  }
}

function renderResult(result) {
  const container = document.getElementById("documents-container");
  if (!container) return;
  container.innerHTML = "";

  if (!result || !result.documents || result.documents.length === 0) {
    container.innerHTML = '<div class="wsm-empty-msg">Nenhum documento gerado para este run.</div>';
    return;
  }

  // 1. Nota SOAP primeiro
  const notaDoc = result.documents.find((d) => d.type === "nota-soap");
  if (notaDoc) {
    container.appendChild(createDocumentCard(notaDoc, "Nota SOAP"));
  }

  // 2. Documentos derivados
  const derivatives = result.documents.filter((d) => d.type !== "nota-soap");
  for (const doc of derivatives) {
    const title = formatDocTitle(doc.type, doc.ordinal);
    container.appendChild(createDocumentCard(doc, title));
  }

  // 3. Documentos que não se aplicaram
  if (result.notApplicable && result.notApplicable.length > 0) {
    const naSection = document.createElement("section");
    naSection.className = "wsm-not-applicable-section";
    naSection.setAttribute("aria-label", "Documentos não aplicáveis");

    const naHeader = document.createElement("span");
    naHeader.className = "dg-eyebrow";
    naHeader.textContent = "NÃO SE APLICOU NESTA CONSULTA";
    naSection.appendChild(naHeader);

    const naList = document.createElement("div");
    naList.className = "wsm-not-applicable-list";

    for (const item of result.notApplicable) {
      const pill = document.createElement("span");
      pill.className = "dg-pill dg-glass wsm-not-applicable-pill";
      pill.textContent = DOC_TITLES[item] || item;
      naList.appendChild(pill);
    }
    naSection.appendChild(naList);
    container.appendChild(naSection);
  }

  // 4. Nome do paciente identificado na transcrição
  if (result.patientNameInAudio) {
    const patientNameCard = document.createElement("div");
    patientNameCard.className = "dg-paper dg-paper--pad";
    patientNameCard.innerHTML = `
      <span class="dg-eyebrow">PACIENTE IDENTIFICADO NA TRANSCRIÇÃO</span>
      <p class="dg-text wsm-patient-name">${escapeHtml(result.patientNameInAudio)}</p>
    `;
    container.appendChild(patientNameCard);
  }

  // 5. Tabela de Tokens por Agent (<details>)
  if (result.usage && result.usage.length > 0) {
    const usageDetails = document.createElement("details");
    usageDetails.className = "dg-paper wsm-details-block";

    const summary = document.createElement("summary");
    summary.textContent = "Uso de tokens por agent";
    usageDetails.appendChild(summary);

    const tableWrap = document.createElement("div");
    tableWrap.className = "wsm-details-content";

    const table = document.createElement("table");
    table.className = "wsm-mono-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th>Agent / Lente</th>
          <th>Entrada</th>
          <th>Saída</th>
          <th>Raciocínio</th>
        </tr>
      </thead>
      <tbody>
        ${result.usage
          .map(
            (u) => `
          <tr>
            <td>${escapeHtml(u.lens)}</td>
            <td>${u.usage?.inputTokens ?? "—"}</td>
            <td>${u.usage?.outputTokens ?? "—"}</td>
            <td>${u.usage?.thoughtTokens ?? "—"}</td>
          </tr>
        `,
          )
          .join("")}
      </tbody>
    `;
    tableWrap.appendChild(table);
    usageDetails.appendChild(tableWrap);
    container.appendChild(usageDetails);
  }

  // 7. Classificação (<details>)
  if (result.classificationText || result.classificationJson) {
    const classDetails = document.createElement("details");
    classDetails.className = "dg-paper wsm-details-block";

    const summary = document.createElement("summary");
    summary.textContent = "Classificação da consulta";
    classDetails.appendChild(summary);

    const contentWrap = document.createElement("div");
    contentWrap.className = "wsm-details-content";

    const pre = document.createElement("pre");
    pre.className = "wsm-json-pre";
    pre.textContent = result.classificationJson
      ? JSON.stringify(result.classificationJson, null, 2)
      : result.classificationText;

    contentWrap.appendChild(pre);
    classDetails.appendChild(contentWrap);
    container.appendChild(classDetails);
  }
}

// Criação de card de documento seguro (.dg-paper)
function createDocumentCard(doc, title) {
  const card = document.createElement("article");
  card.className = "dg-paper dg-paper--pad wsm-doc-card";

  const header = document.createElement("div");
  header.className = "wsm-doc-header";

  const h3 = document.createElement("h3");
  h3.className = "wsm-doc-title";
  h3.textContent = title;
  header.appendChild(h3);

  const actions = document.createElement("div");
  actions.className = "wsm-doc-actions";

  // Botão Copiar
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "dg-btn dg-btn--glass dg-glass dg-size-sm dg-press";
  copyBtn.innerHTML = `
    <span aria-hidden="true">${renderIcon("copy")}</span>
    <span class="btn-label">Copiar texto</span>
  `;
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(doc.text || "");
      const label = copyBtn.querySelector(".btn-label");
      if (label) label.textContent = "Copiado!";
      announce(`${title} copiado para a área de transferência.`);
      setTimeout(() => {
        if (label) label.textContent = "Copiar texto";
      }, 2000);
    } catch {
      alert("Não foi possível copiar o texto automaticamente.");
    }
  });
  actions.appendChild(copyBtn);

  // Botão Baixar .txt
  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "dg-btn dg-btn--ghost dg-size-sm dg-press";
  downloadBtn.innerHTML = `
    <span aria-hidden="true">${renderIcon("download")}</span>
    <span>Baixar .txt</span>
  `;
  downloadBtn.addEventListener("click", () => {
    const filename = `${doc.type || "documento"}-${state.session || "consulta"}.txt`;
    const blob = new Blob([doc.text || ""], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    announce(`Download do arquivo ${filename} iniciado.`);
  });
  actions.appendChild(downloadBtn);

  header.appendChild(actions);
  card.appendChild(header);

  // Texto do documento em elemento isolado e seguro (textContent)
  const content = document.createElement("div");
  content.className = "wsm-doc-content";
  content.textContent = doc.text || "";
  card.appendChild(content);

  return card;
}

// Inicialização de Eventos
function setupEventListeners() {
  // Busca de pacientes com debounce simples
  const searchInput = document.getElementById("patient-search");
  searchInput?.addEventListener("input", () => {
    renderPatients();
  });

  // Botão voltar no mobile
  const backBtn = document.getElementById("btn-back");
  backBtn?.addEventListener("click", handleBack);

  // Popstate para histórico do navegador
  window.addEventListener("popstate", () => {
    readUrlParams();
    syncUIWithState();
  });

  // Visibilidade para polling de run
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.runId && state.currentRun && !FINISHED.has(state.currentRun.status)) {
      pollRunStatus();
    } else if (document.hidden) {
      stopPolling();
    }
  });

  // Inserir ícone de voltar no botão mobile
  const backIconEl = document.getElementById("back-icon");
  if (backIconEl) {
    backIconEl.innerHTML = renderIcon("alt-arrow-left");
  }
}

function syncUIWithState() {
  setView(state.view);

  if (state.patients.length === 0) {
    loadPatients();
  } else {
    renderPatients();
  }

  if (state.patientId) {
    loadSessions(state.patientId);
  } else {
    renderSessions();
  }

  if (state.runId) {
    selectRun(state.runId, false);
  }
}

async function initApp() {
  readUrlParams();
  setupEventListeners();
  await loadHealth();
  syncUIWithState();
}

window.addEventListener("DOMContentLoaded", initApp);
