# Submission — Superteam "Ship useful agent skills" bounty

Answers to the listing's three required questionnaire questions, plus how this maps to the four judging criteria. (This file is for the submission; it's fine to leave in the repo.)

## Q1 — Did you contribute to existing repos, or is it a new idea?

**A new, standalone skill** (`solana-upgrade-guard`), submitted as its own MIT-licensed repo built to the kit's reference shape, with [INTEGRATION.md](INTEGRATION.md) giving the exact submodule + hub-routing edits to merge it. It is not one of the three seed skills and does not overlap them.

## Q2 — What is your closest "competing" skill?

A few skills touch the upgrade lifecycle, but **none performs automated, deterministic account-layout diffing across two builds with a machine-readable corruption verdict.** That specific mechanism is our differentiator. Honest survey:

- **`sendaifun/solana-new → deploy-to-mainnet`** ([program-upgrade-guide.md](https://github.com/sendaifun/solana-new/blob/main/skills/launch/deploy-to-mainnet/references/program-upgrade-guide.md)) — the deployment-orchestration skill. It *does* document state-migration-on-layout-change, build-hash verification (`sha256sum`), and a rollback plan — but as **prose/runbook guidance**, not a tool that ingests two compiled versions and mechanically flags which fields will misdecode. It tells you the failure mode exists; it doesn't compute it from your IDLs or return a CI exit code.
- **`TommoHCIO/solana-program-upgrade-guard-skill`** (https://github.com/TommoHCIO/solana-program-upgrade-guard-skill) — the nearest scope match: its workflow names account-layout diffing, buffer-authority checks, migration review, and rollback readiness. But it is a **review checklist / agent prompt**, not a runnable diff engine — there is no zero-dep CLI a judge (or a CI job) can execute to get a deterministic SAFE/UNSAFE verdict on two specific IDLs.
- **`gabchess/solana-ship-gate`** (https://github.com/gabchess/solana-ship-gate) — an auditor-grade pre-deploy gate with deterministic PASS/FAIL checks (upgrade-authority custody must be a Squads multisig/frozen; verifiable-build byte match). Strong on **authority + build** safety and it *does* gate the deploy — but its checks **do not include account-layout diffing**. We match it on the authority axis (our `authority-check` does the same custody gate on-chain, and adds vault-link proof + M-of-N threshold gating) **and** add the layout-diff axis it lacks — so this skill is the only one that gates on *both* data-continuity and authority-continuity.
- **`solana-foundation/solana-dev-skill`** (https://github.com/solana-foundation/solana-dev-skill) — teaches writing/deploying programs; its "migration" notes are about the *Anchor/CLI toolchain* version, not whether your on-chain account *data* survives an upgrade. No layout diff, no rollback.
- **`sendaifun/skills → surfpool`** — local mainnet-fork/test env (great for the rehearsal step we recommend), but it doesn't diff layouts or gate a deploy.
- **Security skills (trailofbits scanner, qedgen formal proofs, VulnHunter)** — in-instruction *runtime* exploit classes. Orthogonal: we're about **data + authority continuity across an upgrade**, the failure that throws no error.

**Where we are uniquely the only one:** an executable, zero-dependency tool that takes *two* Anchor IDLs and returns a deterministic, machine-readable verdict (exit 1 + `[BLOCK]` findings) on whether the upgrade silently corrupts existing accounts — then quantifies the realloc/rent cost of the fix, and gates on on-chain upgrade-authority custody, with two more tools on the same footing. The checklist skills *describe* the risk; the ship-gate checks authority/build but not layout; only this one *mechanically computes the layout break and blocks the merge* — and covers authority too.

## Q3 — Why are you the right creator (founder–market fit)?

- The skill ships **three working, tested tools**, not prose: `layout-diff` (SAFE/UNSAFE verdict + CI exit code) and `account-size` (byte size, rent, realloc cost) on one shared IDL layout engine, plus `authority-check` — which reads **live on-chain BPF-loader state** to verify upgrade-authority custody, classifying it by the **ed25519 on-curve test** (so a Squads vault — system-owned with no data — is correctly read as a PDA, not falsely flagged as a hot wallet the way owner-only checks would). It goes a level deeper than any peer: it derives the Squads v4 vault PDA (zero-dep ed25519 + sha256 `findProgramAddress`), **proves** the program's authority really is a vault of a given multisig, and decodes its **M-of-N threshold** to gate on it. All zero-dependency (plain `fetch`/Node ≥ 18), with a 36-test `node:test` suite whose on-chain tests run against **real mainnet snapshots** — including a decisive independent check: it re-derives vault #0 of Kamino's real Squads multisig and reproduces KLend's actual on-chain upgrade authority (a value the tool did not generate), proving the whole PDA + Squads layout end-to-end. Judges can verify it in 10 seconds.
- It targets a **real, famous Solana failure mode** (layout-breaking upgrades corrupting live accounts; lost/hot-wallet upgrade authority) that has burned production teams, and packages the *entire* lifecycle: layout → authority → buffers → migration → rollback.
- It is **production-grade and current to the 2026 stack**: handles both Anchor IDL formats (legacy `publicKey` and 0.30+ `pubkey`/`types[]`), zero-copy caveats, Squads multisig handoff, and verifiable-build hashing — and it's honest about what needs human review rather than over-claiming.
- It is built for **clean fit**: progressive-disclosure `SKILL.md`, MIT licensed, with `INTEGRATION.md` spelling out the submodule + routing edits so it merges with zero guesswork.

## Judging-criteria map

| Criterion | This skill |
| --- | --- |
| **Usefulness** | Every team that upgrades a live program needs this; the failure is silent and catastrophic. Three CLIs (layout verdict + realloc/rent cost + on-chain authority gate) cover data *and* key continuity. Ships a CI gate + commands + agents. |
| **Novelty** | The closest skills *describe* upgrade risk (checklists) or gate *authority/build only* (`solana-ship-gate`); none mechanically diffs two IDLs into a deterministic corruption verdict, and none gates on *both* layout and authority. That combination is unowned — see Q2. |
| **Quality** | Three runnable zero-dep CLIs, 36 passing tests (incl. an independent on-chain ground truth: re-deriving Kamino's Squads vault reproduces KLend's real upgrade authority), fixtures for every change class, honest about limits (and about competitors), primary-source resources. |
| **Fit** | Reference shape exactly (`skill/SKILL.md` router + topic files, `agents/`/`commands/`/`rules/`, installer, MIT) + `INTEGRATION.md`. |

## Quick verify

```bash
cd skill/tools
npm run demo:breaking   # exit 1, two [BLOCK] findings
npm run demo:size       # realloc delta + extra rent for the appended field
npm run demo:authority  # decode a real (captured) program's upgrade authority
npm test                # 36 passing
```

Live, against any real program (zero deps, just `fetch`):

```bash
node skill/tools/authority-check.mjs TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb
```
