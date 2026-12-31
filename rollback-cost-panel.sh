#!/usr/bin/env bash
# Undoes everything claude-panel-setup.sh wires up. Mirrors the pattern in
# the claude-burst repo's rollback.sh/ROLLBACK.md: back up first, remove each
# piece independently, safe to run repeatedly or when nothing was installed.
#
# What this undoes:
#   - the usage-panel mod (the sidebar inside Claude Code)
#   - the preexec autolaunch hook in ~/.zshrc
#   - the UserPromptSubmit cost-alert and SessionStart session-pin hooks in
#     ~/.claude/settings.json
#   - the two resize_split keybinds in ~/.config/ghostty/config
#   - any running panel/launcher/keyblock process
#
# What this deliberately leaves alone:
#   - the generated scripts in ~/.local/bin (ccusage-panel.sh,
#     claude-panel-launch.sh, claude-panel-keyblock, claude-panel-overlay,
#     claude-cost-alert-check.sh) -- inert on disk with nothing left to
#     invoke them, and install-cost-panel.sh overwrites them again on the
#     next install anyway
#   - a patched ~/.local/bin/ghostty-claude-launcher (Finder Service path) --
#     rewriting that needs the installer's own template, not a targeted
#     removal; rerun install-cost-panel.sh afterward to refresh it
#
# Usage: bash rollback-cost-panel.sh
set -uo pipefail

ZSHRC="$HOME/.zshrc"
GHOSTTY_CONF="$HOME/.config/ghostty/config"
SETTINGS="$HOME/.claude/settings.json"
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$HOME/.config/claude-panel-setup/backups"
ZSHRC_BEGIN="# --- ccusage split-panel autolaunch (installed by claude-panel-setup.sh) ---"
ZSHRC_END="# --- end ccusage split-panel autolaunch ---"
ALERT_CMD="~/.local/bin/claude-cost-alert-check.sh"
SESSION_CMD="~/.local/bin/claude-panel-session-hook.sh"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GCL="$HOME/.local/bin/ghostty-claude-launcher"
FAILED=0

main() {
  mkdir -p "$BACKUP_DIR"

  echo "== removing the usage-panel mod =="
  remove_mod

  echo
  echo "== 1. stopping any running panel/launcher processes =="
  stop_process '/ccusage-panel\.sh' "ccusage-panel.sh"
  stop_process '/ccusage-panel-collector' "ccusage-panel-collector"
  stop_process '/claude-panel-launch\.sh' "claude-panel-launch.sh"
  stop_process '/claude-panel-keyblock' "claude-panel-keyblock"
  stop_process '/claude-panel-overlay' "claude-panel-overlay"

  echo
  echo "== 2. removing the ~/.zshrc autolaunch hook =="
  remove_zshrc_block

  echo
  echo "== 3. removing the resize_split keybinds from ghostty config =="
  remove_ghostty_keybinds

  echo
  echo "== 4. removing the panel's hooks from settings.json =="
  remove_settings_hook

  echo
  if (( FAILED )); then
    echo "rollback incomplete: see the warnings above" >&2
    exit 1
  fi
  echo "rollback complete. Panel scripts remain in ~/.local/bin."
  echo "Claude Code sessions already open keep the sidebar until they are closed."
  if grep -qsF 'claude-panel-launch.sh' "$GCL"; then
    echo "$GCL still opens the panel; bash claude-panel-uninstall.sh reverts it."
  fi
  echo "Re-install any time with: bash install-cost-panel.sh"
}

warn() {
  echo "WARNING: $*" >&2
  FAILED=1
}

remove_mod() {
  local out
  if ! out="$(zsh "$DIR/install-mod.sh" uninstall 2>&1)" || [[ "$out" == *WARNING:* ]]; then
    warn "could not remove the usage-panel mod"
  fi
  [[ -z "$out" ]] || echo "$out"
}

stop_process() {
  local pattern="$1" label="$2"
  if pkill -f "$pattern" 2>/dev/null; then
    echo "stopped $label"
  else
    echo "$label not running"
  fi
}

remove_zshrc_block() {
  if [[ -f "$ZSHRC" ]] && grep -qF "$ZSHRC_BEGIN" "$ZSHRC"; then
    if ! grep -qxF "$ZSHRC_END" "$ZSHRC"; then
      warn "$ZSHRC has the block but no end marker; left as-is"
      return
    fi
    cp "$ZSHRC" "$BACKUP_DIR/zshrc.$TS.bak"
    awk -v b="$ZSHRC_BEGIN" -v e="$ZSHRC_END" '
      $0==b {skip=1}
      skip!=1 {print}
      $0==e {skip=0}
    ' "$ZSHRC" > "$ZSHRC.tmp.$$" && mv "$ZSHRC.tmp.$$" "$ZSHRC"
    echo "removed autolaunch block from $ZSHRC (backup: $BACKUP_DIR/zshrc.$TS.bak)"
  else
    echo "no autolaunch block present in $ZSHRC"
  fi
}

remove_ghostty_keybinds() {
  if [[ -f "$GHOSTTY_CONF" ]] && grep -qF "keybind = ctrl+shift+h=resize_split:left,40" "$GHOSTTY_CONF"; then
    cp "$GHOSTTY_CONF" "$BACKUP_DIR/ghostty-config.$TS.bak"
    grep -vF \
      -e "keybind = ctrl+shift+h=resize_split:left,40" \
      -e "keybind = ctrl+shift+l=resize_split:right,40" \
      "$GHOSTTY_CONF" > "$GHOSTTY_CONF.tmp.$$" && mv "$GHOSTTY_CONF.tmp.$$" "$GHOSTTY_CONF"
    echo "removed resize_split keybinds from $GHOSTTY_CONF (backup: $BACKUP_DIR/ghostty-config.$TS.bak)"
  else
    echo "no resize_split keybinds present in $GHOSTTY_CONF"
  fi
}

remove_settings_hook() {
  if [[ ! -f "$SETTINGS" ]]; then
    echo "no $SETTINGS -- nothing to do"
    return
  fi
  if ! command -v jq >/dev/null 2>&1; then
    warn "jq not found -- cannot safely edit $SETTINGS, skipping"
    return
  fi
  if ! grep -qF -e "$ALERT_CMD" -e "$SESSION_CMD" "$SETTINGS"; then
    echo "no panel hooks present in $SETTINGS"
    return
  fi
  cp "$SETTINGS" "$BACKUP_DIR/settings.json.$TS.bak"
  local tmp="$SETTINGS.tmp.$$"
  if jq --arg a "$ALERT_CMD" --arg s "$SESSION_CMD" '
      def strip:
        map(.hooks = [(.hooks // [])[] | select(.command != $a and .command != $s)])
        | map(select((.hooks | length) > 0));
      if (.hooks | type) == "object" then
        .hooks |= (with_entries(.value |= strip) | with_entries(select((.value | length) > 0)))
        | if (.hooks | length) == 0 then del(.hooks) else . end
      else . end
    ' "$SETTINGS" > "$tmp" && [[ -s "$tmp" ]] && cat "$tmp" > "$SETTINGS"; then
    echo "removed the panel's hooks from $SETTINGS (backup: $BACKUP_DIR/settings.json.$TS.bak)"
  else
    warn "could not edit $SETTINGS (not valid JSON?); hooks NOT removed"
  fi
  rm -f "$tmp"
}

main "$@"
