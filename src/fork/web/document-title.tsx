import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../shared/execution-host/host-setting-overrides'
import type { RuntimeHostStatusSnapshot } from '../../shared/remote-runtime/host-status/runtime-host-status'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  registerWebDocumentTitleObservers,
  type WebDocumentTitleEnvironment,
  type WebDocumentTitleHostSettings,
  type WebDocumentTitleLocalSettings
} from '../../shared/fork-hooks/web-document-title'
import { readStoredWebRuntimeEnvironment } from '../../renderer/src/web/pairing/web-runtime-environment'
import {
  readWebRuntimeStatusSnapshots,
  subscribeWebRuntimeStatus
} from '../../renderer/src/web/runtime/client/web-runtime-session'
import { readJson, SETTINGS_STORAGE_KEY } from '../../renderer/src/web/preload-api/web-storage'

export const DEFAULT_WEB_DOCUMENT_TITLE = 'Orca Web'
export const GENERIC_WEB_SERVER_NAME = 'Orca Server'

export type WebDocumentTitleSources = {
  environmentId?: string | null
  serverHostLabelOverride?: string | null
  serverConfiguredMachineName?: string | null
  localHostOverrides?: GlobalSettings['hostSettingOverrides'] | null
  savedServerName?: string | null
  runtimeStatusMachineName?: string | null
}

function normalizeLabel(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function normalizeSavedServerName(value: string | null | undefined): string | undefined {
  const trimmed = normalizeLabel(value)
  return trimmed && trimmed !== GENERIC_WEB_SERVER_NAME ? trimmed : undefined
}

function pairingRevision(environment: WebDocumentTitleEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function isSameEnvironmentPairing(
  a: WebDocumentTitleEnvironment | null,
  b: WebDocumentTitleEnvironment | null
): boolean {
  if (!a || !b) {
    return a === b
  }
  return a.id === b.id && pairingRevision(a) === pairingRevision(b)
}

function resolveLocalHostOverride(
  localHostOverrides: GlobalSettings['hostSettingOverrides'] | null | undefined,
  environmentId: string | null | undefined
): string | undefined {
  if (!localHostOverrides) {
    return undefined
  }
  const slice = { hostSettingOverrides: localHostOverrides }
  if (environmentId) {
    const runtimeOverride = getHostSettingOverride(
      slice,
      toRuntimeExecutionHostId(environmentId),
      'displayLabel'
    )
    if (runtimeOverride) {
      return runtimeOverride
    }
  }
  return getHostSettingOverride(slice, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
}

export function resolveWebDocumentTitle(sources: WebDocumentTitleSources): string {
  return (
    normalizeLabel(sources.serverHostLabelOverride) ??
    normalizeLabel(sources.serverConfiguredMachineName) ??
    resolveLocalHostOverride(sources.localHostOverrides, sources.environmentId) ??
    normalizeSavedServerName(sources.savedServerName) ??
    normalizeLabel(sources.runtimeStatusMachineName) ??
    DEFAULT_WEB_DOCUMENT_TITLE
  )
}

type DocumentTitleTarget = { title: string }

export type WebDocumentTitleControllerDeps = {
  documentTarget?: DocumentTitleTarget | null
  readEnvironment?: () => WebDocumentTitleEnvironment | null
  readLocalSettings?: () => WebDocumentTitleLocalSettings | null
  readStatusSnapshots?: () => RuntimeHostStatusSnapshot[]
  subscribeStatus?: (callback: (snapshot: RuntimeHostStatusSnapshot) => void) => () => void
}

function readInitialEnvironmentSafe(): WebDocumentTitleEnvironment | null {
  try {
    return readStoredWebRuntimeEnvironment()
  } catch {
    return null
  }
}

function readInitialLocalSettingsSafe(): WebDocumentTitleLocalSettings | null {
  try {
    return readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  } catch {
    return null
  }
}

export function installForkWebDocumentTitle(deps: WebDocumentTitleControllerDeps = {}): () => void {
  const documentTarget =
    deps.documentTarget !== undefined
      ? deps.documentTarget
      : typeof document !== 'undefined'
        ? document
        : null
  const readEnvironment = deps.readEnvironment ?? readInitialEnvironmentSafe
  const readLocalSettings = deps.readLocalSettings ?? readInitialLocalSettingsSafe
  const readStatusSnapshots = deps.readStatusSnapshots ?? readWebRuntimeStatusSnapshots
  const subscribeStatus = deps.subscribeStatus ?? subscribeWebRuntimeStatus

  let activeEnvironment: WebDocumentTitleEnvironment | null = readEnvironment()
  let serverHostLabelOverride: string | undefined
  let serverConfiguredMachineName: string | undefined
  let localHostOverrides: GlobalSettings['hostSettingOverrides'] | undefined =
    readLocalSettings()?.hostSettingOverrides
  let runtimeStatusMachineName: string | undefined
  let lastAppliedTitle: string | null = null

  const syncDocumentTitle = (): void => {
    const nextTitle = activeEnvironment
      ? resolveWebDocumentTitle({
          environmentId: activeEnvironment.id,
          serverHostLabelOverride,
          serverConfiguredMachineName,
          localHostOverrides,
          savedServerName: activeEnvironment.name,
          runtimeStatusMachineName
        })
      : DEFAULT_WEB_DOCUMENT_TITLE
    if (nextTitle === lastAppliedTitle) {
      return
    }
    lastAppliedTitle = nextTitle
    if (documentTarget && documentTarget.title !== nextTitle) {
      documentTarget.title = nextTitle
    }
  }

  const applyStatusSnapshot = (snapshot: RuntimeHostStatusSnapshot): void => {
    if (
      !activeEnvironment ||
      snapshot.environmentId !== activeEnvironment.id ||
      snapshot.pairingRevision !== pairingRevision(activeEnvironment)
    ) {
      return
    }
    if (snapshot.retired || snapshot.verification === 'blocked') {
      runtimeStatusMachineName = undefined
      syncDocumentTitle()
      return
    }
    if (!snapshot.status) {
      return
    }
    const nextMachineName = normalizeLabel(snapshot.status.machineName)
    if (snapshot.verification === 'verified') {
      runtimeStatusMachineName = nextMachineName
      syncDocumentTitle()
    } else if (nextMachineName !== undefined) {
      runtimeStatusMachineName = nextMachineName
      syncDocumentTitle()
    }
  }

  const seedStatusFromSnapshots = (): void => {
    if (!activeEnvironment) {
      return
    }
    for (const snapshot of readStatusSnapshots()) {
      applyStatusSnapshot(snapshot)
    }
  }

  const onEnvironmentChange = (nextEnvironment: WebDocumentTitleEnvironment | null): void => {
    const pairingChanged = !isSameEnvironmentPairing(activeEnvironment, nextEnvironment)
    activeEnvironment = nextEnvironment
    if (pairingChanged) {
      serverHostLabelOverride = undefined
      serverConfiguredMachineName = undefined
      runtimeStatusMachineName = undefined
      seedStatusFromSnapshots()
    }
    syncDocumentTitle()
  }

  const onHostSettings = (
    environment: WebDocumentTitleEnvironment,
    hostSettings: WebDocumentTitleHostSettings
  ): void => {
    if (!isSameEnvironmentPairing(activeEnvironment, environment)) {
      return
    }
    if ('hostSettingOverrides' in hostSettings) {
      serverHostLabelOverride = getHostSettingOverride(
        { hostSettingOverrides: hostSettings.hostSettingOverrides },
        LOCAL_EXECUTION_HOST_ID,
        'displayLabel'
      )
    }
    if ('machineName' in hostSettings) {
      serverConfiguredMachineName = normalizeLabel(hostSettings.machineName)
    }
    syncDocumentTitle()
  }

  const onLocalSettings = (settings: WebDocumentTitleLocalSettings): void => {
    localHostOverrides = settings.hostSettingOverrides
    syncDocumentTitle()
  }

  registerWebDocumentTitleObservers({
    onEnvironmentChange,
    onHostSettings,
    onLocalSettings
  })
  const unsubscribeStatus = subscribeStatus(applyStatusSnapshot)
  seedStatusFromSnapshots()
  syncDocumentTitle()

  return () => {
    unsubscribeStatus()
    registerWebDocumentTitleObservers(null)
  }
}
