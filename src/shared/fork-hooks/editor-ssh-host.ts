// fork: F059 explicit external-editor SSH host bindings for paired Remote Orca Servers.
// Strictly browser-safe: zero Node built-ins, zero Electron imports, zero src/fork imports.
import type {
  KnownRuntimeEnvironment,
  PublicKnownRuntimeEnvironment
} from '../remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../remote-runtime/ssh/ssh-types'

export type EditorSshHostBinding = {
  sshTargetId: string
  sshTargetGeneration: number
}

export type EditorSshHostBindingsMap = Readonly<Record<string, EditorSshHostBinding>>

export const FORK_EDITOR_SSH_HOST_LIST_CHANNEL = 'fork:editorSshHost:list'
export const FORK_EDITOR_SSH_HOST_SET_CHANNEL = 'fork:editorSshHost:set'
export const FORK_EDITOR_SSH_HOST_CLEAR_CHANNEL = 'fork:editorSshHost:clear'
export const FORK_EDITOR_SSH_HOST_CHANGED_CHANNEL = 'fork:editorSshHost:changed'

export type ForkEditorSshHostApi = {
  list: () => Promise<EditorSshHostBindingsMap>
  set: (args: { environmentId: string; sshTargetId: string }) => Promise<EditorSshHostBindingsMap>
  clear: (args: { environmentId: string }) => Promise<EditorSshHostBindingsMap>
  onChanged: (callback: (bindings: EditorSshHostBindingsMap) => void) => () => void
}

type PreloadIpcLike = {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  on: (channel: string, listener: (_event: unknown, ...args: unknown[]) => void) => unknown
  removeListener: (
    channel: string,
    listener: (_event: unknown, ...args: unknown[]) => void
  ) => unknown
}

export function createForkEditorSshHostBridge(ipc: PreloadIpcLike): ForkEditorSshHostApi {
  return {
    list: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC handler returns EditorSshHostBindingsMap.
      ipc.invoke(FORK_EDITOR_SSH_HOST_LIST_CHANNEL) as Promise<EditorSshHostBindingsMap>,
    set: (args) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC handler returns EditorSshHostBindingsMap.
      ipc.invoke(FORK_EDITOR_SSH_HOST_SET_CHANNEL, args) as Promise<EditorSshHostBindingsMap>,
    clear: (args) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC handler returns EditorSshHostBindingsMap.
      ipc.invoke(FORK_EDITOR_SSH_HOST_CLEAR_CHANNEL, args) as Promise<EditorSshHostBindingsMap>,
    onChanged: (callback) => {
      const listener = (_event: unknown, bindings: unknown): void => {
        if (bindings && typeof bindings === 'object') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main broadcasts plain EditorSshHostBindingsMap.
          callback(bindings as EditorSshHostBindingsMap)
        }
      }
      ipc.on(FORK_EDITOR_SSH_HOST_CHANGED_CHANNEL, listener)
      return () => {
        ipc.removeListener(FORK_EDITOR_SSH_HOST_CHANGED_CHANNEL, listener)
      }
    }
  }
}

export type WorkspaceEditorSshHostLookupContext = {
  environmentId: string
  environment: Pick<
    PublicKnownRuntimeEnvironment,
    'id' | 'orcadDeployment' | 'sshAccess' | 'source'
  >
  sshTargetLabels?: ReadonlyMap<string, string>
  sshTargetGenerations?: ReadonlyMap<string, number>
}

export type EditorSshHostOwnerEnvironment = Pick<
  KnownRuntimeEnvironment,
  'id' | 'orcadDeployment' | 'sshAccess' | 'source'
>

type EditorSshHostResolver = (context: WorkspaceEditorSshHostLookupContext) => string | null
type EditorSshHostOwnerChecker = (
  environment: EditorSshHostOwnerEnvironment,
  target: SshTarget
) => Promise<boolean>

let registeredResolver: EditorSshHostResolver | undefined
let registeredOwnerChecker: EditorSshHostOwnerChecker | undefined

let bindingsVersion = 0
const bindingListeners = new Set<() => void>()

export function registerEditorSshHostResolver(resolver: EditorSshHostResolver | undefined): void {
  registeredResolver = resolver
}

export function isEditorSshHostResolverRegistered(): boolean {
  return registeredResolver !== undefined
}

/** Returns bound SSH target ID when registered and valid; null synchronously while unregistered. */
export function resolveRegisteredEditorSshHost(
  context: WorkspaceEditorSshHostLookupContext
): string | null {
  return registeredResolver ? registeredResolver(context) : null
}

export function subscribeEditorSshHostBindings(listener: () => void): () => void {
  bindingListeners.add(listener)
  return () => {
    bindingListeners.delete(listener)
  }
}

export function getEditorSshHostBindingsVersion(): number {
  return bindingsVersion
}

export function notifyEditorSshHostBindingsChanged(): void {
  bindingsVersion += 1
  for (const listener of bindingListeners) {
    listener()
  }
}

export function registerEditorSshHostOwnerCheck(
  checker: EditorSshHostOwnerChecker | undefined
): void {
  registeredOwnerChecker = checker
}

/** Main-process ownership verification. Synchronous false when unregistered (no extra await). */
export function isRegisteredEditorSshHostForOwner(
  environment: EditorSshHostOwnerEnvironment,
  target: SshTarget
): boolean | Promise<boolean> {
  return registeredOwnerChecker ? registeredOwnerChecker(environment, target) : false
}
