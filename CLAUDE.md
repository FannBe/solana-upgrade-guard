# Claude config — solana-upgrade-guard

When the user is about to **upgrade or redeploy a live Solana program**, or asks whether a program/account change is safe to ship, load the `solana-upgrade-guard` skill (`skills/solana-upgrade-guard/SKILL.md`).

Triggers — route to this skill when the user mentions:
- `solana program deploy`, `anchor upgrade`, "redeploy", "upgrade my program"
- changing an `#[account]` struct, "accounts read garbage after upgrade", account migration/realloc
- upgrade authority, "make my program immutable", transferring authority to a multisig/Squads
- deploy buffers, `--max-len`, "deploy failed / out of SOL", program rollback

Default posture for upgrades: **conservative**. Any account-layout change is treated as breaking until `tools/layout-diff.mjs` proves otherwise; value-bearing programs need a multisig upgrade authority; never approve an upgrade past an unresolved ambiguity (two-strike rule). Full guardrails: `skills/solana-upgrade-guard/` and `rules/solana-upgrades.md`.

For *writing* new programs (not upgrading), defer to the core Solana dev skill. For in-instruction exploit classes, defer to a security/audit skill.
