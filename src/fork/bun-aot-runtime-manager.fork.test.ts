import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BunAotRuntimeManager,
  bunAotRuntimeInstallPath
} from '../main/bun-runtime/bun-aot-runtime-manager'
import type { BunAotRuntimeStatus } from '../shared/runtime/bun-aot-runtime-contract'
import { bunAotSqliteLibraryPath } from '../shared/runtime/bun-aot-sqlite-library'
import { FORK_UPSTREAM_RELEASE_BLOCKED, registerForkBuild } from '../shared/fork-hooks/update-feed'

vi.mock('../main/telemetry/client', () => ({ track: vi.fn() }))

describe('Bun AOT runtime install failure in a fork build', () => {
  let userData: string

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'orca-bun-aot-'))
    vi.stubEnv('ORCA_BUN_AOT_RUNTIME_URL', '')
    vi.stubGlobal('fetch', vi.fn())
    registerForkBuild(true)
  })

  afterEach(async () => {
    registerForkBuild(false)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(userData, { recursive: true, force: true })
  })

  it('reports the block as an error from install() and the status events', async () => {
    const manager = new BunAotRuntimeManager(userData, '1.4.304')
    if (!(await manager.getStatus()).supported) {
      return
    }
    const events: BunAotRuntimeStatus[] = []
    manager.subscribe((status) => events.push({ ...status }))

    const installed = await manager.install()
    expect(installed.state).toBe('error')
    expect(installed.error).toBe(FORK_UPSTREAM_RELEASE_BLOCKED)
    expect(events.at(-1)?.state).toBe('error')

    expect(fetch).not.toHaveBeenCalled()
  })

  it('clears the error on remove and lets install() fail again', async () => {
    const manager = new BunAotRuntimeManager(userData, '1.4.304')
    if (!(await manager.getStatus()).supported) {
      return
    }
    await manager.install()
    expect((await manager.remove()).state).toBe('not-installed')
    expect((await manager.getStatus()).error).toBeNull()
    expect((await manager.install()).state).toBe('error')
  })

  it('reports ready instead of the old error once an executable binary exists', async () => {
    const manager = new BunAotRuntimeManager(userData, '1.4.304')
    if (!(await manager.getStatus()).supported) {
      return
    }
    await manager.install()
    const installPath = bunAotRuntimeInstallPath(userData, '1.4.304')
    await mkdir(dirname(installPath), { recursive: true })
    await writeFile(installPath, '', { mode: 0o755 })
    if (process.platform === 'darwin') {
      await writeFile(bunAotSqliteLibraryPath(installPath), '')
    }
    const polled = await manager.getStatus()
    expect(polled.state).toBe('ready')
    expect(polled.error).toBeNull()
  })
})
