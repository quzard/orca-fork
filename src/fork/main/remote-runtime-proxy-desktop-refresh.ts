// fork: F058 Electron-desktop live refresh when Settings → Advanced → Proxy URL / Bypass Rules change.
import {
  isAlwaysBypassedLoopbackEndpoint,
  matchesRemoteRuntimeBypassRules,
  parseRemoteRuntimeProxyUrl
} from '../../shared/fork-hooks/node/remote-runtime-proxy-rules'
import { registerRemoteRuntimeProxySettingsChangeHandler } from '../../shared/fork-hooks/remote-runtime-proxy'
import {
  normalizeProxyBypassRules,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import {
  requestConnections,
  sharedControlConnections
} from '../../main/ipc/runtime-environments/connections/runtime-environment-connection-caches'
import { clearRelayDialHolds } from '../../main/ipc/runtime-environments/connections/runtime-environment-relay-link'
import {
  getOwnedRuntimeEnvironmentStatusOwner,
  listRuntimeEnvironmentStatusOwnerIds
} from '../../main/ipc/runtime-environments/connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../main/ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { invalidateRuntimeEnvironmentTransport } from '../../main/ipc/runtime-environments/runtime-environments'
import { clearRemoteRuntimeProxyCache } from './remote-runtime-proxy'

function endpointFromPairingKey(pairingKey: string): string {
  const separator = pairingKey.indexOf('\0')
  return separator === -1 ? pairingKey : pairingKey.slice(0, separator)
}

export function describeEndpointSettingsProxyPolicy(
  endpoint: string,
  settings: NetworkProxySettings | null | undefined
): string {
  if (isAlwaysBypassedLoopbackEndpoint(endpoint)) {
    return 'loopback'
  }
  if (!settings?.httpProxyUrl?.trim()) {
    return 'inherit'
  }
  try {
    const parsed = new URL(endpoint)
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      const bypass = normalizeProxyBypassRules(settings.httpProxyBypassRules)
      if (matchesRemoteRuntimeBypassRules(parsed, bypass, 'chromium')) {
        return 'direct'
      }
    }
  } catch {
    // Non-ws endpoints (e.g. orca-relay://) still follow httpProxyUrl changes.
  }
  const proxy = parseRemoteRuntimeProxyUrl(settings.httpProxyUrl)
  return proxy ? proxy.href : 'invalid'
}

export function shouldReconnectReadyEndpointOnProxyChange(
  endpoint: string,
  before?: NetworkProxySettings,
  after?: NetworkProxySettings
): boolean {
  if (isAlwaysBypassedLoopbackEndpoint(endpoint)) {
    return false
  }
  if (!before || !after) {
    return true
  }
  return (
    describeEndpointSettingsProxyPolicy(endpoint, before) !==
    describeEndpointSettingsProxyPolicy(endpoint, after)
  )
}

export type DesktopProxyRefreshDeps = {
  clearCache: () => void
  clearRelayHolds: () => void
  requestConnections: ReadonlyMap<string, { pairingKey: string; connection: { close: () => void } }>
  sharedControlConnections: ReadonlyMap<
    string,
    {
      pairingKey: string
      connection: { isReady: () => boolean; reconnectNow: () => void; retryNow: () => boolean }
    }
  >
  listStatusOwnerIds: () => Iterable<string>
  getStatusOwner: (id: string) =>
    | {
        read: () => { retired?: boolean; verification: string }
        refresh: (options: { reconnect: true }) => Promise<unknown>
      }
    | undefined
  isManuallyDisconnected: (id: string) => boolean
  invalidateTransport: (id: string) => Promise<void>
}

const DEFAULT_DEPS: DesktopProxyRefreshDeps = {
  clearCache: clearRemoteRuntimeProxyCache,
  clearRelayHolds: () => clearRelayDialHolds(),
  requestConnections,
  sharedControlConnections,
  listStatusOwnerIds: listRuntimeEnvironmentStatusOwnerIds,
  getStatusOwner: getOwnedRuntimeEnvironmentStatusOwner,
  isManuallyDisconnected: isRuntimeEnvironmentManuallyDisconnected,
  invalidateTransport: invalidateRuntimeEnvironmentTransport
}

export function refreshDesktopRemoteRuntimeConnectionsForProxyChange(
  before?: NetworkProxySettings,
  after?: NetworkProxySettings,
  deps: DesktopProxyRefreshDeps = DEFAULT_DEPS
): void {
  deps.clearCache()
  deps.clearRelayHolds()

  for (const cached of deps.requestConnections.values()) {
    const endpoint = endpointFromPairingKey(cached.pairingKey)
    if (!isAlwaysBypassedLoopbackEndpoint(endpoint)) {
      cached.connection.close()
    }
  }

  const touched = new Set<string>()
  for (const [environmentId, cached] of deps.sharedControlConnections) {
    const endpoint = endpointFromPairingKey(cached.pairingKey)
    if (isAlwaysBypassedLoopbackEndpoint(endpoint)) {
      continue
    }
    if (!cached.connection.isReady()) {
      cached.connection.reconnectNow()
      cached.connection.retryNow()
      touched.add(environmentId)
    } else if (shouldReconnectReadyEndpointOnProxyChange(endpoint, before, after)) {
      touched.add(environmentId)
      void deps.invalidateTransport(environmentId)
    }
  }

  for (const environmentId of deps.listStatusOwnerIds()) {
    if (touched.has(environmentId) || deps.isManuallyDisconnected(environmentId)) {
      continue
    }
    const cachedKey =
      deps.sharedControlConnections.get(environmentId)?.pairingKey ??
      deps.requestConnections.get(environmentId)?.pairingKey
    if (cachedKey && isAlwaysBypassedLoopbackEndpoint(endpointFromPairingKey(cachedKey))) {
      continue
    }
    const owner = deps.getStatusOwner(environmentId)
    const snapshot = owner?.read()
    if (owner && snapshot && !snapshot.retired && snapshot.verification === 'unavailable') {
      void owner.refresh({ reconnect: true })
    }
  }
}

export function registerRemoteRuntimeProxyDesktopRefresh(): void {
  registerRemoteRuntimeProxySettingsChangeHandler((before, after) => {
    refreshDesktopRemoteRuntimeConnectionsForProxyChange(before, after)
  })
}
