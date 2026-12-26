// fork: F059 main-process persistence, validation, ownership check, and shell:openInExternalEditor tests.
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ExternalEditorLaunch from '../../main/external-editors/external-editor-launch'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
import {
  registerEditorSshHostOwnerCheck,
  type EditorSshHostBindingsMap,
  type EditorSshHostOwnerEnvironment
} from '../../shared/fork-hooks/editor-ssh-host'

const { launchExternalEditorMock } = vi.hoisted(() => ({
  launchExternalEditorMock: vi.fn(async () => {})
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/unused', on: vi.fn(), isPackaged: false },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn() },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
  dialog: {},
  BrowserWindow: { fromWebContents: vi.fn(), getAllWindows: vi.fn(() => []) }
}))

vi.mock('../../main/external-editors/external-editor-launch', async (importOriginal) => {
  const actual = await importOriginal<typeof ExternalEditorLaunch>()
  return {
    ...actual,
    launchExternalEditor: launchExternalEditorMock
  }
})

import { isEditorSshHostForOwner } from '../../main/ipc/shell/shell-editor-ssh-host'
import { registerShellHandlers } from '../../main/ipc/shell/shell'
import {
  EDITOR_SSH_HOSTS_FILE_NAME,
  clearEditorSshHostBindingRecord,
  editorSshHostsFilePath,
  getEditorSshHostBinding,
  readEditorSshHostBindings,
  setEditorSshHostBindingRecord
} from './editor-ssh-host-store'
import {
  checkRegisteredEditorSshHostForOwner,
  createEditorSshHostService
} from './editor-ssh-host-ipc'

function makeTarget(overrides: Partial<SshTarget> = {}): SshTarget {
  return {
    id: 'ssh-dev-box',
    label: 'Dev Box',
    configHost: 'dev-box',
    host: '10.0.0.10',
    port: 22,
    username: 'dev',
    source: 'ssh-config',
    generation: 3,
    ...overrides
  }
}

function makePairedEnv(
  overrides: Partial<EditorSshHostOwnerEnvironment> = {}
): EditorSshHostOwnerEnvironment {
  return {
    id: 'env-paired-1',
    ...overrides
  }
}

describe('F059 editor SSH host store persistence', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-f059-store-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('returns empty map when file is missing, then saves, overwrites, and clears atomically', async () => {
    expect(await readEditorSshHostBindings(dir)).toEqual({})
    expect(await getEditorSshHostBinding(dir, 'env-1')).toBeNull()

    const first = await setEditorSshHostBindingRecord(dir, 'env-1', {
      sshTargetId: 'ssh-a',
      sshTargetGeneration: 2
    })
    expect(first).toEqual({
      'env-1': { sshTargetId: 'ssh-a', sshTargetGeneration: 2 }
    })
    expect(await getEditorSshHostBinding(dir, 'env-1')).toEqual({
      sshTargetId: 'ssh-a',
      sshTargetGeneration: 2
    })

    const rawOnDisk = JSON.parse(await readFile(editorSshHostsFilePath(dir), 'utf8'))
    expect(rawOnDisk).toEqual({
      version: 1,
      bindings: { 'env-1': { sshTargetId: 'ssh-a', sshTargetGeneration: 2 } }
    })

    const overwritten = await setEditorSshHostBindingRecord(dir, 'env-1', {
      sshTargetId: 'ssh-b',
      sshTargetGeneration: 5
    })
    expect(overwritten).toEqual({
      'env-1': { sshTargetId: 'ssh-b', sshTargetGeneration: 5 }
    })

    const cleared = await clearEditorSshHostBindingRecord(dir, 'env-1')
    expect(cleared).toEqual({})
    expect(await readEditorSshHostBindings(dir)).toEqual({})

    // Atomic writes leave no stray temp files behind.
    expect(await readdir(dir)).toEqual([EDITOR_SSH_HOSTS_FILE_NAME])
  })

  it('serializes concurrent writes without losing updates', async () => {
    await Promise.all([
      setEditorSshHostBindingRecord(dir, 'env-1', { sshTargetId: 'ssh-1', sshTargetGeneration: 1 }),
      setEditorSshHostBindingRecord(dir, 'env-2', { sshTargetId: 'ssh-2', sshTargetGeneration: 2 }),
      setEditorSshHostBindingRecord(dir, 'env-3', { sshTargetId: 'ssh-3', sshTargetGeneration: 3 })
    ])
    expect(await readEditorSshHostBindings(dir)).toEqual({
      'env-1': { sshTargetId: 'ssh-1', sshTargetGeneration: 1 },
      'env-2': { sshTargetId: 'ssh-2', sshTargetGeneration: 2 },
      'env-3': { sshTargetId: 'ssh-3', sshTargetGeneration: 3 }
    })
  })

  it('recovers safely from corrupt JSON, wrong version, and invalid/ephemeral entries', async () => {
    const filePath = editorSshHostsFilePath(dir)

    await writeFile(filePath, '{corrupt json', 'utf8')
    expect(await readEditorSshHostBindings(dir)).toEqual({})

    await writeFile(filePath, JSON.stringify({ version: 99, bindings: { a: {} } }), 'utf8')
    expect(await readEditorSshHostBindings(dir)).toEqual({})

    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        bindings: {
          'env-valid': { sshTargetId: 'ssh-ok', sshTargetGeneration: 4 },
          'env-ephemeral': { sshTargetId: 'runtime-ssh-vm1', sshTargetGeneration: 1 },
          'env-bad-gen-0': { sshTargetId: 'ssh-ok', sshTargetGeneration: 0 },
          'env-bad-gen-float': { sshTargetId: 'ssh-ok', sshTargetGeneration: 1.5 },
          'env-empty-target': { sshTargetId: '   ', sshTargetGeneration: 2 },
          __proto__: { sshTargetId: 'ssh-proto', sshTargetGeneration: 1 }
        }
      }),
      'utf8'
    )
    expect(await readEditorSshHostBindings(dir)).toEqual({
      'env-valid': { sshTargetId: 'ssh-ok', sshTargetGeneration: 4 }
    })
  })
})

describe('F059 main IPC service validation & broadcasts', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-f059-ipc-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('pins target generation, allows SSH targets with saved port forwards, and broadcasts changes', async () => {
    const targetWithPortForwards = makeTarget({
      id: 'ssh-with-pf',
      generation: 7,
      portForwards: [{ localPort: 16768, remoteHost: '127.0.0.1', remotePort: 6768 }],
      orcadFence: { environmentId: 'other-env' }
    })
    const broadcasts: EditorSshHostBindingsMap[] = []
    const service = createEditorSshHostService({
      getUserDataPath: () => dir,
      listRuntimeEnvironments: async () => [makePairedEnv({ id: 'env-paired-1' })],
      getSshTarget: (id) => (id === targetWithPortForwards.id ? targetWithPortForwards : undefined),
      broadcastChanged: (bindings) => broadcasts.push(bindings)
    })

    const saved = await service.set({
      environmentId: 'env-paired-1',
      sshTargetId: 'ssh-with-pf'
    })
    expect(saved).toEqual({
      'env-paired-1': { sshTargetId: 'ssh-with-pf', sshTargetGeneration: 7 }
    })
    expect(await service.list()).toEqual(saved)
    expect(broadcasts).toEqual([saved])

    const cleared = await service.clear({ environmentId: 'env-paired-1' })
    expect(cleared).toEqual({})
    expect(broadcasts).toEqual([saved, {}])
  })

  it('rejects invalid environments, upstream-linked servers, ephemeral VMs, and invalid/ephemeral SSH targets', async () => {
    const targets = new Map<string, SshTarget>([
      ['ssh-ok', makeTarget({ id: 'ssh-ok', generation: 2 })],
      ['ssh-no-gen', makeTarget({ id: 'ssh-no-gen', generation: undefined })],
      ['runtime-ssh-ephemeral', makeTarget({ id: 'runtime-ssh-ephemeral', generation: 2 })],
      [
        'ssh-on-demand',
        makeTarget({
          id: 'ssh-on-demand',
          generation: 2,
          owner: { type: 'on-demand-runtime', runtimeId: 'rt-1' }
        })
      ]
    ])
    const environments: EditorSshHostOwnerEnvironment[] = [
      makePairedEnv({ id: 'env-paired' }),
      makePairedEnv({ id: 'env-vm', source: 'ephemeral-vm' }),
      makePairedEnv({
        id: 'env-managed',
        orcadDeployment: {
          sshTargetId: 'ssh-ok',
          sshTargetGeneration: 2,
          localPort: 16768,
          remotePort: 6768
        }
      }),
      makePairedEnv({
        id: 'env-wsl',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 16768, remotePort: 6768 }
      }),
      makePairedEnv({
        id: 'env-ssh-access',
        sshAccess: {
          sshTargetId: 'ssh-ok',
          sshTargetGeneration: 2,
          localPort: 16768,
          remotePort: 6768,
          endpointId: 'ws-1',
          previousPreferredEndpointId: 'ws-0'
        }
      })
    ]
    const service = createEditorSshHostService({
      getUserDataPath: () => dir,
      listRuntimeEnvironments: async () => environments,
      getSshTarget: (id) => targets.get(id),
      broadcastChanged: vi.fn()
    })

    await expect(
      service.set({ environmentId: 'env-missing', sshTargetId: 'ssh-ok' })
    ).rejects.toThrow(/Runtime environment not found/)
    await expect(service.set({ environmentId: 'env-vm', sshTargetId: 'ssh-ok' })).rejects.toThrow(
      /Ephemeral VM/
    )
    await expect(
      service.set({ environmentId: 'env-managed', sshTargetId: 'ssh-ok' })
    ).rejects.toThrow(/already|connected over SSH/i)
    await expect(service.set({ environmentId: 'env-wsl', sshTargetId: 'ssh-ok' })).rejects.toThrow(
      /connected over SSH/i
    )
    await expect(
      service.set({ environmentId: 'env-ssh-access', sshTargetId: 'ssh-ok' })
    ).rejects.toThrow(/connected over SSH/i)
    await expect(
      service.set({ environmentId: 'env-paired', sshTargetId: 'ssh-missing' })
    ).rejects.toThrow(/SSH host not found/)
    await expect(
      service.set({ environmentId: 'env-paired', sshTargetId: 'ssh-no-gen' })
    ).rejects.toThrow(/registration generation/)
    await expect(
      service.set({ environmentId: 'env-paired', sshTargetId: 'runtime-ssh-ephemeral' })
    ).rejects.toThrow(/Ephemeral runtime SSH targets/)
    await expect(
      service.set({ environmentId: 'env-paired', sshTargetId: 'ssh-on-demand' })
    ).rejects.toThrow(/Ephemeral runtime SSH targets/)
  })
})

describe('F059 isEditorSshHostForOwner & shell:openInExternalEditor', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-f059-shell-'))
    launchExternalEditorMock.mockClear()
    registerEditorSshHostOwnerCheck(undefined)
  })

  afterEach(async () => {
    registerEditorSshHostOwnerCheck(undefined)
    await rm(dir, { recursive: true, force: true })
  })

  it('leaves upstream behavior unchanged while unregistered', async () => {
    await setEditorSshHostBindingRecord(dir, 'env-paired', {
      sshTargetId: 'ssh-dev-box',
      sshTargetGeneration: 3
    })
    const target = makeTarget({ id: 'ssh-dev-box', generation: 3 })
    await expect(
      isEditorSshHostForOwner(target, 'runtime:env-paired', async () => [
        makePairedEnv({ id: 'env-paired' })
      ])
    ).resolves.toBe(false)
  })

  it('verifies exact binding id + generation and blocks spoofed, stale, ephemeral, and upstream-linked cases', async () => {
    registerEditorSshHostOwnerCheck((env, target) =>
      checkRegisteredEditorSshHostForOwner(env, target, () => dir)
    )
    await setEditorSshHostBindingRecord(dir, 'env-paired', {
      sshTargetId: 'ssh-dev-box',
      sshTargetGeneration: 3
    })
    await setEditorSshHostBindingRecord(dir, 'env-vm', {
      sshTargetId: 'ssh-dev-box',
      sshTargetGeneration: 3
    })
    await setEditorSshHostBindingRecord(dir, 'env-managed', {
      sshTargetId: 'ssh-dev-box',
      sshTargetGeneration: 3
    })
    await setEditorSshHostBindingRecord(dir, 'env-wsl', {
      sshTargetId: 'ssh-dev-box',
      sshTargetGeneration: 3
    })

    const environments: EditorSshHostOwnerEnvironment[] = [
      makePairedEnv({ id: 'env-paired' }),
      makePairedEnv({ id: 'env-vm', source: 'ephemeral-vm' }),
      makePairedEnv({
        id: 'env-managed',
        orcadDeployment: {
          sshTargetId: 'ssh-other',
          sshTargetGeneration: 9,
          localPort: 16768,
          remotePort: 6768
        }
      }),
      makePairedEnv({
        id: 'env-wsl',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 16768, remotePort: 6768 }
      })
    ]
    const listEnvs = async () => environments

    // Matching target id + generation succeeds.
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-dev-box', generation: 3 }),
        'runtime:env-paired',
        listEnvs
      )
    ).resolves.toBe(true)

    // Spoofed/unbound SSH target fails.
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-other', generation: 3 }),
        'runtime:env-paired',
        listEnvs
      )
    ).resolves.toBe(false)

    // Stale generation fails.
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-dev-box', generation: 4 }),
        'runtime:env-paired',
        listEnvs
      )
    ).resolves.toBe(false)

    // Ephemeral VM and WSL deployment fail even if disk file contains a binding.
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-dev-box', generation: 3 }),
        'runtime:env-vm',
        listEnvs
      )
    ).resolves.toBe(false)
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-dev-box', generation: 3 }),
        'runtime:env-wsl',
        listEnvs
      )
    ).resolves.toBe(false)

    // Upstream orcadDeployment takes precedence and rejects a different fork-bound target.
    await expect(
      isEditorSshHostForOwner(
        makeTarget({ id: 'ssh-dev-box', generation: 3 }),
        'runtime:env-managed',
        listEnvs
      )
    ).resolves.toBe(false)
  })

  it('launches VS Code, Cursor, and Zed via shell:openInExternalEditor for a bound paired server', async () => {
    registerEditorSshHostOwnerCheck((env, target) =>
      checkRegisteredEditorSshHostForOwner(env, target, () => dir)
    )
    const boundTarget = makeTarget({
      id: 'ssh-dev-box',
      configHost: 'dev-box',
      generation: 3,
      portForwards: [{ localPort: 16768, remoteHost: '127.0.0.1', remotePort: 6768 }]
    })
    const spoofedTarget = makeTarget({ id: 'ssh-spoof', configHost: 'spoof', generation: 1 })
    await setEditorSshHostBindingRecord(dir, 'env-paired', {
      sshTargetId: boundTarget.id,
      sshTargetGeneration: 3
    })

    type IpcHandler = (...args: unknown[]) => Promise<unknown>
    const handlers = new Map<string, IpcHandler>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only ShellCorePort methods used by registerShellHandlers.
    const core = {
      getOpenInApplications: () => [
        { id: 'vscode', label: 'VS Code', command: '/usr/local/bin/code' },
        { id: 'cursor', label: 'Cursor', command: '/usr/local/bin/cursor' },
        { id: 'zed', label: 'Zed', command: '/usr/local/bin/zed' }
      ],
      permitNetworkPaths: async (paths: readonly string[]) => paths.map(() => true),
      getSshTarget: (id: string) =>
        id === boundTarget.id ? boundTarget : id === spoofedTarget.id ? spoofedTarget : undefined,
      approveUncHost: () => true
    } as unknown as Parameters<typeof registerShellHandlers>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registrar stub captures handle registrations.
    const registrar = {
      handle: (channel: string, handler: IpcHandler) => handlers.set(channel, handler)
    } as unknown as Parameters<typeof registerShellHandlers>[2]

    registerShellHandlers(core, async () => [makePairedEnv({ id: 'env-paired' })], registrar)
    const openInExternalEditor = handlers.get('shell:openInExternalEditor')!

    // VS Code
    await expect(
      openInExternalEditor(
        {},
        {
          path: '/srv/work/app',
          openInApplicationId: 'vscode',
          connectionId: boundTarget.id,
          ownerHostId: 'runtime:env-paired'
        }
      )
    ).resolves.toEqual({ ok: true })
    expect(launchExternalEditorMock).toHaveBeenLastCalledWith({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: '/usr/local/bin/code',
      spawnArgs: ['--remote', 'ssh-remote+dev-box', '/srv/work/app']
    })

    // Cursor
    await expect(
      openInExternalEditor(
        {},
        {
          path: '/srv/work/app',
          openInApplicationId: 'cursor',
          connectionId: boundTarget.id,
          ownerHostId: 'runtime:env-paired'
        }
      )
    ).resolves.toEqual({ ok: true })
    expect(launchExternalEditorMock).toHaveBeenLastCalledWith({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: '/usr/local/bin/cursor',
      spawnArgs: ['--new-window', '--remote', 'ssh-remote+dev-box', '/srv/work/app']
    })

    // Zed
    await expect(
      openInExternalEditor(
        {},
        {
          path: '/srv/work/app',
          openInApplicationId: 'zed',
          connectionId: boundTarget.id,
          ownerHostId: 'runtime:env-paired'
        }
      )
    ).resolves.toEqual({ ok: true })
    expect(launchExternalEditorMock).toHaveBeenLastCalledWith({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: '/usr/local/bin/zed',
      spawnArgs: ['ssh://dev-box/srv/work/app']
    })

    // Spoofed/unbound SSH target rejected without launching editor.
    launchExternalEditorMock.mockClear()
    await expect(
      openInExternalEditor(
        {},
        {
          path: '/srv/work/app',
          openInApplicationId: 'cursor',
          connectionId: spoofedTarget.id,
          ownerHostId: 'runtime:env-paired'
        }
      )
    ).resolves.toEqual({ ok: false, reason: 'remote-runtime-unsupported' })
    expect(launchExternalEditorMock).not.toHaveBeenCalled()
  })
})
