# NovoCOR (design system "Drgustavo Atual com Vidro") — regras para a interface do WSM

Fonte: design system NovoCOR do usuário (claude.ai). Aqui estão `tokens.css` (tokens do tema claro) e `materials.css` (materiais e componentes, recortados do `bundle.css` do sistema). Não inventar cores, sombras ou raios fora dos tokens.

## Princípio
1. Branco absoluto. Fundo, seções e cards são #ffffff. Nada de cinza de fundo.
2. Traço fino: bordas de 1px, ícones de traço, títulos em peso leve.
3. Linhas afinam nas pontas (`.dg-rule`, `.dg-fade-top/bottom`, `--hairline-fade`). Nenhuma linha corta seco.
4. Cor só onde já existe e sempre discreta: linha dos ícones Solar (gradiente `iris-*`), três pontos muito claros da Atmosfera, brilho perolado de 6% no header, faixa `spectrum-*` na etapa atual. Mais nada.
5. Nunca colorido: botões, pílulas, cards, entalhes. `destructive` só para erro.
6. `prefers-contrast: more` tira a cor; `prefers-reduced-motion` para tudo.

## Profundidade
| nível | o quê | material |
|---|---|---|
| −1 entalhe | poço de ícone (`.dg-notch`), lista em bloco afundado (`.dg-faq-list`), botão desabilitado | sombra `--sunken`, sem borda |
| 0 plano | página, seções, header | sem sombra; header com fio de baixo |
| +1 repouso | card sólido de leitura (`.dg-paper`) | `--shadow-card` + 1px `--border` + `--radius-2xl` |
| +1 repouso | vidro (`.dg-glass`): pílulas, botões secundários, card de vidro, barras | `--glass`, borda de luz, sobre Atmosfera |
| +1 repouso | botão sólido (`.dg-btn--default`) | `--lift` |
| +2 em uso | hover, item escolhido | vidro preto do Atual (`aria-current`, `aria-pressed="true"`, `aria-selected="true"`) |
| +3 flutuante | gaveta/diálogo (`.dg-overlay`) | `--overlay` |

Regras do vidro: só sobre Atmosfera (`.dg-atmos` com as três nuvens + grão, ver `materials.css`); nunca vidro sobre vidro; conteúdo de leitura longa (o texto de um documento) vai em card sólido `.dg-paper`, não em vidro.

## Tipografia
| papel | família | onde |
|---|---|---|
| marca | DM Serif Display 400 (`--font-display`) | só o nome no header |
| títulos | Playfair Display 300–600 (`--font-serif`) | h1–h3, rótulo de pílula, título de item de lista |
| corpo | Nunito 300 (500 em botões) (`--font-sans`) | texto corrido, botões |
| ênfase | Lato 300/600 (`--font-emphasis`) | `<strong>`, eyebrows (CAIXA-ALTA espaçada), nav |
| técnica | Roboto Mono 300/500 (`--font-mono`) | datas, IDs de run, contagens, status, tokens |

Fontes self-hosted (Fontsource no npm, mesmas famílias e pesos). Sem CDN de fontes.

## Botões (hierarquia)
1. Ação principal: `.dg-btn.dg-btn--default` (pílula sólida na tinta). Uma por bloco.
2. Secundária: `.dg-btn.dg-btn--glass.dg-glass` (vidro branco; hover no vidro preto).
3. Contorno: `.dg-btn--outline.dg-glass`.
4. Discreta: `.dg-btn--ghost`, `.dg-btn--link`.
Todo botão é pílula (`--radius-full`). Tamanhos `.dg-size-sm|lg|icon|icon-sm|icon-lg`. Clique com mola: `.dg-press`. Só ícone → `aria-label`.

## Ícones
Só Solar Line Duotone (480 Design, CC BY 4.0), com cor: linha principal em gradiente `iris-rose → iris-peach → iris-lime → iris-sky → iris-lilac` (`linearGradient` com `gradientUnits="userSpaceOnUse"` x1=3 y1=3 x2=21 y2=21, um id por ícone), segunda camada (a de opacidade .5) em cinza claro (`.dg-stroke--soft`). Cada path principal leva `class="dg-stroke dg-stroke--iris" pathLength="1"`; a camada .5 leva `class="dg-stroke dg-stroke--2 dg-stroke--soft" pathLength="1"`. O `<svg>` leva `class="dg-icon dg-icon--iris"` e `aria-hidden="true"` (ou `role="img"` + `aria-label` se significar algo sozinho). `.dg-icon--live` redesenha o traço a cada 4s (automático, nunca por hover).
Em cards e blocos o ícone mora num entalhe `.dg-notch`.
Crédito obrigatório num rodapé: "Ícones: Solar, por 480 Design (CC BY 4.0)".

## Espaço e forma
Miolo até `--container-max` (1280px) com `--space-8` nas laterais (`--space-4` no celular); texto até `--measure`. Raio: `--radius-full` em botão/pílula; `--radius-lg` em entalhe; `--radius-xl` em card de vidro; `--radius-2xl` em card sólido e bloco entalhado.

## Movimento
Entrada `--ease-out`; mola `--ease-spring`. Nuvens da Atmosfera 32–46s. Tudo para com `prefers-reduced-motion`.

## Voz
Português, direto, sem jargão de software na interface. Títulos em sentence case. Eyebrows curtas em CAIXA-ALTA espaçada. Rótulo de ação começa com verbo ("Gerar documentos", "Copiar texto").

## Acessibilidade
`--foreground`/branco 19:1; `--muted-foreground`/branco 5,9:1. Foco: `--focus-ring`. Ícones `iris-*` ficam entre 2.5:1 e 4:1: são apoio de texto.
