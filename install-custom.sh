#!/usr/bin/env bash
# solana-upgrade-guard installer (interactive). Choose personal (~/.claude) or
# project-local (./.claude) install. For the non-interactive default, use ./install.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="solana-upgrade-guard"
B="\033[1m"; G="\033[32m"; Y="\033[33m"; D="\033[2m"; R="\033[0m"

printf "${B}solana-upgrade-guard${R} — interactive install\n\n"
printf "Where do you want to install?\n"
printf "  1) Personal   (%s/.claude)  — available in every project\n" "$HOME"
printf "  2) Project    (./.claude)            — only this repo\n"
printf "Choice [1/2]: "; read -r choice

case "$choice" in
  2) CLAUDE_DIR="$(pwd)/.claude" ;;
  *) CLAUDE_DIR="$HOME/.claude" ;;
esac

SKILLS_DIR="$CLAUDE_DIR/skills"
DEST="$SKILLS_DIR/$NAME"
mkdir -p "$SKILLS_DIR" "$CLAUDE_DIR/agents" "$CLAUDE_DIR/commands" "$CLAUDE_DIR/rules"

printf "${D}installing skill -> %s${R}\n" "$DEST"
rm -rf "$DEST"; mkdir -p "$DEST"
cp -r "$SCRIPT_DIR/skill/." "$DEST/"
[ -d "$SCRIPT_DIR/agents" ] && cp -f "$SCRIPT_DIR"/agents/*.md "$CLAUDE_DIR/agents/" 2>/dev/null || true
[ -d "$SCRIPT_DIR/commands" ] && cp -f "$SCRIPT_DIR"/commands/*.md "$CLAUDE_DIR/commands/" 2>/dev/null || true
[ -d "$SCRIPT_DIR/rules" ] && cp -f "$SCRIPT_DIR"/rules/*.md "$CLAUDE_DIR/rules/" 2>/dev/null || true

printf "Add the solana-upgrade-guard routing block to %s/CLAUDE.md ? [y/N] " "$CLAUDE_DIR"; read -r c
case "$c" in y|Y|yes)
  TARGET="$CLAUDE_DIR/CLAUDE.md"
  BEGIN="<!-- solana-upgrade-guard:begin -->"
  END="<!-- solana-upgrade-guard:end -->"
  if [ -f "$TARGET" ]; then
    [ -f "$TARGET.backup" ] || { cp "$TARGET" "$TARGET.backup"; printf "${Y}  backed up existing CLAUDE.md${R}\n"; }
    sed "/$BEGIN/,/$END/d" "$TARGET" > "$TARGET.tmp" && mv "$TARGET.tmp" "$TARGET"
  else
    : > "$TARGET"
  fi
  { printf '\n%s\n' "$BEGIN"; cat "$SCRIPT_DIR/CLAUDE.md"; printf '%s\n' "$END"; } >> "$TARGET"
  printf "${G}  routing block written to %s${R}\n" "$TARGET" ;;
esac

V1="$DEST/tools/fixtures/vault-v1.idl.json"
SNAP="$DEST/tools/fixtures/loader-token2022.snapshot.json"
if command -v node >/dev/null 2>&1 \
   && node "$DEST/tools/layout-diff.mjs" "$V1" "$V1" >/dev/null 2>&1 \
   && node "$DEST/tools/account-size.mjs" "$V1" >/dev/null 2>&1 \
   && node "$DEST/tools/authority-check.mjs" --snapshot "$SNAP" >/dev/null 2>&1; then
  printf "${G}  tool smoke test passed (layout-diff + account-size + authority-check)${R}\n"
else
  printf "${Y}  note: install Node >= 18 to run the tools/ CLIs${R}\n"
fi

printf "${G}${B}done.${R} target: %s\n" "$DEST"
