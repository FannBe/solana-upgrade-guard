# Zero-Copy Accounts

`#[account(zero_copy)]` accounts (used for large state — order books, big arrays) are **not** Borsh-encoded. They are `repr(C)` structs mapped directly over the account bytes via `bytemuck`. That means the layout rules from [account-layout.md](account-layout.md) still *matter*, but the offsets follow **C alignment and padding**, not Borsh's pack-tight model. The `layout-diff` tool detects zero-copy and emits a WARN: it shows structural changes but its byte offsets are indicative only.

---

## Why C layout is different (and trickier)

In `repr(C)`, the compiler inserts **padding** so each field sits on its natural alignment boundary:

```rust
#[account(zero_copy)]
#[repr(C)]
pub struct Book {
    pub flag: u8,        // offset 0, size 1
    // 7 bytes of PADDING here so the u64 aligns to 8
    pub price: u64,      // offset 8
    pub owner: Pubkey,   // offset 16
}
```

Consequences for upgrades:

- **Reordering fields changes padding**, not just offsets — even a reorder that "looks" size-neutral can shift everything.
- **Adding a small field** can be absorbed into existing padding (no size change) **or** force new padding (size change) depending on alignment — non-obvious by eye.
- **Alignment of the struct** is the max alignment of its fields; trailing padding is added to make the total a multiple of that. Changing the largest field's alignment can resize the whole struct.
- `bytemuck`/`Pod` requires the struct to have **no implicit padding bytes that aren't accounted for**; many codebases add explicit `_padding: [u8; N]` fields. Changing those is a layout change too.

---

## How to check a zero-copy upgrade

The IDL doesn't carry C padding, so the tool can't compute exact offsets. Verify with the compiler instead:

1. **Compare `std::mem::size_of`** for the account struct between the old and new builds. If the size changed, existing accounts won't map — treat as BLOCK.
   ```rust
   const _: () = assert!(std::mem::size_of::<Book>() == 56); // pin the size; CI fails if it moves
   ```
2. **Pin field offsets** with `memoffset::offset_of!` (or `core::mem::offset_of!` on recent Rust) in a test, for every field that existing data depends on:
   ```rust
   assert_eq!(offset_of!(Book, owner), 16);
   ```
   If any pinned offset changes, the upgrade misreads existing accounts.
3. **Keep explicit `_padding` fields** and never silently resize them.
4. If `size_of` or any offset must change, you're doing a real migration — see [migration-strategies.md](migration-strategies.md) (Pattern 3, new account, is often cleanest for zero-copy because in-place realloc of mapped data is fiddly).

---

## Rule

For zero-copy accounts, **the source of truth is the compiled `size_of` + `offset_of`, not the IDL.** Use the tool to catch the obvious structural deltas, then confirm with a compile-time size/offset assertion before deploying. If you can't prove the size and every depended-on offset are unchanged, it's a BLOCK.
