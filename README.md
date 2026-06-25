# solana-upgrade-guard

**Pre-deploy safety for Solana program upgrades.** A Claude Code / Codex skill that catches the silent catastrophes of a program upgrade — the ones that don't throw an error, they just corrupt your accounts and drain trust:

- **Account-layout changes** that make the new code misread every existing account (reordered / inserted / removed / resized fields). Caught by a runnable, zero-dependency CLI that diffs two Anchor IDLs and **fails the gate** on breaking changes.
- **Upgrade authority** on a hot wallet instead of a multisig — a single leaked key = total program takeover. Caught by a second zero-dep CLI that reads the on-chain loader state, classifies custody (wallet / Squads multisig / immutable), proves the Squads vault link, and **fails the gate** below a threshold.
- **Deploy mechanics** — stranded buffers, wrong buffer authority, `--max-len` ceilings, rent shortfalls.
- **Rollback** — capturing the escape hatch *before* you deploy, and knowing when code rollback is **not** enough (because data already moved).

> Most Solana skills help you *write* and *deploy* a program. Almost none check that an upgrade is safe **against the data already on-chain**. That's the gap this fills — with a tool, not just advice.

## Why this matters

A Solana upgrade replaces the bytecode but **keeps every account's existing bytes**. Change a struct's layout and the new program reads old accounts wrong — no panic, no log, just an `authority` that now points at half of a `delegate` pubkey and a balance that reads as `18446744073...`. This skill makes that failure mode visible *before* `solana program deploy`.

## The tool (it actually runs)

```
$ node skill/tools/layout-diff.mjs vault-v1.idl.json vault-v2.idl.json

UPGRADE SAFETY CHECK — account layout
program: vault   0.1.0 -> 0.2.0
----------------------------------------------------------------
VaultState  (CHANGED)
  [BLOCK] delegate
        Field 'delegate: pubkey' was INSERTED in the middle (new position 1).
        All following fields shift; existing accounts misdecode from this offset onward.
  [BLOCK] amount @offset 40
        Field 'amount' type changed u64 (8B) -> u128 (16B). Size change shifts every
        following field AND misreads this one. Existing accounts corrupt from offset 40.
----------------------------------------------------------------
verdict: UNSAFE — 2 breaking change(s). DO NOT upgrade in place.
# exit code 1  -> wire into CI to block the merge
```

Zero dependencies, runs on plain Node ≥ 18. Handles both Anchor IDL formats (legacy inline `publicKey` and 0.30+ `types[]`/`pubkey`), nested fixed structs, arrays, append-vs-insert detection, **rename detection** (same type+offset → flagged, not falsely blocked), and flags zero-copy / dynamic-size fields for human review.

### The other half: what the realloc actually costs

`layout-diff` tells you an appended field is "safe **only if you realloc** to the larger size." Its sibling tool answers the next question — how big, and how much rent — from the **same** layout engine:

```
$ node skill/tools/account-size.mjs vault-v2.idl.json --vs vault-v1.idl.json

ACCOUNT SIZE & RENT — vault 0.2.0  (vs 0.1.0)
VaultState
  ...
  total: 58 bytes (fixed)
  rent-exempt minimum: 1,294,560 lamports (0.00129456 SOL)
  delta vs 0.1.0: +8 bytes (50 -> 58) — realloc (grow) + fund
  extra rent per existing account: +55,680 lamports (0.00005568 SOL)
```

### And the keys: who can upgrade this program?

layout-diff and account-size protect the *data*. The third tool protects the *authority* — it reads the BPF Upgradeable Loader state straight from an RPC node (zero deps, just `fetch`) and tells you whether the upgrade authority is a single keypair (one leaked key = total takeover), a multisig vault, or `None` (immutable). It uses the **ed25519 on-curve test** to tell a genuine keypair from a PDA — so it does *not* false-alarm on Squads-controlled programs, whose vault is a system-owned, off-curve PDA. It can **gate** a deploy:

```
$ node skill/tools/authority-check.mjs <PROGRAM_ID> --require-multisig

UPGRADE AUTHORITY CHECK
program:      <PROGRAM_ID>
upgrade authority: <PUBKEY>   [owner: 11111111111111111111111111111111]
  [WARN]  Upgrade authority is a WALLET / single keypair. One leaked key = attacker
          ships malicious bytecode to every account. Move it to a Squads multisig.
  [BLOCK] --require-multisig: a wallet/EOA fails the gate.
verdict: GATE FAILED          # exit 1
```

Use `--expect <PUBKEY>` to assert the authority hasn't changed under you (catches a hijack), or `--snapshot <file>` to run fully offline against a captured account. Try it live against any program — e.g. SPL Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), whose authority the tool correctly reports as an off-curve PDA (a multisig vault), **not** a hot wallet.

And it goes one level deeper than "is it a multisig": `--multisig <SQUADS_PUBKEY>` derives the Squads v4 vault PDA, **proves** the on-chain authority is actually a vault of that multisig (catches "I thought my multisig controlled it"), and decodes the real **M-of-N threshold** — `--min-threshold 2` then fails the gate on a 1-of-1 multisig, which is no safer than a hot wallet.

## What's included

```
skill/                 the skill payload (mounted by the kit / installer)
  SKILL.md             progressive-disclosure router
  account-layout.md    the byte model + every breaking-change class
  upgrade-authority.md inspect/transfer/revoke authority, Squads multisig, immutability
  buffer-and-deploy.md buffers, --max-len, rent, IDL update, failed-deploy recovery
  migration-strategies.md  versioning + lazy/batch/copy-forward migrations
  rollback.md          capture the escape hatch; code-vs-data rollback reality
  zero-copy.md         repr(C) alignment/padding rules
  checklist.md         the full pre-deploy gate + CI snippet
  resources.md         primary-source links
  tools/
    idl-layout.mjs     shared zero-dep IDL→bytes engine (one source of truth)
    layout-diff.mjs    CLI: SAFE/UNSAFE upgrade verdict (gates CI)
    account-size.mjs   CLI: byte size, rent-exempt cost, realloc delta (--vs)
    authority-check.mjs CLI: on-chain upgrade-authority custody + Squads multisig threshold (RPC or snapshot; gates CI)
    fixtures/          IDLs (vault/complex, all change classes) + real loader/multisig snapshots
    test/              node:test suites (36 tests)
agents/                upgrade-auditor, migration-planner
commands/              /upgrade-check, /layout-diff
rules/                 solana-upgrades.md (auto-loaded guardrails)
install.sh             one-command install (-y)
install-custom.sh      personal vs project install
```

## Installation

```bash
git clone https://github.com/FannBe/solana-upgrade-guard
cd solana-upgrade-guard
./install.sh           # or ./install-custom.sh for personal/project choice
```

Installs the skill to `~/.claude/skills/solana-upgrade-guard` and its agents/commands into `~/.claude`. The installer smoke-tests all three CLIs so a broken install can't pass silently, and **appends** a marked routing block to your `CLAUDE.md` (it never overwrites it).

## Usage

Ask Claude naturally — the skill routes by intent:
- "Is it safe to upgrade my program after I changed the `Vault` struct?"
- "My accounts read garbage after the upgrade — what happened?"
- "Move my upgrade authority to a Squads multisig."
- "Write me a rollback plan before I deploy."

Or run the commands directly: **`/upgrade-check`** (full go/no-go gate) and **`/layout-diff`** (explain layout changes).

Run the CLI standalone in CI to block breaking upgrades — see [skill/checklist.md](skill/checklist.md) for the GitHub Actions snippet.

## Tests

```bash
cd skill/tools && npm test        # 36 passing (layout-diff + account-size + authority-check)
npm run validate                  # repo sanity: links resolve, JSON parses, frontmatter
```

`authority-check`'s tests are **hermetic but real**: they run against snapshots of live mainnet accounts (SPL Token-2022's loader state and a real Squads v4 2-of-3 multisig), so the base58 decoder, the ed25519 PDA derivation, and the Squads layout are all pinned to on-chain ground truth without needing network in CI.

## Fit with the Solana AI Kit

Built to the kit's reference shape (`skill/SKILL.md` routing to focused `.md` files, optional `agents/`/`commands/`/`rules/`, installer, MIT license) so it slots in as a submodule. See [INTEGRATION.md](INTEGRATION.md) for the exact `.gitmodules` + hub-routing edits.

## License

MIT — see [LICENSE](LICENSE). Ready to be merged or submoduled into [solana-ai-kit](https://github.com/solanabr/solana-ai-kit).

