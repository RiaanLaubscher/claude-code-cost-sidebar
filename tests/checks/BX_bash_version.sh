check_BX_bash_version() {
  sandbox_new BX
  local setup="$HERE/../claude-panel-setup.sh" block out rc
  block=$(awk '/^if ! env bash -c /{on=1} on{print} on && /^fi$/{exit}' "$setup")
  assert_contains "setup checks the bash version" "BASH_VERSINFO" "$block"
  mkdir -p "$SBX/old"
  printf '#!/bin/sh\nexit 1\n' > "$SBX/old/bash"; chmod +x "$SBX/old/bash"
  out=$(PATH="$SBX/old:$PATH" "$BASH" -c "$block"$'\necho went-on' 2>&1); rc=$?
  assert_eq "an old bash first on PATH stops setup" "1" "$rc"
  assert_contains "and says how to get a newer one" "brew install bash" "$out"
  assert_eq "bash 5 first on PATH goes on" "went-on" "$("$BASH" -c "$block"$'\necho went-on' 2>&1)"
}
