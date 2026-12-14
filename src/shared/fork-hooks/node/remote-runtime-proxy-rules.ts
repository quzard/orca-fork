import { BlockList, isIP } from 'node:net'
import { normalizeNoProxyRules, withDefaultHttpProxyScheme } from '../../network/network-proxy'
import { matchesProxyBypassRules } from '../../network/proxy-bypass-rules'
import {
  isValidPort,
  parseExplicitPort,
  unbracketHost
} from '../../network/websocket/http-connect-tunnel'

export type RemoteRuntimeWebSocketRoute = { proxy: URL; directFallback: boolean }
export type RemoteRuntimeProxyResolver = (
  target: URL
) => Promise<RemoteRuntimeWebSocketRoute | null>

const SUPPORTED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks5:', 'socks5h:'])
const ALLOWED_TARGET_PROTOCOLS = new Set(['ws:', 'wss:'])
const SECURE_ENV_KEYS = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const PLAIN_ENV_KEYS = ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const NO_PROXY_ENV_KEYS = ['no_proxy', 'NO_PROXY'] as const
const RULE_SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i
const LOOPBACK_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'localhost6',
  'localhost6.localdomain6',
  'ip6-localhost',
  'ip6-loopback'
])
const LOOPBACK_ADDRESSES = new BlockList()
LOOPBACK_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK_ADDRESSES.addAddress('::1', 'ipv6')
LOOPBACK_ADDRESSES.addSubnet('::ffff:127.0.0.0', 104, 'ipv6')

export function isAlwaysBypassedLoopbackHost(hostname: string): boolean {
  const lower = unbracketHost(hostname.trim().toLowerCase())
  const normalized = lower.endsWith('.') ? lower.slice(0, -1) : lower
  if (!normalized) {
    return false
  }
  const family = isIP(normalized)
  if (family !== 0) {
    return LOOPBACK_ADDRESSES.check(normalized, family === 4 ? 'ipv4' : 'ipv6')
  }
  return LOOPBACK_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')
}

export function isAlwaysBypassedLoopbackEndpoint(endpoint: string): boolean {
  try {
    return isAlwaysBypassedLoopbackHost(new URL(endpoint).hostname)
  } catch {
    return false
  }
}

export function isSocks5ProxyProtocol(protocol: string): boolean {
  return protocol === 'socks5:' || protocol === 'socks5h:' || protocol === 'socks:'
}

function defaultProxyPort(protocol: string): number {
  if (protocol === 'https:') {
    return 443
  }
  return isSocks5ProxyProtocol(protocol) ? 1080 : 80
}

export function parseRemoteRuntimeProxyUrl(rawProxy: string | null | undefined): URL | null {
  const trimmed = typeof rawProxy === 'string' ? rawProxy.trim() : ''
  if (!trimmed || trimmed.length > 2048) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(withDefaultHttpProxyScheme(trimmed))
  } catch {
    return null
  }
  if (!SUPPORTED_PROXY_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    return null
  }
  const port = parseExplicitPort(parsed.port, defaultProxyPort(parsed.protocol))
  return isValidPort(port) ? parsed : null
}

function compatibleSchemes(targetProtocol: string): ReadonlySet<string> {
  return targetProtocol === 'wss:' ? new Set(['wss', 'https']) : new Set(['ws', 'http'])
}

export function matchesRemoteRuntimeBypassRules(
  target: URL,
  normalizedRules: string,
  style: 'chromium' | 'no-proxy'
): boolean {
  if (isAlwaysBypassedLoopbackHost(target.hostname)) {
    return true
  }
  const schemes = compatibleSchemes(target.protocol)
  const applicable = normalizedRules
    .split(';')
    .map((rule) => rule.trim())
    .filter((rule) => {
      if (!rule) {
        return false
      }
      const schemeMatch = RULE_SCHEME_RE.exec(rule)
      return !schemeMatch || schemes.has(schemeMatch[1]!.toLowerCase())
    })
    .join(';')
  const isSecure = target.protocol === 'wss:'
  const host = unbracketHost(target.hostname)
  const port = parseExplicitPort(target.port, isSecure ? 443 : 80)
  return matchesProxyBypassRules({ host, port }, applicable, style)
}

function readEnvValue(
  env: Record<string, string | undefined>,
  keys: readonly string[],
  platform: NodeJS.Platform
): string | null {
  for (const key of keys) {
    const direct = env[key]?.trim()
    if (direct) {
      return direct
    }
    if (platform === 'win32') {
      const lower = key.toLowerCase()
      for (const [envKey, value] of Object.entries(env)) {
        if (envKey.toLowerCase() === lower && value?.trim()) {
          return value.trim()
        }
      }
    }
  }
  return null
}

export function resolveEnvProxyRouteForRemoteRuntime(
  target: URL,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform
): RemoteRuntimeWebSocketRoute | null {
  if (
    !ALLOWED_TARGET_PROTOCOLS.has(target.protocol) ||
    isAlwaysBypassedLoopbackHost(target.hostname)
  ) {
    return null
  }
  const keys = target.protocol === 'wss:' ? SECURE_ENV_KEYS : PLAIN_ENV_KEYS
  const rawProxy = readEnvValue(env, keys, platform)
  const proxy = rawProxy ? parseRemoteRuntimeProxyUrl(rawProxy) : null
  if (!proxy) {
    return null
  }
  const rawNoProxy = readEnvValue(env, NO_PROXY_ENV_KEYS, platform) ?? ''
  if (matchesRemoteRuntimeBypassRules(target, normalizeNoProxyRules(rawNoProxy), 'no-proxy')) {
    return null
  }
  return { proxy, directFallback: false }
}
