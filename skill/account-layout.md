# Account Layout Compatibility

The single most dangerous thing about a Solana program upgrade: **the upgrade replaces code, but every account keeps its existing bytes.** If the new code interprets those bytes with a different layout, it reads garbage — silently. No panic, no error log, just wrong values. Authorities point at the wrong pubkey, balances read as astronomical numbers, `is_locked` flips. This file is how you detect and reason about that.

---

## The byte model (non-zero-copy / Borsh)

An Anchor `#[account]` is stored as:

```
[ 8-byte discriminator ][ field 0 ][ field 1 ][ field 2 ] ...
```

- The **discriminator** (first 8 bytes) is a hash of the account name. It does not change when you edit fields, so the new program still *accepts* the old account — and then misreads its body.
- Each field is Borsh-encoded **in declaration order**, back to back, no padding.
- A field's byte **offset** is the sum of the sizes of all fields before it (plus 8).

Fixed sizes (bytes):

| Type | Size | Type | Size |
| --- | --- | --- | --- |
| `bool`, `u8`, `i8` | 1 | `u64`, `i64`, `f64` | 8 |
| `u16`, `i16` | 2 | `u128`, `i128` | 16 |
| `u32`, `i32`, `f32` | 4 | `pubkey` / `publicKey` | 32 |
| `[T; N]` | `N × size(T)` | nested fixed struct | sum of its fields |

**Dynamic** types — `String`, `Vec<T>`, `Option<T>` — have no fixed offset; everything after them is position-dependent on runtime contents. The tool marks these and stops computing concrete offsets past them (it still detects reorder/insert/remove/retype around them).

---

## What is breaking, and why

Compare the **old (deployed)** struct to the **new (to-be-deployed)** struct, field by field:

| Change | Severity | Why |
| --- | --- | --- |
| **Reorder** fields | BREAKING | Offsets diverge from the first moved field; each reordered field decodes into another field's bytes. |
| **Insert** a field in the middle | BREAKING | Everything after the insertion point shifts right by the new field's size → misread. |
| **Remove** a field | BREAKING | Everything after shifts left → misread, plus the removed bytes are reinterpreted. |
| **Resize** a field (`u64`→`u128`, `[u8;32]`→`[u8;64]`) | BREAKING | The field itself misreads AND all following fields shift. |
| **Retype, same size** (`u64`→`i64`, `pubkey`→`[u8;32]`) | WARN | No shift, but the bytes are reinterpreted — a balance could flip sign. Confirm it's intentional. |
| **Append** a field at the very end | CAUTION | No shift for existing fields, but old accounts are physically too small: Anchor deserialization fails until each account is `realloc`'d and zero-extended. Never "free." |
| **Add a brand-new account type** | CAUTION | No existing data to break; just verify the init path. |
| **Rename** a field (same type/position) | safe for bytes | Layout identical. (The discriminator is name-based at the *account* level, not field level.) |

Rule of thumb: **only changes at the end of the struct can ever be non-breaking, and even those need a realloc.** Anything that moves an existing field's offset is a silent corruption.

---

## Using the tool

```bash
node tools/layout-diff.mjs <old.idl.json> <new.idl.json> [--json] [--account NAME]
```

Get the **old** IDL from what's deployed (not your branch), and the **new** from a fresh build:

```bash
anchor idl fetch <PROGRAM_ID> --provider.cluster mainnet -o old.idl.json
anchor build && cp target/idl/<program>.json new.idl.json
node tools/layout-diff.mjs old.idl.json new.idl.json
```

Reading the output:

- `[OK]` — account layout unchanged.
- `[CAUTION]` — append/new-account; safe only with realloc/migration. Exit stays 0.
- `[WARN]` — same-size retype or a zero-copy caveat; human review needed. Exit stays 0.
- `[BLOCK]` — a breaking change. **Exit code 1.** Do not upgrade in place; go to [migration-strategies.md](migration-strategies.md).

`--json` gives `{ breaking, caution, warn, results[] }` for CI gating. `--account NAME` focuses one account.

> If `anchor idl fetch` returns nothing, the program never published an on-chain IDL. Reconstruct the old layout from the git tag/commit that produced the deployed binary, or from `anchor idl build` at that revision — then diff against the new build.

---

## What the tool can and cannot see

**Catches:** field reorder, middle-insert, remove, resize, retype, append-at-end, added/removed accounts, nested fixed structs, fixed arrays, both Anchor IDL formats (`<0.30` inline `publicKey` and `>=0.30` `types[]`/`pubkey`).

**Needs human judgment (flagged, not auto-cleared):**
- **Zero-copy / `repr(C)`** accounts — different rules; see [zero-copy.md](zero-copy.md).
- **Dynamic fields** (`String`/`Vec`/`Option`) — offsets past them are runtime-dependent; the tool reports the structural change but not a concrete byte offset.
- **Enum payload changes** — variant reordering/resizing; treated as dynamic.
- **Semantic** changes with identical bytes (e.g. you repurpose a field's *meaning*) — no tool can catch this; it's a code-review item.

When in doubt, treat it as breaking and migrate. The cost of a needless migration is small; the cost of corrupting mainnet accounts is not.
