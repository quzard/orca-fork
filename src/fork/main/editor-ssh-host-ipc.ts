// fork: F059 Electron desktop main-process IPC handlers & ownership check for paired server editor SSH bindings.
import { BrowserWindow, ipcMain } from 'electron'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isRuntimeOwnedSshTargetId } from '../../shared/execution-host/execution-host'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  isEphemeralVmRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { sanitizeSshTargetGeneration } from '../../shared/remote-runtime/ssh/ssh-target-generation'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
import {
  FORK_EDITOR_SSH_HOST_CHANGED_CHANNEL,
  FORK_EDITOR_SSH_HOST_CLEAR_CHANNEL,
  FORK_EDITOR_SSH_HOST_LIST_CHANNEL,
  FORK_EDITOR_SSH_HOST_SET_CHANNEL,
  registerEditorSshHostOwnerCheck,
  type EditorSshHostBindingsMap,
  type EditorSshHostOwnerEnvironment
} from '../../shared/fork-hooks/editor-ssh-host'
import { getSshTargetRegistryStore } from '../../main/ssh/targets/ssh-target-registry'
import { mainProcessState } from '../../main/startup/main-process-state'
import {
  clearEditorSshHostBindingRecord,
  getEditorSshHostBinding,
  readEditorSshHostBindings,
  setEditorSshHostBindingRecord
} from './editor-ssh-host-store'

export type EditorSshHostMainDeps = {
  getUserDataPath: () => string
  listRuntimeEnvironments: () => Promise<
    readonly Pick<KnownRuntimeEnvironment, 'id' | 'orcadDeployment' | 'sshAccess' | 'source'>[]
  >
  getSshTarget: (targetId: string) => SshTarget | undefined
  broadcastChanged: (bindings: EditorSshHostBindingsMap) => void
}

function isBindableRuntimeEnvironment(
  environment: Pick<KnownRuntimeEnvironment, 'orcadDeployment' | 'sshAccess' | 'source'>
): boolean {
  return (
    !environment.orcadDeployment &&
    !environment.sshAccess &&
    !isEphemeralVmRuntimeEnvironment(environment)
  )
}

function isBindableSshTarget(target: SshTarget): boolean {
  return !isRuntimeOwnedSshTargetId(target.id) && target.owner?.type !== 'on-demand-runtime'
}

export async function checkRegisteredEditorSshHostForOwner(
  environment: EditorSshHostOwnerEnvironment,
  target: SshTarget,
  getUserDataPath: () => string
): Promise<boolean> {
  if (!isBindableRuntimeEnvironment(environment) || !isBindableSshTarget(target)) {
    return false
  }
  const targetGeneration = sanitizeSshTargetGeneration(target.generation)
  if (targetGeneration === undefined) {
    return false
  }
  let userDataPath: string
  try {
    userDataPath = getUserDataPath()
  } catch {
    return false
  }
  const binding = await getEditorSshHostBinding(userDataPath, environment.id)
  return (
    binding !== null &&
    binding.sshTargetId === target.id &&
    binding.sshTargetGeneration === targetGeneration
  )
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseNonEmptyString(value: unknown, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    throw new Error(`Missing required ${fieldName}.`)
  }
  return trimmed
}

export function createEditorSshHostService(deps: EditorSshHostMainDeps) {
  return {
    list: async (): Promise<EditorSshHostBindingsMap> =>
      readEditorSshHostBindings(deps.getUserDataPath()),

    set: async (rawArgs: unknown): Promise<EditorSshHostBindingsMap> => {
      if (!isPlainRecord(rawArgs)) {
        throw new Error('Invalid external editor SSH host request.')
      }
      const environmentId = parseNonEmptyString(rawArgs.environmentId, 'environmentId')
      const sshTargetId = parseNonEmptyString(rawArgs.sshTargetId, 'sshTargetId')

      const environments = await deps.listRuntimeEnvironments()
      const environment = environments.find((entry) => entry.id === environmentId)
      if (!environment) {
        throw new Error('Runtime environment not found.')
      }
      if (isEphemeralVmRuntimeEnvironment(environment)) {
        throw new Error('Ephemeral VM environments cannot bind an external editor SSH host.')
      }
      if (environment.orcadDeployment || environment.sshAccess) {
        throw new Error(
          'Servers connected over SSH cannot bind a separate external editor SSH host.'
        )
      }

      const sshTarget = deps.getSshTarget(sshTargetId)
      if (!sshTarget) {
        throw new Error('SSH host not found.')
      }
      if (!isBindableSshTarget(sshTarget)) {
        throw new Error('Ephemeral runtime SSH targets cannot be bound.')
      }
      const generation = sanitizeSshTargetGeneration(sshTarget.generation)
      if (generation === undefined) {
        throw new Error('SSH host requires a valid registration generation.')
      }

      const next = await setEditorSshHostBindingRecord(deps.getUserDataPath(), environment.id, {
        sshTargetId: sshTarget.id,
        sshTargetGeneration: generation
      })
      deps.broadcastChanged(next)
      return next
    },

    clear: async (rawArgs: unknown): Promise<EditorSshHostBindingsMap> => {
      if (!isPlainRecord(rawArgs)) {
        throw new Error('Invalid external editor SSH host clear request.')
      }
      const environmentId = parseNonEmptyString(rawArgs.environmentId, 'environmentId')
      const next = await clearEditorSshHostBindingRecord(deps.getUserDataPath(), environmentId)
      deps.broadcastChanged(next)
      return next
    }
  }
}

function broadcastEditorSshHostBindings(bindings: EditorSshHostBindingsMap): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') {
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(FORK_EDITOR_SSH_HOST_CHANGED_CHANNEL, bindings)
    }
  }
}

function defaultMainDeps(): EditorSshHostMainDeps {
  const getUserDataPath = (): string => getAppEnvironment().getPath('userData')
  return {
    getUserDataPath,
    listRuntimeEnvironments: () => listEnvironments(getUserDataPath()),
    getSshTarget: (targetId) =>
      mainProcessState.store?.getSshTarget(targetId) ??
      getSshTargetRegistryStore()?.getTarget(targetId),
    broadcastChanged: broadcastEditorSshHostBindings
  }
}

export function createDefaultEditorSshHostService() {
  return createEditorSshHostService(defaultMainDeps())
}

export function checkDefaultRegisteredEditorSshHostForOwner(
  environment: EditorSshHostOwnerEnvironment,
  target: SshTarget
): Promise<boolean> {
  return checkRegisteredEditorSshHostForOwner(environment, target, () =>
    getAppEnvironment().getPath('userData')
  )
}

export function registerForkEditorSshHostInElectronMain(): void {
  const deps = defaultMainDeps()
  registerEditorSshHostOwnerCheck((environment, target) =>
    checkRegisteredEditorSshHostForOwner(environment, target, deps.getUserDataPath)
  )
  if (typeof ipcMain?.handle !== 'function') {
    return
  }
  const service = createEditorSshHostService(deps)
  const registerChannel = (
    channel: string,
    handler: (
      _event: Electron.IpcMainInvokeEvent,
      args?: unknown
    ) => Promise<EditorSshHostBindingsMap>
  ): void => {
    if (typeof ipcMain.removeHandler === 'function') {
      ipcMain.removeHandler(channel)
    }
    ipcMain.handle(channel, handler)
  }
  registerChannel(FORK_EDITOR_SSH_HOST_LIST_CHANNEL, () => service.list())
  registerChannel(FORK_EDITOR_SSH_HOST_SET_CHANNEL, (_event, args) => service.set(args))
  registerChannel(FORK_EDITOR_SSH_HOST_CLEAR_CHANNEL, (_event, args) => service.clear(args))
}
