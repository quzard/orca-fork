import { connect as netConnect, isIP, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import {
  formatHostForAuthority,
  invokeConnectError,
  isValidPort,
  parseExplicitPort,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions
} from '../../network/websocket/http-connect-tunnel'
import { unrefTimer } from '../../timers/unref-timer'
import {
  buildSocks5AuthRequest,
  encodeSocks5ConnectRequest,
  SOCKS5_REPLY_REASONS,
  SOCKS_AUTH_NONE,
  SOCKS_AUTH_SUBNEG_VERSION,
  SOCKS_AUTH_USERPASS,
  SOCKS_VERSION,
  socks5ReplyLength
} from './remote-runtime-proxy-socks5-codec'

const DEFAULT_SOCKS5_CONNECT_TIMEOUT_MS = 15_000
const MAX_HANDSHAKE_BYTES = 512

export type Socks5TunnelParams = {
  proxyUrl: URL
  isSecure: boolean
  targetHost: string
  targetPort: number
  options: ConnectRequestOptions
  timeoutMs?: number
  signal?: AbortSignal
}

function upgradeTunnelSocket(
  socket: Socket,
  remaining: Buffer,
  isSecure: boolean,
  targetHost: string,
  options: ConnectRequestOptions,
  callback: (err: Error | null, stream: Duplex) => void
): void {
  socket.setTimeout(0)
  if (remaining.length > 0) {
    socket.unshift(remaining)
  }
  if (!isSecure) {
    callback(null, socket)
    return
  }
  const rawServername =
    typeof options.servername === 'string' && options.servername.length > 0
      ? options.servername
      : targetHost
  try {
    callback(
      null,
      tlsConnect({
        socket,
        host: targetHost,
        servername: isIP(rawServername) ? '' : rawServername,
        ...targetTlsOptions(options)
      })
    )
  } catch (error) {
    socket.destroy()
    invokeConnectError(callback, error instanceof Error ? error : new Error(String(error)))
  }
}

export function openSocks5Tunnel(
  params: Socks5TunnelParams,
  callback: (err: Error | null, stream: Duplex) => void
): () => void {
  const { proxyUrl, isSecure, targetHost, targetPort, options, signal } = params
  if (!targetHost || /[\s\r\n]/.test(targetHost) || !isValidPort(targetPort)) {
    invokeConnectError(callback, new Error('Invalid SOCKS5 proxy target'))
    return () => undefined
  }
  if (signal?.aborted) {
    invokeConnectError(callback, new Error('SOCKS5 proxy CONNECT aborted'))
    return () => undefined
  }
  const connectRequest = encodeSocks5ConnectRequest(targetHost, targetPort)
  const auth = buildSocks5AuthRequest(proxyUrl)
  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = parseExplicitPort(proxyUrl.port, 1080)
  if (!connectRequest || !auth.ok || !proxyHost || !isValidPort(proxyPort)) {
    invokeConnectError(callback, new Error('Invalid SOCKS5 proxy configuration'))
    return () => undefined
  }
  const proxyDisplay = `${formatHostForAuthority(proxyHost)}:${proxyPort}`
  const authority = `${formatHostForAuthority(targetHost)}:${targetPort}`
  const timeoutMs =
    typeof params.timeoutMs === 'number' &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? params.timeoutMs
      : DEFAULT_SOCKS5_CONNECT_TIMEOUT_MS

  let settled = false
  let phase: 'method' | 'auth' | 'connect' = 'method'
  let handshake: Buffer = Buffer.alloc(0)
  const socket: Socket = netConnect({ host: proxyHost, port: proxyPort })

  const detach = (): void => {
    socket.off('connect', onConnect)
    socket.off('data', onData)
    socket.off('error', onError)
    socket.off('close', onClose)
    socket.off('end', onEnd)
  }
  const onSignalAbort = (): void => fail(new Error('SOCKS5 proxy CONNECT aborted'))
  const fail = (error: Error): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', onSignalAbort)
    detach()
    socket.destroy()
    invokeConnectError(callback, error)
  }
  const timer = setTimeout(() => {
    fail(new Error(`SOCKS5 proxy handshake timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  unrefTimer(timer)
  signal?.addEventListener('abort', onSignalAbort, { once: true })

  const onConnect = (): void => {
    socket.write(
      auth.request
        ? Buffer.from([SOCKS_VERSION, 0x02, SOCKS_AUTH_NONE, SOCKS_AUTH_USERPASS])
        : Buffer.from([SOCKS_VERSION, 0x01, SOCKS_AUTH_NONE])
    )
  }
  const onData = (chunk: Buffer): void => {
    if (settled) {
      return
    }
    handshake = handshake.length === 0 ? chunk : Buffer.concat([handshake, chunk])
    if (handshake.length > MAX_HANDSHAKE_BYTES) {
      return fail(new Error('SOCKS5 proxy handshake exceeded maximum size'))
    }
    if (phase === 'method') {
      if (handshake.length < 2) {
        return
      }
      if (handshake[0] !== SOCKS_VERSION) {
        return fail(
          new Error(`SOCKS5 proxy ${proxyDisplay} returned invalid version ${handshake[0]}`)
        )
      }
      const method = handshake[1]
      handshake = handshake.subarray(2)
      if (method === SOCKS_AUTH_NONE) {
        phase = 'connect'
        socket.write(connectRequest)
      } else if (method === SOCKS_AUTH_USERPASS && auth.request) {
        phase = 'auth'
        socket.write(auth.request)
      } else {
        return fail(new Error(`SOCKS5 proxy ${proxyDisplay} rejected authentication method`))
      }
    }
    if (phase === 'auth') {
      if (handshake.length < 2) {
        return
      }
      if (handshake[0] !== SOCKS_AUTH_SUBNEG_VERSION || handshake[1] !== 0x00) {
        return fail(new Error(`SOCKS5 proxy ${proxyDisplay} authentication failed`))
      }
      handshake = handshake.subarray(2)
      phase = 'connect'
      socket.write(connectRequest)
    }
    if (phase === 'connect') {
      const replyLength = socks5ReplyLength(handshake)
      if (replyLength === null) {
        return
      }
      if (replyLength < 0 || handshake[0] !== SOCKS_VERSION) {
        return fail(new Error(`SOCKS5 proxy ${proxyDisplay} returned malformed CONNECT reply`))
      }
      const replyCode = handshake[1]!
      if (replyCode !== 0x00) {
        const reason = SOCKS5_REPLY_REASONS[replyCode] ?? `code ${replyCode}`
        return fail(
          new Error(`SOCKS5 proxy CONNECT to ${authority} via ${proxyDisplay} failed: ${reason}`)
        )
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onSignalAbort)
      detach()
      upgradeTunnelSocket(
        socket,
        handshake.subarray(replyLength),
        isSecure,
        targetHost,
        options,
        callback
      )
    }
  }
  const onError = (error: Error): void => fail(error)
  const onClose = (): void => fail(new Error('SOCKS5 proxy closed connection during handshake'))
  const onEnd = (): void => fail(new Error('SOCKS5 proxy ended connection during handshake'))

  socket.once('connect', onConnect)
  socket.on('data', onData)
  socket.on('error', onError)
  socket.once('close', onClose)
  socket.once('end', onEnd)
  return () => fail(new Error('SOCKS5 proxy CONNECT aborted'))
}
