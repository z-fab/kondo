---
card: leitura-aberta
updated: 2026-12-04
plan_seq: 13
---

# Plan: Leitura aberta dos capítulos sem conta

Card: `leitura-aberta` · Design: [design.md](./design.md)

Tasks: `- [ ]` to do · `- [/]` doing · `- [x]` done · `- [x] ~~task~~ — skipped: reason` · Tests: `- [ ]` pending · `- [x] test — evidence: <command> → <result>`

## Goal
Quem chega por um link lê o capítulo inteiro sem conta.

## Approach
Rotas por slug, leitura sem sessão, progresso local.

## Tasks
- [x] Rotear capítulos por slug
- [x] Abrir leitura sem sessão
- [x] Guardar progresso no localStorage
- [/] Redirecionar links numéricos antigos
- [ ] Gerar sitemap com todos os capítulos
- [ ] Botão de compartblocor com âncora

## Tests
- [x] Capítulo abre sem login — evidence: curl -s /capitulos/intro → 200 sem cookie
- [ ] Link numérico antigo redireciona com 301
