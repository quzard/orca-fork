import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../../main/browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver } from '../../main/network/electron-default-proxy-session'
import {
  verifyAndAddRuntimeEnvironmentFromPairingCode,
  verifyAndRepairRuntimeEnvironmentFromPairingCode
} from '../../main/ipc/runtime-environments/pairing/runtime-environment-pairing-verification'
import {
  closeAdmittedEnvironmentStore,
  environmentStoreRunsInline,
  useInlineEnvironmentStoreForCli
} from '../../shared/remote-runtime/host-store/runtime-environment-store-execution'
import {
  notifyRemoteRuntimeProxySettingsChanged,
  registerRemoteRuntimeProxyAgentSelector,
  registerRemoteRuntimeProxySettingsChangeHandler
} from '../../shared/fork-hooks/remote-runtime-proxy'
import { startConnectProxy } from '../../shared/network/websocket/connect-proxy.test-fixture'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { remoteRuntimeConnectOptions } from '../../shared/remote-runtime/remote-runtime-connect-bound'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { RemoteRuntimeRequestConnection } from '../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from '../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import {
  clearRemoteRuntimeProxyCache,
  registerRemoteRuntimeProxyInMain
} from './remote-runtime-proxy'
import {
  startLocalSocks5Proxy,
  startPairedE2eeRuntimeServer,
  startTlsWsEchoServer
} from './remote-runtime-proxy-test-fixtures'

const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

type CliWebsocketTransport = {
  sendWebSocketRequest: <TResult>(
    connection: PairedRuntimeConnection,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<{ ok: boolean; result?: TResult }>
}

type CliPairingExchange = {
  probeCliPairingCode: (
    pairingCode: string
  ) => Promise<{ runtimeId: string; capabilities: readonly string[] | undefined } | null>
}

async function loadCliWebsocketTransport(): Promise<CliWebsocketTransport & CliPairingExchange> {
  // Loaded dynamically via runtime path so tsconfig.node.json does not pull src/cli into the node project.
  const load = (path: string): Promise<unknown> => import(/* @vite-ignore */ `../../cli/${path}`)
  const [transport, exchange] = await Promise.all([
    load('runtime/connection/websocket-transport.ts'),
    load('runtime/pairing/environment-pairing-exchange.ts')
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real CLI modules; assertions below verify sendWebSocketRequest and probeCliPairingCode behavior.
  return {
    ...(transport as CliWebsocketTransport),
    ...(exchange as CliPairingExchange)
  }
}

function waitForEcho(ws: WebSocket, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () => ws.send(payload))
    ws.once('message', (raw) => resolve(raw.toString()))
  })
}

describe('F058 real local proxy E2E (no TUN): HTTP CONNECT & SOCKS5 -> ws:// and wss://', () => {
  const cleanups: (() => Promise<void>)[] = []

  beforeAll(() => {
    if (!environmentStoreRunsInline()) {
      useInlineEnvironmentStoreForCli()
    }
  })

  beforeEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
    clearRemoteRuntimeProxyCache()
    registerRemoteRuntimeProxyInMain()
  })

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
    await closeAdmittedEnvironmentStore()
    vi.unstubAllEnvs()
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
    registerRemoteRuntimeProxyAgentSelector(null)
    registerRemoteRuntimeProxySettingsChangeHandler(null)
    clearRemoteRuntimeProxyCache()
  })

  it('tunnels pairing verification, persistent RPC, and subscription streams for ws://orca.home.arpa:6768 & Fake-IP through a real HTTP CONNECT proxy', async () => {
    const runtimeServer = await startPairedE2eeRuntimeServer()
    cleanups.push(runtimeServer.close)
    const httpProxy = await startConnectProxy({ forwardPort: runtimeServer.port })
    cleanups.push(httpProxy.close)

    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: `http://alice%40corp:s3cr%3At@127.0.0.1:${httpProxy.port}`
    }))

    // 1. Add Server & Repair pairing verification probes to ws://orca.home.arpa:6768/rpc
    const userDataDir = mkdtempSync(join(tmpdir(), 'orca-f058-'))
    cleanups.push(async () => rmSync(userDataDir, { recursive: true, force: true }))
    const verified = await verifyAndAddRuntimeEnvironmentFromPairingCode(userDataDir, {
      name: 'Home Server',
      pairingCode: runtimeServer.pairingCodeFor('ws://orca.home.arpa:6768/rpc')
    })
    expect(verified.ok).toBe(true)
    expect(httpProxy.connects[0]).toEqual({
      url: 'orca.home.arpa:6768',
      host: 'orca.home.arpa:6768',
      proxyAuthorization: `Basic ${Buffer.from('alice@corp:s3cr:t').toString('base64')}`
    })
    const repaired = await verifyAndRepairRuntimeEnvironmentFromPairingCode(userDataDir, {
      selector: 'Home Server',
      pairingCode: runtimeServer.pairingCodeFor('ws://orca.home.arpa:6768/rpc')
    })
    expect(repaired.ok).toBe(true)
    expect(httpProxy.connects[1]?.url).toBe('orca.home.arpa:6768')

    // 2. Persistent RemoteRuntimeRequestConnection to Clash Fake-IP ws://198.19.0.28:6768/rpc
    const persistent = new RemoteRuntimeRequestConnection(
      runtimeServer.connectionFor('ws://198.19.0.28:6768/rpc')
    )
    cleanups.push(async () => persistent.close())
    const rpcReply = await persistent.request<{ echoed: string }>('ping.test', {}, 5_000)
    expect(rpcReply.ok).toBe(true)
    if (rpcReply.ok) {
      expect(rpcReply.result).toEqual({ echoed: 'ping.test' })
    }
    expect(httpProxy.connects[2]?.url).toBe('198.19.0.28:6768')

    // 3. Secondary subscription WebSocket stream through HTTP CONNECT proxy
    const replies: unknown[] = []
    const sub = await subscribeRemoteRuntimeTransport(
      runtimeServer.connectionFor('ws://orca.home.arpa:6768/rpc'),
      'stream.test',
      {},
      5_000,
      {
        onResponse: (response) => replies.push(response),
        onError: () => {}
      }
    )
    cleanups.push(async () => sub.close())
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(httpProxy.connects[3]?.url).toBe('orca.home.arpa:6768')
  })

  it('tunnels ws://orca.home.arpa:6768 & Fake-IP through a real SOCKS5 proxy (no-auth, RFC 1929 auth, and OS SOCKS5 system proxy)', async () => {
    const runtimeServer = await startPairedE2eeRuntimeServer()
    cleanups.push(runtimeServer.close)
    const openSocks = await startLocalSocks5Proxy({ forwardPort: runtimeServer.port })
    cleanups.push(openSocks.close)
    const authSocks = await startLocalSocks5Proxy({
      forwardPort: runtimeServer.port,
      expectedAuth: { username: 'alice@corp', password: 'p:ss' }
    })
    cleanups.push(authSocks.close)

    // 1. OS system proxy returning SOCKS5 for ws://orca.home.arpa:6768
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => `SOCKS5 127.0.0.1:${openSocks.port}`,
      setProxy: vi.fn(async () => {})
    }))
    const osReply = await sendRemoteRuntimeRequestOnSocket<{ echoed: string }>(
      runtimeServer.connectionFor('ws://orca.home.arpa:6768/rpc'),
      'socks.os',
      {},
      5_000
    )
    expect(osReply.ok).toBe(true)
    expect(openSocks.connects).toEqual([{ atyp: 0x03, host: 'orca.home.arpa', port: 6768 }])

    // 2. Settings socks5h:// with RFC 1929 credentials to Fake-IP ws://198.19.0.28:6768
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: `socks5h://alice%40corp:p%3Ass@127.0.0.1:${authSocks.port}`
    }))
    notifyRemoteRuntimeProxySettingsChanged()
    const authReply = await sendRemoteRuntimeRequestOnSocket<{ echoed: string }>(
      runtimeServer.connectionFor('ws://198.19.0.28:6768/rpc'),
      'socks.auth',
      {},
      5_000
    )
    expect(authReply.ok).toBe(true)
    expect(authSocks.connects).toEqual([
      { atyp: 0x01, host: '198.19.0.28', port: 6768, username: 'alice@corp', password: 'p:ss' }
    ])

    // 3. Wrong SOCKS5 password fails cleanly without leaking credentials
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: `socks5://alice%40corp:wrong-secret-pw@127.0.0.1:${authSocks.port}`
    }))
    notifyRemoteRuntimeProxySettingsChanged()
    const badError = await sendRemoteRuntimeRequestOnSocket(
      runtimeServer.connectionFor('ws://198.19.0.28:6768/rpc'),
      'socks.badauth',
      {},
      5_000
    ).catch((err: unknown) => err)
    expect(badError).toBeInstanceOf(Error)
    expect((badError as Error).message).not.toContain('wrong-secret-pw')
  })

  it('tunnels encrypted wss://orca.home.arpa:6768 with SNI & cert verification through both HTTP CONNECT and SOCKS5 proxies', async () => {
    const tlsServer = await startTlsWsEchoServer('orca.home.arpa')
    cleanups.push(tlsServer.close)
    const httpProxy = await startConnectProxy({ forwardPort: tlsServer.port })
    cleanups.push(httpProxy.close)
    const socksProxy = await startLocalSocks5Proxy({ forwardPort: tlsServer.port })
    cleanups.push(socksProxy.close)

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${httpProxy.port}` }))
    const httpWss = new WebSocket(
      'wss://orca.home.arpa:6768/rpc',
      remoteRuntimeConnectOptions(
        { ca: tlsServer.cert, rejectUnauthorized: true },
        5_000,
        'wss://orca.home.arpa:6768/rpc'
      )
    )
    cleanups.push(async () => httpWss.terminate())
    expect(await waitForEcho(httpWss, 'wss-over-http')).toBe('wss-over-http')
    expect(httpProxy.connects.map((entry) => entry.url)).toEqual(['orca.home.arpa:6768'])

    // Live switch to SOCKS5 without restarting
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `socks5://127.0.0.1:${socksProxy.port}` }))
    notifyRemoteRuntimeProxySettingsChanged()
    const socksWss = new WebSocket(
      'wss://orca.home.arpa:6768/rpc',
      remoteRuntimeConnectOptions(
        { ca: tlsServer.cert, rejectUnauthorized: true },
        5_000,
        'wss://orca.home.arpa:6768/rpc'
      )
    )
    cleanups.push(async () => socksWss.terminate())
    expect(await waitForEcho(socksWss, 'wss-over-socks5')).toBe('wss-over-socks5')
    expect(socksProxy.connects).toEqual([{ atyp: 0x03, host: 'orca.home.arpa', port: 6768 }])
    expect(tlsServer.seenServerNames).toEqual(['orca.home.arpa', 'orca.home.arpa'])
  })

  it('bypasses proxies unconditionally for loopback SSH-tunneled 127.0.0.1 servers and routes CLI remote dials via HTTP/SOCKS5 env proxies', async () => {
    const runtimeServer = await startPairedE2eeRuntimeServer()
    cleanups.push(runtimeServer.close)
    const rejectingProxy = await startConnectProxy({ rejectStatus: 403 })
    cleanups.push(rejectingProxy.close)
    const httpProxy = await startConnectProxy({ forwardPort: runtimeServer.port })
    cleanups.push(httpProxy.close)
    const socksProxy = await startLocalSocks5Proxy({ forwardPort: runtimeServer.port })
    cleanups.push(socksProxy.close)

    // Loopback SSH tunnel bypasses even a rejecting httpProxyUrl with <-loopback>
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: `http://127.0.0.1:${rejectingProxy.port}`,
      httpProxyBypassRules: '<-loopback>'
    }))
    const directLoopback = await sendRemoteRuntimeRequestOnSocket<{ echoed: string }>(
      runtimeServer.connectionFor(`ws://127.0.0.1:${runtimeServer.port}/rpc`),
      'ssh.tunnel',
      {},
      5_000
    )
    expect(directLoopback.ok).toBe(true)
    expect(rejectingProxy.connects).toEqual([])

    // Simulate packaged CLI (no src/fork main registration) dialing via HTTP_PROXY and ALL_PROXY=socks5h://
    registerRemoteRuntimeProxyAgentSelector(null)
    const cliTransport = await loadCliWebsocketTransport()

    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${httpProxy.port}`)
    const cliHttpReply = await cliTransport.sendWebSocketRequest<{ echoed: string }>(
      runtimeServer.connectionFor('ws://orca.home.arpa:6768/rpc'),
      'cli.http',
      {},
      5_000
    )
    expect(cliHttpReply.ok).toBe(true)
    expect(httpProxy.connects.map((entry) => entry.url)).toEqual(['orca.home.arpa:6768'])

    vi.stubEnv('HTTP_PROXY', '')
    vi.stubEnv('ALL_PROXY', `socks5h://127.0.0.1:${socksProxy.port}`)
    const cliSocksReply = await cliTransport.sendWebSocketRequest<{ echoed: string }>(
      runtimeServer.connectionFor('ws://198.19.0.28:6768/rpc'),
      'cli.socks5h',
      {},
      5_000
    )
    expect(cliSocksReply.ok).toBe(true)
    const probed = await cliTransport.probeCliPairingCode(
      runtimeServer.pairingCodeFor('ws://orca.home.arpa:6768/rpc')
    )
    expect(probed?.runtimeId).toBe('rt-proxy-test')
    expect(socksProxy.connects).toEqual([
      { atyp: 0x01, host: '198.19.0.28', port: 6768 },
      { atyp: 0x03, host: 'orca.home.arpa', port: 6768 }
    ])
  })

  it('reconnects persistent shared-control connections through the updated proxy after live proxy settings change', async () => {
    const runtimeServer = await startPairedE2eeRuntimeServer()
    cleanups.push(runtimeServer.close)
    const httpProxy = await startConnectProxy({ forwardPort: runtimeServer.port })
    cleanups.push(httpProxy.close)
    const socksProxy = await startLocalSocks5Proxy({ forwardPort: runtimeServer.port })
    cleanups.push(socksProxy.close)

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${httpProxy.port}` }))
    const control = new RemoteRuntimeSharedControlConnection(
      runtimeServer.connectionFor('ws://orca.home.arpa:6768/rpc'),
      { environmentId: 'env-live-switch' }
    )
    cleanups.push(async () => control.close())

    const first = await control.request<{ echoed: string }>('control.before', {}, 5_000)
    expect(first.ok).toBe(true)
    expect(httpProxy.connects.map((entry) => entry.url)).toEqual(['orca.home.arpa:6768'])

    // Drop the old HTTP proxy, wait for the control socket to observe the close, switch live to SOCKS5, and reconnect.
    await httpProxy.close()
    await vi.waitFor(() => expect(control.isReady()).toBe(false))
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `socks5://127.0.0.1:${socksProxy.port}` }))
    notifyRemoteRuntimeProxySettingsChanged()
    control.reconnectNow()

    const second = await control.request<{ echoed: string }>('control.after', {}, 5_000)
    expect(second.ok).toBe(true)
    expect(socksProxy.connects).toEqual([{ atyp: 0x03, host: 'orca.home.arpa', port: 6768 }])
  })
})
