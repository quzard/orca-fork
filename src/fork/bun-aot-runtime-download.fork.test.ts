import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bunAotRuntimeDownloadUrl,
  downloadAndVerifyBunAotBinary,
  releaseAssetUrl
} from '../main/runtime/bun-aot-runtime-download'
import { daemonJitDownloadUrl, withDownloadedDaemonJit } from '../main/runtime/daemon-jit-download'
import { startDaemonJitDelivery } from '../main/runtime/daemon-jit-delivery'
import { FORK_UPSTREAM_RELEASE_BLOCKED, registerForkBuild } from '../shared/fork-hooks/update-feed'

describe('Bun AOT runtime download in a fork build', () => {
  afterEach(() => {
    registerForkBuild(false)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('does not build an upstream release URL and refuses to fetch', async () => {
    vi.stubEnv('ORCA_BUN_AOT_RUNTIME_URL', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    registerForkBuild(true)
    expect(releaseAssetUrl('1.4.323', 'orca-runtime-darwin-arm64')).toBe('')
    for (const platform of ['linux', 'darwin'] as const) {
      const url = bunAotRuntimeDownloadUrl('1.4.304', platform, 'arm64')
      expect(url).toBe('')
      await expect(
        downloadAndVerifyBunAotBinary({
          url,
          platform,
          installPath: '/nonexistent/orca-runtime',
          signal: new AbortController().signal,
          onProgress: () => {},
          onVerifying: () => {}
        })
      ).rejects.toThrow(FORK_UPSTREAM_RELEASE_BLOCKED)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps the upstream URL when the build is not registered', () => {
    vi.stubEnv('ORCA_BUN_AOT_RUNTIME_URL', '')
    expect(releaseAssetUrl('1.4.323', 'orca-runtime-linux-x64')).toContain('/releases/download/')
    expect(bunAotRuntimeDownloadUrl('1.4.304', 'linux', 'x64')).toContain('/releases/download/')
  })

  it('blocks daemon JIT release URLs and downloads in a fork build with zero fetches', async () => {
    vi.stubEnv('ORCA_DAEMON_JIT_RUNTIME_URL', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const publish = vi.fn()
    registerForkBuild(true)

    const url = daemonJitDownloadUrl('1.4.323')
    expect(url).toBe('')
    await expect(
      withDownloadedDaemonJit(
        {
          url,
          appVersion: '1.4.323',
          signal: new AbortController().signal,
          isWanted: () => true
        },
        '/nonexistent/orca-daemon-jit',
        publish
      )
    ).rejects.toThrow(FORK_UPSTREAM_RELEASE_BLOCKED)
    expect(publish).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps the upstream daemon JIT release URL when unregistered', () => {
    vi.stubEnv('ORCA_DAEMON_JIT_RUNTIME_URL', '')
    expect(daemonJitDownloadUrl('1.4.323')).toContain('/releases/download/')
  })

  it('returns early from startDaemonJitDelivery() in a fork build without scheduling downloads', () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    registerForkBuild(true)
    expect(() => startDaemonJitDelivery()).not.toThrow()
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    setTimeoutSpy.mockRestore()
  })
})
