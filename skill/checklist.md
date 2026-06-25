# Pre-Deploy Gate

The full go/no-go for upgrading a live Solana program. Run top to bottom; any BLOCK stops the deploy. This is what `/upgrade-check` automates.

---

## 1. Data continuity (layout)

```bash
anchor idl fetch <PROGRAM_ID> --provider.cluster <cluster> -o old.idl.json
anchor build && cp target/idl/<program>.json new.idl.json
node tools/layout-diff.mjs old.idl.json new.idl.json
```

- [ ] Exit code 0 (no `[BLOCK]`). If exit 1 → go to [migration-strategies.md](migration-strategies.md); do **not** upgrade in place.
- [ ] Any `[CAUTION]` (append) has a matching `realloc` + zero-init in the code.
- [ ] Zero-copy accounts: `size_of`/`offset_of` assertions pass ([zero-copy.md](zero-copy.md)).

## 2. Authority

```bash
solana program show <PROGRAM_ID>
```

- [ ] Upgrade authority is a **multisig**, not a hot wallet (for value-bearing programs) ([upgrade-authority.md](upgrade-authority.md)).
- [ ] Multisig threshold/signers reviewed (not `1/N`).
- [ ] The identity executing the upgrade matches the program's authority.

## 3. Deploy mechanics

- [ ] No stranded buffers (`solana program show --buffers`).
- [ ] New `.so` fits ProgramData `--max-len` (or `solana program extend`ed) ([buffer-and-deploy.md](buffer-and-deploy.md)).
- [ ] Deployer wallet has ~2× program rent in SOL.
- [ ] Buffer authority == executing identity; buffered bytecode hash == verified build.
- [ ] `anchor idl upgrade` planned if the interface changed.

## 4. Rollback

- [ ] `solana program dump` of current good build captured + hashed ([rollback.md](rollback.md)).
- [ ] Previous source tagged in git.
- [ ] You know whether this upgrade touches layout/balances (→ code rollback alone is NOT enough).

## 5. Rehearsal

- [ ] Upgrade rehearsed on devnet/localnet against **cloned mainnet accounts**, including any migration instruction.

---

## CI gate (wire the layout diff into your pipeline)

Fail the build on a breaking layout change before it can ever reach mainnet:

```yaml
# .github/workflows/upgrade-guard.yml
name: upgrade-guard
on: [pull_request]
jobs:
  layout-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      # Fetch the layout that's actually deployed:
      - run: |
          npm i -g @coral-xyz/anchor-cli || true
          anchor idl fetch $PROGRAM_ID --provider.cluster mainnet -o old.idl.json
      - run: anchor build && cp target/idl/$PROGRAM.json new.idl.json
      # Exit 1 on any breaking change -> red check, blocks merge:
      - run: node skill/tools/layout-diff.mjs old.idl.json new.idl.json
      # Also gate on upgrade-authority custody (exit 1 if it's a hot wallet, or moved unexpectedly):
      - run: node skill/tools/authority-check.mjs $PROGRAM_ID --require-multisig --expect $EXPECTED_AUTHORITY
```

Pre-commit/pre-deploy hook equivalent:

```bash
node skill/tools/layout-diff.mjs old.idl.json new.idl.json || {
  echo "Breaking account-layout change — see migration-strategies.md"; exit 1; }
```

---

## Verdict

- **All boxes checked, layout exit 0/CAUTION-handled** → GO.
- **Any `[BLOCK]`, hot-wallet authority on value, or no rollback artifact** → NO-GO. Fix, then re-run the gate.
