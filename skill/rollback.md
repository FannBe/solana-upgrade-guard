# Rollback

A rollback plan written *after* an upgrade goes wrong is too late. Write it before you deploy, and capture the artifacts that let you prove what you reverted to. On Solana you can roll back **code** quickly; you usually cannot roll back **data** that the bad version already mutated. Know the difference.

---

## Before the upgrade — capture the escape hatch

```bash
# 1. Record the currently-live program: authority, slot, data length
solana program show <PROGRAM_ID> | tee pre-upgrade-state.txt

# 2. Dump the CURRENT (good) on-chain bytecode so you can redeploy exactly it
solana program dump <PROGRAM_ID> rollback-<PROGRAM_ID>-$(git rev-parse --short HEAD).so

# 3. Hash it — this is your proof of "what good looked like"
sha256sum rollback-*.so | tee rollback.sha256

# 4. Keep the previous build's source pinned (git tag) so you can rebuild byte-for-byte
git tag pre-upgrade-<version> && git push --tags
```

Store `rollback-*.so`, `rollback.sha256`, and `pre-upgrade-state.txt` somewhere the upgrade authority (or multisig signers) can reach in an incident.

---

## Rolling back the code

If the new version is broken and the layout is unchanged (or forward/back compatible):

```bash
# Redeploy the captured-good bytecode over the program
solana program deploy rollback-<PROGRAM_ID>-<hash>.so --program-id <PROGRAM_ID> \
  --upgrade-authority <AUTH_KEYPAIR>

# Verify you're back: hash should match rollback.sha256
solana program dump <PROGRAM_ID> /tmp/now.so && sha256sum /tmp/now.so
```

Through a multisig, this is the same `upgrade` instruction the signers approve, pointed at a buffer of the rollback `.so` (see [buffer-and-deploy.md](buffer-and-deploy.md)).

---

## The data problem (read this twice)

Rolling back code does **not** undo state changes the bad version already wrote:

- If v2 **migrated accounts to a new layout** and then you roll back to v1, v1 will now **misread** those migrated accounts — you've recreated the corruption in the other direction. A rollback across a layout change needs its own reverse-migration, or it's not safe.
- If v2 **moved funds / changed balances**, redeploying v1 does not move them back.
- If v2 **closed accounts**, the data is gone.

Therefore:

| The bad upgrade only changed... | Rollback safe? |
| --- | --- |
| Logic, same account layout, no bad writes yet | Yes — redeploy previous `.so`. |
| Layout (migrated accounts) | No — needs a reverse migration first; usually better to fix forward. |
| Balances/ownership already mutated | No — code rollback won't restore state; respond at the application layer. |

**Default stance:** if a layout migration is involved, **fix forward** (ship a v3 that corrects the issue) rather than rolling back, unless you've explicitly built and tested a reverse migration. Pausing the program (a feature flag / guardian that halts state-changing instructions) buys time to decide.

---

## Incident checklist

- [ ] `rollback-*.so` + `rollback.sha256` + `pre-upgrade-state.txt` captured *before* deploy.
- [ ] Previous source tagged in git.
- [ ] Multisig signers can reach the artifacts and know the revert procedure.
- [ ] You know whether the upgrade touched **layout** or **balances** — if yes, code rollback is NOT enough.
- [ ] If the program has a pause/guardian, you know how to trip it first.
- [ ] Post-rollback hash verified against `rollback.sha256`.
