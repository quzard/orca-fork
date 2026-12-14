import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../../main/browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver } from '../../main/network/electron-default-proxy-session'
import { notifyProxySessionReadinessChanged } from '../../main/network/proxy-session-readiness-listeners'
import {
  notifyRemoteRuntimeProxySettingsChanged,
  registerRemoteRuntimeProxyAgentSelector,
  registerRemoteRuntimeProxySettingsChangeHandler,
  remoteRuntimeProxyConnectOptions
} from '../../shared/fork-hooks/remote-runtime-proxy'
import {
  isAlwaysBypassedLoopbackHost,
  parseRemoteRuntimeProxyUrl,
  resolveEnvProxyRouteForRemoteRuntime
} from '../../shared/fork-hooks/node/remote-runtime-proxy-rules'
import {
  encodeIpv6Bytes,
  encodeSocks5ConnectRequest
} from '../../shared/fork-hooks/node/remote-runtime-proxy-socks5-codec'
import { remoteRuntimeConnectOptions } from '../../shared/remote-runtime/remote-runtime-connect-bound'
import {
  clearRemoteRuntimeProxyCache,
  createCachedRemoteRuntimeProxyRouteResolver,
  lookupDesktopRemoteRuntimeProxyRoute,
  parseSystemProxyPacForRemoteRuntime,
  registerRemoteRuntimeProxyInMain,
  REMOTE_RUNTIME_PROXY_ROUTE_CACHE_MS,
  selectDesktopRemoteRuntimeWebSocketAgent
} from './remote-runtime-proxy'
import {
  refreshDesktopRemoteRuntimeConnectionsForProxyChange,
  shouldReconnectReadyEndpointOnProxyChange,
  type DesktopProxyRefreshDeps
} from './remote-runtime-proxy-desktop-refresh'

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

const HOME_ARPA = new URL('ws://orca.home.arpa:6768/rpc')
const FAKE_IP = new URL('ws://198.19.0.28:6768/rpc')
const SECURE_HOST = new URL('wss://orca.home.arpa:6768/rpc')

describe('F058 remote-runtime proxy resolution, bypass, codec, and refresh', () => {
  beforeEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
    clearRemoteRuntimeProxyCache()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
    registerRemoteRuntimeProxyAgentSelector(null)
    registerRemoteRuntimeProxySettingsChangeHandler(null)
    clearRemoteRuntimeProxyCache()
  })

  it('enforces precedence: httpProxyUrl > OS system proxy > env vars, for both ws:// and wss://', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890; DIRECT')
    setDefaultProxySessionResolver(() => ({ resolveProxy, setProxy: vi.fn(async () => {}) }))
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:9999')
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:9999')

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'socks5://127.0.0.1:7891' }))
    expect(await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA)).toEqual({
      proxy: new URL('socks5://127.0.0.1:7891'),
      directFallback: false
    })
    expect(await lookupDesktopRemoteRuntimeProxyRoute(SECURE_HOST)).toEqual({
      proxy: new URL('socks5://127.0.0.1:7891'),
      directFallback: false
    })
    expect(resolveProxy).not.toHaveBeenCalled()

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: '' }))
    expect(await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA)).toEqual({
      proxy: new URL('http://127.0.0.1:7890'),
      directFallback: true
    })
    expect(resolveProxy).toHaveBeenCalledWith('http://orca.home.arpa:6768/rpc')

    resolveProxy.mockResolvedValue('SOCKS5 127.0.0.1:1080')
    expect(await lookupDesktopRemoteRuntimeProxyRoute(SECURE_HOST)).toEqual({
      proxy: new URL('socks5://127.0.0.1:1080'),
      directFallback: true
    })
    expect(resolveProxy).toHaveBeenLastCalledWith('https://orca.home.arpa:6768/rpc')

    resolveProxy.mockResolvedValue('DIRECT')
    expect(await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA)).toEqual({
      proxy: new URL('http://127.0.0.1:9999'),
      directFallback: false
    })
  })

  it('unconditionally bypasses loopback (including SSH tunnels), while proxying Fake-IP 198.18.0.0/15 and .arpa', async () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://127.0.0.1:7890',
      httpProxyBypassRules: '<-loopback>'
    }))
    for (const loopback of [
      'ws://127.0.0.1:43210/rpc',
      'ws://127.0.0.2:6768/rpc',
      'ws://localhost:6768/rpc',
      'ws://dev.localhost:6768/rpc',
      'ws://[::1]:6768/rpc',
      'ws://[0:0:0:0:0:0:0:1]:6768/rpc',
      'ws://[::ffff:127.0.0.1]:6768/rpc'
    ]) {
      expect(await lookupDesktopRemoteRuntimeProxyRoute(new URL(loopback)), loopback).toBeNull()
      expect(
        resolveEnvProxyRouteForRemoteRuntime(new URL(loopback), {
          HTTP_PROXY: 'http://127.0.0.1:7890',
          NO_PROXY: '<-loopback>'
        }),
        loopback
      ).toBeNull()
    }

    expect(isAlwaysBypassedLoopbackHost('198.19.0.28')).toBe(false)
    expect(isAlwaysBypassedLoopbackHost('orca.home.arpa')).toBe(false)
    expect((await lookupDesktopRemoteRuntimeProxyRoute(FAKE_IP))?.proxy.href).toBe(
      'http://127.0.0.1:7890/'
    )
    expect((await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA))?.proxy.href).toBe(
      'http://127.0.0.1:7890/'
    )
  })

  it('honors httpProxyBypassRules without falling back to system/env, and honors NO_PROXY for env routes', async () => {
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'PROXY 127.0.0.1:7890',
      setProxy: vi.fn(async () => {})
    }))
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:9999')
    vi.stubEnv('NO_PROXY', 'orca.home.arpa')

    // Explicit settings do not inherit shell NO_PROXY.
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://127.0.0.1:7890',
      httpProxyBypassRules: ''
    }))
    expect((await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA))?.proxy.href).toBe(
      'http://127.0.0.1:7890/'
    )

    // Matching httpProxyBypassRules goes direct and does NOT fall through to system or env proxy.
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://127.0.0.1:7890',
      httpProxyBypassRules: '*.home.arpa;198.18.0.0/15'
    }))
    expect(await lookupDesktopRemoteRuntimeProxyRoute(HOME_ARPA)).toBeNull()
    expect(await lookupDesktopRemoteRuntimeProxyRoute(FAKE_IP)).toBeNull()
    expect(
      (await lookupDesktopRemoteRuntimeProxyRoute(new URL('ws://other.example:6768')))?.proxy.href
    ).toBe('http://127.0.0.1:7890/')

    // Env route respects NO_PROXY suffix and port rules.
    expect(
      resolveEnvProxyRouteForRemoteRuntime(HOME_ARPA, {
        ALL_PROXY: 'socks5h://127.0.0.1:7891',
        NO_PROXY: '.home.arpa'
      })
    ).toBeNull()
    expect(
      resolveEnvProxyRouteForRemoteRuntime(HOME_ARPA, {
        ALL_PROXY: 'socks5h://127.0.0.1:7891',
        NO_PROXY: 'orca.home.arpa:9999'
      })?.proxy.href
    ).toBe('socks5h://127.0.0.1:7891')
  })

  it('parses HTTP(S), SOCKS5/SOCKS5H/SOCKS URLs, PAC strings, and SOCKS5 address codecs', () => {
    expect(parseRemoteRuntimeProxyUrl('127.0.0.1:7890')?.href).toBe('http://127.0.0.1:7890/')
    expect(parseRemoteRuntimeProxyUrl('https://u:p@proxy.corp:8443')?.protocol).toBe('https:')
    expect(parseRemoteRuntimeProxyUrl('socks5://127.0.0.1:7891')?.protocol).toBe('socks5:')
    expect(parseRemoteRuntimeProxyUrl('socks5h://u:p@127.0.0.1:7891')?.protocol).toBe('socks5h:')
    expect(parseRemoteRuntimeProxyUrl('socks://127.0.0.1')?.protocol).toBe('socks:')
    expect(parseRemoteRuntimeProxyUrl('socks4://127.0.0.1:1080')).toBeNull()
    expect(parseRemoteRuntimeProxyUrl('http://127.0.0.1:0')).toBeNull()

    expect(parseSystemProxyPacForRemoteRuntime('DIRECT; PROXY 127.0.0.1:7890')).toBeNull()
    expect(
      parseSystemProxyPacForRemoteRuntime('SOCKS4 127.0.0.1:1080; SOCKS5 127.0.0.1:7891')?.href
    ).toBe('socks5://127.0.0.1:7891')
    expect(parseSystemProxyPacForRemoteRuntime('SOCKS 127.0.0.1:7891')?.href).toBe(
      'socks5://127.0.0.1:7891'
    )

    expect(encodeIpv6Bytes('2001:db8::1')).toEqual(
      Uint8Array.from([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    )
    expect(encodeIpv6Bytes('::ffff:198.19.0.28')).toEqual(
      Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 198, 19, 0, 28])
    )
    const domainReq = encodeSocks5ConnectRequest('orca.home.arpa', 6768)
    expect(domainReq?.[3]).toBe(0x03)
    expect(domainReq?.subarray(5, 5 + 'orca.home.arpa'.length).toString('utf8')).toBe(
      'orca.home.arpa'
    )
    expect(domainReq?.readUInt16BE(domainReq.length - 2)).toBe(6768)
    const ipv4Req = encodeSocks5ConnectRequest('198.19.0.28', 6768)
    expect(ipv4Req?.[3]).toBe(0x01)
    expect([...ipv4Req!.subarray(4, 8)]).toEqual([198, 19, 0, 28])
  })

  it('invalidates cached routes on settings change, env change, TTL expiry, and proxy session readiness change', async () => {
    let now = 0
    const lookup = vi.fn(async () => null)
    const cached = createCachedRemoteRuntimeProxyRouteResolver(lookup, () => now)

    await cached.resolve(HOME_ARPA)
    await cached.resolve(new URL('ws://orca.home.arpa:6768/other'))
    expect(lookup).toHaveBeenCalledTimes(1)

    now = REMOTE_RUNTIME_PROXY_ROUTE_CACHE_MS
    await cached.resolve(HOME_ARPA)
    expect(lookup).toHaveBeenCalledTimes(2)

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://127.0.0.1:7890' }))
    await cached.resolve(HOME_ARPA)
    expect(lookup).toHaveBeenCalledTimes(3)

    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:7891')
    await cached.resolve(HOME_ARPA)
    expect(lookup).toHaveBeenCalledTimes(4)

    cached.clear()
    await cached.resolve(HOME_ARPA)
    expect(lookup).toHaveBeenCalledTimes(5)

    // Registered main agent forgets failed proxies on readiness change.
    registerRemoteRuntimeProxyInMain()
    const wsAgent = selectDesktopRemoteRuntimeWebSocketAgent('ws://orca.home.arpa:6768')
    const wssAgent = selectDesktopRemoteRuntimeWebSocketAgent('wss://orca.home.arpa:6768')
    expect(wsAgent.protocol).toBe('http:')
    expect(wssAgent.protocol).toBe('https:')
    const forgetWs = vi.spyOn(wsAgent, 'forgetFailedProxies')
    const forgetWss = vi.spyOn(wssAgent, 'forgetFailedProxies')
    notifyProxySessionReadinessChanged({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {}
    })
    expect(forgetWs).toHaveBeenCalledTimes(1)
    expect(forgetWss).toHaveBeenCalledTimes(1)
  })

  it('refreshes non-loopback desktop connections and unavailable status owners on proxy change while sparing loopback & unaffected LAN hosts', () => {
    const closeLoopbackReq = vi.fn()
    const closeRemoteReq = vi.fn()
    const reconnectRemote = vi.fn()
    const retryRemote = vi.fn(() => true)
    const reconnectLoopback = vi.fn()
    const invalidateTransport = vi.fn(async () => {})
    const refreshUnavailable = vi.fn(async () => {})
    const refreshBlocked = vi.fn(async () => {})
    const refreshManual = vi.fn(async () => {})
    const clearCache = vi.fn()
    const clearRelayHolds = vi.fn()

    const deps: DesktopProxyRefreshDeps = {
      clearCache,
      clearRelayHolds,
      requestConnections: new Map([
        [
          'env-ssh',
          { pairingKey: 'ws://127.0.0.1:54321\0tok\0pk', connection: { close: closeLoopbackReq } }
        ],
        [
          'env-remote',
          { pairingKey: 'ws://orca.home.arpa:6768\0tok\0pk', connection: { close: closeRemoteReq } }
        ]
      ]),
      sharedControlConnections: new Map([
        [
          'env-ssh',
          {
            pairingKey: 'ws://127.0.0.1:54321\0tok\0pk',
            connection: {
              isReady: () => true,
              reconnectNow: reconnectLoopback,
              retryNow: () => false
            }
          }
        ],
        [
          'env-reconnecting',
          {
            pairingKey: 'ws://orca.home.arpa:6768\0tok\0pk',
            connection: {
              isReady: () => false,
              reconnectNow: reconnectRemote,
              retryNow: retryRemote
            }
          }
        ],
        [
          'env-ready-proxied',
          {
            pairingKey: 'ws://198.19.0.28:6768\0tok\0pk',
            connection: { isReady: () => true, reconnectNow: vi.fn(), retryNow: () => false }
          }
        ],
        [
          'env-ready-bypassed-lan',
          {
            pairingKey: 'ws://192.168.1.50:6768\0tok\0pk',
            connection: { isReady: () => true, reconnectNow: vi.fn(), retryNow: () => false }
          }
        ]
      ]),
      listStatusOwnerIds: () => ['env-unavail', 'env-blocked', 'env-manual'],
      getStatusOwner: (id) => {
        if (id === 'env-unavail') {
          return { read: () => ({ verification: 'unavailable' }), refresh: refreshUnavailable }
        }
        if (id === 'env-blocked') {
          return { read: () => ({ verification: 'blocked' }), refresh: refreshBlocked }
        }
        return { read: () => ({ verification: 'unavailable' }), refresh: refreshManual }
      },
      isManuallyDisconnected: (id) => id === 'env-manual',
      invalidateTransport
    }

    const before = { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '192.168.0.0/16' }
    const after = {
      httpProxyUrl: 'socks5://127.0.0.1:7891',
      httpProxyBypassRules: '192.168.0.0/16'
    }

    expect(shouldReconnectReadyEndpointOnProxyChange('ws://127.0.0.1:54321', before, after)).toBe(
      false
    )
    expect(shouldReconnectReadyEndpointOnProxyChange('ws://192.168.1.50:6768', before, after)).toBe(
      false
    )
    expect(shouldReconnectReadyEndpointOnProxyChange('ws://198.19.0.28:6768', before, after)).toBe(
      true
    )

    refreshDesktopRemoteRuntimeConnectionsForProxyChange(before, after, deps)

    expect(clearCache).toHaveBeenCalledTimes(1)
    expect(clearRelayHolds).toHaveBeenCalledTimes(1)
    expect(closeLoopbackReq).not.toHaveBeenCalled()
    expect(closeRemoteReq).toHaveBeenCalledTimes(1)
    expect(reconnectLoopback).not.toHaveBeenCalled()
    expect(reconnectRemote).toHaveBeenCalledTimes(1)
    expect(retryRemote).toHaveBeenCalledTimes(1)
    expect(invalidateTransport).toHaveBeenCalledTimes(1)
    expect(invalidateTransport).toHaveBeenCalledWith('env-ready-proxied')
    expect(refreshUnavailable).toHaveBeenCalledWith({ reconnect: true })
    expect(refreshBlocked).not.toHaveBeenCalled()
    expect(refreshManual).not.toHaveBeenCalled()
  })

  it('remains completely inert when unregistered and injects routed agents once registered', () => {
    expect(remoteRuntimeProxyConnectOptions('ws://orca.home.arpa:6768')).toEqual({})
    expect(
      remoteRuntimeConnectOptions(undefined, undefined, 'ws://orca.home.arpa:6768').agent
    ).toBeUndefined()

    const onSettingsChanged = vi.fn()
    registerRemoteRuntimeProxySettingsChangeHandler(onSettingsChanged)
    notifyRemoteRuntimeProxySettingsChanged(
      { httpProxyUrl: '' },
      { httpProxyUrl: 'http://127.0.0.1:7890' }
    )
    expect(onSettingsChanged).toHaveBeenCalledTimes(1)

    registerRemoteRuntimeProxyInMain()
    const wsOpts = remoteRuntimeConnectOptions(undefined, undefined, 'ws://orca.home.arpa:6768')
    const wssOpts = remoteRuntimeConnectOptions(undefined, undefined, 'wss://orca.home.arpa:6768')
    expect(wsOpts.agent).toBe(selectDesktopRemoteRuntimeWebSocketAgent('ws://orca.home.arpa:6768'))
    expect(wssOpts.agent).toBe(
      selectDesktopRemoteRuntimeWebSocketAgent('wss://orca.home.arpa:6768')
    )
  })
})
