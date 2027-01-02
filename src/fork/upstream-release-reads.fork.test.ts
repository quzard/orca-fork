// @orca-isolated-worker: 这里测未登记时的上游行为；共享 worker 里别的文件登记的 fork 钩子不会撤销。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
const netRequest = vi.hoisted(() => vi.fn())
const resolveReleaseApiToken = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))

vi.mock('electron', () => ({
  net: { fetch: netFetch, request: netRequest }
}))

// Upstream reads go through the main HTTP client; route it to the same spy.
vi.mock('../main/network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: netFetch })
}))

vi.mock('../main/updater/releases/updater-release-api-token', () => ({
  resolveReleaseApiToken,
  rejectReleaseApiToken: () => undefined
}))

vi.mock('../main/git/command-runner/hosted-cli/gh-rate-limit-breaker', () => ({
  getGhRateLimitBlockedUntilMs: () => null,
  recordGhPrimaryRateLimit: () => undefined
}))

import {
  activateAgentStateRules,
  BUNDLED_AGENT_STATE_RULES
} from '../main/runtime/agent-state-rules/active-agent-state-rules'
import { BUNDLED_AGENT_STATE_RULES_VERSION } from '../main/runtime/agent-state-rules/agent-state-rules-bundle'
import { startAgentStateRulesLiveUpdates } from '../main/runtime/agent-state-rules/agent-state-rules-live-update'
import { AGENT_STATE_RULES_ENGINE_VERSION } from '../main/runtime/agent-state-rules/agent-state-rules-schema'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../shared/app-lifecycle/app-environment'
import { fetchOrcadReleasePublishedAtMs } from '../main/orcad/updates/orcad-release-age-policy'
import { resolveOrcadReleaseTarget } from '../main/orcad/updates/orcad-release-source'
import { listAnnouncements } from '../main/announcements/announcement-feed'
import { fetchChangelog } from '../main/updater/releases/updater-changelog'
import { fetchNudge } from '../main/updater/nudges/nudge-campaign'
import { fetchNewerReleaseTagsWithReadiness } from '../main/updater/releases/updater-prerelease-feed'
import { fetchLatestStableReleaseTag } from '../main/updater/releases/updater-latest-stable-release'
import {
  listReleaseBuilds,
  resolveTargetBuild
} from '../main/updater/releases/updater-release-builds'
import { FORK_UPSTREAM_RELEASE_BLOCKED, registerForkBuild } from '../shared/fork-hooks/update-feed'
import { getReleaseNotesUrlForVersion } from '../shared/updater/release-channel'

async function runAgentRulesStart(): Promise<string[]> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'fork-agent-rules-'))
  const overridePath = join(userDataPath, 'override.json')
  writeFileSync(
    overridePath,
    JSON.stringify({
      version: BUNDLED_AGENT_STATE_RULES_VERSION + 1,
      engineVersion: AGENT_STATE_RULES_ENGINE_VERSION,
      files: []
    })
  )
  const previousEnv = hasAppEnvironment() ? getAppEnvironment() : null
  const quitHandlers: (() => void)[] = []
  const urls: string[] = []
  const priorCalls = netFetch.mock.calls.length
  let markActivated!: () => void
  const activated = new Promise<void>((resolve) => {
    markActivated = resolve
  })
  setAppEnvironment({
    getPath: () => userDataPath,
    getAppPath: () => userDataPath,
    getVersion: () => '1.4.228',
    isPackaged: () => true,
    onWillQuit: (handler) => {
      quitHandlers.push(handler)
    },
    exit: () => undefined,
    getAppMetrics: () => []
  })
  try {
    startAgentStateRulesLiveUpdates(
      {
        getSettings: () => ({
          agentStateRulesLiveUpdates: true,
          agentStateRulesPath: overridePath
        }),
        onSettingsChanged: () => undefined
      },
      () => markActivated()
    )
    await activated
    await Promise.resolve()
    for (const call of netFetch.mock.calls.slice(priorCalls)) {
      urls.push(String(call[0]))
    }
  } finally {
    for (const handler of quitHandlers) {
      handler()
    }
    activateAgentStateRules(BUNDLED_AGENT_STATE_RULES)
    if (previousEnv) {
      setAppEnvironment(previousEnv)
    }
    rmSync(userDataPath, { recursive: true, force: true })
  }
  return urls
}

describe('fork builds never read upstream releases or orca.dev', () => {
  afterEach(() => {
    registerForkBuild(false)
    netFetch.mockReset()
    netRequest.mockReset()
    resolveReleaseApiToken.mockClear()
  })

  it('keeps the upstream behaviour until a fork build registers', async () => {
    expect(getReleaseNotesUrlForVersion('1.4.228')).toContain('github.com/stablyai/orca')
    netFetch.mockResolvedValue(new Response('[]', { status: 200 }))
    await fetchChangelog('1.4.229', '1.4.228')
    expect(String(netFetch.mock.calls[0]?.[0])).toContain('orca.dev/whats-new')
    const upstreamRules = await runAgentRulesStart()
    expect(upstreamRules[0]).toMatch(
      /^https:\/\/github\.com\/stablyai\/orca\/releases\/download\/agent-state-rules-engine-/
    )
  })

  it('blocks every upstream read once a fork build registers', async () => {
    registerForkBuild()
    const feed = await fetchNewerReleaseTagsWithReadiness('1.4.228-local.1.aaa', 2)
    await expect(listReleaseBuilds('stable')).resolves.toEqual([])
    await expect(listReleaseBuilds('hourly')).resolves.toEqual([])
    await expect(listReleaseBuilds('rc')).resolves.toEqual([])
    await expect(listReleaseBuilds('adhoc')).resolves.toEqual([])
    expect(() => resolveTargetBuild('rc', 'v1.4.228')).toThrow(FORK_UPSTREAM_RELEASE_BLOCKED)
    const notes = [
      getReleaseNotesUrlForVersion('1.4.228'),
      getReleaseNotesUrlForVersion('1.4.160-hourly.202607281400'),
      getReleaseNotesUrlForVersion('1.4.160-daily.202607281300'),
      getReleaseNotesUrlForVersion(null)
    ]
    for (const url of notes) {
      expect(url).not.toContain('stablyai')
      expect(url).toContain('github.com/quzard/orca-fork')
    }
    expect(feed).toEqual({ tags: [], state: 'no-newer' })
    await expect(fetchChangelog('1.4.229', '1.4.228')).resolves.toBeNull()
    await expect(listAnnouncements()).resolves.toBeNull()
    await expect(fetchNudge()).resolves.toBeNull()
    await expect(fetchLatestStableReleaseTag('1.4.228-local.1.aaa')).resolves.toEqual({
      tag: null
    })
    const orcadFetcher = vi.fn()
    await expect(
      resolveOrcadReleaseTarget({ arch: 'x64', fetcher: orcadFetcher })
    ).resolves.toEqual({ available: false, reason: 'not-published' })
    expect(orcadFetcher).not.toHaveBeenCalled()
    const policyFetch = vi.fn()
    await expect(fetchOrcadReleasePublishedAtMs('v1.4.229', policyFetch)).resolves.toBeNull()
    expect(policyFetch).not.toHaveBeenCalled()
    expect(await runAgentRulesStart()).toEqual([])
    expect(netFetch).not.toHaveBeenCalled()
    expect(netRequest).not.toHaveBeenCalled()
    expect(resolveReleaseApiToken).not.toHaveBeenCalled()
  })
})
