import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BunAotRuntimeManager,
  bunAotRuntimeInstallPath
} from '../main/runtime/bun-aot-runtime-manager'
import type { BunAotRuntimeStatus } from '../shared/runtime/bun-aot-runtime-contract'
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

  it('reports the block as an error from install(), the status events and getStatus()', async () => {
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

    const polled = await manager.getStatus()
    expect(polled.state).toBe('error')
    expect(polled.error).toBe(FORK_UPSTREAM_RELEASE_BLOCKED)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('clears the error on cancel and lets install() fail again', async () => {
    const manager = new BunAotRuntimeManager(userData, '1.4.304')
    if (!(await manager.getStatus()).supported) {
      return
    }
    await manager.install()
    expect(manager.cancel().state).toBe('not-installed')
    expect((await manager.getStatus()).error).toBeNull()
    expect((await manager.install()).state).toBe('error')
  })

  it('reports ready instead of the old error once the binary exists', async () => {
    const manager = new BunAotRuntimeManager(userData, '1.4.304')
    if (!(await manager.getStatus()).supported) {
      return
    }
    await manager.install()
    const installPath = bunAotRuntimeInstallPath(userData, '1.4.304')
    await mkdir(dirname(installPath), { recursive: true })
    await writeFile(installPath, '')
    const polled = await manager.getStatus()
    expect(polled.state).toBe('ready')
    expect(polled.error).toBeNull()
  })
})
