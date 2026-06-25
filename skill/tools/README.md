# layout-diff

Zero-dependency CLI that detects **account-layout-breaking changes** between two versions of a Solana (Anchor) program by diffing their IDLs. Runs on plain Node ≥ 18 — no install, no dependencies.

## Run

```bash
node layout-diff.mjs <old.idl.json> <new.idl.json> [--json] [--account NAME]
```

- `old.idl.json` — the layout that is **deployed** (`anchor idl fetch <PROGRAM_ID> -o old.idl.json`).
- `new.idl.json` — the layout you're about to **ship** (`anchor build` → `target/idl/<program>.json`).
- `--json` — machine-readable output `{ breaking, caution, warn, results[] }` for CI.
- `--account NAME` — restrict to one account type.

### Exit codes
| Code | Meaning |
| --- | --- |
| `0` | Safe — no breaking changes (may include CAUTION/WARN). |
| `1` | At least one **BREAKING** change — gate should block the deploy. |
| `2` | Usage / parse error. |

## Try it

```bash
npm run demo:safe       # append a field -> CAUTION, exit 0
npm run demo:breaking   # insert + resize -> BLOCK, exit 1
npm run demo:size       # realloc delta + extra rent for the appended field
npm run demo:authority  # decode a real (captured) program's upgrade authority
npm test                # node:test suites (36 tests: layout-diff + account-size + authority-check)
npm run validate        # repo sanity (links resolve, JSON parses, frontmatter)
```

## Companion tool: `account-size`

Same zero-dep layout engine (`idl-layout.mjs`), the other half of the realloc question:

```bash
node account-size.mjs <idl.json> [--vs <old.idl.json>] [--account NAME] [--json]
```

Prints each account's field offsets, total byte size, and **rent-exempt minimum**. With `--vs`, it adds the **realloc delta** (bytes grown/shrunk) and the **extra rent per existing account** you must fund before the new, larger layout can be written — the number `layout-diff`'s "safe only if you realloc" CAUTION leaves open. Dynamic accounts (`String`/`Vec`/`Option`) report the fixed prefix and flag the variable tail.

## On-chain tool: `authority-check`

layout-diff and account-size are static (IDL-only). `authority-check` reads **live on-chain state** — the BPF Upgradeable Loader account — to answer *who can upgrade this program*:

```bash
node authority-check.mjs <PROGRAM_ID> [--rpc <url>] [--expect <PUBKEY>] [--require-multisig] [--json]
node authority-check.mjs --snapshot <file.json> [...]   # offline, against a captured account
```

It decodes the loader state (Program → ProgramData → `Option<Pubkey>` upgrade authority, or a Buffer's authority) with a zero-dep base58 codec, then classifies custody by the **ed25519 on-curve test** — the real discriminator, not account ownership: an **on-curve** address is a genuine keypair → **wallet/EOA** (single-key takeover risk, WARN); an **off-curve** address has no private key → a **PDA** (program-derived, e.g. a Squads vault — CAUTION, not a hot wallet); `None` → **immutable** (CAUTION); a program-owned account → **program-owned** (OK). This matters: a Squads vault is *system-owned with no data*, so classifying by owner alone would falsely flag every multisig-controlled program (e.g. SPL Token-2022, Kamino) as a hot wallet — the on-curve check doesn't. Exit codes gate CI: `--require-multisig` exits 1 only on a true keypair; `--expect` exits 1 if the on-chain authority isn't the pubkey you expected (catches a silent hijack).

`--multisig <SQUADS_PUBKEY>` goes deeper: it derives the Squads v4 vault PDA (zero-dep ed25519 off-curve + sha256 `findProgramAddress`), **verifies** the on-chain authority is actually a vault of that multisig, and decodes its real **M-of-N threshold**; `--min-threshold N` exits 1 if the threshold is below `N` (a 1-of-1 multisig is no safer than a hot wallet). The PDA math and Squads layout are pinned to live mainnet data in the tests. Default RPC is mainnet-beta; pass `--rpc` for devnet/your own node.

## What it detects

| Change | Verdict |
| --- | --- |
| Reorder fields | BREAKING |
| Insert field in the middle | BREAKING |
| Remove field | BREAKING |
| Resize field (`u64`→`u128`, larger array) | BREAKING |
| Retype, same size (`u64`→`i64`) | WARN (bytes reinterpreted) |
| Append field at end | CAUTION (needs realloc + zero-init) |
| Add / remove an account type | CAUTION / WARN |

Understands both Anchor IDL formats (legacy inline `publicKey`, and 0.30+ `types[]`/`pubkey`), nested fixed structs, and fixed arrays. Flags **zero-copy** (`repr(C)`) accounts and **dynamic-size** fields (`String`/`Vec`/`Option`) for human review rather than guessing offsets.

See [../account-layout.md](../account-layout.md) for the byte model and [../zero-copy.md](../zero-copy.md) for `repr(C)` rules.
