# Check AY -- the launcher's --dangerously-skip-permissions follows
# CLAUDE_PANEL_BYPASS_PERMISSIONS, and uninstall puts the line back.
#
# Some launchers hard-code the flag, which made the dashboard's "Start with
# bypass permissions" checkbox untrue for Finder windows. Setup turns it into
# an option: true adds it, false drops it, and with no key the launcher does
# what it did before. Runs setup's own step (cut out of the repo's
# claude-panel-setup.sh between its marker and the next section) against a
# fixture, then the uninstaller, so neither drifts from what ships.
check_AY_launcher_bypass() {
  sandbox_new AY
  case "$HOME" in "$SBX"/*) ;; *) _fail "HOME is the sandbox" "$SBX/..." "$HOME"; return ;; esac
  local setup="$HERE/../claude-panel-setup.sh" bin="$HOME/.local/bin"
  mkdir -p "$bin" "$HOME/.config/claude-panel"
  local step="$SBX/bp-step.sh"
  awk '/^GCL_BP_MARKER=/{on=1} on{print} on && /^fi$/{exit}' "$setup" > "$step"
  assert_contains "setup has the bypass step" 'PANEL_BYPASS_ARGS' "$(cat "$step")"

  local GCL="$bin/ghostty-claude-launcher" pin='"$CLAUDE" --session-id "$PIN_SID"'
  printf '%s\n' '#!/bin/bash' 'CLAUDE=claude' 'PIN_SID=s1' \
    'PANEL_RC_ARGS=()' '# caffeinate -i keeps the Mac awake.' \
    'caffeinate -i "$CLAUDE" --session-id "$PIN_SID" "${PANEL_RC_ARGS[@]}" --dangerously-skip-permissions' > "$GCL"
  (GCL="$GCL" GCL_PIN_LINE="$pin" bash "$step") >/dev/null
  assert_not_contains "the hard-coded flag is gone from the launch line" ' --dangerously-skip-permissions' "$(tail -1 "$GCL")"
  (GCL="$GCL" GCL_PIN_LINE="$pin" bash "$step") >/dev/null
  assert_eq "a second run adds nothing" "1" "$(grep -c 'CLAUDE_PANEL_BYPASS_PERMISSIONS (claude-panel' "$GCL")"

  # Run the patched launcher with caffeinate stubbed to print its arguments.
  local stub="$SBX/stub"; mkdir -p "$stub"
  printf '#!/bin/bash\nshift\necho "$*"\n' > "$stub/caffeinate"; chmod +x "$stub/caffeinate"
  local f="$HOME/.config/claude-panel/options"
  rm -f "$f"
  assert_eq "no key keeps the launcher's old flag" "claude --session-id s1 --dangerously-skip-permissions" "$(PATH="$stub:$PATH" bash "$GCL")"
  printf 'CLAUDE_PANEL_BYPASS_PERMISSIONS=false\n' > "$f"
  assert_eq "false drops it" "claude --session-id s1" "$(PATH="$stub:$PATH" bash "$GCL")"
  printf 'CLAUDE_PANEL_BYPASS_PERMISSIONS=true\n' > "$f"
  assert_eq "true adds it" "claude --session-id s1 --dangerously-skip-permissions" "$(PATH="$stub:$PATH" bash "$GCL")"

  # A launcher that never had the flag: no key leaves it off.
  printf '%s\n' '#!/bin/bash' 'CLAUDE=claude' 'PIN_SID=s1' 'caffeinate -i "$CLAUDE" --session-id "$PIN_SID"' > "$GCL"
  (GCL="$GCL" GCL_PIN_LINE="$pin" bash "$step") >/dev/null
  rm -f "$f"
  assert_eq "no flag before, none without a key" "claude --session-id s1" "$(PATH="$stub:$PATH" bash "$GCL")"

  local patch="$SBX/patch-step.sh"
  awk '/^GCL="\$BIN_DIR\/ghostty-claude-launcher"$/{on=1} /^# CLAUDE_PANEL_REMOTE_CONTROL for the Finder launch path/{on=0} on' "$setup" > "$patch"
  assert_contains "setup has the launcher patch step" 'GCL_EOF' "$(cat "$patch")"

  printf '#!/bin/bash\nCLAUDE=claude\n# keeps the Mac awake\ncaffeinate -i "$CLAUDE"\n' > "$GCL"
  (BIN_DIR="$bin" bash "$patch") >/dev/null 2>&1
  local patched; patched=$(cat "$GCL")

  rm -f "$GCL" "$GCL".bak-ccusage-*
  printf '#!/bin/bash\nCLAUDE=claude\n# keeps the Mac awake\ncaffeinate -i "$CLAUDE"' > "$GCL"
  cp "$GCL" "$SBX/gcl.noeol"
  (BIN_DIR="$bin" bash "$patch") >/dev/null 2>&1
  assert_eq "no final newline: the launch line is kept and pinned" 'caffeinate -i "$CLAUDE" --session-id "$PIN_SID"' "$(tail -1 "$GCL")"
  assert_eq "no final newline: patched as with one" "$patched" "$(cat "$GCL")"
  assert_eq "the launcher is backed up first" "$(cksum < "$SBX/gcl.noeol")" "$(cat "$GCL".bak-ccusage-* 2>/dev/null | cksum)"
}
