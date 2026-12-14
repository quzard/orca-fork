import { isIP } from 'node:net'

export const SOCKS_VERSION = 0x05
export const SOCKS_AUTH_NONE = 0x00
export const SOCKS_AUTH_USERPASS = 0x02
export const SOCKS_AUTH_SUBNEG_VERSION = 0x01
const SOCKS_CMD_CONNECT = 0x01
const SOCKS_ATYP_IPV4 = 0x01
const SOCKS_ATYP_DOMAIN = 0x03
const SOCKS_ATYP_IPV6 = 0x04

export const SOCKS5_REPLY_REASONS: Readonly<Record<number, string>> = {
  0x01: 'general SOCKS server failure',
  0x02: 'connection not allowed by ruleset',
  0x03: 'network unreachable',
  0x04: 'host unreachable',
  0x05: 'connection refused',
  0x06: 'TTL expired',
  0x07: 'command not supported',
  0x08: 'address type not supported'
}

function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function encodeIpv6Bytes(host: string): Uint8Array | null {
  const zoneIndex = host.indexOf('%')
  let normalized = (zoneIndex === -1 ? host : host.slice(0, zoneIndex)).toLowerCase()
  if (normalized.split('::').length > 2) {
    return null
  }
  const lastColon = normalized.lastIndexOf(':')
  const tail = lastColon === -1 ? normalized : normalized.slice(lastColon + 1)
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) {
      return null
    }
    const octets = tail.split('.').map(Number)
    const high = ((octets[0]! << 8) | octets[1]!).toString(16)
    const low = ((octets[2]! << 8) | octets[3]!).toString(16)
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`
  }
  const halves = normalized.split('::')
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (halves.length === 2 ? missing < 1 : left.length !== 8) {
    return null
  }
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) {
    return null
  }
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i += 1) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i]!)) {
      return null
    }
    const value = Number.parseInt(groups[i]!, 16)
    bytes[i * 2] = (value >>> 8) & 0xff
    bytes[i * 2 + 1] = value & 0xff
  }
  return bytes
}

export function encodeSocks5ConnectRequest(targetHost: string, targetPort: number): Buffer | null {
  const family = isIP(targetHost)
  let addressBytes: Uint8Array
  let atyp: number
  if (family === 4) {
    atyp = SOCKS_ATYP_IPV4
    addressBytes = Uint8Array.from(targetHost.split('.').map(Number))
  } else if (family === 6) {
    const ipv6 = encodeIpv6Bytes(targetHost)
    if (!ipv6) {
      return null
    }
    atyp = SOCKS_ATYP_IPV6
    addressBytes = ipv6
  } else {
    const hostBytes = Buffer.from(targetHost, 'utf8')
    if (hostBytes.length === 0 || hostBytes.length > 255) {
      return null
    }
    atyp = SOCKS_ATYP_DOMAIN
    addressBytes = Buffer.concat([Buffer.from([hostBytes.length]), hostBytes])
  }
  return Buffer.concat([
    Buffer.from([SOCKS_VERSION, SOCKS_CMD_CONNECT, 0x00, atyp]),
    addressBytes,
    Buffer.from([(targetPort >>> 8) & 0xff, targetPort & 0xff])
  ])
}

export function buildSocks5AuthRequest(
  proxyUrl: URL
): { ok: true; request: Buffer | null } | { ok: false } {
  if (!proxyUrl.username && !proxyUrl.password) {
    return { ok: true, request: null }
  }
  const user = Buffer.from(decodeCredential(proxyUrl.username), 'utf8')
  const pass = Buffer.from(decodeCredential(proxyUrl.password), 'utf8')
  if (user.length > 255 || pass.length > 255) {
    return { ok: false }
  }
  return {
    ok: true,
    request: Buffer.concat([
      Buffer.from([SOCKS_AUTH_SUBNEG_VERSION, user.length]),
      user,
      Buffer.from([pass.length]),
      pass
    ])
  }
}

export function socks5ReplyLength(buffer: Buffer): number | null {
  if (buffer.length < 4) {
    return null
  }
  const atyp = buffer[3]
  if (atyp === SOCKS_ATYP_IPV4) {
    return buffer.length >= 10 ? 10 : null
  }
  if (atyp === SOCKS_ATYP_DOMAIN) {
    return buffer.length >= 5 && buffer.length >= 7 + buffer[4]! ? 7 + buffer[4]! : null
  }
  if (atyp === SOCKS_ATYP_IPV6) {
    return buffer.length >= 22 ? 22 : null
  }
  return -1
}
