# WSM — Worker Scribe Meetings

Worker `wsm`, conta `definido-na-implantacao`. Sem URL `workers.dev` e sem preview. Custom domain `https://wsm.exemplo.dev`.

## Rotas HTTP

O Worker expõe quatro áreas no mesmo host:
- `/` → Redirecionamento 302 para `/app`.
- `/app` → 308 para `/app/` (mantém a query). `/app/` e `/app/*` → interface web estática via Workers Static Assets (`public/`); caminho de `/app/` sem arquivo devolve o `index.html` do diretório `/app/` (pedir `/app/index.html` direto faria o servidor de assets redirecionar em laço).
- `/api/*` → API JSON same-origin para a interface web, protegida por Cloudflare Access.
- `/mcp` → Endpoint MCP (JSON-RPC) para integrações externas.
- Demais rotas → 404 Not Found.

Todas as respostas de páginas e API injetam cabeçalhos de segurança:
- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`

## Segurança: Cloudflare Access na API

As rotas sob `/api/*` mostram documentos de consultas e não podem ficar abertas. Toda requisição em `/api/*` exige validação do JWT do Cloudflare Access:
1. Cabeçalho obrigatório: `Cf-Access-Jwt-Assertion`.
2. Verificação de assinatura RS256 via WebCrypto contra o endpoint de certificados da equipe: `https://voither.cloudflareaccess.com/cdn-cgi/access/certs` (com cache de chaves em memória).
3. Verificação de claims: `iss == ACCESS_TEAM_DOMAIN`, `aud == env.ACCESS_AUD` (ou presente na lista de audiences), `exp` não expirado e `nbf` respeitado.
4. Quando `ACCESS_AUD` estiver vazio ou não configurado no ambiente, a API responde HTTP 503 com `{ error: "access_not_configured" }`.
5. Se o token estiver ausente, expirado ou for inválido, a API responde HTTP 401 com `{ error: "unauthorized" }`.
6. Todas as respostas da API recebem `Cache-Control: no-store`.

## Interface Web (Design System NovoCOR)

A interface em `/app` foi construída sem bundler e sem passo de build adicional (`run_worker_first: true` com Static Assets):
- **Design System NovoCOR**: fundo branco absoluto (`#ffffff`), vidro (`.dg-glass`) unicamente sobre a Atmosfera animada (`.dg-atmos`), cards sólidos `.dg-paper` para leitura dos documentos SOAP e derivados.
- **Tipografia**: totalmente self-hosted via pacotes `@fontsource` latin (`.woff2` em `public/app/fonts/`), com DM Serif Display para a marca, Playfair Display para títulos, Nunito para corpo, Lato para ênfases e Roboto Mono para datas, status e IDs.
- **Ícones**: Solar Line Duotone (480 Design, CC BY 4.0) gerados em `public/app/icons.js` com gradiente iridescente (`iris-*`) na linha principal e traço cinza claro (`.dg-stroke--soft`) na segunda camada.
- **Responsividade**:
  - $\ge 1100\text{px}$: 3 colunas (Pacientes, Consultas, Run/Documentos).
  - $700\text{px} - 1099\text{px}$: 2 colunas.
  - $< 700\text{px}$: 1 coluna com navegação móvel e botão Voltar acessível.
- **Acessibilidade**: navegação por teclado, foco via `--focus-ring`, áreas de toque $\ge 44\text{px}$, suporte a `prefers-reduced-motion` e `prefers-contrast`, e feedbacks com `aria-live`.
- **Prevenção de vazamento / XSS**: escape rigoroso de todo dado vindo de buckets ou agentes, sem inserção de HTML arbitrário.

## Modelo e bindings

O modelo é o Gemini direto, não Workers AI. `GEMINI_MODEL` é `models/gemini-3.8-flash` para todos os agents e `GEMINI_THINKING_LEVEL` é `medium`; a chave vem do Secrets Store (`GEMINI_API_KEY`). Chamadas pela Interactions API em stream, com `store: false` e sem ferramentas. O limite de 120 s vale só até os cabeçalhos; o stream pode durar o quanto a geração precisar (sem evento por 10 min = conexão presa). Bindings: `BUCKET` (`wai-bucket`), `MEMORY` (Agent Memory `wsm-patients`), Durable Object `ScribeAgent` e Workflow `wsm-documentation` (`MeetingWorkflow`).

## Agentes

Um `ScribeAgent` por paciente, com o mesmo ID da pasta. Os agents são facets exportadas pelo entrypoint: `ClassificationLens`, `NotaLens` e `DerivativeLens` (uma instância por tipo de documento). Cada um tem SQL próprio e uma responsabilidade.

## Fluxo

1. A fonte é sempre texto: a transcrição da consulta (`<consulta>/wtm/transcricao.txt`) ou um `.txt/.md` da pasta. O texto é copiado para `<consulta>/wsm/input.txt` e lido do R2 — não há upload de áudio.
2. **LCC como consulta (function calling)**: a nota e os documentos declaram as ferramentas do LCC (`LCC_TOOLS` menos `lcc_verificar_documento`) na criação da interação — `tools: [{ function_declarations: [{ name, description, parameters }] }]`, com o JSON Schema de cada ferramenta. Quando o modelo tem dúvida sobre um termo técnico — nome de medicamento, dose ou posologia de referência, CID, termo técnico, palavra que a transcrição pode ter distorcido — ele pede a ferramenta (stream termina em `requires_action`, com parts `functionCall: { name, args }`). O agent executa cada chamada com o executor injetado (`callLccTool(this.env, name, args)`), devolve o resultado na mesma interação (`previous_interaction_id` + part `functionResponse: { name, response }`) e o modelo segue escrevendo; o laço repete enquanto vier `requires_action`, com teto de 50 rodadas por resposta (ao atingir, termina com o que tem). Erro numa chamada vira `{ error: "mensagem curta" }` para o modelo, sem quebrar o stream. O que está claro na fala não precisa de consulta; doses ditas na consulta nunca são trocadas pelas de referência; nada da consulta ao LCC (ferramentas, resultados, rodadas) aparece nos documentos nem no manifest. O MCP continua expondo as `lcc_*` (inclusive `lcc_verificar_documento`).
3. Todos os agents são disparados ao mesmo tempo sobre a mesma transcrição. As instruções de cada um vão no `system_instruction`; o input é o texto mais os dados conhecidos (paciente, data, médico, cidade, orientação da memória). O `ClassificationLens` não recebe ferramentas: só a nota e os documentos consultam o LCC.
4. Nota SOAP: prompt do atalho ConsultaSOAP, sem marca `[verificar]` e sem seção OBSERVAÇÕES. A linha `PACIENTE:` sai do texto e vai para o manifest; a data da consulta entra no título e no campo Data.
5. Documentos: cada agent recebe o escopo do seu tipo (critérios do antigo passe de detecção de atos) e o modelo do documento. Responde `NAO_SE_APLICA` quando o ato não aconteceu, ou um ou mais documentos separados por `===DOCUMENTO===`. Não há mais detecção de atos nem filtro antes dos documentos.
6. Não existe conferência depois de escrever: nenhum passo relê o texto gerado para verificar termos (não há `verify.ts`, `terminologyVerification` nem relatório de grounding). Falha de um agent, depois das tentativas do passo, não interrompe os demais. O run só falha se nenhum documento sair.

## Saídas

`<pasta da consulta>/wsm/` (nomes fixos, refazer substitui): `nota-soap.md`, `classificacao.json`, `receitas/receita-N.md`, `<tipo>.md`, `manifest.json` (documentos, tipos não aplicáveis, uso de tokens por agent). O manifest e o result não têm `warnings`, `terminologyVerification` nem campos `lcc`/`grounding` por documento: nada de estado de processamento é exposto. Nunca sobrescreve a fonte. A nota entra na memória do paciente (`wsm-patients`).

## RPC e MCP

`WsmRPC`: `health`, `start`, `status`, `result`, `listRuns`, `consult`. O mesmo contrato está em `POST https://wsm.exemplo.dev/mcp` (JSON-RPC). As ferramentas `lcc_*` do MCP (CID, medicamento, princípio ativo/DCB, posologia, interações, normas de prescrição, protocolos e pergunta livre) continuam como consulta terminológica. Autenticação por bearer só se o secret `WSM_MCP_TOKEN` existir.

## Identidade dos subagentes

Build Wrangler com keep_names=true e minify=false; nomes de ScribeAgent e das classes de agents fixados explicitamente para corresponder aos exports.

## Tracing

Workers traces enabled with head_sampling_rate=1. Custom cloudflare:workers tracing spans wrap ScribeAgent operations, lens runs, subagent dispatch and Gemini streaming calls. GenAI identity uses shared class names, hashed instance IDs and run IDs for conversations. Model spans record Gemini model, response ID, status and token usage. No messages, prompts, tool arguments or results are attached as custom span payloads. No approval spans are emitted because this pipeline has no approval flow.

## Ícones

`public/app/icons.js` é gerado de `@iconify-json/solar` por `scripts/gen-icons.cjs` (`npm i -D @iconify-json/solar && node scripts/gen-icons.cjs public/app/icons.js`). Para um ícone novo, acrescente o nome no mapa do script e gere de novo.

## Pendente para a interface funcionar

Criar a aplicação do Cloudflare Access (self-hosted) para `wsm.exemplo.dev/app` e `wsm.exemplo.dev/api`, sem incluir `/mcp`, e preencher `ACCESS_AUD` em `wrangler.jsonc` com o AUD dela. Até lá, `/api/*` responde 503 e a interface mostra "Acesso não configurado".
