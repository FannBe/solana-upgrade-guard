---
description: "Diff two Anchor IDLs (or two account-struct definitions) and explain every account-layout-breaking change in plain language."
---

You are diffing the account layout between two versions of a Solana program to find changes that would misread existing on-chain accounts after an upgrade.

## Inputs
Obtain two IDL files:
- **old** = what is actually deployed: `anchor idl fetch <PROGRAM_ID> --provider.cluster <cluster> -o old.idl.json`
  (if no on-chain IDL exists, build it from the deployed git tag).
- **new** = the build you're about to ship: `anchor build && cp target/idl/<program>.json new.idl.json`.

If the user only has Rust struct definitions, ask them to `anchor build` to produce IDLs, or transcribe the two `#[account]` structs into minimal IDLs and diff those.

## Run
```bash
node <skill>/tools/layout-diff.mjs old.idl.json new.idl.json
# --json for machine output, --account NAME to focus one account
```

## Explain the result
For each finding, translate it for the user:
- `[BLOCK]` reorder/insert/remove/resize → "existing accounts decode field X (and everything after offset N) as the wrong bytes." Tie it to the concrete field. This is exit 1 — do not upgrade in place.
- `[CAUTION]` append → "safe only if you `realloc` every account and zero-init the new field."
- `[WARN]` same-size retype or zero-copy → "no offset shift but bytes are reinterpreted / needs a compile-time `size_of` check."

Then recommend the next step: if any BLOCK, point to `skill/migration-strategies.md` and offer the `migration-planner` agent. Reference `skill/account-layout.md` for the byte model and `skill/zero-copy.md` for zero-copy accounts.
