// WSM — Interface de Documentação Clínica inspirada na UX do WTM
// Sempre conectado ao wai-bucket/patients

const $ = (id) => document.getElementById(id);

const state = {
  patients: [],
  selectedPatient: null, // { id, name }
  consultas: [],
  selectedConsulta: null, // objeto de consulta selecionada
  activeRunId: null,
  pollTimer: null,
  activeDocIndex: 0,
  docs: [],
};

const CONSULTA_ID = /^(\d{4}-\d{2}-\d{2})_(\d+)$/;
const DATE_FMT = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function slugify(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

function formatConsultaTitle(pasta) {
  const m = CONSULTA_ID.exec(pasta || "");
  if (!m) return pasta || "Consulta";
  try {
    const d = new Date(`${m[1]}T00:00:00Z`);
    return `${DATE_FMT.format(d)}, consulta ${m[2]}`;
  } catch {
    return pasta;
  }
}

function liveAnnounce(msg) {
  const el = $("live-announcer");
  if (el) el.textContent = msg;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { Accept: "application/json", ...options.headers },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `Erro ${res.status}`);
  return data;
}

/* ---------- 1. PACIENTES E AUTOCOMPLETE SUSPENSO ---------- */

async function loadPatients() {
  const badge = $("patient-count-badge");
  if (badge) badge.textContent = "Carregando…";

  try {
    const data = await api("/api/patients");
    state.patients = Array.isArray(data) ? data : [];
    if (badge) badge.textContent = `${state.patients.length} pacientes`;

    // Se a URL tinha paciente salvo, restaura
    const q = new URLSearchParams(window.location.search);
    const pParam = q.get("patient");
    if (pParam) {
      const match = state.patients.find((p) => p.id === pParam || slugify(p.name) === slugify(pParam));
      if (match) {
        selectPatient(match, false);
      }
    }
  } catch (err) {
    if (badge) badge.textContent = "Erro ao carregar";
    $("patient-hint").textContent = `Não foi possível carregar pacientes: ${err.message}`;
  }
}

function renderSuggestions() {
  const suggestEl = $("patient-suggest");
  const inputEl = $("patient");
  const query = slugify(inputEl.value);

  if (document.activeElement !== inputEl) {
    suggestEl.hidden = true;
    return;
  }

  // Se o campo está vazio, exibe os primeiros 10 pacientes em ordem
  let matches = [];
  if (!query) {
    matches = state.patients.slice(0, 10);
  } else {
    matches = state.patients
      .filter((p) => slugify(p.name).includes(query) || p.id.includes(query))
      .slice(0, 10);
  }

  if (matches.length === 0) {
    suggestEl.innerHTML = `<li style="padding:10px 12px; font-size:13px; color:var(--muted)">Nenhum paciente encontrado</li>`;
    suggestEl.hidden = false;
    return;
  }

  suggestEl.innerHTML = matches
    .map(
      (p) => `
      <li role="option">
        <button type="button" data-id="${p.id}" data-name="${p.name}">
          <span>${p.name}</span>
          <small>patients/${p.id}/</small>
        </button>
      </li>
    `
    )
    .join("");

  suggestEl.hidden = false;
}

function selectPatient(patient, updateUrl = true) {
  state.selectedPatient = patient;
  state.selectedConsulta = null;
  state.consultas = [];
  state.activeRunId = null;
  stopPolling();

  $("patient").value = patient.name;
  $("patient-suggest").hidden = true;
  $("patient-hint").innerHTML = `Pasta selecionada: <strong>patients/${patient.id}/</strong>`;

  if (updateUrl) {
    syncUrl();
  }

  loadConsultas(patient.id);
}

/* ---------- 2. CONSULTAS DO PACIENTE ---------- */

async function loadConsultas(patientId) {
  const panel = $("consulta-panel");
  const listEl = $("consulta-list");
  const hintEl = $("consulta-hint");
  const docsPanel = $("docs-panel");

  panel.hidden = false;
  docsPanel.hidden = true;
  listEl.innerHTML = `<li style="padding:14px; text-align:center; color:var(--muted)">Buscando consultas na pasta patients/${patientId}/…</li>`;

  try {
    const data = await api(`/api/sessions?patientId=${encodeURIComponent(patientId)}`);
    state.consultas = Array.isArray(data) ? data : [];

    if (state.consultas.length === 0) {
      listEl.innerHTML = `<li class="choice" style="cursor:default; color:var(--muted)">Nenhuma subpasta de consulta encontrada nesta pasta.</li>`;
      hintEl.textContent = "";
      return;
    }

    renderConsultasList();

    // Se veio consulta na URL, restaura
    const q = new URLSearchParams(window.location.search);
    const sessionParam = q.get("session");
    if (sessionParam) {
      const match = state.consultas.find((c) => c.pasta === sessionParam);
      if (match) {
        selectConsulta(match, false);
      }
    }
  } catch (err) {
    listEl.innerHTML = `<li style="padding:14px; color:var(--muted)">Erro ao carregar consultas: ${err.message}</li>`;
  }
}

function renderConsultasList() {
  const listEl = $("consulta-list");
  listEl.innerHTML = state.consultas
    .map((c) => {
      const texto = (c.textFiles || [])[0];
      const fonteLabel = texto ? `${texto.key.split("/").pop()} (${formatBytes(texto.size)})` : "Sem transcrição";
      const isSelected = state.selectedConsulta && state.selectedConsulta.pasta === c.pasta;
      const runsCount = (c.runs || []).length;
      const statusNote = runsCount > 0 ? `· ${runsCount} doc(s) já gerado(s)` : "";

      return `
        <li>
          <button type="button" class="choice" data-pasta="${c.pasta}" aria-pressed="${isSelected}">
            <div>
              <span class="choice-title">${formatConsultaTitle(c.pasta)}</span>
              <span class="choice-sub">${fonteLabel} ${statusNote}</span>
            </div>
            <span class="pill">${texto ? "Transcrição disponível" : "Pendente"}</span>
          </button>
        </li>
      `;
    })
    .join("");
}

function selectConsulta(consulta, updateUrl = true) {
  state.selectedConsulta = consulta;
  renderConsultasList();

  const docsPanel = $("docs-panel");
  docsPanel.hidden = false;

  const texto = (consulta.textFiles || [])[0];
  const textNameEl = $("text-filename");
  const textSizeEl = $("text-size-pill");
  const textDescEl = $("text-desc");
  const btnGen = $("btn-generate");
  const btnRegen = $("btn-regenerate");

  if (texto) {
    const filename = texto.key.split("/").pop();
    textNameEl.textContent = filename;
    textSizeEl.textContent = formatBytes(texto.size);
    textDescEl.textContent = `Transcrição localizada em ${texto.key}. Pronta para gerar a documentação clínica.`;
    btnGen.disabled = false;
  } else {
    textNameEl.textContent = "Nenhuma transcrição encontrada";
    textSizeEl.textContent = "0 B";
    textDescEl.textContent = `Esta consulta (${consulta.pasta}) não tem wtm/transcricao.txt nem arquivo .txt/.md na pasta.`;
    btnGen.disabled = true;
  }

  // Verifica se já existe run anterior
  const latestRun = (consulta.runs || [])[0];
  if (latestRun) {
    btnRegen.hidden = false;
    $("docs-status-badge").textContent = latestRun.status === "completed" ? "Concluído" : "Existente";
    loadRunResult(latestRun.runId);
  } else {
    btnRegen.hidden = true;
    $("docs-status-badge").textContent = "Pendente";
    $("docs-output").hidden = true;
    $("progress-box").hidden = true;
  }

  if (updateUrl) {
    syncUrl();
  }

  docsPanel.scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- 3. GERAÇÃO E POLING DE DOCUMENTOS ---------- */

async function startGeneration(force = false) {
  if (!state.selectedPatient || !state.selectedConsulta) return;
  const texto = (state.selectedConsulta.textFiles || [])[0];
  if (!texto) {
    alert("Nenhuma transcrição disponível para esta consulta.");
    return;
  }

  const btnGen = $("btn-generate");
  const btnRegen = $("btn-regenerate");
  btnGen.disabled = true;
  btnRegen.disabled = true;

  const progressBox = $("progress-box");
  const progressText = $("progress-status-text");
  const progressFill = $("progress-fill");
  const docsBadge = $("docs-status-badge");

  progressBox.hidden = false;
  $("docs-output").hidden = true;
  progressText.textContent = "Iniciando agentes do ScribeAgent…";
  progressFill.style.width = "15%";
  docsBadge.textContent = "Processando";

  liveAnnounce("Iniciando geração de documentação clínica.");

  try {
    const data = await api("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientId: state.selectedPatient.id,
        sourceKey: texto.key,
        force,
      }),
    });

    state.activeRunId = data.runId;
    syncUrl();
    pollRunStatus();
  } catch (err) {
    alert(`Erro ao iniciar geração: ${err.message}`);
    btnGen.disabled = false;
    btnRegen.disabled = false;
    progressBox.hidden = true;
    docsBadge.textContent = "Erro";
  }
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

async function pollRunStatus() {
  stopPolling();
  if (!state.activeRunId || !state.selectedPatient) return;

  const progressText = $("progress-status-text");
  const progressStepText = $("progress-step-text");
  const progressFill = $("progress-fill");
  const docsBadge = $("docs-status-badge");

  try {
    const run = await api(`/api/runs/${encodeURIComponent(state.activeRunId)}?patientId=${encodeURIComponent(state.selectedPatient.id)}`);

    const status = run.status || "processing";
    const step = run.step || 1;

    progressFill.style.width = `${Math.min(95, step * 25)}%`;
    progressStepText.textContent = `Etapa ${step} de 4`;

    // Atualiza indicadores de etapas
    for (let i = 1; i <= 4; i++) {
      const dot = $(`dot-${i}`);
      if (dot) dot.className = i <= step ? "step-dot active" : "step-dot";
    }

    if (status === "completed" || status === "complete" || status === "done" || status === "terminated") {
      progressFill.style.width = "100%";
      progressText.textContent = "Documentação finalizada!";
      docsBadge.textContent = "Concluído";
      liveAnnounce("Documentação clínica gerada com sucesso.");

      setTimeout(() => {
        $("progress-box").hidden = true;
        loadRunResult(state.activeRunId);
        $("btn-generate").disabled = false;
        $("btn-regenerate").disabled = false;
        $("btn-regenerate").hidden = false;
      }, 1000);
      return;
    }

    if (status === "failed" || status === "error") {
      progressText.textContent = `Falha na geração: ${run.error || "Erro desconhecido"}`;
      docsBadge.textContent = "Falhou";
      $("btn-generate").disabled = false;
      $("btn-regenerate").disabled = false;
      return;
    }

    progressText.textContent = `Processando: ${status}…`;
    state.pollTimer = setTimeout(pollRunStatus, 3500);
  } catch (err) {
    progressText.textContent = `Erro de conexão: ${err.message}`;
    state.pollTimer = setTimeout(pollRunStatus, 5000);
  }
}

async function loadRunResult(runId) {
  if (!state.selectedPatient) return;
  const docsOutput = $("docs-output");

  try {
    const result = await api(`/api/runs/${encodeURIComponent(runId)}/result?patientId=${encodeURIComponent(state.selectedPatient.id)}`);
    const docs = result.documents || result.docs || [];
    state.docs = docs;

    if (docs.length === 0) {
      docsOutput.innerHTML = `<p style="padding:14px; color:var(--muted)">Nenhum documento retornado.</p>`;
      docsOutput.hidden = false;
      return;
    }

    renderDocuments(docs);
    docsOutput.hidden = false;
  } catch (err) {
    console.error("Erro ao carregar resultado:", err);
  }
}

function renderDocuments(docs) {
  const tabsEl = $("docs-tabs");
  const contentEl = $("docs-content");

  tabsEl.innerHTML = docs
    .map((doc, idx) => {
      const title = doc.title || doc.type || `Documento ${idx + 1}`;
      const isSelected = idx === state.activeDocIndex;
      return `
        <button type="button" class="tab-btn" data-doc-idx="${idx}" role="tab" aria-selected="${isSelected}">
          ${title}
        </button>
      `;
    })
    .join("");

  const activeDoc = docs[state.activeDocIndex] || docs[0];
  const docTitle = activeDoc.title || activeDoc.type || "Documento Clínico";
  const docBody = activeDoc.text || activeDoc.body || activeDoc.markdown || "";

  contentEl.innerHTML = `
    <article class="doc-viewer">
      <div class="doc-viewer-header">
        <h4 class="doc-viewer-title">${docTitle}</h4>
        <button type="button" class="btn-secondary" id="btn-copy-doc">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
          <span id="copy-btn-text">Copiar</span>
        </button>
      </div>
      <pre class="doc-text" id="active-doc-text">${escapeHtml(docBody)}</pre>
    </article>
  `;

  // Listener para cópia
  const btnCopy = $("btn-copy-doc");
  btnCopy?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(docBody);
      const copyText = $("copy-btn-text");
      if (copyText) copyText.textContent = "Copiado!";
      setTimeout(() => {
        if (copyText) copyText.textContent = "Copiar";
      }, 2000);
    } catch {
      alert("Não foi possível copiar automaticamente para a área de transferência.");
    }
  });
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function syncUrl() {
  const q = new URLSearchParams();
  if (state.selectedPatient) q.set("patient", state.selectedPatient.id);
  if (state.selectedConsulta) q.set("session", state.selectedConsulta.pasta);
  if (state.activeRunId) q.set("run", state.activeRunId);
  const newUrl = q.toString() ? `/?${q.toString()}` : "/";
  window.history.replaceState(null, "", newUrl);
}

/* ---------- 4. EVENT LISTENERS E INICIALIZAÇÃO ---------- */

function setupEvents() {
  const patientInput = $("patient");
  const suggestEl = $("patient-suggest");

  // Autocomplete: foco e digitação
  patientInput.addEventListener("focus", () => {
    renderSuggestions();
  });

  patientInput.addEventListener("input", () => {
    renderSuggestions();
  });

  // Fechar dropdown ao clicar fora
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".combo")) {
      suggestEl.hidden = true;
    }
  });

  // Seleção na lista suspensa
  suggestEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-id]");
    if (!btn) return;
    const id = btn.dataset.id;
    const name = btn.dataset.name;
    selectPatient({ id, name });
  });

  // Botão trocar paciente
  $("btn-change-patient")?.addEventListener("click", () => {
    patientInput.value = "";
    patientInput.focus();
    renderSuggestions();
    $("consulta-panel").hidden = true;
    $("docs-panel").hidden = true;
    $("patient-hint").textContent = "Escolha outro paciente na lista suspensa.";
  });

  // Seleção de consulta
  $("consulta-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".choice[data-pasta]");
    if (!btn) return;
    const pasta = btn.dataset.pasta;
    const match = state.consultas.find((c) => c.pasta === pasta);
    if (match) {
      selectConsulta(match);
    }
  });

  // Geração de documentos
  $("btn-generate")?.addEventListener("click", () => startGeneration(false));
  $("btn-regenerate")?.addEventListener("click", () => startGeneration(true));

  // Tabs de documentos
  $("docs-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-btn[data-doc-idx]");
    if (!btn) return;
    state.activeDocIndex = Number(btn.dataset.docIdx) || 0;
    renderDocuments(state.docs);
  });
}

window.addEventListener("DOMContentLoaded", () => {
  setupEvents();
  loadPatients();
});
