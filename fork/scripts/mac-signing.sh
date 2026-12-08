#!/bin/bash
# Sourced by install-mac-release.sh and mac-auto-update.sh; defines functions only. Nothing here
# prints the signing identity's name, team or profile: they stay in the machine-local sign.env.

# Where install-mac-release.sh reads ORCA_MAC_SIGN_IDENTITY and ORCA_NOTARY_KEYCHAIN_PROFILE.
orca_signing_env_path() {
  printf '%s\n' "${ORCA_MAC_SIGNING_ENV:-$HOME/orca-signing/sign.env}"
}

# True when the pack will sign with Developer ID: the same rule install-mac-release.sh applies (an
# identity in the environment, else one in sign.env). sign.env is read in a subshell.
orca_developer_id_enabled() {
  if [[ -n "${ORCA_MAC_SIGN_IDENTITY:-}" ]]; then
    return 0
  fi
  local env_file
  env_file="$(orca_signing_env_path)"
  [[ -f "$env_file" ]] || return 1
  (
    set -a
    # shellcheck disable=SC1090
    source "$env_file" >/dev/null 2>&1
    [[ -n "${ORCA_MAC_SIGN_IDENTITY:-}" ]]
  )
}

# Seconds one codesign may run before mac-auto-update.sh kills the build. Developer ID signing
# timestamps every nested helper against Apple's server; the first trial pack spent 365s signing.
# An explicit ORCA_CODESIGN_TIMEOUT_SECONDS always wins.
ORCA_LOCAL_CODESIGN_TIMEOUT_SECONDS=600
ORCA_DEVELOPER_ID_CODESIGN_TIMEOUT_SECONDS=900
orca_codesign_timeout() {
  if [[ -n "${ORCA_CODESIGN_TIMEOUT_SECONDS:-}" ]]; then
    printf '%s\n' "$ORCA_CODESIGN_TIMEOUT_SECONDS"
  elif orca_developer_id_enabled; then
    printf '%s\n' "$ORCA_DEVELOPER_ID_CODESIGN_TIMEOUT_SECONDS"
  else
    printf '%s\n' "$ORCA_LOCAL_CODESIGN_TIMEOUT_SECONDS"
  fi
}

# Names the key a stuck or denied codesign was waiting for. $1 is the self-signed identity
# (packaging.cjs localSigningIdentity). The Developer ID name is not printed, only where it is set.
orca_signing_key_label() {
  if orca_developer_id_enabled; then
    printf 'the Developer ID Application key (ORCA_MAC_SIGN_IDENTITY in %s)\n' "$(orca_signing_env_path)"
  else
    printf 'the %s key\n' "$1"
  fi
}

# Prints the SHA-1 of the one valid codesigning identity whose name is exactly $1. codesign and
# electron-builder match a name as a substring, so a second certificate with a longer name, or a
# renewed copy of the same certificate, would make the name ambiguous; the hash is not.
# Fails, printing only a count, unless exactly one certificate matches.
orca_signing_identity_hash() {
  local identity="$1" hashes count
  hashes="$(security find-identity -v -p codesigning |
    awk -v identity="$identity" 'index($0, "\"" identity "\"") && $2 ~ /^[0-9A-F]{40}$/ { print $2 }' |
    sort -u)"
  count="$(printf '%s' "$hashes" | grep -c . || true)"
  if [[ "$count" != 1 ]]; then
    echo "codesigning identity: expected 1 valid certificate with that exact name, found ${count}" >&2
    return 1
  fi
  printf '%s\n' "$hashes"
}
