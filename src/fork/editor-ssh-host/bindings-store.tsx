// fork: F059 renderer cache, resolver registration, and IPC synchronization for editor SSH host bindings.
import { isRuntimeOwnedSshTargetId } from '../../shared/execution-host/execution-host'
import { isEphemeralVmRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { sanitizeSshTargetGeneration } from '../../shared/remote-runtime/ssh/ssh-target-generation'
import {
  notifyEditorSshHostBindingsChanged,
  registerEditorSshHostResolver,
  type EditorSshHostBinding,
  type EditorSshHostBindingsMap,
  type ForkEditorSshHostApi,
  type WorkspaceEditorSshHostLookupContext
} from '../../shared/fork-hooks/editor-ssh-host'

let bindingsCache: EditorSshHostBindingsMap = {}
let mutationSeq = 0
let stopOnChanged: (() => void) | null = null

function getForkEditorSshHostApi(): ForkEditorSshHostApi | undefined {
  return typeof window !== 'undefined' ? window.api?.shell?.forkEditorSshHost : undefined
}

function bindingsEqual(a: EditorSshHostBindingsMap, b: EditorSshHostBindingsMap): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) {
    return false
  }
  for (const key of keysA) {
    if (!Object.hasOwn(b, key)) {
      return false
    }
    const entryA = a[key]
    const entryB = b[key]
    if (
      entryA?.sshTargetId !== entryB?.sshTargetId ||
      entryA?.sshTargetGeneration !== entryB?.sshTargetGeneration
    ) {
      return false
    }
  }
  return true
}

function applyBindings(next: EditorSshHostBindingsMap, bumpSeq: boolean): void {
  if (bumpSeq) {
    mutationSeq += 1
  }
  if (bindingsEqual(bindingsCache, next)) {
    return
  }
  bindingsCache = next
  notifyEditorSshHostBindingsChanged()
}

export function getCachedEditorSshHostBinding(environmentId: string): EditorSshHostBinding | null {
  return Object.hasOwn(bindingsCache, environmentId) ? (bindingsCache[environmentId] ?? null) : null
}

function resolveEditorSshHostFromCache(
  context: WorkspaceEditorSshHostLookupContext
): string | null {
  if (
    context.environment.orcadDeployment ||
    context.environment.sshAccess ||
    isEphemeralVmRuntimeEnvironment(context.environment)
  ) {
    return null
  }
  const binding = getCachedEditorSshHostBinding(context.environmentId)
  if (!binding || isRuntimeOwnedSshTargetId(binding.sshTargetId)) {
    return null
  }
  const pinnedGeneration = sanitizeSshTargetGeneration(binding.sshTargetGeneration)
  if (pinnedGeneration === undefined) {
    return null
  }
  const currentGeneration = context.sshTargetGenerations?.get(binding.sshTargetId)
  if (currentGeneration !== pinnedGeneration) {
    return null
  }
  if (context.sshTargetLabels && !context.sshTargetLabels.has(binding.sshTargetId)) {
    return null
  }
  return binding.sshTargetId
}

export function registerForkEditorSshHostRenderer(): void {
  registerEditorSshHostResolver(resolveEditorSshHostFromCache)
  stopOnChanged?.()
  stopOnChanged = null
  const api = getForkEditorSshHostApi()
  if (!api) {
    return
  }
  stopOnChanged = api.onChanged((next) => {
    applyBindings(next, true)
  })
  const startSeq = mutationSeq
  void api
    .list()
    .then((loaded) => {
      if (mutationSeq === startSeq) {
        applyBindings(loaded, false)
      }
    })
    .catch(() => {})
}

export async function setForkEditorSshHostBinding(args: {
  environmentId: string
  sshTargetId: string
}): Promise<EditorSshHostBindingsMap> {
  const api = getForkEditorSshHostApi()
  if (!api) {
    throw new Error('External editor SSH host configuration is unavailable.')
  }
  const next = await api.set(args)
  applyBindings(next, true)
  return next
}

export async function clearForkEditorSshHostBinding(args: {
  environmentId: string
}): Promise<EditorSshHostBindingsMap> {
  const api = getForkEditorSshHostApi()
  if (!api) {
    throw new Error('External editor SSH host configuration is unavailable.')
  }
  const next = await api.clear(args)
  applyBindings(next, true)
  return next
}

export function applyEditorSshHostBindingsForTest(bindings: EditorSshHostBindingsMap): void {
  applyBindings(bindings, true)
}

export function resetForkEditorSshHostStateForTest(): void {
  stopOnChanged?.()
  stopOnChanged = null
  registerEditorSshHostResolver(undefined)
  mutationSeq = 0
  if (Object.keys(bindingsCache).length > 0) {
    bindingsCache = {}
    notifyEditorSshHostBindingsChanged()
  }
}
