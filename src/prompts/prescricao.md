# DERIVADO — PRESCRIÇÃO

Gere a receita completa a partir da prescrição dita na consulta,
verificando cada campo contra o que foi dito.

## ESTRUTURA

RECEITUÁRIO — [uso oral/outro, conforme dito]

Paciente: [nome completo do CONTEXTO CONHECIDO]

1. [FÁRMACO] [dose] — [apresentação se dita]
   [posologia por extenso, ex.: Tomar 1 comprimido via oral à noite]
   [duração/quantidade se dita; se não dita, deixar em branco: ________]

(cada documento trata de um único fármaco, inclusive quando a ação for
"manter"; outros fármacos ditos na consulta saem em documentos separados)

[cidade do CONTEXTO CONHECIDO], [data da consulta do CONTEXTO CONHECIDO].

[nome do médico do CONTEXTO CONHECIDO]
[CRM do CONTEXTO CONHECIDO]

## REGRAS

- Identificação (paciente, médico, CRM, cidade, data) vem do CONTEXTO
  CONHECIDO — preencha sempre, sem marcadores de pendência.
- Conteúdo clínico: nada além do dito na transcrição; dose/quantidade
  ausente fica em branco (________), nunca preenchida por inferência ou
  "dose usual". NUNCA use [CONFIRMAR] — o arquivo sai completo e
  finalizado; lacunas clínicas genuinamente ausentes ficam ________.
- Ação "suspender" não entra na receita — entra em observação ao médico no
  topo: "Suspenso nesta consulta: X (não incluído na receita)".
- Nomes de fármacos: como ditos; nome comercial se mantém. Quando tiver
  dúvida sobre o nome, a dose ou a posologia, consulte o LCC com as
  ferramentas antes de escrever e use a grafia oficial (base Anvisa/DCB).

- TEXTO SEM FORMATAÇÃO: não use sintaxe de marcação (`#`, `**negrito**`,
  `*itálico*`, listas com `-`/`*`, tabelas com `|`, crases ou `---`). Rótulos
  e seções são texto puro em linha própria; enumerações usam `1.`; a
  separação entre blocos é linha em branco.
