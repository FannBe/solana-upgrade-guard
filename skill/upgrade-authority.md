# Upgrade Authority

On Solana, an upgradeable program is owned by the **BPF Upgradeable Loader**. Each program has a **ProgramData** account whose `upgrade_authority` is the single key allowed to replace the bytecode. Whoever holds that key controls the program completely — they can ship code that drains every vault. This is the highest-leverage key in your system; treat it accordingly.

---

## Inspect who can upgrade

Use the bundled tool — it reads the on-chain BPF-loader state directly (zero deps) and **classifies custody** for you (wallet vs multisig vs immutable), with CI-gating exit codes:

```bash
node tools/authority-check.mjs <PROGRAM_ID>                  # human report
node tools/authority-check.mjs <PROGRAM_ID> --require-multisig   # exit 1 if authority is a wallet/EOA
node tools/authority-check.mjs <PROGRAM_ID> --expect <PUBKEY>    # exit 1 if authority != expected (hijack check)
node tools/authority-check.mjs <PROGRAM_ID> --multisig <SQUADS_PUBKEY> --min-threshold 2   # prove it's a vault of that
                                                                # Squads multisig + gate on its M-of-N threshold
node tools/authority-check.mjs <PROGRAM_ID> --rpc <devnet-url>   # non-mainnet cluster
# offline: --snapshot <file.json> against a captured `getAccountInfo` result
```

Or the raw CLI:

```bash
solana program show <PROGRAM_ID>
```

Look at:
- **Authority** — the current upgrade authority pubkey. If this is a personal/hot wallet (system-owned), that's a finding; `authority-check` flags it `[WARN]`/gates it.
- **Last Deployed Slot** — when it last changed.
- **Data Length** / **Balance** — the on-chain size and rent (relevant to [buffer-and-deploy.md](buffer-and-deploy.md)).

If **Authority** is `none`, the program is **immutable** — it can never be upgraded again (see below).

---

## Findings to raise

| Situation | Severity | Action |
| --- | --- | --- |
| Upgrade authority is a single hot wallet on a value-bearing program | BLOCK | Move it to a multisig before mainnet. |
| Upgrade authority key is shared / in `.env` / on a CI runner | BLOCK | Rotate to a multisig; never let the raw key sit in automation. |
| Authority is a multisig (e.g. Squads) | OK | Confirm signer set + threshold are correct. |
| Program intended to be trustless but still mutable | REVIEW | Decide: keep a timelocked multisig, or make immutable. |
| Authority is `none` (immutable) but you still need to ship fixes | BLOCK (process) | You cannot upgrade. Plan a new program + migration. |

---

## Transfer authority to a multisig (Squads)

The robust pattern: hand the upgrade authority to a Squads multisig so no single key can push code.

```bash
# Point the program's upgrade authority at the multisig's vault PDA
solana program set-upgrade-authority <PROGRAM_ID> \
  --new-upgrade-authority <SQUADS_VAULT_PDA> \
  --skip-new-upgrade-authority-signer-check
```

- `--skip-new-upgrade-authority-signer-check` is required when the new authority is a PDA (it can't sign a CLI tx). Double-check the PDA — a typo here bricks your ability to upgrade.
- After transfer, **verify**: `solana program show <PROGRAM_ID>` → Authority should be the vault PDA.
- From then on, upgrades are proposed and executed through the multisig (members approve a `bpf_loader_upgradeable::upgrade` instruction targeting your verified buffer).

> Threshold guidance: never `1/N` (that's a hot wallet with extra steps). Use a real threshold (e.g. `2/3`, `3/5`) with keys held by distinct people/devices. Consider a timelock for high-value programs so an upgrade is publicly visible before it lands.

---

## Make a program immutable

Only when you are certain you will never need to upgrade (the bytecode is final):

```bash
solana program set-upgrade-authority <PROGRAM_ID> --final
```

This sets the authority to `none`. **Irreversible.** After this, the only way to "fix" the program is to deploy a *new* program at a new address and migrate users to it. Make immutability a deliberate, documented decision — never a default, and never before the code has survived real usage.

---

## Pre-transfer checklist

- [ ] Confirmed the **current** authority is the key you control (`solana program show`).
- [ ] New authority (multisig vault PDA) is correct and you verified it on-chain.
- [ ] Multisig threshold and signer set reviewed (not `1/N`).
- [ ] You ran a **rehearsal upgrade on devnet** through the multisig flow before doing it on mainnet.
- [ ] Rollback plan exists ([rollback.md](rollback.md)) and the multisig can execute it.

See [resources.md](resources.md) for the BPF Upgradeable Loader and Squads references.
