import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bunAotRuntimeDownloadUrl,
  downloadAndVerifyBunAotBinary
} from '../main/runtime/bun-aot-runtime-download'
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
    expect(bunAotRuntimeDownloadUrl('1.4.304', 'linux', 'x64')).toContain('/releases/download/')
  })
})
