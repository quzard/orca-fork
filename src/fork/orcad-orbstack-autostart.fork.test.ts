import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const PREBUILDS_SCRIPT = resolve('fork/scripts/build-orcad-linux-prebuilds.sh')
const AUTO_UPDATE_SCRIPT = resolve('fork/scripts/mac-auto-update.sh')

type StubOptions = {
  unameOs?: string
  dockerReadyOnAttempt?: number
  dockerRequireStarted?: boolean
  dockerErr?: string
  withOrbctl?: boolean
  orbctlStartExit?: number
  orbctlStatusOut?: string
  orbctlStatusExit?: number
  withOpen?: boolean
  createAppDir?: boolean
  extraEnv?: Record<string, string>
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, 'utf8')
  chmodSync(path, 0o755)
}

function runEnsureDockerReady(options: StubOptions) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-orbstack-test-'))
  const bin = join(dir, 'bin')
  const cache = join(dir, 'cache')
  const appDir = join(dir, 'OrbStack.app')
  const dockerCalls = join(dir, 'docker.calls')
  const orbctlLog = join(dir, 'orbctl.log')
  const openLog = join(dir, 'open.log')
  const startedFlag = join(dir, 'orbstack.started')

  mkdirSync(bin, { recursive: true })
  if (options.createAppDir) {
    mkdirSync(appDir, { recursive: true })
  }

  writeExecutable(join(bin, 'uname'), `#!/bin/sh\necho "${options.unameOs ?? 'Darwin'}"\n`)

  const readyOn = options.dockerReadyOnAttempt ?? 0
  const requireStarted = options.dockerRequireStarted ? '1' : '0'
  const dockerErr = options.dockerErr ?? 'Cannot connect to the Docker daemon'
  writeExecutable(
    join(bin, 'docker'),
    `#!/bin/sh
count="$(cat "${dockerCalls}" 2>/dev/null || echo 0)"
count=$((count + 1))
echo "$count" >"${dockerCalls}"
if [ "${readyOn}" -gt 0 ] && [ "$count" -ge "${readyOn}" ]; then
  if [ "${requireStarted}" != "1" ] || [ -f "${startedFlag}" ]; then
    echo "Server Version: 29.8.2"
    exit 0
  fi
fi
echo "${dockerErr}" >&2
exit 1
`
  )

  if (options.withOrbctl) {
    const startExit = options.orbctlStartExit ?? 0
    const statusOut = options.orbctlStatusOut ?? 'Stopped'
    const statusExit = options.orbctlStatusExit ?? 1
    writeExecutable(
      join(bin, 'orbctl'),
      `#!/bin/sh
printf '%s\n' "$*" >>"${orbctlLog}"
if [ "$1" = "start" ]; then
  touch "${startedFlag}"
  exit ${startExit}
fi
if [ "$1" = "status" ]; then
  printf '%s\n' "${statusOut}"
  exit ${statusExit}
fi
exit 0
`
    )
  }

  if (options.withOpen) {
    writeExecutable(
      join(bin, 'open'),
      `#!/bin/sh
printf '%s\n' "$*" >>"${openLog}"
touch "${startedFlag}"
exit 0
`
    )
  }

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir,
      PATH: `${bin}:/usr/bin:/bin`,
      ORCA_NODE_RUNTIME_CACHE_DIR: cache,
      ORBSTACK_APP_PATH: appDir,
      ORCA_DOCKER_READY_TIMEOUT_SECONDS: '2',
      ORCA_DOCKER_READY_POLL_SECONDS: '0.05',
      ...options.extraEnv
    }
    const result = spawnSync('bash', [PREBUILDS_SCRIPT, '--ensure-docker-ready'], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      dockerCount: existsSync(dockerCalls) ? Number(readFileSync(dockerCalls, 'utf8').trim()) : 0,
      orbctlCalls: existsSync(orbctlLog)
        ? readFileSync(orbctlLog, 'utf8').trim().split('\n').filter(Boolean)
        : [],
      openCalls: existsSync(openLog)
        ? readFileSync(openLog, 'utf8').trim().split('\n').filter(Boolean)
        : [],
      appDir
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('build-orcad-linux-prebuilds OrbStack auto-start', () => {
  it('succeeds immediately without launching OrbStack when Docker is already ready', () => {
    const res = runEnsureDockerReady({
      dockerReadyOnAttempt: 1,
      withOrbctl: true,
      withOpen: true,
      createAppDir: true
    })
    expect(res.status).toBe(0)
    expect(res.dockerCount).toBe(1)
    expect(res.orbctlCalls).toEqual([])
    expect(res.openCalls).toEqual([])
    expect(res.stdout).toBe('')
  })

  it('auto-starts OrbStack via orbctl start on Darwin and polls until Docker is ready', () => {
    const res = runEnsureDockerReady({
      dockerReadyOnAttempt: 3,
      dockerRequireStarted: true,
      withOrbctl: true,
      withOpen: true,
      createAppDir: true
    })
    expect(res.status).toBe(0)
    expect(res.dockerCount).toBe(3)
    expect(res.orbctlCalls).toEqual(['start'])
    expect(res.openCalls).toEqual([])
    expect(res.stdout).toContain('starting OrbStack via orbctl start')
    expect(res.stdout).toMatch(/Docker ready after \d+s/)
  })

  it('falls back to open -gja when orbctl is unavailable and ORBSTACK_APP_PATH exists', () => {
    const res = runEnsureDockerReady({
      dockerReadyOnAttempt: 3,
      dockerRequireStarted: true,
      withOrbctl: false,
      withOpen: true,
      createAppDir: true
    })
    expect(res.status).toBe(0)
    expect(res.dockerCount).toBe(3)
    expect(res.orbctlCalls).toEqual([])
    expect(res.openCalls).toEqual([`-gja ${res.appDir}`])
    expect(res.stdout).toContain(`starting OrbStack via open -gja ${res.appDir}`)
    expect(res.stdout).toMatch(/Docker ready after \d+s/)
  })

  it('exits non-zero with orbctl status and docker error on timeout', () => {
    const res = runEnsureDockerReady({
      dockerReadyOnAttempt: 0,
      dockerErr:
        'dial unix /Users/test/.orbstack/run/docker.sock: connect: no such file or directory',
      withOrbctl: true,
      orbctlStatusOut: 'Stopped',
      orbctlStatusExit: 1,
      extraEnv: {
        ORCA_DOCKER_READY_TIMEOUT_SECONDS: '1',
        ORCA_DOCKER_READY_POLL_SECONDS: '0.05'
      }
    })
    expect(res.status).toBe(1)
    expect(res.orbctlCalls).toEqual(['start', 'status'])
    expect(res.stderr).toContain('Docker not ready after')
    expect(res.stderr).toContain('orbctl status: Stopped')
    expect(res.stderr).toContain('Docker 不可用')
    expect(res.stderr).toContain('connect: no such file or directory')
  })

  it('does not try to start OrbStack when opted out, on non-Darwin, or when OrbStack is absent', () => {
    const optOut = runEnsureDockerReady({
      dockerReadyOnAttempt: 0,
      withOrbctl: true,
      withOpen: true,
      createAppDir: true,
      extraEnv: { ORCA_AUTO_START_ORBSTACK: '0' }
    })
    expect(optOut.status).toBe(1)
    expect(optOut.orbctlCalls).toEqual([])
    expect(optOut.openCalls).toEqual([])
    expect(optOut.stderr).toContain('Docker 不可用')

    const linux = runEnsureDockerReady({
      unameOs: 'Linux',
      dockerReadyOnAttempt: 0,
      withOrbctl: true,
      withOpen: true,
      createAppDir: true
    })
    expect(linux.status).toBe(1)
    expect(linux.orbctlCalls).toEqual([])
    expect(linux.openCalls).toEqual([])
    expect(linux.stderr).toContain('Docker 不可用')

    const absent = runEnsureDockerReady({
      dockerReadyOnAttempt: 0,
      withOrbctl: false,
      withOpen: true,
      createAppDir: false
    })
    expect(absent.status).toBe(1)
    expect(absent.openCalls).toEqual([])
    expect(absent.stderr).toContain('Docker 不可用')
  })
})

describe('mac-auto-update PATH and build error summary', () => {
  it('exports OrbStack CLI and Docker directories on PATH and summarizes Docker build failures', () => {
    const script = readFileSync(AUTO_UPDATE_SCRIPT, 'utf8')
    expect(script).toContain('/opt/homebrew/bin:/usr/local/bin:${HOME}/.orbstack/bin')
    expect(script).toContain('/Applications/OrbStack.app/Contents/MacOS/bin')
    expect(script).toContain('/Applications/OrbStack.app/Contents/MacOS/xbin')

    const dir = mkdtempSync(join(tmpdir(), 'orca-auto-update-err-'))
    try {
      const summarize = (logText: string) => {
        const logPath = join(dir, 'mac-build.log')
        writeFileSync(logPath, logText, 'utf8')
        const res = spawnSync(
          'bash',
          [
            '-euo',
            'pipefail',
            '-c',
            `eval "$(awk '/^summarize_build_error\\(\\) \\{/,/^\\}/' "$1")"; summarize_build_error "$2"`,
            '_',
            AUTO_UPDATE_SCRIPT,
            logPath
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        )
        expect(res.status, res.stderr).toBe(0)
        return res.stdout.trim()
      }

      expect(
        summarize(
          [
            '[2026-12-14T01:00:00Z] [build-orcad-linux-prebuilds] Docker not ready; starting OrbStack via orbctl start (timeout=90s, poll=2s)',
            '[2026-12-14T01:01:30Z] [build-orcad-linux-prebuilds] Docker not ready after 90s (timeout=90s; orbctl status: Stopped)',
            'Docker 不可用。Linux SSH 槽需要本机 Docker 运行上游的 manylinux 镜像。',
            'dial unix /Users/test/.orbstack/run/docker.sock: connect: no such file or directory'
          ].join('\n')
        )
      ).toBe(
        'build failed: [2026-12-14T01:01:30Z] [build-orcad-linux-prebuilds] Docker not ready after 90s (timeout=90s; orbctl status: Stopped)'
      )

      expect(
        summarize(
          'Docker 不可用。Linux SSH 槽需要本机 Docker 运行上游的 manylinux 镜像。\nCannot connect to the Docker daemon\n'
        )
      ).toBe('build failed: Docker 不可用。Linux SSH 槽需要本机 Docker 运行上游的 manylinux 镜像。')

      expect(summarize('step 1\nsome fatal build error\n\n')).toBe(
        'build failed: some fatal build error'
      )
      expect(summarize('')).toBe('build failed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
