---
description: "Run the full pre-deploy safety gate for a Solana program upgrade (layout diff + authority + buffer + rollback) and report a go/no-go."
---

You are running the **pre-deploy gate** for a Solana program upgrade. Follow `skill/checklist.md` exactly and report a go/no-go.

Ask for (or infer from the workspace): the `PROGRAM_ID`, the cluster, the program name, and where the new build / IDL are.

## Steps

1. **Layout (data continuity).**
   ```bash
   anchor idl fetch <PROGRAM_ID> --provider.cluster <cluster> -o old.idl.json
   anchor build && cp target/idl/<program>.json new.idl.json
   node <skill>/tools/layout-diff.mjs old.idl.json new.idl.json
   ```
   Report the exit code and every `[BLOCK]`/`[CAUTION]`/`[WARN]`. If exit 1, the gate is **NO-GO** — route to `/layout-diff` and `skill/migration-strategies.md`. On a `[CAUTION]` append, run `node <skill>/tools/account-size.mjs new.idl.json --vs old.idl.json` to report the realloc byte delta + extra rent to fund.

2. **Authority.**
   ```bash
   node <skill>/tools/authority-check.mjs <PROGRAM_ID> --require-multisig
   # if controlled by Squads, prove the vault link + threshold:
   node <skill>/tools/authority-check.mjs <PROGRAM_ID> --multisig <SQUADS_PUBKEY> --min-threshold 2
   ```
   Flag hot-wallet authority on value-bearing programs and weak multisig thresholds (exit 1 = NO-GO).

3. **Deploy mechanics.** Check stranded buffers (`solana program show --buffers`), `--max-len` headroom, deployer SOL, buffer authority, and whether the IDL needs `anchor idl upgrade`.

4. **Rollback.** Confirm `solana program dump` of the current good build + hash + git tag exist; state whether code rollback alone is sufficient (NOT if layout/balances changed).

## Output
```
PRE-DEPLOY GATE — <program> <old_ver> -> <new_ver>
[GO/BLOCK] 1. Layout      ...
[GO/BLOCK] 2. Authority   ...
[GO/BLOCK] 3. Deploy      ...
[GO/BLOCK] 4. Rollback    ...
VERDICT: GO | NO-GO
Do before deploy: <ordered list>
```

Be conservative: any BLOCK = NO-GO. Never approve past an unresolved ambiguity (two-strike rule).
