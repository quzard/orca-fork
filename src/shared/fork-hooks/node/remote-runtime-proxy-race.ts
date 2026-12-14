import type { Duplex } from 'node:stream'
import { invokeConnectError } from '../../network/websocket/http-connect-tunnel'
import { unrefTimer } from '../../timers/unref-timer'

export const REMOTE_RUNTIME_FALLBACK_TUNNEL_BUDGET_MS = 3_000
export const REMOTE_RUNTIME_FAILED_PROXY_SKIP_MS = 5 * 60_000
export const REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS = 15_000

export type FallbackRaceCallback = (err: Error | null, stream: Duplex) => void

export function raceFallbackTunnelAndDirect(params: {
  secure: boolean
  recentlyFailed: boolean
  startTunnelDial: (callback: FallbackRaceCallback) => () => void
  openDirect: () => Duplex
  markDirectWon: () => void
  clearFailedProxy: () => void
  callback: FallbackRaceCallback
}): void {
  const { secure, startTunnelDial, openDirect, markDirectWon, clearFailedProxy, callback } = params
  const readyEvent = secure ? 'secureConnect' : 'connect'
  let done = false
  let tunnelState: 'idle' | 'trying' | 'failed' = 'idle'
  let directState: 'idle' | 'trying' | 'failed' = 'idle'
  let lastError = new Error('Remote runtime WebSocket route failed')
  let tunnelSocket: Duplex | null = null
  let directSocket: Duplex | null = null
  let cancelTunnel: (() => void) | null = null
  const timers: ReturnType<typeof setTimeout>[] = []

  const later = (ms: number, run: () => void): void => {
    const timer = setTimeout(run, ms)
    unrefTimer(timer)
    timers.push(timer)
  }
  const clearTimers = (): void => {
    for (const timer of timers) {
      clearTimeout(timer)
    }
    timers.length = 0
  }
  const finish = (winner: 'tunnel' | 'direct', stream: Duplex): void => {
    done = true
    clearTimers()
    if (winner === 'direct') {
      markDirectWon()
      tunnelSocket?.destroy()
      cancelTunnel?.()
    } else {
      clearFailedProxy()
      directSocket?.destroy()
    }
    callback(null, stream)
  }
  const failIfBothFailed = (): void => {
    if (!done && tunnelState === 'failed' && directState === 'failed') {
      done = true
      clearTimers()
      invokeConnectError(callback, lastError)
    }
  }
  const whenReady = (socket: Duplex, onReady: () => void, onFail: (error: Error) => void): void => {
    const ready = (): void => {
      socket.off('error', failed)
      if (done) {
        socket.destroy()
        return
      }
      onReady()
    }
    const failed = (error: Error): void => {
      socket.off(readyEvent, ready)
      socket.destroy()
      onFail(error)
    }
    socket.once(readyEvent, ready)
    socket.once('error', failed)
  }
  const tunnelFailed = (error: Error): void => {
    if (tunnelState === 'failed') {
      return
    }
    tunnelState = 'failed'
    lastError = error
    tunnelSocket?.destroy()
    cancelTunnel?.()
    if (directState === 'idle') {
      startDirect()
    }
    failIfBothFailed()
  }
  const directFailed = (error: Error): void => {
    directState = 'failed'
    lastError = error
    clearFailedProxy()
    if (tunnelState === 'idle') {
      startTunnel()
    }
    failIfBothFailed()
  }
  const startDirect = (): void => {
    if (done || directState !== 'idle') {
      return
    }
    directState = 'trying'
    let socket: Duplex
    try {
      socket = openDirect()
    } catch (error) {
      directFailed(error instanceof Error ? error : new Error(String(error)))
      return
    }
    directSocket = socket
    later(REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS, () => {
      if (!done && directState === 'trying') {
        socket.destroy()
        directFailed(
          new Error(`Direct dial not ready after ${REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS}ms`)
        )
      }
    })
    whenReady(socket, () => finish('direct', socket), directFailed)
  }
  const startTunnel = (): void => {
    if (done || tunnelState !== 'idle') {
      return
    }
    tunnelState = 'trying'
    later(REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS, () =>
      tunnelFailed(
        new Error(`Proxy tunnel not ready after ${REMOTE_RUNTIME_FALLBACK_TUNNEL_MAX_MS}ms`)
      )
    )
    cancelTunnel = startTunnelDial((error, stream) => {
      if (done || tunnelState === 'failed') {
        stream.destroy()
        return
      }
      if (error) {
        tunnelFailed(error)
        return
      }
      tunnelSocket = stream
      if (!secure) {
        finish('tunnel', stream)
        return
      }
      whenReady(stream, () => finish('tunnel', stream), tunnelFailed)
    })
    later(REMOTE_RUNTIME_FALLBACK_TUNNEL_BUDGET_MS, startDirect)
  }

  if (params.recentlyFailed) {
    startDirect()
    later(REMOTE_RUNTIME_FALLBACK_TUNNEL_BUDGET_MS, startTunnel)
  } else {
    startTunnel()
  }
}
