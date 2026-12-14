import { Agent } from 'node:http'
import { connect as netConnect, isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import {
  formatHostForAuthority,
  invokeConnectError,
  openHttpConnectTunnel,
  parseExplicitPort,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions
} from '../../network/websocket/http-connect-tunnel'
import {
  raceFallbackTunnelAndDirect,
  REMOTE_RUNTIME_FAILED_PROXY_SKIP_MS,
  REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS
} from './remote-runtime-proxy-race'
import {
  isAlwaysBypassedLoopbackHost,
  isSocks5ProxyProtocol,
  type RemoteRuntimeProxyResolver
} from './remote-runtime-proxy-rules'
import { openSocks5Tunnel } from './remote-runtime-proxy-socks5'

export {
  REMOTE_RUNTIME_FAILED_PROXY_SKIP_MS,
  REMOTE_RUNTIME_FALLBACK_TUNNEL_BUDGET_MS,
  REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS
} from './remote-runtime-proxy-race'

const MAX_CACHED_TLS_SESSIONS = 16
type ConnectCallback = (err: Error | null, stream: Duplex) => void

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function tlsSessionKey(
  options: ConnectRequestOptions,
  host: string,
  port: number,
  servername: string
): string | null {
  if (
    options.cert !== undefined ||
    options.key !== undefined ||
    options.pfx !== undefined ||
    options.checkServerIdentity !== undefined
  ) {
    return null
  }
  const verify = options.rejectUnauthorized === false ? 'noverify' : 'verify'
  return [formatHostForAuthority(host), port, servername, verify, String(options.ca ?? '')].join(
    '\0'
  )
}

function openProxyTunnel(
  proxyUrl: URL,
  isSecure: boolean,
  targetHost: string,
  targetPort: number,
  options: ConnectRequestOptions,
  timeoutMs: number | undefined,
  callback: ConnectCallback
): () => void {
  const params = { proxyUrl, isSecure, targetHost, targetPort, options, timeoutMs }
  return isSocks5ProxyProtocol(proxyUrl.protocol)
    ? openSocks5Tunnel(params, callback)
    : openHttpConnectTunnel(params, callback)
}

export class RemoteRuntimeRoutedWebSocketAgent extends Agent {
  readonly protocol: 'http:' | 'https:'
  readonly defaultPort: 80 | 443
  private readonly resolveProxy: RemoteRuntimeProxyResolver
  private readonly tlsSessions = new Map<string, Buffer>()
  private readonly failedProxies = new Map<string, number>()
  private readonly now: () => number

  constructor(options: {
    secure: boolean
    resolveProxy: RemoteRuntimeProxyResolver
    now?: () => number
  }) {
    super({ keepAlive: false, maxSockets: Infinity })
    this.protocol = options.secure ? 'https:' : 'http:'
    this.defaultPort = options.secure ? 443 : 80
    this.resolveProxy = options.resolveProxy
    this.now = options.now ?? Date.now
  }

  forgetFailedProxies(): void {
    this.failedProxies.clear()
  }

  override createConnection(
    options: ConnectRequestOptions,
    callback?: ConnectCallback
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    const secure = this.protocol === 'https:'
    const host = unbracketHost(options.host || 'localhost')
    const port = parseExplicitPort(options.port, this.defaultPort)
    const openDirect = (): Duplex =>
      secure ? this.connectTls(options, host, port) : netConnect({ host, port })
    const dialDirect = (): void => {
      try {
        callback(null, openDirect())
      } catch (error) {
        invokeConnectError(callback, asError(error))
      }
    }
    if (isAlwaysBypassedLoopbackHost(host)) {
      dialDirect()
      return undefined
    }
    let target: URL
    try {
      target = new URL(`${secure ? 'wss' : 'ws'}://${formatHostForAuthority(host)}:${port}`)
    } catch (error) {
      invokeConnectError(callback, asError(error))
      return undefined
    }
    void this.resolveProxy(target).then(
      (route) => {
        if (!route) {
          dialDirect()
          return
        }
        if (!route.directFallback) {
          openProxyTunnel(route.proxy, secure, host, port, options, options.timeout, callback)
          return
        }
        const proxyKey = `${route.proxy.protocol}//${route.proxy.host}`
        raceFallbackTunnelAndDirect({
          secure,
          recentlyFailed: this.recentlyFailed(proxyKey),
          startTunnelDial: (tunnelCb) =>
            openProxyTunnel(
              route.proxy,
              secure,
              host,
              port,
              options,
              REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS,
              tunnelCb
            ),
          openDirect,
          markDirectWon: () => this.failedProxies.set(proxyKey, this.now()),
          clearFailedProxy: () => this.failedProxies.delete(proxyKey),
          callback
        })
      },
      (error: unknown) => invokeConnectError(callback, asError(error))
    )
    return undefined
  }

  private recentlyFailed(proxyKey: string): boolean {
    const failedAt = this.failedProxies.get(proxyKey)
    if (failedAt === undefined) {
      return false
    }
    if (this.now() - failedAt < REMOTE_RUNTIME_FAILED_PROXY_SKIP_MS) {
      return true
    }
    this.failedProxies.delete(proxyKey)
    return false
  }

  private connectTls(options: ConnectRequestOptions, host: string, port: number): Duplex {
    const servername =
      typeof options.servername === 'string' && options.servername.length > 0
        ? options.servername
        : host
    const sessionKey = tlsSessionKey(options, host, port, servername)
    const session = sessionKey === null ? undefined : this.tlsSessions.get(sessionKey)
    const socket = tlsConnect({
      host,
      port,
      servername: isIP(servername) ? '' : servername,
      ...targetTlsOptions(options),
      ...(session ? { session } : {})
    })
    if (sessionKey === null) {
      return socket
    }
    socket.on('session', (next: Buffer) => {
      this.tlsSessions.delete(sessionKey)
      this.tlsSessions.set(sessionKey, next)
      if (this.tlsSessions.size > MAX_CACHED_TLS_SESSIONS) {
        const oldest = this.tlsSessions.keys().next().value
        if (oldest !== undefined) {
          this.tlsSessions.delete(oldest)
        }
      }
    })
    socket.once('error', () => this.tlsSessions.delete(sessionKey))
    return socket
  }
}

export function createRemoteRuntimeAgentSelector(resolveProxy: RemoteRuntimeProxyResolver): {
  selectAgent: (url: string) => RemoteRuntimeRoutedWebSocketAgent
  forgetFailedProxies: () => void
} {
  const secure = new RemoteRuntimeRoutedWebSocketAgent({ secure: true, resolveProxy })
  const plain = new RemoteRuntimeRoutedWebSocketAgent({ secure: false, resolveProxy })
  return {
    selectAgent: (url) => (/^wss:/i.test(url) ? secure : plain),
    forgetFailedProxies: () => {
      secure.forgetFailedProxies()
      plain.forgetFailedProxies()
    }
  }
}
