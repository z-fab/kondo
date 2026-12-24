# A first card, by hand

Your agent runs these commands for you. This is the whole way of one card, from the idea to Done, to see what happens underneath. Run it in an empty folder.

```bash
alias kondo='node <folder of the plugin>/scripts/kondo.mjs'
git init -q && kondo init --lang en

kondo new open-reading --title "Open reading" --summary "Read any chapter without an account"
kondo move open-reading shaping
kondo ask open-reading "Is reading free?" --option "Yes" --option "Only the first chapter"
kondo answer open-reading "Yes" --user-said "yes, free" --json | tee answer.json
ID=$(sed -n 's/.*"memoryId": *"\([a-z0-9]*\)".*/\1/p' answer.json)

cat > .kondo/cards/open-reading/design.md <<END
Anyone opens a chapter and reads. An account only saves the progress (^$ID).

## Out of scope
- Payments
END
cat > .kondo/cards/open-reading/plan.md <<END
---
plan_seq: 1
---
## Goal
Any chapter opens without an account.
## Tasks
- [ ] Remove the login from the chapters
## Tests
- [ ] A chapter opens without an account
## Try it
1. Open a chapter in a private window
END

kondo check open-reading
kondo move open-reading building --user-said "go ahead and build it"

echo "open to all" > chapter.txt && git add -A && git commit -qm "Open reading"
sed -i.bak -e 's/- \[ \] Remove/- [x] Remove/' -e 's/- \[ \] A chapter.*/- [x] A chapter opens without an account — evidence: cat chapter.txt → open to all/' .kondo/cards/open-reading/plan.md && rm .kondo/cards/open-reading/plan.md.bak

kondo move open-reading review --ref commit:$(git rev-parse HEAD) --note "Chapters open without an account" --json | tee delivery.json
DELIVERY=$(sed -n 's/.*"delivery": *"\([0-9a-f]*\)".*/\1/p' delivery.json)
kondo move open-reading done --delivery $DELIVERY --user-said "approved"
kondo status
```
