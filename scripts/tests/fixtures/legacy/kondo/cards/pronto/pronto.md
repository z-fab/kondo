---
id: pronto
title: Busca no texto
summary: Achar um trecho
status: ready
rank: 1
milestone:
delivery:
next:
blocked:
related:
  - em-pausa
links_pending:
  - "follows:destino"
created_at: 2026-12-23
updated_at: 2026-12-23
seq: 4
---

## Open Questions
- [x] Busca com acento? — options: Sim | Não <!-- ^npj0 -->

## Decisions
- ~~2026-12-23: [decision] Ignorar acentos. — q: ^npj0 (user, chat "ignora acento") ^y4jr #s1~~ → ^qaqu
- 2026-12-23: [decision] Mudar só o rótulo do botão. — no design change: texto. (user, chat "troca o rótulo") ^s0sg #s3
- 2026-12-23: [decision] Busca ignora acentos e caixa. — q: ^npj0 (user, chat "e maiúscula também") ^qaqu #s4

## Notes
- 2026-12-23: [discussion] Avaliar destaque do termo. (agent, cli) ^1wlo

## Log
- 2026-12-23: new -> idea by=user via=chat "aceito a busca"
- 2026-12-23: idea -> shaping by=user via=chat "aceito a busca" — on creation
- 2026-12-23: answered "Busca com acento?" by=user via=chat "ignora acento"
- 2026-12-23: shaping -> ready by=user via=chat "pode"
- 2026-12-23: link proposed follows destino by=agent via=cli — usa o tema
- 2026-12-23: link added related em-pausa by=user via=chat "isso" — mesmo leitor
