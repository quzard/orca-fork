#!/bin/bash
# fork/scripts/mac-signing.sh: codesign 看门狗的默认时限、报错里的钥匙说法、按完整名字找唯一证书的 SHA-1。
# 用假的 security 和临时 sign.env，不碰本机钥匙串，也不读真正的 sign.env。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE="$(mktemp -d "${TMPDIR:-/tmp}/orca-mac-signing-test.XXXXXX")"
trap 'rm -rf "$BASE"' EXIT
FAILS=0
fail() {
  echo "FAIL: $*" >&2
  FAILS=$((FAILS + 1))
}
expect_eq() {
  if [[ "$2" != "$3" ]]; then
    fail "$1: expected '$3', got '$2'"
  fi
}

readonly IDENTITY='Developer ID Application: Test Person (ABCDE12345)'
readonly HASH_A='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
readonly HASH_B='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
mkdir -p "$BASE/bin"
cat >"$BASE/bin/security" <<'EOF'
#!/bin/bash
cat "$FAKE_IDENTITIES"
EOF
chmod +x "$BASE/bin/security"
export PATH="$BASE/bin:$PATH" FAKE_IDENTITIES="$BASE/identities.txt"

run() {
  # A subshell per case, so one case's environment cannot leak into the next.
  (
    unset ORCA_MAC_SIGN_IDENTITY ORCA_CODESIGN_TIMEOUT_SECONDS
    export ORCA_MAC_SIGNING_ENV="$BASE/missing.env"
    "$@"
  )
}
call() {
  local fn="$1"
  shift
  bash -c 'source "$0"; "$@"' "$ROOT/fork/scripts/mac-signing.sh" "$fn" "$@"
}

# Watchdog default: 600 self-signed, 900 Developer ID (environment or sign.env), explicit value wins.
expect_eq 'no sign.env' "$(run call orca_codesign_timeout)" 600
expect_eq 'identity in env' "$(run env ORCA_MAC_SIGN_IDENTITY="$IDENTITY" bash -c 'source "$0"; orca_codesign_timeout' "$ROOT/fork/scripts/mac-signing.sh")" 900
printf 'ORCA_MAC_SIGN_IDENTITY="%s"\nORCA_NOTARY_KEYCHAIN_PROFILE=test-profile\n' "$IDENTITY" >"$BASE/sign.env"
expect_eq 'identity in sign.env' "$(run env ORCA_MAC_SIGNING_ENV="$BASE/sign.env" bash -c 'source "$0"; orca_codesign_timeout' "$ROOT/fork/scripts/mac-signing.sh")" 900
expect_eq 'explicit override, Developer ID' "$(run env ORCA_MAC_SIGNING_ENV="$BASE/sign.env" ORCA_CODESIGN_TIMEOUT_SECONDS=1200 bash -c 'source "$0"; orca_codesign_timeout' "$ROOT/fork/scripts/mac-signing.sh")" 1200
expect_eq 'explicit override, self-signed' "$(run env ORCA_CODESIGN_TIMEOUT_SECONDS=300 bash -c 'source "$0"; orca_codesign_timeout' "$ROOT/fork/scripts/mac-signing.sh")" 300
printf 'ORCA_MAC_SIGN_IDENTITY=\n' >"$BASE/empty.env"
expect_eq 'empty identity in sign.env' "$(run env ORCA_MAC_SIGNING_ENV="$BASE/empty.env" bash -c 'source "$0"; orca_codesign_timeout' "$ROOT/fork/scripts/mac-signing.sh")" 600

# The label names the key without printing the Developer ID name.
expect_eq 'self-signed label' "$(run call orca_signing_key_label 'Orca Local Signing')" 'the Orca Local Signing key'
label="$(run env ORCA_MAC_SIGNING_ENV="$BASE/sign.env" bash -c 'source "$0"; orca_signing_key_label "Orca Local Signing"' "$ROOT/fork/scripts/mac-signing.sh")"
expect_eq 'Developer ID label' "$label" "the Developer ID Application key (ORCA_MAC_SIGN_IDENTITY in $BASE/sign.env)"
case "$label" in *'Test Person'* | *ABCDE12345* | *test-profile*) fail 'label leaks the identity' ;; esac

# SHA-1 lookup: exactly one valid certificate with exactly that name.
identities() { printf '%s\n' "$@" >"$FAKE_IDENTITIES"; }
identities "  1) $HASH_A \"$IDENTITY\"" "  2) $HASH_B \"Developer ID Application: Test Person Jr (ABCDE12345)\"" '     2 valid identities found'
expect_eq 'exact name, look-alike ignored' "$(call orca_signing_identity_hash "$IDENTITY")" "$HASH_A"
identities "  1) $HASH_A \"$IDENTITY\"" "  2) $HASH_A \"$IDENTITY\"" '     2 valid identities found'
expect_eq 'same certificate in two keychains' "$(call orca_signing_identity_hash "$IDENTITY")" "$HASH_A"
identities "  1) $HASH_A \"$IDENTITY\"" "  2) $HASH_B \"$IDENTITY\"" '     2 valid identities found'
if out="$(call orca_signing_identity_hash "$IDENTITY" 2>"$BASE/err")"; then
  fail "two certificates with the same name must fail, got '$out'"
fi
grep -q 'found 2' "$BASE/err" || fail 'two certificates: count missing from the error'
if grep -q 'Test Person' "$BASE/err"; then fail 'error leaks the identity'; fi
identities '     0 valid identities found'
if call orca_signing_identity_hash "$IDENTITY" >/dev/null 2>&1; then
  fail 'no certificate must fail'
fi

# codesign-retry/codesign: repeats only "timestamp service is not available", then passes through.
cat >"$BASE/bin/fake-codesign" <<'EOF'
#!/bin/bash
n="$(cat "$FAKE_COUNT" 2>/dev/null || echo 0)"
n=$((n + 1))
echo "$n" >"$FAKE_COUNT"
if [[ "$n" -le "$FAKE_TIMESTAMP_FAILURES" ]]; then
  echo "$*: The timestamp service is not available." >&2
  exit 1
fi
if [[ -n "${FAKE_OTHER_ERROR:-}" ]]; then
  echo "$FAKE_OTHER_ERROR" >&2
  exit 1
fi
echo "signed $*"
EOF
chmod +x "$BASE/bin/fake-codesign"
shim() {
  rm -f "$BASE/count"
  env ORCA_REAL_CODESIGN="$BASE/bin/fake-codesign" ORCA_CODESIGN_TIMESTAMP_WAIT_SECONDS=0 \
    FAKE_COUNT="$BASE/count" "$@" bash "$ROOT/fork/scripts/codesign-retry/codesign" --force --timestamp app 2>"$BASE/shim.err"
}
out="$(shim FAKE_TIMESTAMP_FAILURES=2)" || fail 'timestamp outage: codesign-retry should succeed on attempt 3'
expect_eq 'timestamp outage output' "$out" 'signed --force --timestamp app'
expect_eq 'timestamp outage attempts' "$(cat "$BASE/count")" 3
if shim FAKE_TIMESTAMP_FAILURES=9 >/dev/null; then fail 'a lasting outage must fail'; fi
expect_eq 'lasting outage attempts' "$(cat "$BASE/count")" 4
if shim FAKE_TIMESTAMP_FAILURES=0 FAKE_OTHER_ERROR=errSecInternalComponent >/dev/null; then
  fail 'other codesign errors must fail'
fi
expect_eq 'other errors are not retried' "$(cat "$BASE/count")" 1
grep -q errSecInternalComponent "$BASE/shim.err" || fail 'codesign stderr must pass through'

# A codesign killed by a signal is never repeated, even when it had already printed the timestamp
# error. The wrapper exits 128 + the signal number, so a plain exit code above 128 is not retried either.
cat >"$BASE/bin/fake-killed-codesign" <<'EOF'
#!/bin/bash
n="$(cat "$FAKE_COUNT" 2>/dev/null || echo 0)"
echo $((n + 1)) >"$FAKE_COUNT"
echo "The timestamp service is not available." >&2
kill -"$FAKE_SIGNAL" $$
EOF
chmod +x "$BASE/bin/fake-killed-codesign"
for pair in KILL:137 TERM:143 HUP:129; do
  sig="${pair%%:*}"
  rm -f "$BASE/count"
  code=0
  env ORCA_REAL_CODESIGN="$BASE/bin/fake-killed-codesign" ORCA_CODESIGN_TIMESTAMP_WAIT_SECONDS=0 \
    FAKE_COUNT="$BASE/count" FAKE_SIGNAL="$sig" bash "$ROOT/fork/scripts/codesign-retry/codesign" app 2>/dev/null || code=$?
  expect_eq "a codesign killed by SIG$sig is not retried" "$(cat "$BASE/count")" 1
  expect_eq "a codesign killed by SIG$sig exits 128 + signal" "$code" "${pair#*:}"
done

# No orphans: the real codesign must die with the wrapper however the wrapper is stopped.
cat >"$BASE/bin/fake-hanging-codesign" <<'EOF'
#!/bin/bash
echo $$ >"$FAKE_PIDFILE"
exec sleep 120
EOF
chmod +x "$BASE/bin/fake-hanging-codesign"
# Started through python so the child keeps the default SIGINT handling: bash makes an
# asynchronous ( &) command ignore SIGINT when job control is off.
start_hanging() {
  rm -f "$BASE/pid"
  set -- python3 -c 'import os, signal, sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execvp(sys.argv[1], sys.argv[1:])' "$@"
  env ORCA_REAL_CODESIGN="$BASE/bin/fake-hanging-codesign" FAKE_PIDFILE="$BASE/pid" "$@" &
  WRAPPER_PID=$!
  for _ in $(seq 1 50); do [[ -s "$BASE/pid" ]] && break; sleep 0.1; done
  [[ -s "$BASE/pid" ]] || fail 'the hanging codesign never started'
  CHILD_PID="$(cat "$BASE/pid")"
}
wait_gone() {
  local pid="$1" _
  for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.1; done
  return 1
}
reap() { wait "$1" 2>/dev/null || true; }

start_hanging bash "$ROOT/fork/scripts/codesign-retry/codesign" app
kill -KILL "$WRAPPER_PID"
reap "$WRAPPER_PID"
wait_gone "$CHILD_PID" || { fail 'SIGKILL of the wrapper left the real codesign running'; kill -KILL "$CHILD_PID" 2>/dev/null || true; }

# Signals exit the conventional 128 + signal number, and take the real codesign along.
for pair in TERM:143 INT:130 HUP:129; do
  sig="${pair%%:*}"
  start_hanging bash "$ROOT/fork/scripts/codesign-retry/codesign" app
  kill -"$sig" "$WRAPPER_PID"
  code=0
  wait "$WRAPPER_PID" || code=$?
  expect_eq "SIG$sig exit code" "$code" "${pair#*:}"
  wait_gone "$CHILD_PID" || { fail "SIG$sig of the wrapper left the real codesign running"; kill -KILL "$CHILD_PID" 2>/dev/null || true; }
done

# The time budget: no retry starts when its wait would pass ORCA_CODESIGN_TIMESTAMP_MAX_SECONDS.
rm -f "$BASE/count"
if env ORCA_REAL_CODESIGN="$BASE/bin/fake-codesign" ORCA_CODESIGN_TIMESTAMP_WAIT_SECONDS=5 \
  ORCA_CODESIGN_TIMESTAMP_MAX_SECONDS=4 FAKE_COUNT="$BASE/count" FAKE_TIMESTAMP_FAILURES=9 \
  bash "$ROOT/fork/scripts/codesign-retry/codesign" app >/dev/null 2>&1; then
  fail 'an outage past the time budget must fail'
fi
expect_eq 'no retry past the time budget' "$(cat "$BASE/count")" 1

# mac-auto-update.sh stops the whole build process group (stop_build_group).
start_hanging perl -e 'setpgrp(0,0) or die $!; exec @ARGV or die $!' bash "$ROOT/fork/scripts/codesign-retry/codesign" app
kill -KILL -- -"$WRAPPER_PID"
reap "$WRAPPER_PID"
wait_gone "$CHILD_PID" || { fail 'killing the process group left the real codesign running'; kill -KILL "$CHILD_PID" 2>/dev/null || true; }

if [[ "$FAILS" -ne 0 ]]; then
  echo "mac signing tests: $FAILS failure(s)" >&2
  exit 1
fi
echo 'mac signing tests passed'
