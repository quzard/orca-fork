// fork: F058 Remote Orca Servers WebSocket proxy hook registry.
// Browser-safe thin registry (import type only): remote-runtime-connect-bound.ts is reachable from the renderer.
// Unregistered: remoteRuntimeProxyConnectOptions returns {} and settings notification is a no-op.
import type { Agent } from 'node:http'
import type { NetworkProxySettings } from '../network/network-proxy'

export type RemoteRuntimeProxyAgentSelector = (endpoint: string) => Agent | undefined
export type RemoteRuntimeProxySettingsChangeHandler = (
  before?: NetworkProxySettings,
  after?: NetworkProxySettings
) => void

let registeredSelector: RemoteRuntimeProxyAgentSelector | null = null
let registeredSelectorKind: 'none' | 'cli-env' | 'main' = 'none'
let settingsChangeHandler: RemoteRuntimeProxySettingsChangeHandler | null = null

export function registerRemoteRuntimeProxyAgentSelector(
  selector: RemoteRuntimeProxyAgentSelector | null
): void {
  registeredSelector = selector
  registeredSelectorKind = selector ? 'main' : 'none'
}

export function hasMainRemoteRuntimeProxyAgentSelector(): boolean {
  return registeredSelectorKind === 'main'
}

export function registerCliRemoteRuntimeProxyAgentSelector(
  selector: RemoteRuntimeProxyAgentSelector
): void {
  if (registeredSelectorKind === 'main') {
    return
  }
  registeredSelector = selector
  registeredSelectorKind = 'cli-env'
}

export function registerRemoteRuntimeProxySettingsChangeHandler(
  handler: RemoteRuntimeProxySettingsChangeHandler | null
): void {
  settingsChangeHandler = handler
}

export function hasRemoteRuntimeProxySettingsChangeHandler(): boolean {
  return settingsChangeHandler !== null
}

export function remoteRuntimeProxyConnectOptions(endpoint: string): { agent?: Agent } {
  if (!registeredSelector) {
    return {}
  }
  const agent = registeredSelector(endpoint)
  return agent ? { agent } : {}
}

export function notifyRemoteRuntimeProxySettingsChanged(
  before?: NetworkProxySettings,
  after?: NetworkProxySettings
): void {
  settingsChangeHandler?.(before, after)
}
