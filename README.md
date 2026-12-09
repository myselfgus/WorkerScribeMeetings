<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/voither-fina-escuro.svg">
    <img src="docs/marca/voither-fina.svg" alt="Voither" width="240">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/ambiance-logo-escuro.svg">
    <img src="docs/marca/ambiance-logo.svg" alt="Voither Ambiance" width="260">
  </picture>
</p>

<h1 align="center">WSM · Worker Scribe Meetings</h1>

<p align="center">
  <img alt="Em produção" src="https://img.shields.io/badge/status-em%20produ%C3%A7%C3%A3o-AF283D?style=flat-square">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20Workflows%20%C2%B7%20Agents%20SDK-AF283D?style=flat-square">
  <img alt="Nota SOAP" src="https://img.shields.io/badge/documenta%C3%A7%C3%A3o-nota%20SOAP%20%C2%B7%20documentos-AF283D?style=flat-square">
</p>

<p align="center">
  Parte do <a href="https://github.com/myselfgus/StageAmbiance">Voither Ambiance</a>
</p>

---

O **WSM** escreve a documentação clínica da consulta. Recebe a transcrição integral, feita pelo [WTM](https://github.com/myselfgus/WorkerTranscribeMeeting), e devolve a **nota SOAP**, com Exame do Estado Mental, e só os documentos que a consulta pede: receita, pedido de exames, atestado, encaminhamento, laudo ou relatório.

Três ideias organizam o projeto. A primeira é que **a fonte é sempre o texto da consulta**: o WSM nunca recebe áudio, e a consulta anterior só entra como continuidade. A segunda é que **um agente escreve um documento**: cada tipo tem as suas instruções e a sua responsabilidade, e todos trabalham ao mesmo tempo sobre a mesma transcrição. A terceira é que **a terminologia oficial é consultada, não decorada**: diante de um termo, uma dose ou um código duvidoso, o modelo pergunta à base antes de escrever.

O WSM escreve o texto para o médico conferir. Emitir e assinar receitas e documentos é papel do [Apotheca](https://github.com/myselfgus/apotheca), sempre a pedido do médico.

Este repositório é o worker `wsm` (Cloudflare Workers, TypeScript).

## Sumário

- [Na Voither](#na-voither)
- [O que o WSM escreve](#o-que-o-wsm-escreve)
- [Arquitetura](#arquitetura)
- [Da transcrição aos documentos](#da-transcrição-aos-documentos)
- [Quais documentos escrever](#quais-documentos-escrever)
- [Os agentes de documento](#os-agentes-de-documento)
- [Terminologia clínica](#terminologia-clínica)
- [Consulta anterior](#consulta-anterior)
- [Saídas](#saídas)
- [Execuções](#execuções)
- [Pontos de acesso](#pontos-de-acesso)
- [Ligações com a plataforma](#ligações-com-a-plataforma)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Identidade da interface](#identidade-da-interface)
- [Recursos e dados](#recursos-e-dados)
- [Tecnologia](#tecnologia)
- [Comandos](#comandos)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Testes](#testes)
- [Sobre esta cópia pública](#sobre-esta-cópia-pública)
- [Autoria](#autoria)

## Na Voither

A **Voither** é a plataforma. Cada módulo dela tem um nome, um ícone e uma cor. Este repositório (Worker `wsm`) faz parte do **Voither Ambiance**.

| | Módulo | Papel | Cor | Código público |
|---|---|---|---|---|
| <img src="docs/marca/praticien.svg" alt="" height="22"> | Voither Praticien | médico | esmeralda `#00764F` | [StagePraticien](https://github.com/myselfgus/StagePraticien) |
| <img src="docs/marca/utente.svg" alt="" height="22"> | Voither Utente | paciente | safira `#3A58C3` | [WorkerPatientAgent](https://github.com/myselfgus/WorkerPatientAgent) |
| <img src="docs/marca/kalender.svg" alt="" height="22"> | Voither Kalender | agenda | água-marinha `#008399` | [StageSchedular](https://github.com/myselfgus/StageSchedular) |
| <img src="docs/marca/ambiance.svg" alt="" height="22"> | **Voither Ambiance** | consulta | rubi `#AF283D` | [StageAmbiance](https://github.com/myselfgus/StageAmbiance), [WorkerScribeMeetings](https://github.com/myselfgus/WorkerScribeMeetings) |
| <img src="docs/marca/sema.svg" alt="" height="22"> | Voither Sema | linguagem | ametista `#7945AB` | [StageSemiolex](https://github.com/myselfgus/StageSemiolex) |
| <img src="docs/marca/apotheca.svg" alt="" height="22"> | Voither Apotheca | prescrição | topázio `#AB7306` | [apotheca](https://github.com/myselfgus/apotheca) |
| <img src="docs/marca/ward.svg" alt="" height="22"> | Voither Ward | gestão | cornalina `#B64E10` | — |
| <img src="docs/marca/polypress.svg" alt="" height="22"> | Voither Polypress | mídia | turmalina `#A8347F` | [WorkerMultimodalMedia](https://github.com/myselfgus/WorkerMultimodalMedia) |

Infraestrutura comum aos módulos: [WorkerDevelopWorker](https://github.com/myselfgus/WorkerDevelopWorker), [UsersAccessEntrance](https://github.com/myselfgus/UsersAccessEntrance), [TrainingNewTrainees](https://github.com/myselfgus/TrainingNewTrainees), [LinguisticClinicalCorpus](https://github.com/myselfgus/LinguisticClinicalCorpus), [StageRTT](https://github.com/myselfgus/StageRTT), [StageMCP](https://github.com/myselfgus/StageMCP).

### Com quem este serviço conversa

```mermaid
flowchart LR
  n_wsm(["WSM<br/>wsm"]):::ambiance
  n_lcc["LCC<br/>lcc"]
  n_s_ambiance["Voither Ambiance<br/>s-ambiance"]:::ambiance
  n_dr_doctor["Voither Praticien<br/>dr-doctor"]:::praticien
  n_wsk["PatientAgent<br/>wsk"]:::utente
  n_wsm -->|"LccRPC"| n_lcc
  n_s_ambiance -->|"WsmRPC"| n_wsm
  n_dr_doctor -->|"WsmRPC"| n_wsm
  n_wsk -->|"WsmRPC"| n_wsm
  classDef praticien stroke:#00764F,stroke-width:2px
  classDef utente stroke:#3A58C3,stroke-width:2px
  classDef ambiance stroke:#AF283D,stroke-width:2px
  style n_wsm stroke-width:4px
```

As setas vêm das ligações de serviço declaradas no `wrangler.jsonc` deste repositório e dos outros repositórios públicos da Voither. O rótulo da seta é o ponto de entrada chamado (`fetch` quando a chamada é HTTP).

## O que o WSM escreve

| Documento | Quando |
|---|---|
| **Nota SOAP** com Exame do Estado Mental | sempre; se ela falhar, a execução falha e pode ser refeita |
| Receita | quando houve prescrição na consulta; pode haver mais de uma |
| Pedido de exames | quando exames foram pedidos |
| Atestado | quando foi combinado |
| Encaminhamento | quando houve encaminhamento |
| Laudo | quando foi pedido |
| Relatório | quando foi pedido |

Além dos documentos, cada execução registra uma **classificação do encontro**: se foi consulta inicial, evolução, retorno ou intercorrência; se há familiares falando; e os trechos que sustentam a classificação.

## Arquitetura

```mermaid
flowchart LR
  subgraph entradas[Entradas]
    wtm[WTM<br/>transcrição pronta]
    amb[Ambiance e outros workers<br/>RPC]
    web[Interface web]
    mcp[MCP]
  end

  subgraph worker[worker wsm]
    sa[ScribeAgent<br/>um por paciente]
    wf[[MeetingWorkflow]]
    dec[Decisão dos documentos<br/>modelo de decisão]
    cl[Agente de classificação]
    nota[Agente da nota SOAP]
    der[Agentes de documento<br/>um por tipo]
  end

  r2[(Pasta da consulta<br/>R2)]
  mem[(Agent Memory<br/>wsm-patients)]
  lcc[LCC<br/>terminologia oficial]
  gem{{Modelo de escrita<br/>Vertex AI e reserva}}

  wtm --> sa
  amb --> sa
  web --> sa
  mcp --> sa
  sa --> wf
  wf --> dec
  wf --> cl
  wf --> nota
  wf --> der
  cl --> gem
  nota --> gem
  der --> gem
  nota -->|ferramentas| lcc
  der -->|ferramentas| lcc
  wf --> r2
  wf --> mem
```

| Recurso | Uso |
|---|---|
| Durable Object `ScribeAgent` (SQLite) | um por paciente, com o mesmo nome da pasta; histórico das execuções |
| Subagentes | classificação, nota e um por tipo de documento, cada um com armazenamento próprio |
| Workflow `MeetingWorkflow` | execução durável, etapa por etapa |
| R2 `wai-bucket` | cópia da fonte e documentos, na pasta da consulta |
| Agent Memory `wsm-patients` | memória de cada paciente, alimentada pela nota |
| Workers AI | modelo de decisão |
| Service binding `LCC` | terminologia |

## Da transcrição aos documentos

```mermaid
sequenceDiagram
  autonumber
  participant T as WTM
  participant S as ScribeAgent
  participant W as MeetingWorkflow
  participant C as Modelo de decisão
  participant G as Agentes de escrita
  participant L as LCC
  participant R as Pasta da consulta

  T->>S: start (transcrição pronta)
  S->>S: mesma fonte e mesmas instruções? reaproveita a execução
  S->>W: nova execução
  W->>R: copia a transcrição para wsm/input.txt
  W->>R: procura a consulta anterior
  W->>C: para cada tipo de documento: aconteceu?
  C-->>W: probabilidade de sim para cada tipo
  par ao mesmo tempo
    W->>G: nota SOAP
    G->>L: consulta quando há dúvida
    L-->>G: grafia e código oficiais
  and
    W->>G: cada documento escolhido
  and
    W->>G: classificação do encontro
  end
  W->>R: apaga a saída anterior e grava os documentos
  W->>R: manifest.json
  W->>S: nota na memória do paciente, consumo por agente
  W->>S: execução concluída
```

Cada etapa do workflow tem configuração própria de tentativas: as de leitura e gravação são curtas, e as de modelo têm prazo longo. A falha de um documento, depois das tentativas, **não interrompe os outros**. Só a falha da nota SOAP derruba a execução.

## Quais documentos escrever

Antes de gastar uma chamada de escrita para cada tipo, um modelo de decisão responde a uma pergunta de sim ou não por documento. Ele não escreve nada: devolve a probabilidade de cada resposta.

```mermaid
flowchart TD
  t[Transcrição] --> longa{Muito longa?}
  longa -->|sim| corte[Começo e fim<br/>receitas, ajustes e retorno costumam estar no fim]
  longa -->|não| inteira[Texto inteiro]
  corte --> perg
  inteira --> perg[Uma pergunta por tipo:<br/>houve este ato na consulta?]
  perg --> prob{Probabilidade de sim<br/>maior ou igual a 0,3?}
  prob -->|sim| escreve[Agente do documento escreve]
  prob -->|não| pula[Tipo não aplicável]
  escreve --> resp{Resposta do agente}
  resp -->|NAO_SE_APLICA| nada[Nenhum arquivo é gravado]
  resp -->|um ou mais documentos| grava[Grava]
```

O limiar é baixo de propósito. Um documento a mais custa uma chamada, e o agente ainda pode responder que não se aplica. Um documento perdido é pior. Se o modelo de decisão falhar, todos os tipos seguem para os agentes.

## Os agentes de documento

Cada agente é um subagente do `ScribeAgent` do paciente, com uma única responsabilidade. Todos recebem a mesma fonte e são disparados ao mesmo tempo.

| Agente | Instruções | Saída |
|---|---|---|
| Classificação | [`01-classificacao.md`](src/prompts/01-classificacao.md) | JSON validado por esquema, com citações curtas que sustentam a classificação |
| Nota SOAP | [`nota-soap.md`](src/prompts/nota-soap.md) | nota em texto, com Exame do Estado Mental |
| Receita | [`prescricao.md`](src/prompts/prescricao.md) | uma ou mais receitas |
| Pedido de exames | [`solicitacao-exames.md`](src/prompts/solicitacao-exames.md) | pedido |
| Atestado | [`atestado.md`](src/prompts/atestado.md) | atestado |
| Encaminhamento | [`encaminhamento.md`](src/prompts/encaminhamento.md) | encaminhamento |
| Laudo | [`laudo.md`](src/prompts/laudo.md) | laudo |
| Relatório | [`relatorio.md`](src/prompts/relatorio.md) | relatório |

O que cada agente recebe: as instruções do seu tipo, o texto da consulta e os dados conhecidos (paciente, data, médico, cidade e a orientação da memória).

Acabamento, feito por código e não pelo modelo:

- a marcação é removida e a estrutura mantida, para o documento sair como texto puro;
- na nota, a linha do paciente sai do texto e vai para o manifesto, e a data da consulta entra no título;
- a nota só é considerada completa quando chega à última seção do formato;
- dois documentos do mesmo tipo vêm separados por uma linha fixa e viram arquivos distintos.

Não há uma etapa de conferência depois da escrita. O médico confere tudo antes de usar.

## Terminologia clínica

O [LCC](https://github.com/myselfgus/LinguisticClinicalCorpus) é a consulta terminológica oficial. Ele entra como **ferramentas do modelo**, e não como texto colado nas instruções.

```mermaid
sequenceDiagram
  participant G as Agente de escrita
  participant L as LCC
  Note over G: a transcrição diz um nome de remédio<br/>que pode ter sido distorcido
  G->>L: lcc_medicamento_verificar
  L-->>G: nome oficial e veredito
  G->>L: lcc_posologia_conferir
  L-->>G: faixa de referência
  Note over G: escreve com a grafia oficial<br/>e mantém a dose dita na consulta
```

| Ferramenta | Para quê |
|---|---|
| `lcc_cid_verificar`, `lcc_cid_buscar` | CID-10 |
| `lcc_medicamento_verificar`, `lcc_principio_ativo` | medicamento e princípio ativo |
| `lcc_posologia`, `lcc_posologia_conferir` | posologia de referência |
| `lcc_interacoes` | interações |
| `lcc_normas_prescricao` | normas de prescrição |
| `lcc_protocolos` | protocolos |
| `lcc_perguntar` | pergunta livre à base |

Duas regras fixam o papel dessa consulta. **As doses ditas na consulta nunca são trocadas pelas de referência.** E nada do que foi consultado aparece no documento: o que ficou claro na fala nem precisa de consulta.

## Consulta anterior

Para dar continuidade (o que estava prescrito, o que foi combinado), o workflow procura, da consulta mais recente para trás, a nota da consulta anterior. Ela vai no contexto dos agentes marcada como **consulta anterior**, e nunca como fato da consulta de hoje.

## Saídas

```
patients/{slug}/AAAA-MM-DD_n/
├── wtm/transcricao.txt          a fonte
└── wsm/
    ├── input.txt                cópia da fonte usada nesta execução
    ├── nota-soap.md
    ├── classificacao.json
    ├── receitas/receita-1.md
    ├── atestado.md              e os outros tipos, quando se aplicam
    └── manifest.json            documentos, tipos não aplicáveis e consumo por agente
```

Os nomes são fixos e refazer substitui a saída anterior. Cada arquivo leva nos metadados o paciente, a execução e a versão da fonte. A fonte aceita é só a transcrição da consulta: a do WTM, a de consultas antigas ou um texto solto na raiz da pasta da consulta.

## Execuções

```mermaid
stateDiagram-v2
  [*] --> registrada: start
  registrada --> decidindo: fonte copiada
  decidindo --> escrevendo: tipos escolhidos
  escrevendo --> gravando: nota pronta
  escrevendo --> falhou: nota falhou
  gravando --> concluida: manifesto escrito
  concluida --> [*]
  falhou --> registrada: refazer
  concluida --> registrada: refazer (force)
```

O identificador da execução é derivado da fonte e da configuração. Pedir de novo com a mesma fonte, as mesmas instruções, o mesmo modelo e o mesmo nível de raciocínio devolve a execução que já existe. Mudar qualquer um deles gera outra execução, e `force` refaz de qualquer jeito.

O modelo de escrita tem um provedor principal e um de reserva, com o mesmo modelo. As chamadas são em fluxo e sem armazenamento do lado do provedor.

## Pontos de acesso

### API da interface

| Rota | O que faz |
|---|---|
| `GET /api/health` | verificação de funcionamento |
| `GET /api/patients` | pacientes |
| `GET /api/sessions?patient=` | consultas de um paciente e o que cada uma tem |
| `POST /api/runs` | inicia uma execução |
| `GET /api/runs?patient=` | execuções de um paciente |
| `GET /api/runs/<id>[/result]` | situação e resultado |

### RPC para outros workers (`WsmRPC`)

| Método | Para quê |
|---|---|
| `start({ patientId, sourceKey, request, force })` | inicia a documentação de uma consulta |
| `status({ patientId, runId })` | situação |
| `result({ patientId, runId })` | documentos |
| `listRuns({ patientId })` | histórico |
| `consult({ patientId, message, runId })` | pergunta ao ScribeAgent do paciente |
| `lcc({ tool, args })` | consulta direta à terminologia |
| `health()`, `siblings()` | funcionamento e estado da ligação com o LCC |

### MCP

O mesmo contrato do RPC (`start`, `status`, `result`, `listRuns`, `consult`) e as ferramentas `lcc_*`, em JSON-RPC.

## Ligações com a plataforma

| Serviço | Relação |
|---|---|
| [WTM](https://github.com/myselfgus/WorkerTranscribeMeeting) | origem da transcrição; dispara a documentação |
| [LCC](https://github.com/myselfgus/LinguisticClinicalCorpus) | terminologia oficial |
| [Ambiance](https://github.com/myselfgus/StageAmbiance) | mostra a nota e os documentos ao fim da consulta |
| [WSK](https://github.com/myselfgus/WorkerPatientAgent) | o agente do paciente pede documentação que falta e lê a memória |
| [Praticien](https://github.com/myselfgus/StagePraticien) | o agente do médico consulta a documentação |
| [Apotheca](https://github.com/myselfgus/apotheca) | emite e assina, a pedido do médico |

## Segurança e privacidade

- **A fonte é sempre texto.** O WSM não recebe áudio.
- **Escrita restrita.** Grava só na subpasta `wsm/` da consulta, e o resultado só devolve arquivos da própria execução.
- **Respostas sem cache** e com política de conteúdo restritiva (sem scripts, estilos ou conexões de outra origem).
- **Sem armazenamento no provedor** do modelo.
- **A interface escapa** todo dado vindo das pastas ou dos agentes.
- **O modelo não cita a fonte** nem marca trechos para verificar: a conferência é do médico.
- **Rastreamento** usa identificadores com hash, sem conteúdo clínico.
- **Entrada.** O controle de acesso é feito na borda, na frente do worker.

Este repositório não contém dados de pacientes. Nomes e exemplos em testes são fictícios.

## Identidade da interface

A interface usa o design system **NovoCOR**: branco absoluto, vidro sobre atmosfera, papel para leitura e ícones em traço duplo. A tipografia é DM Serif Display, Playfair Display, Nunito, Lato e Roboto Mono, todas servidas pelo próprio worker. O layout tem três colunas (pacientes, consultas, execução e documentos) em telas largas, duas em telas médias e uma no celular, com navegação por teclado e respeito às preferências de movimento e contraste.

## Recursos e dados

Onde este Worker guarda dados e o que ele usa da Cloudflare, lido do `wrangler.jsonc`.

```mermaid
flowchart LR
  W(["Worker<br/>wsm"])
  W --- r1[("R2<br/>wai-bucket")]
  W --- r2{{"Durable Object<br/>ScribeAgent"}}
  W --- r3[/"Workflow<br/>wsm-documentation"/]
  W --- r4["Workers AI"]
  W --- r5["Agent Memory"]
  W --- r6["Secrets Store"]
  W --- r7["Arquivos estáticos"]
```

| Recurso | Nome | Binding |
|---|---|---|
| R2 | `wai-bucket` | `BUCKET` |
| Durable Object | `ScribeAgent` | `ScribeAgent` |
| Workflow | `wsm-documentation` | `WSM_WORKFLOW` |
| Workers AI | — | — |
| Agent Memory | — | — |
| Secrets Store | — | — |
| Arquivos estáticos | — | — |

## Tecnologia

| Camada | Escolha |
|---|---|
| Execução | Cloudflare Workers, TypeScript |
| Agentes | Agents SDK, Durable Objects com subagentes |
| Processo durável | Workflows |
| Escrita | Gemini (Interactions API), com reserva de provedor |
| Decisão | Workers AI |
| Terminologia | LCC, por service binding |
| Dados | R2, Agent Memory, Secrets Store |
| Assistentes | MCP |
| Interface | HTML, CSS e JavaScript, sem etapa de build |

## Comandos

| Comando | O que roda |
|---|---|
| `npm run build` | `wrangler deploy --dry-run` |
| `npm run deploy` | `wrangler deploy` |
| `npm run test` | `node --import ./test/loader.mjs --test test/wsm.test.ts` |
| `npm run typecheck` | `tsc -p tsconfig.json` |

Nesta cópia, os endereços e identificadores do `wrangler.jsonc` são exemplos. Para publicar, é preciso trocar pelos da própria conta Cloudflare.

## Estrutura do repositório

```
src/
  index.ts          rotas e WsmRPC
  api.ts            API da interface
  mcp.ts            servidor MCP
  scribe-agent.ts   ScribeAgent
  workflow.ts       MeetingWorkflow
  decidir.ts        quais documentos se aplicam
  lenses.ts         agentes de classificação, nota e documentos
  prompts.ts        tipos de documento e critérios de cada um
  prompts/          instruções de cada documento
  schemas/          esquema da classificação
  anterior.ts       consulta anterior
  note.ts           acabamento da nota
  grounding.ts      validação da classificação
  lcc.ts            ferramentas de terminologia
  gemini.ts, model.ts   modelo de escrita e reserva
  contracts.ts      fonte aceita e identificadores
  access.ts         verificação de identidade da borda
  tracing.ts        rastreamento
public/             interface
design/             notas dos design systems
docs/               arquitetura
test/               testes
```

## Testes

`npm test` cobre o contrato da fonte aceita, os identificadores de execução, a decisão dos documentos, o acabamento da nota, a separação de documentos, a validação da classificação, o cliente do modelo e as ferramentas de terminologia.

## Sobre esta cópia pública

- **Estado do código:** igual ao da fonte em 04/12/2026 (commit `3d7080d` da fonte).
- **O que muda em relação à fonte:** 3 arquivos, em que endereços e identificadores de implantação foram trocados por exemplos. Os outros arquivos de código são idênticos, um a um.
- **O que não vem:** o histórico de commits, que fica na fonte.
- **Uso:** público para leitura; todos os direitos reservados. Veja [LICENSE](LICENSE).

## Autoria

Criado e mantido por **Gustavo Mendes e Silva** (IREAJE). Contato: doctor@drgustavomendes.com.

<p align="center"><img src="docs/marca/ambiance.svg" alt="" width="28"><br><sub>WSM · parte do Ambiance</sub></p>
