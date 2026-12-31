check_BV_alert_does_not_wait() {
  sandbox_new BV
  local hook="$HOME_REAL_BIN/claude-cost-alert-check.sh"
  if [ ! -f "$hook" ]; then
    assert_eq "cost-alert hook is present to be checked" "1" "0"
    return
  fi

  local bin="$SBX/bin" calls="$SBX/calls" gate="$SBX/gate" cache="$HOME/.cache/ccusage-panel-cache"
  local state="$HOME/.cache/claude-cost-alert-state/SID-BV.json"
  mkdir -p "$bin"
  : > "$calls"
  cat > "$bin/ccusage" <<STUB
#!/usr/bin/env bash
sub="\$1"; [ "\$sub" = claude ] && sub="\$2"
echo "\$sub" >> "$calls"
n=0; while [ ! -f "$gate" ] && [ \$n -lt 150 ]; do sleep 0.1; n=\$((n+1)); done
case "\$sub" in
  session) printf '%s\n' '{"sessions":[{"sessionId":"S1","totalCost":8.0},{"sessionId":"S2","totalCost":8.0},{"sessionId":"S3","totalCost":8.6},{"sessionId":"SID-BV","totalCost":42.13}]}' ;;
  daily) printf '%s\n' '{"daily":[]}' ;;
esac
STUB
  chmod +x "$bin/ccusage"

  prompt() {
    PATH="$bin:$PATH" TERM_PROGRAM=Apple_Terminal CLAUDE_COST_ALERT_TELEGRAM=0 \
      bash "$hook" <<< '{"session_id":"SID-BV"}' > "$SBX/$1.out" 2>&1 &
    local pid=$! n=0
    while kill -0 "$pid" 2>/dev/null && [ "$n" -lt 80 ]; do sleep 0.1; n=$(( n + 1 )); done
    if kill -0 "$pid" 2>/dev/null; then echo waited; kill "$pid"; else echo answered; fi
    wait "$pid" 2>/dev/null
  }
  settled() {
    local n=0
    while [ "$n" -lt 80 ]; do
      [ "$(ls "$cache" 2>/dev/null | grep -c '\.json$')" -ge 2 ] && [ ! -d "$cache/cost-alert-refresh.lock" ] && return
      sleep 0.1; n=$(( n + 1 ))
    done
  }

  assert_eq "no saved figures: the prompt does not wait for ccusage" "answered" "$(prompt first)"
  assert_eq "and it says nothing yet" "" "$(cat "$SBX/first.out")"
  assert_eq "a second prompt meanwhile does not wait either" "answered" "$(prompt second)"
  touch "$gate"
  settled
  assert_eq "both prompts shared one refresh" "daily session" "$(sort "$calls" | tr '\n' ' ' | sed 's/ $//')"

  rm -f "$gate"
  touch -t 202601010000 "$cache"/*.json
  : > "$calls"
  assert_eq "old figures: the prompt does not wait for ccusage" "answered" "$(prompt third)"
  assert_contains "and the alert comes from the saved figures" "RUNAWAY COST" "$(cat "$SBX/third.out")"
  touch "$gate"
  settled
  local n=0
  while [ "$(wc -l < "$calls")" -lt 2 ] && [ "$n" -lt 80 ]; do sleep 0.1; n=$(( n + 1 )); done
  assert_eq "while one refresh replaces them" "daily session" "$(sort "$calls" | tr '\n' ' ' | sed 's/ $//')"
  settled

  : > "$calls"
  assert_eq "fresh figures: the prompt does not wait" "answered" "$(prompt fourth)"
  assert_eq "and nothing is read again" "" "$(cat "$calls")"

  rm -f "$cache"/*.json
  assert_eq "no figures for a new day: the prompt does not wait" "answered" "$(prompt fifth)"
  assert_eq "and the tier already announced is remembered" "purple" "$(jq -r .tier "$state" 2>/dev/null)"
  settled
  prompt sixth >/dev/null
  assert_eq "so the same alert is not sent twice" "" "$(cat "$SBX/sixth.out")"

  printf '#!/usr/bin/env bash\nexit 1\n' > "$bin/ccusage"
  touch -t 202601010000 "$cache"/*.json
  PATH="$bin:$PATH" bash "$hook" --refresh < /dev/null > /dev/null 2>&1
  assert_eq "a failed refresh keeps the last good figures" "42.13" \
    "$(cat "$cache"/*.json | jq -r '.session // [] | .[] | select(.period == "SID-BV") | .totalCost' 2>/dev/null)"
}
