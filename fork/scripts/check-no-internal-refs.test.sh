#!/bin/bash
# check-no-internal-refs.sh 在临时仓库里：从上游文件改名而来的 fork 文件也要扫描；扫描后接着跑身份检查。
# 不接触网络。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE="$(mktemp -d "${TMPDIR:-/tmp}/orca-refs-test.XXXXXX")"
trap 'rm -rf "$BASE"' EXIT
FAILS=0
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=quzard GIT_AUTHOR_EMAIL=30899719+quzard@users.noreply.github.com
export GIT_COMMITTER_NAME=quzard GIT_COMMITTER_EMAIL=30899719+quzard@users.noreply.github.com
export ORCA_INTERNAL_REF_PATTERNS="secret-host-name"

fail() {
  echo "FAIL: $*" >&2
  FAILS=$((FAILS + 1))
}

repo="${BASE}/repo"
mkdir -p "$repo/src/main" "$repo/src/fork" "$repo/fork/scripts/verify"
cd "$repo"
git init -q -b main
seq 1 40 | sed 's/^/export const line = /' >src/main/upstream-file.ts
echo "export const FORK_SKILLS_SOURCE_COMMIT = 'pending'" >src/fork/skills-source-commit.ts
git add . && git commit -q -m upstream
base="$(git rev-parse HEAD)"
git update-ref refs/remotes/upstream/main "$base"
printf "export const FORK_SKILLS_SOURCE_COMMIT = '%s'\n" "$base" >src/fork/skills-source-commit.ts
cp "${ROOT}/fork/scripts/verify/check-no-internal-refs.sh" fork/scripts/verify/
# 身份检查的下限写死在脚本里；这个临时仓库没有那个提交，所以副本把下限换成这里的上游提交。
sed "s/^readonly FLOOR=.*/readonly FLOOR=\"${base}\"/" "${ROOT}/fork/scripts/verify/check-commit-identity.sh" \
  >fork/scripts/verify/check-commit-identity.sh
# 改名后多一行内部标识；相似度够高，git diff 默认会把它当改名而不是新增。
git mv src/main/upstream-file.ts src/main/fork-file.ts
echo "// secret-host-name" >>src/main/fork-file.ts
git add . && git commit -q -m "fork: rename with an identifier"

if out="$(bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)"; then
  fail "renamed fork file was not scanned: ${out}"
elif [[ "$out" != *"src/main/fork-file.ts"* ]]; then
  fail "scan did not name the renamed file: ${out}"
fi

sed -i.bak '/secret-host-name/d' src/main/fork-file.ts && rm -f src/main/fork-file.ts.bak
git commit -q -am "fork: drop the identifier"
if ! out="$(bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)"; then
  fail "clean tree should pass: ${out}"
elif [[ "$out" != *"commit identity check: every commit"* ]]; then
  fail "identity check did not run after the scan: ${out}"
fi

# 没配置标识：环境变量和 .local 文件都没有时必须失败（退出码 2），不能当作扫描通过。
patterns_file="fork/scripts/verify/internal-ref-patterns.local"
expect_unconfigured() {
  local label="$1" rc=0 out
  out="$(env -u ORCA_INTERNAL_REF_PATTERNS bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)" || rc=$?
  if [[ "$rc" -ne 2 ]]; then
    fail "${label}: expected exit 2, got ${rc}: ${out}"
  elif [[ "$out" != *"no identifier patterns configured"* ]]; then
    fail "${label}: missing the configuration message: ${out}"
  elif [[ "$out" == *"no internal identifiers in fork-owned files"* || "$out" == *"commit identity check"* ]]; then
    fail "${label}: reported a passing scan: ${out}"
  fi
}
rm -f "$patterns_file"
expect_unconfigured "no patterns file and no environment variable"
: >"$patterns_file"
expect_unconfigured "empty patterns file"
printf '# only a comment\n\n   \n' >"$patterns_file"
expect_unconfigured "comment-only patterns file"
rc=0
out="$(ORCA_INTERNAL_REF_PATTERNS=$'\n  \n# only a comment' bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)" || rc=$?
if [[ "$rc" -ne 2 ]]; then
  fail "blank environment patterns: expected exit 2, got ${rc}: ${out}"
fi
echo "secret-host-name" >"$patterns_file"
if ! out="$(env -u ORCA_INTERNAL_REF_PATTERNS bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)"; then
  fail "patterns file with a clean tree should pass: ${out}"
fi
rm -f "$patterns_file"

GIT_AUTHOR_EMAIL=someone@example.com git commit -q --allow-empty -m "wrong author"
if out="$(bash fork/scripts/verify/check-no-internal-refs.sh 2>&1)"; then
  fail "a commit by another identity should fail the scan: ${out}"
fi

if [[ "$FAILS" -ne 0 ]]; then
  echo "${FAILS} check(s) failed" >&2
  exit 1
fi
echo "check-no-internal-refs tests passed"
