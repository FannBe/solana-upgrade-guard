#!/usr/bin/env bash
# solana-upgrade-guard installer (defaults). Use -y to skip the prompt.
# Installs the skill into ~/.claude/skills/solana-upgrade-guard and its
# agents/commands into ~/.claude. Safe + idempotent: appends a marked routing
# block to CLAUDE.md (never overwrites it) and backs it up on first run.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_DIR="${CLAUDE_HOME:-$HOME/.claude}"
SKILLS_DIR="$CLAUDE_DIR/skills"
NAME="solana-upgrade-guard"
DEST="$SKILLS_DIR/$NAME"

# colors
B="\033[1m"; G="\033[32m"; Y="\033[33m"; D="\033[2m"; R="\033[0m"
ASSUME_YES=0
for a in "$@"; do case "$a" in -y|--yes) ASSUME_YES=1;; -h|--help)
  echo "Usage: ./install.sh [-y]"; echo "  -y, --yes   install without confirmation"; exit 0;; esac; done

printf "${B}solana-upgrade-guard${R} — pre-deploy safety for Solana program upgrades\n"
printf "${D}target: %s${R}\n" "$DEST"
if [ "$ASSUME_YES" -ne 1 ]; then
  printf "Install into %s ? [y/N] " "$CLAUDE_DIR"
  read -r ans; case "$ans" in y|Y|yes) ;; *) echo "aborted."; exit 1;; esac
fi

mkdir -p "$SKILLS_DIR" "$CLAUDE_DIR/agents" "$CLAUDE_DIR/commands" "$CLAUDE_DIR/rules"

# [1/3] skill payload (incl. runnable tools/)
printf "${D}[1/3] installing skill -> %s${R}\n" "$DEST"
rm -rf "$DEST"; mkdir -p "$DEST"
cp -r "$SCRIPT_DIR/skill/." "$DEST/"

# [2/3] agents + commands + rules (standard Claude Code locations)
printf "${D}[2/3] installing agents + commands + rules${R}\n"
if [ -d "$SCRIPT_DIR/agents" ]; then cp -f "$SCRIPT_DIR"/agents/*.md "$CLAUDE_DIR/agents/" 2>/dev/null || true; fi
if [ -d "$SCRIPT_DIR/commands" ]; then cp -f "$SCRIPT_DIR"/commands/*.md "$CLAUDE_DIR/commands/" 2>/dev/null || true; fi
if [ -d "$SCRIPT_DIR/rules" ]; then cp -f "$SCRIPT_DIR"/rules/*.md "$CLAUDE_DIR/rules/" 2>/dev/null || true; fi

# [3/3] CLAUDE.md routing block — APPENDED inside markers, never clobbers the
# user's own CLAUDE.md. Re-running the installer replaces only our block.
printf "${D}[3/3] installing CLAUDE.md routing block${R}\n"
if [ -f "$SCRIPT_DIR/CLAUDE.md" ]; then
  TARGET="$CLAUDE_DIR/CLAUDE.md"
  BEGIN="<!-- solana-upgrade-guard:begin -->"
  END="<!-- solana-upgrade-guard:end -->"
  if [ -f "$TARGET" ]; then
    # one-time backup of the user's original file
    [ -f "$TARGET.backup" ] || { cp "$TARGET" "$TARGET.backup"; printf "${Y}  existing CLAUDE.md backed up to CLAUDE.md.backup${R}\n"; }
    # drop any previous managed block so reinstall is idempotent
    sed "/$BEGIN/,/$END/d" "$TARGET" > "$TARGET.tmp" && mv "$TARGET.tmp" "$TARGET"
  else
    : > "$TARGET"
  fi
  { printf '\n%s\n' "$BEGIN"; cat "$SCRIPT_DIR/CLAUDE.md"; printf '%s\n' "$END"; } >> "$TARGET"
  printf "${G}  routing block written to %s${R}\n" "$TARGET"
fi

# smoke test the tool so install never "succeeds" with a broken CLI
if command -v node >/dev/null 2>&1; then
  V1="$DEST/tools/fixtures/vault-v1.idl.json"
  SNAP="$DEST/tools/fixtures/loader-token2022.snapshot.json"
  if node "$DEST/tools/layout-diff.mjs" "$V1" "$V1" >/dev/null 2>&1 \
     && node "$DEST/tools/account-size.mjs" "$V1" >/dev/null 2>&1 \
     && node "$DEST/tools/authority-check.mjs" --snapshot "$SNAP" >/dev/null 2>&1; then
    printf "${G}  tool smoke test passed (layout-diff + account-size + authority-check)${R}\n"
  else
    printf "${Y}  warning: tool smoke test failed (check Node >= 18)${R}\n"
  fi
else
  printf "${Y}  note: Node >= 18 not found — install it to run the tools/ CLIs${R}\n"
fi

printf "${G}${B}done.${R} Ask Claude: \"check if my Solana program upgrade is safe\" or run ${B}/upgrade-check${R}.\n"
