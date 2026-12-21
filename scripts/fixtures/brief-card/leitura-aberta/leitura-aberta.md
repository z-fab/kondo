---
id: leitura-aberta
title: Leitura aberta dos capítulos sem conta
summary: Quem chega por um link lê o capítulo inteiro sem criar conta; a conta só serve para salvar progresso.
status: building
rank: 2
milestone: lancamento
area: leitura
delivery:
next: Escrever o redirecionamento dos links numéricos antigos para os slugs
blocked:
created_at: 2026-11-18
updated_at: 2026-12-11
seq: 15
---

Hoje todo capítulo pede login antes da primeira linha. Metade dos acessos vem de links compartblocodos e cai na tela de conta.

## Open Questions
- [ ] O progresso salvo no navegador migra para a conta no primeiro login? — options: migra sem perguntar | pergunta antes | não migra
- [ ] Mostrar um convite para criar conta no fim do capítulo? — options: sim, discreto | só depois de 3 capítulos | não

## Decisions
- 2026-11-20: Leitura livre? -> Sim, qualquer capítulo publicado #s1
- 2026-11-21: [decision] Leitura livre sem conta; conta só para salvar progresso. (user, chat "isso, sem conta pra ler") ^m3fa #s2
- 2026-11-21: [decision] ✕ Login antes da leitura: impede experimentar. (user, board) ^m3fb #s3
- 2026-11-22: [decision] Capítulos em rascunho continuam fechados. (user, chat "rascunho não") ^m3fc #s4
- 2026-11-24: [decision] URLs passam a usar o slug do capítulo. (user, chat "slug, sim") ^m4a1 #s5
- 2026-11-24: [decision] Links numéricos antigos redirecionam com 301. (user, chat "301") ^m4a2 #s6
- 2026-11-25: [decision] ✕ Paywall por contagem de capítulos: contradiz a leitura livre. (user, board) ^m4a3 #s7
- 2026-11-26: [decision] Progresso sem conta fica no localStorage. (user, chat "pode ser local") ^m4b7 #s8
- 2026-11-27: [decision] Exercícios interativos exigem conta. (user, chat "exercício só com conta") ^m4c2 #s9
- 2026-11-28: [decision] O certificado continua pago. (user, chat "certificado pago") ^m4c3 #s10
- ~~2026-11-29: [decision] Sitemap só com capítulos da trbloco principal. (user, board) ^m4d1 #s11~~ → ^m4d2
- 2026-12-01: [decision] Sitemap com todos os capítulos publicados. (user, chat "todos no sitemap") ^m4d2 #s12
- 2026-12-02: [decision] Compartblocor abre o capítulo na âncora da seção. (user, board) ^m4e5 #s13
- 2026-12-03: [decision] Sem anúncios nas páginas abertas. (user, chat "nada de anúncio") ^m4f0 #s14
- 2026-12-05: [decision] Cabeçalho mostra "Entrar" só no canto, sem modal. (user, board) ^m5a1 #s15

## Notes
- 2026-11-20: Pedido veio da análise de acessos de novembro
- 2026-11-23: [info] Metade dos acessos vem de links compartblocodos (painel de novembro). (agent, cli) ^m3k1
- 2026-11-24: [discussion] Avaliar sincronizar leitura entre aparelhos. (agent, cli) ^m3k2
- 2026-11-26: [watch] Testar links numéricos antigos no celular. (agent, cli) ^m4k3
- 2026-11-27: [watch] Conferir que exercícios sem conta mostram o convite, não erro. (agent, cli) ^m4k4
- 2026-11-29: [info] A versão antiga grava progresso no navegador (módulo de leitura). (agent, cli) ^m4k5
- 2026-12-02: [watch] Sitemap acima de 50 mil URLs precisa de índice. (agent, cli) ^m4k6
- 2026-12-04: [discussion] Talvez pré-renderizar os capítulos mais lidos. (agent, cli) ^m5k1
- 2026-12-06: [watch] Medir o tempo da primeira pintura sem sessão. (agent, cli) ^m5k2
- 2026-12-08: [info] Redirecionamento verificado em iOS e Android; .kondo/refs/links.md (agent, cli) ^m5k3
- 2026-12-11: [watch] Cache do CDN pode servir a versão com login. (agent, cli) ^m5k4

## Log
- 2026-11-18: new -> idea by=user via=board
- 2026-11-19: idea -> shaping by=user via=chat "pode seguir com isso"
- 2026-12-03: shaping -> ready by=agent via=cli
- 2026-12-05: ready -> building by=agent via=cli
