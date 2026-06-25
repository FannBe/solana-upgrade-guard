# Integrating into solana-ai-kit

This skill is built to the kit's external-skill shape, so merging it is a submodule + three small edits — the same pattern the kit uses for `ext/solana-game`. **No changes to the plugin manifests, and no `skill-registry.json` entry** (that file is the opt-in marketplace catalog, not the bundled-submodule path).

## 1. Add the submodule

```bash
git submodule add https://github.com/FannBe/solana-upgrade-guard.git \
  .claude/skills/ext/solana-upgrade-guard
```

This produces a `.gitmodules` block:

```ini
[submodule ".claude/skills/ext/solana-upgrade-guard"]
	path = .claude/skills/ext/solana-upgrade-guard
	url = https://github.com/FannBe/solana-upgrade-guard.git
```

The routable content then lives at `.claude/skills/ext/solana-upgrade-guard/skill/` — matching `ext/solana-game/skill/`.

## 2. Add a routing section to the hub (`.claude/skills/SKILL.md`)

```markdown
## Program Upgrades & Deploy Safety

From [solana-upgrade-guard](ext/solana-upgrade-guard/skill/):

- [ext/solana-upgrade-guard/skill/SKILL.md](ext/solana-upgrade-guard/skill/SKILL.md) — entry point
- [account-layout.md](ext/solana-upgrade-guard/skill/account-layout.md) — is my struct change safe to upgrade?
- [upgrade-authority.md](ext/solana-upgrade-guard/skill/upgrade-authority.md) — who can upgrade; multisig; immutability
- [migration-strategies.md](ext/solana-upgrade-guard/skill/migration-strategies.md) — evolve a schema without corrupting data
- [rollback.md](ext/solana-upgrade-guard/skill/rollback.md) — revert safely; code-vs-data
```

And add rows to the hub's `## Task Routing` table (one primary target per row):

```markdown
| User asks about upgrading/redeploying a live program | ext/solana-upgrade-guard → SKILL.md |
| "accounts read garbage after upgrade" / changed an #[account] | ext/solana-upgrade-guard → account-layout.md |
| upgrade authority / make program immutable / Squads handoff | ext/solana-upgrade-guard → upgrade-authority.md |
| deploy buffer / --max-len / failed deploy / rollback | ext/solana-upgrade-guard → buffer-and-deploy.md |
```

## 3. Add a README row (kit's "External Skill Submodules" table)

```markdown
| `ext/solana-upgrade-guard` | [FannBe/solana-upgrade-guard](https://github.com/FannBe/solana-upgrade-guard) | Pre-deploy safety for program upgrades: account-layout diff, authority, buffers, rollback |
```

## Verify after merge

```bash
git submodule update --init --recursive
node .claude/skills/ext/solana-upgrade-guard/skill/tools/layout-diff.mjs \
  .claude/skills/ext/solana-upgrade-guard/skill/tools/fixtures/vault-v1.idl.json \
  .claude/skills/ext/solana-upgrade-guard/skill/tools/fixtures/vault-v2-breaking.idl.json
# expect exit 1 + two [BLOCK] findings
```

All relative links inside `skill/SKILL.md` resolve correctly once mounted under `ext/solana-upgrade-guard/skill/`, exactly like the reference skill.
