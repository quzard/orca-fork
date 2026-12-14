// fork: F058 Remote Orca Servers WebSocket proxy hook registry.
// Unregistered: remoteRuntimeProxyConnectOptions returns {} and settings notification is a no-op.
import type { Agent } from 'node:http'
import type { NetworkProxySettings } from '../network/network-proxy'
import { createRemoteRuntimeAgentSelector } from './remote-runtime-proxy-agent'
import { resolveEnvProxyRouteForRemoteRuntime } from './remote-runtime-proxy-rules'

export type RemoteRuntimeProxyAgentSelector = (endpoint: string) => Agent | undefined
export type RemoteRuntimeProxySettingsChangeHandler = (
  before?: NetworkProxySettings,
  after?: NetworkProxySettings
) => void

let registeredSelector: RemoteRuntimeProxyAgentSelector | null = null
let registeredSelectorKind: 'none' | 'cli-env' | 'main' = 'none'
let cliEnvSelector: RemoteRuntimeProxyAgentSelector | null = null
let settingsChangeHandler: RemoteRuntimeProxySettingsChangeHandler | null = null

export function registerRemoteRuntimeProxyAgentSelector(
  selector: RemoteRuntimeProxyAgentSelector | null
): void {
  registeredSelector = selector
  registeredSelectorKind = selector ? 'main' : 'none'
}

export function registerRemoteRuntimeProxySettingsChangeHandler(
  handler: RemoteRuntimeProxySettingsChangeHandler | null
): void {
  settingsChangeHandler = handler
}

export function hasRemoteRuntimeProxySettingsChangeHandler(): boolean {
  return settingsChangeHandler !== null
}

/** CLI runs without src/fork registration; install env-based HTTP(S)+SOCKS5 routing on first remote dial. */
export function ensureCliRemoteRuntimeProxy(): void {
  if (registeredSelectorKind === 'main') {
    return
  }
  cliEnvSelector ??= createRemoteRuntimeAgentSelector(async (target) =>
    resolveEnvProxyRouteForRemoteRuntime(target)
  ).selectAgent
  registeredSelector = cliEnvSelector
  registeredSelectorKind = 'cli-env'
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
