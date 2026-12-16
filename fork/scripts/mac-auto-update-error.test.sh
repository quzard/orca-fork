#!/bin/bash
# 单独跑 mac-auto-update.sh 里的 summarize_build_error：
# 验证 mac-build.log 以 ELIFECYCLE / ERR_PNPM_* / 栈帧等通用包装行结尾时能抽出真正的报错行。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
AUTO="${ROOT}/fork/scripts/mac-auto-update.sh"
BASE="$(mktemp -d "${TMPDIR:-/tmp}/orca-err-summary-test.XXXXXX")"
trap 'rm -rf "$BASE"' EXIT
FAILS=0

SUMMARY_FUNC="$(awk '/^summarize_build_error\(\) \{/,/^\}/' "$AUTO")"
if [[ -z "$SUMMARY_FUNC" ]]; then
  echo "FAIL: summarize_build_error not found in mac-auto-update.sh" >&2
  exit 1
fi
eval "$SUMMARY_FUNC"

check_eq() {
  local name="$1" got="$2" want="$3"
  if [[ "$got" != "$want" ]]; then
    printf 'FAIL %s:\n  got:  %q\n  want: %q\n' "$name" "$got" "$want" >&2
    FAILS=$((FAILS + 1))
  fi
}

check_contains() {
  local name="$1" got="$2" want="$3"
  if [[ "$got" != *"$want"* ]]; then
    printf 'FAIL %s: want %q in %q\n' "$name" "$want" "$got" >&2
    FAILS=$((FAILS + 1))
  fi
}

# 1. Vite/Rolldown main-chunk-budget-guard 报错 + 栈帧 + [ELIFECYCLE]
cat >"${BASE}/chunk-guard.log" <<'LOG'
vite v8.4.2 building ssr environment for production...
✗ Build failed in 3.92s
error during build:
Build failed with 1 error:

[plugin orca-main-chunk-budget-guard]
Error: [main-chunk-budget-guard] unpacked main chunk count 29 exceeds budget 28: chunks/node-cli.js
    at PluginContextImpl.generateBundle (file:///repo/electron.vite.config.ts:1385:42)
    at async CAC.<anonymous> (file:///repo/node_modules/electron-vite/dist/cli.js:83:9)
[ELIFECYCLE] Command failed with exit code 1.
LOG
check_eq "main-chunk-budget-guard" "$(summarize_build_error "${BASE}/chunk-guard.log")" \
  "build failed: Error: [main-chunk-budget-guard] unpacked main chunk count 29 exceeds budget 28: chunks/node-cli.js"

# 2. ANSI 颜色 + ERR_PNPM_* + Exit status
printf '\033[31mTypeError: Cannot read properties of undefined\033[0m\n    at build (/repo/a.mjs:10:2)\n\xe2\x80\x89ELIFECYCLE\xe2\x80\x89 Command failed with exit code 1.\n\xe2\x80\x89ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL\xe2\x80\x89 orca@1.4.254 build\nExit status 1\n' >"${BASE}/pnpm-ansi.log"
check_eq "pnpm ansi error" "$(summarize_build_error "${BASE}/pnpm-ansi.log")" \
  "build failed: TypeError: Cannot read properties of undefined"

# 3. TypeScript 错误 + ELIFECYCLE
cat >"${BASE}/ts.log" <<'LOG'
src/fork/main/register-electron.ts(12,5): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.
ELIFECYCLE Command failed with exit code 2.
LOG
check_eq "typescript diagnostic" "$(summarize_build_error "${BASE}/ts.log")" \
  "build failed: src/fork/main/register-electron.ts(12,5): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'."

# 4. 只有 [plugin ...] 头部没有 Error: 行 + [ELIFECYCLE]
cat >"${BASE}/plugin-only.log" <<'LOG'
[plugin orca-plain-node-entry-guard] forbidden electron import in daemon-entry
✗ Build failed in 2.10s
[ELIFECYCLE] Command failed with exit code 1.
LOG
check_eq "plugin line fallback" "$(summarize_build_error "${BASE}/plugin-only.log")" \
  "build failed: [plugin orca-plain-node-entry-guard] forbidden electron import in daemon-entry"

# 5. Node 直接抛错 + 栈帧 + Node.js 版本行
cat >"${BASE}/node-crash.log" <<'LOG'
/repo/script.mjs:42
  throw new Error('boom')
        ^

Error: boom
    at main (/repo/script.mjs:42:9)

Node.js v24.22.2
LOG
check_eq "node stack tail" "$(summarize_build_error "${BASE}/node-crash.log")" \
  "build failed: Error: boom"

# 6. 非 Error: 格式的脚本错误 + [ELIFECYCLE]：回退到最后一行非通用输出
cat >"${BASE}/custom-fail.log" <<'LOG'
[verify-skills-cli-runtime] missing entry out/cli/index.js
└─ Failed in 1.2s at /repo
[ELIFECYCLE] Command failed with exit code 1.
LOG
check_eq "custom script failure" "$(summarize_build_error "${BASE}/custom-fail.log")" \
  "build failed: [verify-skills-cli-runtime] missing entry out/cli/index.js"

# 7. Docker 专项错误仍优先于所有通用解析
cat >"${BASE}/docker.log" <<'LOG'
[build-orcad-linux-prebuilds] Docker not ready after 90s
Error: something later
[ELIFECYCLE] Command failed with exit code 1.
LOG
check_eq "docker priority" "$(summarize_build_error "${BASE}/docker.log")" \
  "build failed: [build-orcad-linux-prebuilds] Docker not ready after 90s"

# 8. 末尾本身是具体错误（非通用包装行）：不被更早的无关 Error: 行盖掉
cat >"${BASE}/direct-tail.log" <<'LOG'
Error: transient retry warning ignored
hdiutil: create failed - Resource busy
LOG
check_eq "non-generic tail kept" "$(summarize_build_error "${BASE}/direct-tail.log")" \
  "build failed: hdiutil: create failed - Resource busy"

# 9. 退化日志（只有通用包装行）与空日志/不存在的日志
printf '[ELIFECYCLE] Command failed with exit code 1.\n' >"${BASE}/only-wrapper.log"
check_eq "only wrapper" "$(summarize_build_error "${BASE}/only-wrapper.log")" \
  "build failed: [ELIFECYCLE] Command failed with exit code 1."
: >"${BASE}/empty.log"
check_eq "empty log" "$(summarize_build_error "${BASE}/empty.log")" "build failed"
check_eq "missing log" "$(summarize_build_error "${BASE}/missing.log")" "build failed"

# 10. 超过 240 字符时截断
printf 'Error: %s\n[ELIFECYCLE] Command failed with exit code 1.\n' "$(printf 'x%.0s' {1..300})" >"${BASE}/long.log"
long_out="$(summarize_build_error "${BASE}/long.log")"
check_contains "long prefix" "$long_out" "build failed: Error: xxxxx"
if [[ "${#long_out}" -gt 254 ]]; then
  printf 'FAIL long truncation: len=%s > 254\n' "${#long_out}" >&2
  FAILS=$((FAILS + 1))
fi

if [[ "$FAILS" -ne 0 ]]; then
  printf '%s summarize_build_error case(s) failed\n' "$FAILS" >&2
  exit 1
fi
echo "mac-auto-update summarize_build_error tests passed"
