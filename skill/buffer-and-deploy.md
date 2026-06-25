# Buffers & Deploy Mechanics

An upgrade is a two-step operation under the hood: you **write the new bytecode into a buffer account**, then **swap** the program's ProgramData to point at it. Most "deploy failed" pain lives in this gap — half-written buffers, wrong buffer authority, and rent shortfalls. This file covers doing it safely and recovering when it breaks.

---

## What `solana program deploy` actually does

For an upgrade (`solana program deploy <so> --program-id <ID>` or `anchor upgrade`):

1. Creates a **buffer account** and writes the `.so` to it across many transactions.
2. Issues an `upgrade` instruction to the BPF Upgradeable Loader: it copies the buffer into ProgramData and **closes the buffer**, refunding rent.

If the process dies mid-write (network blip, Ctrl-C, RPC rate limit), you're left with a **dangling buffer** that holds your SOL and a partially written program that was never swapped (the old code keeps running — good).

---

## Recover a failed/interrupted deploy

```bash
# 1. List buffers your wallet is paying rent on
solana program show --buffers

# 2a. RESUME the deploy into the existing buffer (don't re-pay for a new one)
solana program deploy <PATH.so> --program-id <PROGRAM_ID> --buffer <BUFFER_ADDRESS>

# 2b. Or RECLAIM the rent if you're abandoning it
solana program close <BUFFER_ADDRESS>
```

Never just retry blindly — that strands another buffer and burns more SOL each time.

---

## Verify the buffer BEFORE the swap

Decouple "upload" from "activate" so you can inspect what you're about to make live:

```bash
# Write to a buffer WITHOUT swapping (note: write-buffer, not deploy)
solana program write-buffer <PATH.so>          # -> prints <BUFFER_ADDRESS>

# Set the buffer's authority to whoever will execute the upgrade (e.g. multisig)
solana program set-buffer-authority <BUFFER_ADDRESS> --new-buffer-authority <AUTH>

# Inspect it
solana program show <BUFFER_ADDRESS>

# Then upgrade from the verified buffer
solana program upgrade <BUFFER_ADDRESS> <PROGRAM_ID> --upgrade-authority <AUTH_KEYPAIR>
```

**Verify the bytecode you buffered is the bytecode you built** (defends against a tampered or stale artifact):

```bash
# Hash the local artifact and compare to a reproducible/verified build
sha256sum target/deploy/<program>.so
# For published programs, prefer `solana-verify` to prove on-chain bytes match source.
```

Buffer-authority trap: the buffer's authority must match the identity that will run `upgrade`. If you `write-buffer` with your CLI key but the **program's** upgrade authority is a multisig, you must `set-buffer-authority` to the multisig vault PDA, or the upgrade instruction will fail an authority check.

---

## Sizing, rent, and `--max-len`

- A program can only grow up to the space ProgramData was originally allocated. If the new build is **larger** than the deployed max, the upgrade fails. Original deploy should reserve headroom: `solana program deploy <so> --max-len <bytes>` (e.g. 2× current size).
- If you're already at the ceiling, you must **extend** ProgramData:
  ```bash
  solana program extend <PROGRAM_ID> <ADDITIONAL_BYTES>
  ```
- Have enough SOL: a buffer temporarily holds rent for the *full* program size **on top of** the live program's rent. Budget ~2× the program's rent in the deployer wallet during the upgrade.

---

## Update the on-chain IDL after upgrading

If clients fetch your IDL via `anchor idl fetch`, an upgrade that changes instructions/accounts must also update the published IDL — otherwise clients build malformed transactions:

```bash
anchor idl upgrade <PROGRAM_ID> -f target/idl/<program>.json --provider.cluster mainnet
```

The IDL account has its own authority; keep it aligned with your upgrade authority.

---

## Deploy-mechanics checklist

- [ ] No stranded buffers from previous attempts (`solana program show --buffers`).
- [ ] New `.so` fits within ProgramData max-len (or you've `extend`ed it).
- [ ] Deployer wallet has ~2× program rent in SOL.
- [ ] Buffer authority == the identity that will execute the upgrade.
- [ ] Buffered bytecode hash matches your verified build.
- [ ] Plan to `anchor idl upgrade` if the interface changed.
- [ ] Layout diff is green/cautioned, not BLOCK ([account-layout.md](account-layout.md)).
