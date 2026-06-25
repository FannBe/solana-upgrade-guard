# Migration Strategies

When the layout diff says BLOCK but you genuinely need the schema change, the answer is never "upgrade anyway." It's to **migrate**: change the layout in a way that existing accounts survive. Four patterns, roughly in order of preference.

---

## Pattern 0 (prevent the problem): reserve padding up front

The cheapest migration is the one you designed for on day one. New programs should reserve trailing space:

```rust
#[account]
pub struct VaultState {
    pub authority: Pubkey,
    pub amount: u64,
    pub bump: u8,
    pub locked: bool,
    pub version: u8,           // schema version, start at 1
    pub _reserved: [u8; 64],   // future fields carve out of here
}
```

Later, you "add a field" by shrinking `_reserved` and adding the field **right before it** — but note: that still moves `_reserved`'s offset, so the truly safe move is to consume reserved bytes **from the front of the padding while keeping total size constant**, which requires the padding to sit where the new field goes. In practice: keep a `version` byte and pad generously; it makes Patterns 1–2 far easier.

---

## Pattern 1: account versioning + lazy migration (most common)

Keep a `version` discriminator inside the account and migrate each account the first time it's touched.

```rust
#[account]
pub struct VaultState {
    pub version: u8,          // 1 = old layout, 2 = new layout
    pub authority: Pubkey,
    pub amount: u64,
    pub bump: u8,
    pub locked: bool,
    // v2 adds:
    pub delegate: Pubkey,     // only valid when version >= 2
}
```

- A dedicated `migrate` instruction (or the top of each handler) checks `version`, and if old, `realloc`s the account, fills the new field with a safe default, and bumps `version` to 2.
- **Lazy**: accounts migrate on first use — no giant one-shot job, no downtime.
- Requires the account to be `mut` and the payer to cover the realloc rent delta.

```rust
pub fn migrate(ctx: Context<Migrate>) -> Result<()> {
    let info = ctx.accounts.vault.to_account_info();
    if ctx.accounts.vault.version < 2 {
        info.realloc(VaultState::V2_LEN, true)?;  // zero-init new bytes
        ctx.accounts.vault.delegate = ctx.accounts.authority.key();
        ctx.accounts.vault.version = 2;
    }
    Ok(())
}
```

---

## Pattern 2: eager/batch migration

A permissioned crank instruction migrates accounts in batches off a known list (or via `getProgramAccounts` enumeration). Use when:
- You can enumerate all accounts, and
- You want every account on the new layout before enabling v2 features.

Trade-off: needs an indexer/script to drive it and pays all realloc rent at once. Combine with Pattern 1's `version` gate so partially-migrated state is always safe.

---

## Pattern 3: new account type + copy-forward

When the change is too invasive to reconcile in place, introduce a **new** account (new discriminator), and a `migrate_v2` instruction that reads the old account, writes a fresh new-layout account, and closes the old one (refunding rent to the user).

- Cleanest separation; the old type stays readable during the transition.
- More client work (clients must look up whichever exists) and a window where both coexist.

---

## Choosing

| Constraint | Pattern |
| --- | --- |
| Designing now, no data yet | 0 (reserve padding + `version`) |
| Live data, want zero downtime | 1 (lazy + `version`) |
| Need all accounts on v2 before a feature flips | 2 (batch) |
| Change too structural to reconcile in place | 3 (new account + copy) |

Whatever you choose:
1. **Add a `version` byte** if you don't have one — it makes every future migration tractable.
2. **Rehearse on devnet** with real cloned mainnet accounts (a local validator fork) before mainnet.
3. **Re-run `tools/layout-diff.mjs`** on the *final* struct vs deployed to confirm the only deltas are the ones your migration handles.
4. **Size the realloc with `tools/account-size.mjs <new.idl.json> --vs <old.idl.json>`** — it prints the byte delta and the *extra rent per existing account* you must fund before the larger layout can be written. A realloc that isn't funded fails at runtime; budget it up front (accounts × extra-lamports).
5. Pair with [rollback.md](rollback.md): a migration that writes new bytes is **not** automatically reversible.
