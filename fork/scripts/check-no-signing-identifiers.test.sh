#!/bin/bash
# check-no-signing-identifiers.sh 在临时仓库里：签名账号的名字、团队 ID、公证 profile 出现在文件或提交说明里就失败，
# 输出只有文件路径和提交哈希，不带这些名字。没有配置时跳过。不接触网络，也不读本机的 sign.env。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE="$(mktemp -d "${TMPDIR:-/tmp}/orca-signing-ids-test.XXXXXX")"
trap 'rm -rf "$BASE"' EXIT
FAILS=0
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=quzard GIT_AUTHOR_EMAIL=30899719+quzard@users.noreply.github.com
export GIT_COMMITTER_NAME=quzard GIT_COMMITTER_EMAIL=30899719+quzard@users.noreply.github.com
unset ORCA_MAC_SIGN_IDENTITY ORCA_NOTARY_KEYCHAIN_PROFILE ORCA_SIGNING_IDENTIFIER_PATTERNS
export ORCA_MAC_SIGNING_ENV="${BASE}/missing.env"
readonly IDENTITY='Developer ID Application: Test Person (ABCDE12345)'

fail() {
  echo "FAIL: $*" >&2
  FAILS=$((FAILS + 1))
}

repo="${BASE}/repo"
mkdir -p "$repo/fork/scripts/verify"
cd "$repo"
git init -q -b main
cp "${ROOT}/fork/scripts/verify/check-no-signing-identifiers.sh" fork/scripts/verify/
echo 'export const signing = process.env.ORCA_MAC_SIGN_IDENTITY' >app.ts
git add . && git commit -q -m 'feat: read the signing identity from env'
readonly CHECK=(bash fork/scripts/verify/check-no-signing-identifiers.sh)

if ! out="$("${CHECK[@]}" 2>&1)" || [[ "$out" != *skipped* ]]; then
  fail "an unconfigured machine should skip: ${out}"
fi

printf 'ORCA_MAC_SIGN_IDENTITY=%q\nORCA_NOTARY_KEYCHAIN_PROFILE=test-profile\n' "$IDENTITY" >"${BASE}/sign.env"
if ! out="$(ORCA_MAC_SIGNING_ENV="${BASE}/sign.env" "${CHECK[@]}" 2>&1)" || [[ "$out" != *'none of 4 identifiers'* ]]; then
  fail "a clean repo should pass with the sourced env file: ${out}"
fi

expect_leak() {
  local label="$1" shown="$2" out
  if out="$(ORCA_MAC_SIGNING_ENV="${BASE}/sign.env" "${CHECK[@]}" 2>&1)"; then
    fail "${label}: the check passed"
  elif [[ "$out" != *"$shown"* ]]; then
    fail "${label}: the output does not name ${shown}: ${out}"
  elif [[ "$out" == *ABCDE12345* || "$out" == *'Test Person'* || "$out" == *test-profile* ]]; then
    fail "${label}: the output printed an identifier: ${out}"
  fi
}

echo 'team abcde12345' >notes.md
expect_leak 'untracked file with the team ID in lower case' notes.md
git add notes.md
expect_leak 'tracked file with the team ID' notes.md
git rm -q --cached notes.md && rm notes.md

echo 'profile test-profile' >config.local
if ! out="$(ORCA_MAC_SIGNING_ENV="${BASE}/sign.env" "${CHECK[@]}" 2>&1)"; then
  fail "*.local files hold patterns and must not be scanned: ${out}"
fi
rm config.local

git commit -q --allow-empty -m 'chore: sign as Test Person'
leak="$(git rev-parse HEAD)"
expect_leak 'commit message with the account name' "$leak"
git reset -q --hard HEAD~1

if ! out="$(ORCA_SIGNING_IDENTIFIER_PATTERNS=$'# hash\nfeedface' "${CHECK[@]}" 2>&1)" || [[ "$out" != *'none of 1 identifiers'* ]]; then
  fail "extra patterns alone should be scanned: ${out}"
fi
echo feedface >app.ts
if out="$(ORCA_SIGNING_IDENTIFIER_PATTERNS=feedface "${CHECK[@]}" 2>&1)" || [[ "$out" != *app.ts* || "$out" == *feedface* ]]; then
  fail "an extra pattern in a tracked file should fail without printing it: ${out}"
fi

if [[ "$FAILS" -ne 0 ]]; then
  echo "${FAILS} signing identifier check test(s) failed" >&2
  exit 1
fi
echo 'signing identifier check tests passed'
