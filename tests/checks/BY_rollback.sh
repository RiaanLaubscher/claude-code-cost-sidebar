check_BY_rollback() {
  sandbox_new BY
  case "$HOME" in "$SBX"/*) ;; *) _fail "HOME is the sandbox" "$SBX/..." "$HOME"; return ;; esac
  local script="$HERE/../rollback-cost-panel.sh" stub="$SBX/stub" calls="$SBX/calls" s="$HOME/.claude/settings.json"
  mkdir -p "$stub" "$HOME/.config/claude-panel" "$HOME/.local/bin"
  printf '#!/bin/bash\necho "pkill $*" >> "%s"\nexit 1\n' "$calls" > "$stub/pkill"
  cat > "$stub/claude" <<STUB
#!/bin/bash
echo "claude \$*" >> "$calls"
[ "\$*" = "plugin list --json" ] && echo '[{"id":"usage-panel@ccusage-panel","installPath":"/p"}]'
exit 0
STUB
  chmod +x "$stub/pkill" "$stub/claude"
  local found; found=$(PATH="$stub:$PATH" bash -c 'command -v pkill')
  [ "$found" = "$stub/pkill" ] || { _fail "pkill is stubbed" "$stub/pkill" "$found"; return; }
  rollback() { PATH="$stub:$PATH" CLAUDE_BIN="$stub/claude" bash "$script" 2>&1; }

  local start="# --- ccusage split-panel autolaunch (installed by claude-panel-setup.sh) ---"
  local end="# --- end ccusage split-panel autolaunch ---"
  local alert="~/.local/bin/claude-cost-alert-check.sh" pin="~/.local/bin/claude-panel-session-hook.sh"
  printf '%s\n' 'export FOO=1' "$start" 'claude() { :; }' "$end" 'alias ll="ls -l"' > "$HOME/.zshrc"
  jq -n --arg a "$alert" --arg p "$pin" '{model:"opus",hooks:{
    UserPromptSubmit:[{hooks:[{type:"command",command:$a},{type:"command",command:"~/mine.sh"}]}],
    SessionStart:[{hooks:[{type:"command",command:$p}]}]}}' > "$SBX/dotfiles.json"
  rm -f "$s"; ln -s "$SBX/dotfiles.json" "$s"
  touch "$HOME/.config/claude-panel/mod-installed"
  printf 'CLAUDE_PANEL_CAFFEINATE=true\n' > "$HOME/.config/claude-panel/options"
  : > "$calls"

  local out rc
  out=$(rollback); rc=$?
  assert_eq "rollback exits 0" "0" "$rc"
  assert_contains "the usage-panel mod is uninstalled" "claude plugin uninstall usage-panel@ccusage-panel" "$(cat "$calls")"
  assert_eq "before any process is stopped" "claude" \
    "$(grep -E '^(pkill|claude plugin uninstall)' "$calls" | head -1 | cut -d' ' -f1)"
  assert_eq "and its marker removed" "gone" "$([ -e "$HOME/.config/claude-panel/mod-installed" ] && echo present || echo gone)"
  assert_eq "only the user's hook is left" "~/mine.sh" "$(jq -r '[.hooks[][].hooks[].command] | join(" ")' "$s")"
  assert_eq "a symlinked settings.json stays a symlink" "link" "$([ -L "$s" ] && echo link || echo file)"
  assert_eq "~/.zshrc keeps the user's lines" 'export FOO=1 alias ll="ls -l"' "$(tr '\n' ' ' < "$HOME/.zshrc" | sed 's/ $//')"
  assert_contains "the options are kept" "CLAUDE_PANEL_CAFFEINATE=true" "$(cat "$HOME/.config/claude-panel/options")"
  assert_contains "it reports completion" "rollback complete" "$out"

  printf '%s\n' 'export FOO=1' "$start" 'export PATH="$HOME/bin:$PATH"' > "$HOME/.zshrc"
  cp "$HOME/.zshrc" "$SBX/zshrc.broken"
  rm -f "$s"; printf '{"hooks":{"UserPromptSubmit":[{"hooks":[{"command":"%s"}]}]},}\n' "$alert" > "$s"
  cp "$s" "$SBX/settings.broken"
  out=$(rollback); rc=$?
  assert_eq "a block with no end marker is left as it was" "$(cat "$SBX/zshrc.broken")" "$(cat "$HOME/.zshrc")"
  assert_contains "with a warning" "no end marker" "$out"
  assert_eq "invalid settings.json is left as it was" "$(cat "$SBX/settings.broken")" "$(cat "$s")"
  assert_not_contains "and no hook is reported removed" "removed the" "$out"
  assert_eq "no temporary file is left" "0" "$(find "$HOME/.claude" -name 'settings.json.tmp.*' | wc -l | tr -d ' ')"
  assert_contains "the rollback is reported incomplete" "rollback incomplete" "$out"
  assert_eq "and exits 1" "1" "$rc"

  rm -f "$HOME/.zshrc"; printf '{}\n' > "$s"
  printf '"$HOME/.local/bin/claude-panel-launch.sh" "$PIN_SID" &\n' > "$HOME/.local/bin/ghostty-claude-launcher"
  assert_contains "a patched Finder launcher is pointed out" "ghostty-claude-launcher still opens the panel" "$(rollback)"
}
