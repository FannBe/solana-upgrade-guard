# Solana Upgrade Safety Rules

Auto-loaded guardrails for any work that touches a deployed Solana program's accounts or upgrade path. These are hard defaults — deviate only with an explicit, reasoned decision.

## Account structs (`#[account]`)
- **Never reorder, insert, remove, or resize a field** in a struct that has live on-chain accounts. Only appending at the end is potentially safe, and only with a `realloc` + zero-init. When in doubt, migrate (versioned account), don't mutate in place.
- **Add a `version: u8` field** to new account structs from day one. It makes every future migration tractable.
- Treat a changed `#[account]` as a deploy blocker until `layout-diff` is green or its CAUTIONs are explicitly handled.

## Upgrade authority
- Value-bearing programs: upgrade authority must be a **multisig (Squads) with a real threshold**, never a single hot wallet, never `1/N`, never a key sitting in `.env`/CI. Verify on-chain with `authority-check` (`--require-multisig`, or `--multisig <pk> --min-threshold N` to prove the Squads vault link + threshold).
- `set-upgrade-authority --final` (immutability) is irreversible — only as a deliberate, documented decision after real usage.

## Deploy mechanics
- Resume or close stranded buffers; never blindly re-run a failed deploy (it strands more SOL).
- Verify the buffered bytecode hash matches your build; verify buffer authority matches the executing identity.
- Reserve `--max-len` headroom on first deploy; `extend` before you hit the ceiling.
- Update the on-chain IDL (`anchor idl upgrade`) when the interface changes.

## Rollback
- Capture `solana program dump` of the current good build + its sha256 + a git tag **before** every upgrade.
- Code rollback does **not** undo data: if the upgrade migrated layout or moved balances, redeploying the old `.so` re-corrupts or fails to restore. Prefer fix-forward; pause via guardian if available.

## Process
- Rehearse every upgrade (and any migration instruction) on a local mainnet fork with cloned real accounts before mainnet.
- Two-strike rule: if a layout/authority/zero-copy check stays ambiguous after two attempts, STOP and surface the uncertainty + safe default. Never approve past it.
