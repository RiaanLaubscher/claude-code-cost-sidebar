check_BW_settings_edit() {
  sandbox_new BW
  case "$HOME" in "$SBX"/*) ;; *) _fail "HOME is the sandbox" "$SBX/..." "$HOME"; return ;; esac
  local setup="$HERE/../claude-panel-setup.sh" step="$SBX/settings-step.sh" s="$HOME/.claude/settings.json" out
  awk '/^CLAUDE_SETTINGS="\$HOME\/.claude\/settings.json"$/{on=1} /^# ---- the usage-panel mod/{on=0} on' "$setup" > "$step"
  assert_contains "setup has the settings step" "SessionStart" "$(cat "$step")"
  hooks() { jq -r '[.hooks[][].hooks[].command] | sort | join(" ")' "$1" 2>/dev/null; }
  local both="~/.local/bin/claude-cost-alert-check.sh ~/.local/bin/claude-panel-session-hook.sh"

  printf '{"model":"opus","statusLine":{"type":"command","command":"ccusage statusline"}}\n' > "$s"
  out=$(bash "$step" 2>&1)
  assert_eq "both hooks are added" "$both" "$(hooks "$s")"
  assert_eq "the status line is moved" "~/.local/bin/claude-statusline.sh" "$(jq -r .statusLine.command "$s")"
  assert_contains "and it says so" "Added the cost-alert hook" "$out"

  printf '{"model":"opus",}\n' > "$s"
  cp "$s" "$SBX/broken"
  out=$(bash "$step" 2>&1)
  assert_eq "invalid JSON is left as it was" "$(cat "$SBX/broken")" "$(cat "$s")"
  assert_not_contains "no hook is reported as added" "Added the" "$out"
  assert_contains "the failure is reported" "hook NOT added" "$out"

  rm -f "$s"
  printf '{}\n' > "$SBX/dotfiles-settings.json"
  ln -s "$SBX/dotfiles-settings.json" "$s"
  bash "$step" >/dev/null 2>&1
  assert_eq "a symlinked settings.json stays a symlink" "link" "$([ -L "$s" ] && echo link || echo file)"
  assert_eq "and its target gets the hooks" "$both" "$(hooks "$SBX/dotfiles-settings.json")"
}
