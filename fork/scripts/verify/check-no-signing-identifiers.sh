#!/usr/bin/env bash
# Fail when the Apple signing account's identifiers appear in the repo: any tracked or untracked
# (not ignored) file, or any commit message reachable from ORCA_IDENTITY_REF (default HEAD).
# Patterns come from three machine-local sources, none of them committed:
#   - ORCA_MAC_SIGN_IDENTITY and ORCA_NOTARY_KEYCHAIN_PROFILE (environment, else sourced from
#     $ORCA_MAC_SIGNING_ENV, default ~/orca-signing/sign.env). The identity name, the name inside
#     it and its team ID are all patterns, and so is the profile name.
#   - ORCA_SIGNING_IDENTIFIER_PATTERNS (newline-separated), e.g. a certificate hash or key ID.
#   - fork/scripts/verify/signing-identifier-patterns.local (gitignored), one pattern per line.
# With no pattern it says so and exits 0: a machine without the account has nothing to compare.
# Matches print only file paths and commit hashes, never the patterns or the matching lines.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"

env_file="${ORCA_MAC_SIGNING_ENV:-$HOME/orca-signing/sign.env}"
if [[ -z "${ORCA_MAC_SIGN_IDENTITY:-}" && -f "$env_file" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$env_file"
  set +a
fi

patterns=()
add_pattern() {
  local line="$1"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  [[ -z "$line" || "$line" == \#* ]] && return 0
  patterns+=("$line")
}

identity="${ORCA_MAC_SIGN_IDENTITY:-}"
if [[ -n "$identity" ]]; then
  add_pattern "$identity"
  name="${identity#*: }"
  team=''
  if [[ "$name" =~ ^(.+)\ \(([A-Z0-9]{10})\)$ ]]; then
    name="${BASH_REMATCH[1]}"
    team="${BASH_REMATCH[2]}"
  fi
  add_pattern "$name"
  add_pattern "$team"
fi
add_pattern "${ORCA_NOTARY_KEYCHAIN_PROFILE:-}"
while IFS= read -r line; do
  add_pattern "$line"
done <<<"${ORCA_SIGNING_IDENTIFIER_PATTERNS:-}"
local_patterns="$ROOT/fork/scripts/verify/signing-identifier-patterns.local"
if [[ -f "$local_patterns" ]]; then
  while IFS= read -r line; do
    add_pattern "$line"
  done <"$local_patterns"
fi

if [[ ${#patterns[@]} -eq 0 ]]; then
  echo 'signing identifier check: no identifiers configured on this machine, skipped'
  exit 0
fi

file_args=()
log_args=()
for pattern in "${patterns[@]}"; do
  file_args+=(-e "$pattern")
  log_args+=("--grep=$pattern")
done

set +e
files="$(git grep --untracked -I -i -F -l "${file_args[@]}" -- . ':(exclude)*.local')"
file_status=$?
set -e
if [[ "$file_status" -gt 1 ]]; then
  echo "signing identifier scan failed (git grep exit $file_status)" >&2
  exit "$file_status"
fi
commits="$(git log -i -F --format=%H "${log_args[@]}" "${ORCA_IDENTITY_REF:-HEAD}" --)"

if [[ -n "$files" || -n "$commits" ]]; then
  if [[ -n "$files" ]]; then
    echo 'files that name the signing account:' >&2
    printf '%s\n' "$files" >&2
  fi
  if [[ -n "$commits" ]]; then
    echo 'commit messages that name the signing account:' >&2
    printf '%s\n' "$commits" >&2
  fi
  exit 1
fi
echo "signing identifier check: none of ${#patterns[@]} identifiers appear in the repo"
