---
name: solana-upgrade-guard
description: Pre-deploy safety for Solana program upgrades. Catches the silent catastrophes that brick programs and corrupt funds — account-layout changes that misread every existing account, lost or hot-wallet upgrade authority, unverified deploy buffers, and missing rollback plans. Ships three zero-dependency CLIs: layout-diff (diffs two Anchor IDLs and fails the gate on breaking changes), account-size (byte size, rent-exempt cost, realloc delta between versions), and authority-check (reads on-chain BPF-loader state to verify upgrade-authority custody — wallet vs multisig vs immutable — via RPC or an offline snapshot). Use this before `solana program deploy`/`anchor upgrade`, when changing an account struct, transferring upgrade authority, or setting up a CI pre-deploy check. For writing new programs, delegates to solana-dev-skill; for runtime exploit classes, defers to security auditors.
user-invocable: true
---

# Solana Upgrade Guard

> **Scope**: the *upgrade lifecycle* — the moment you replace a deployed program's bytecode while its accounts live on. Most Solana skills help you *write* and *deploy* a program; almost none check that the upgrade is **safe against the data already on-chain**. This one does, and it does it with a runnable tool, not just advice.

## What This Skill Is For

Use this skill when the user is about to **upgrade or redeploy an existing Solana program**, or wants to harden that process. Concretely:

- **Account-layout safety** — "I changed my `#[account]` struct, is it safe to upgrade?" / "Why are my accounts reading garbage after the upgrade?" → [account-layout.md](account-layout.md)
- **Upgrade authority** — "Who can upgrade this program?" / "Move upgrade authority to a multisig" / "Make the program immutable" → [upgrade-authority.md](upgrade-authority.md)
- **Buffers & deploy mechanics** — "Deploy failed / ran out of SOL" / "Verify the buffer before I upgrade" / "What does `solana program deploy --buffer` actually do?" → [buffer-and-deploy.md](buffer-and-deploy.md)
- **Migrating account schemas** — "I *need* to change the struct, how do I do it without corrupting data?" → [migration-strategies.md](migration-strategies.md)
- **Rollback** — "The new version is broken in prod, how do I revert?" / "Write me a rollback plan before I deploy" → [rollback.md](rollback.md)
- **Zero-copy accounts** — "My account is `zero_copy` / `repr(C)`" → [zero-copy.md](zero-copy.md)
- **Pre-deploy gate** — "Run the full pre-deploy check" / "Add an upgrade safety check to CI" → [checklist.md](checklist.md)

### Delegate elsewhere
- Writing new programs, Anchor/Pinocchio patterns, client codegen, general testing → **solana-dev-skill** (the core skill).
- Runtime vulnerability classes (CPI spoofing, signer/owner checks, reentrancy, arithmetic) → a security/audit skill. Upgrade Guard is about *data-and-authority continuity across an upgrade*, not in-instruction exploits.

## Default Decisions (Opinionated)

1. **Treat any in-place layout change as guilty until proven safe.** Reordering, inserting, removing, or resizing a field in a live `#[account]` struct corrupts every existing account. Default answer: don't — migrate instead (see [migration-strategies.md](migration-strategies.md)).
2. **Only append-at-end is "maybe safe"**, and only with an explicit `realloc` + a zero-init story. The tool flags this as CAUTION, never as safe.
3. **Upgrade authority belongs on a multisig (Squads), never a single hot wallet** for anything holding value. A leaked upgrade key = total program takeover.
4. **Always have a rollback plan written down *before* deploying** — including the current program-data hash so you can prove what you reverted to.
5. **Gate deploys on the layout diff.** The `layout-diff` tool exits non-zero on breaking changes; wire it into CI / a pre-deploy hook.

## Operating Procedure

When the user is upgrading a program, work through these layers in order. Stop at the first BLOCK and resolve it before continuing.

| Layer | What you check | Skill file / tool |
| --- | --- | --- |
| 1. Data continuity | Does the new account layout misread existing accounts? | `tools/layout-diff.mjs` + [account-layout.md](account-layout.md) |
| 2. Realloc cost | If a field was appended, how many bytes + how much rent to fund? | `tools/account-size.mjs --vs` + [migration-strategies.md](migration-strategies.md) |
| 3. Authority | Who can upgrade? Hot wallet vs multisig vs immutable? | `tools/authority-check.mjs` + [upgrade-authority.md](upgrade-authority.md) |
| 4. Deploy mechanics | Buffer size/authority correct? Enough SOL? IDL updated? | [buffer-and-deploy.md](buffer-and-deploy.md) |
| 5. Escape hatch | Is there a written, tested rollback? | [rollback.md](rollback.md) |

**Run the tool first, always.** Given the old (deployed) IDL and the new (built) IDL:

```bash
node tools/layout-diff.mjs <old.idl.json> <new.idl.json>
# exit 0 = safe · exit 1 = BREAKING (do not upgrade in place) · exit 2 = usage/parse error
# add --json for machine-readable output (CI), --account NAME to focus one account
```

When the diff says an append is "safe **only if you realloc**", quantify that with the companion tool (same engine, so the numbers agree):

```bash
node tools/account-size.mjs <new.idl.json> --vs <old.idl.json>
# prints byte size, rent-exempt minimum, the realloc delta, and the EXTRA rent
# each existing account must be funded before the larger layout can be written
```

Get the **old** IDL from what is actually deployed, not your working tree:
```bash
anchor idl fetch <PROGRAM_ID> --provider.cluster mainnet -o old.idl.json
anchor build && cp target/idl/<name>.json new.idl.json
```

**Two-strike rule:** if a check is ambiguous (e.g. a `zero_copy` layout, or a dynamic-size field the tool can't offset) and you can't resolve it after two focused attempts, STOP and tell the user exactly what's uncertain and what the safe default is — never wave an upgrade through.

## Progressive Disclosure (Read When Needed)

Load only the file that matches the task:

- [account-layout.md](account-layout.md) — what makes an account-layout change breaking, the byte-offset model, how to read the tool's output, every change class (reorder / insert / remove / resize / retype / enum / zero-copy).
- [upgrade-authority.md](upgrade-authority.md) — inspect, transfer, and revoke upgrade authority; multisig (Squads) handoff; making a program immutable; BPFLoaderUpgradeable internals.
- [buffer-and-deploy.md](buffer-and-deploy.md) — write buffer → verify → swap; buffer authority traps; rent/SOL sizing; `--max-len` headroom; updating the on-chain IDL after upgrade.
- [migration-strategies.md](migration-strategies.md) — how to evolve a schema safely: account versioning, lazy migration instruction, new-account-and-copy, reserved padding up front.
- [rollback.md](rollback.md) — capture the current binary, keep the previous buffer, the exact revert commands, and what is *not* reversible (data already mutated).
- [zero-copy.md](zero-copy.md) — `#[account(zero_copy)]` / `repr(C)` alignment & padding rules and why Borsh offsets don't apply.
- [checklist.md](checklist.md) — the full pre-deploy gate as a runnable checklist + a CI snippet.
- [resources.md](resources.md) — primary-source links (Anchor, Solana CLI, BPF Upgradeable Loader, Squads).

## Task Routing Guide

| User asks about... | Go to |
| --- | --- |
| "is it safe to upgrade after changing my struct" | `tools/layout-diff.mjs` → [account-layout.md](account-layout.md) |
| "accounts read garbage / wrong values after upgrade" | [account-layout.md](account-layout.md) |
| "I must change the account schema safely" | [migration-strategies.md](migration-strategies.md) |
| "who can upgrade / move authority / make immutable" | [upgrade-authority.md](upgrade-authority.md) |
| "deploy/upgrade failed, buffer, out of SOL, --max-len" | [buffer-and-deploy.md](buffer-and-deploy.md) |
| "the new version is broken, revert it" | [rollback.md](rollback.md) |
| "my account is zero_copy / repr(C)" | [zero-copy.md](zero-copy.md) |
| "run the full pre-deploy check / add CI gate" | [checklist.md](checklist.md) |

## Commands

| Command | Purpose |
| --- | --- |
| `/upgrade-check` | Run the full pre-deploy gate (layout diff + authority + buffer + rollback) against a program and report a go/no-go. |
| `/layout-diff` | Diff two IDLs (or two struct definitions) and explain every breaking change in plain language. |

## Agents

| Agent | Use for |
| --- | --- |
| `upgrade-auditor` | End-to-end safety review of a pending upgrade; produces a go/no-go report. |
| `migration-planner` | Designs a concrete, non-destructive migration when a schema change is unavoidable. |
