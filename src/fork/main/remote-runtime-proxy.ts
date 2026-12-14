import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import {
  createRemoteRuntimeAgentSelector,
  type RemoteRuntimeRoutedWebSocketAgent
} from '../../shared/fork-hooks/node/remote-runtime-proxy-agent'
import {
  isAlwaysBypassedLoopbackHost,
  matchesRemoteRuntimeBypassRules,
  parseRemoteRuntimeProxyUrl,
  resolveEnvProxyRouteForRemoteRuntime,
  type RemoteRuntimeProxyResolver,
  type RemoteRuntimeWebSocketRoute
} from '../../shared/fork-hooks/node/remote-runtime-proxy-rules'
import {
  hasRemoteRuntimeProxySettingsChangeHandler,
  registerRemoteRuntimeProxyAgentSelector,
  registerRemoteRuntimeProxySettingsChangeHandler
} from '../../shared/fork-hooks/remote-runtime-proxy'
import {
  normalizeProxyBypassRules,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../main/browser/network/execution-routes/browser-network-proxy-settings-source'
import type { ProxySession } from '../../main/network/electron-default-proxy-session'
import { onProxySessionReadinessChanged } from '../../main/network/proxy-session-readiness-listeners'
import { isProxySessionPinnedOverride } from '../../main/network/proxy-settings'
import {
  coalescedProxySessionReadiness,
  coalescedResolveProxy,
  invalidateSystemProxyLookupCache,
  safeDefaultProxySession
} from '../../main/network/system-proxy-lookup-cache'

export const REMOTE_RUNTIME_PROXY_ROUTE_CACHE_MS = 10_000
export const DEFAULT_REMOTE_RUNTIME_SYSTEM_PROXY_TIMEOUT_MS = 3_000
const MAX_CACHED_ORIGINS = 32
const FORBIDDEN_PAC_AUTHORITY_CHARS = /[@/?#\\]/
const PAC_SCHEME_TO_PROTOCOL: Readonly<Record<string, 'http:' | 'https:' | 'socks5:'>> = {
  PROXY: 'http:',
  HTTP: 'http:',
  HTTPS: 'https:',
  SOCKS5: 'socks5:',
  SOCKS: 'socks5:'
}

function parsePacDirective(directive: string, authority: string): URL | null {
  const protocol = PAC_SCHEME_TO_PROTOCOL[directive]
  if (!protocol || !authority || FORBIDDEN_PAC_AUTHORITY_CHARS.test(authority)) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(`${protocol}//${authority}`)
  } catch {
    return null
  }
  if (
    parsed.protocol !== protocol ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== '' && parsed.pathname !== '/') ||
    parsed.search ||
    parsed.hash ||
    !parsed.hostname ||
    parsed.port === '0'
  ) {
    return null
  }
  return parseRemoteRuntimeProxyUrl(parsed.toString())
}

/** Parse Chromium's PAC string for Remote Orca Servers: supports HTTP(S) and SOCKS5/SOCKS entries. */
export function parseSystemProxyPacForRemoteRuntime(pacResult: string): URL | null {
  for (const rawEntry of pacResult.split(';')) {
    const entry = rawEntry.trim()
    if (!entry) {
      continue
    }
    const parts = entry.split(/\s+/)
    const directive = parts[0]?.toUpperCase()
    if (directive === 'DIRECT') {
      if (parts.length === 1) {
        return null
      }
      continue
    }
    if (!directive || parts.length !== 2) {
      continue
    }
    const parsed = parsePacDirective(directive, parts[1]!)
    if (parsed) {
      return parsed
    }
  }
  return null
}

async function awaitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (timeoutMs <= 0) {
    return { ok: false }
  }
  try {
    const value = await sharedPromiseSettlementWaiters(promise).wait({
      timeoutMs,
      deferSettled: true
    })
    return { ok: true, value }
  } catch {
    return { ok: false }
  }
}

async function lookupSystemProxyForRemoteRuntime(
  target: URL,
  proxySession: ProxySession,
  resolveTimeoutMs: number
): Promise<RemoteRuntimeWebSocketRoute | null> {
  const deadline = Date.now() + resolveTimeoutMs
  const readiness = coalescedProxySessionReadiness(proxySession)
  if (readiness !== true) {
    if (readiness === false) {
      return null
    }
    const settled = await awaitBounded(readiness, deadline - Date.now())
    if (!settled.ok || !settled.value) {
      return null
    }
  }
  if (isProxySessionPinnedOverride(proxySession)) {
    return null
  }
  const httpTarget = new URL(target.href)
  httpTarget.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  const resolved = await awaitBounded(
    coalescedResolveProxy(proxySession, httpTarget.href),
    deadline - Date.now()
  )
  if (!resolved.ok || typeof resolved.value !== 'string') {
    return null
  }
  const proxy = parseSystemProxyPacForRemoteRuntime(resolved.value)
  return proxy ? { proxy, directFallback: true } : null
}

/**
 * Precedence for Remote Orca Servers:
 * 1. Loopback (127.0.0.1 / localhost / ::1) ALWAYS bypasses proxies unconditionally.
 * 2. Settings → Advanced → Proxy URL (`httpProxyUrl` + `httpProxyBypassRules`, strict).
 * 3. OS system proxy (`ProxySession.resolveProxy`, with directFallback on proxy failure).
 * 4. Proxy environment variables (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` + `NO_PROXY`, strict).
 */
export async function lookupDesktopRemoteRuntimeProxyRoute(
  target: URL,
  options: {
    settings?: NetworkProxySettings | null
    env?: Record<string, string | undefined>
    proxySession?: ProxySession | null
    resolveTimeoutMs?: number
    platform?: NodeJS.Platform
  } = {}
): Promise<RemoteRuntimeWebSocketRoute | null> {
  if (isAlwaysBypassedLoopbackHost(target.hostname)) {
    return null
  }
  const settings = options.settings !== undefined ? options.settings : readNetworkProxySettings()
  if (settings?.httpProxyUrl?.trim()) {
    const bypassRules = normalizeProxyBypassRules(settings.httpProxyBypassRules)
    if (matchesRemoteRuntimeBypassRules(target, bypassRules, 'chromium')) {
      return null
    }
    const proxy = parseRemoteRuntimeProxyUrl(settings.httpProxyUrl)
    return proxy ? { proxy, directFallback: false } : null
  }
  const proxySession =
    options.proxySession !== undefined ? options.proxySession : safeDefaultProxySession()
  if (proxySession) {
    const systemRoute = await lookupSystemProxyForRemoteRuntime(
      target,
      proxySession,
      options.resolveTimeoutMs ?? DEFAULT_REMOTE_RUNTIME_SYSTEM_PROXY_TIMEOUT_MS
    )
    if (systemRoute) {
      return systemRoute
    }
  }
  return resolveEnvProxyRouteForRemoteRuntime(
    target,
    options.env ?? process.env,
    options.platform ?? process.platform
  )
}

function readRouteConfigFingerprint(): string {
  const settings = readNetworkProxySettings()
  const envValues = PROXY_ENVIRONMENT_KEYS.map((key) => process.env[key] ?? '')
  return JSON.stringify([
    settings?.httpProxyUrl ?? '',
    settings?.httpProxyBypassRules ?? '',
    ...envValues
  ])
}

export function createCachedRemoteRuntimeProxyRouteResolver(
  lookup: RemoteRuntimeProxyResolver = lookupDesktopRemoteRuntimeProxyRoute,
  now: () => number = Date.now
): { resolve: RemoteRuntimeProxyResolver; clear: () => void } {
  const cache = new Map<
    string,
    { config: string; at: number; route: Promise<RemoteRuntimeWebSocketRoute | null> }
  >()
  const resolve: RemoteRuntimeProxyResolver = (target) => {
    const config = readRouteConfigFingerprint()
    const cached = cache.get(target.origin)
    if (
      cached &&
      cached.config === config &&
      now() - cached.at < REMOTE_RUNTIME_PROXY_ROUTE_CACHE_MS
    ) {
      return cached.route
    }
    const route = lookup(target)
    cache.delete(target.origin)
    cache.set(target.origin, { config, at: now(), route })
    if (cache.size > MAX_CACHED_ORIGINS) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
    route.catch(() => {
      if (cache.get(target.origin)?.route === route) {
        cache.delete(target.origin)
      }
    })
    return route
  }
  return { resolve, clear: () => cache.clear() }
}

const defaultResolver = createCachedRemoteRuntimeProxyRouteResolver()
const defaultAgents = createRemoteRuntimeAgentSelector(defaultResolver.resolve)
let readinessListenerInstalled = false

export function clearRemoteRuntimeProxyCache(): void {
  defaultResolver.clear()
  defaultAgents.forgetFailedProxies()
  invalidateSystemProxyLookupCache()
}

export function selectDesktopRemoteRuntimeWebSocketAgent(
  url: string
): RemoteRuntimeRoutedWebSocketAgent {
  return defaultAgents.selectAgent(url)
}

export function registerRemoteRuntimeProxyInMain(): void {
  if (!readinessListenerInstalled) {
    readinessListenerInstalled = true
    onProxySessionReadinessChanged(() => {
      clearRemoteRuntimeProxyCache()
    })
  }
  registerRemoteRuntimeProxyAgentSelector(selectDesktopRemoteRuntimeWebSocketAgent)
  if (!hasRemoteRuntimeProxySettingsChangeHandler()) {
    registerRemoteRuntimeProxySettingsChangeHandler(clearRemoteRuntimeProxyCache)
  }
}
