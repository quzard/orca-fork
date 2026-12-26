import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerMissingWorktreeMetadataCleanup } from '../../shared/fork-hooks/missing-worktree-metadata'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import type { Store } from '../../main/persistence/loading-store/store'
import { createStore, makeRepo, testState } from '../../main/persistence/persistence-test-harness'
import type { RuntimeStore } from '../../main/runtime/construction/runtime-store-contract'
import { scanLocalRepoWorktreesForResolution } from '../../main/runtime/workspaces/catalog/repo-worktree-resolution-scan'
import { RuntimeManagedWorktreeQueries } from '../../main/runtime/workspaces/catalog/runtime-managed-worktree-queries'
import {
  prepareMissingLocalWorktreeMetadataPrune,
  registerMissingWorktreeMetadataCleanupInMain
} from './missing-worktree-metadata-cleanup'

vi.mock('../../main/ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(),
  sshConfigHostsToTargets: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../main/telemetry/cohort-classifier', () => ({
  getCohortAtEmit: vi.fn().mockReturnValue({})
}))

const gitWorktree = (path: string, extra: Partial<GitWorktreeInfo> = {}): GitWorktreeInfo => ({
  path,
  branch: 'refs/heads/main',
  head: 'abc1234',
  isBare: false,
  isMainWorktree: true,
  ...extra
})

function createQueries(
  store: Store,
  repo: Repo,
  scanRepo: (target: Repo) => Promise<{ ok: boolean; worktrees: GitWorktreeInfo[] }>
): RuntimeManagedWorktreeQueries {
  return new RuntimeManagedWorktreeQueries({
    getStore: () => store as unknown as RuntimeStore,
    listResolved: async () => [],
    resolveRepo: async () => repo,
    selectRepos: () => [repo],
    scanRepo,
    events: () => ({ notifyWorktreesChanged: () => {} }),
    listKnownHostIds: () => []
  })
}

describe('missing worktree directory metadata cleanup', () => {
  let repoPath = ''

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-missing-wt-cleanup-'))
    repoPath = join(testState.dir, 'repo')
    mkdirSync(repoPath, { recursive: true })
  })

  afterEach(() => {
    registerMissingWorktreeMetadataCleanup(undefined)
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('keeps upstream behavior when unregistered', async () => {
    const goneRepoPath = join(testState.dir, 'gone-repo')
    const scan = await scanLocalRepoWorktreesForResolution(goneRepoPath, {})
    // Upstream #54951 reports Git's own failure for a missing root; it is never a successful scan.
    expect(scan).toMatchObject({ ok: false, worktrees: [] })
    expect(scan.ok).toBe(false)

    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: repoPath })
    store.addRepo(repo)
    // Upstream #42580 already drops a missing worktree that only its saved session names; a
    // prunable git row (folder gone, `git worktree prune` not run) still counts as live upstream.
    const prunableMissingPath = join(testState.dir, 'deleted-prunable-wt')
    const missingId = `${repo.id}::${prunableMissingPath}`
    store.setWorktreeMeta(hostWorktreeTarget({ id: missingId, hostId: 'local' }), {
      displayName: 'Deleted'
    })

    await createQueries(store, repo, async () => ({
      ok: true,
      worktrees: [
        gitWorktree(repoPath),
        gitWorktree(prunableMissingPath, { isMainWorktree: false, prunable: true })
      ]
    })).listDetected(repo)

    expect(store.getWorktreeMeta(missingId)).toBeDefined()
  })

  it('prunes missing worktree metadata even when stale session entries or prunable git rows exist', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: repoPath })
    store.addRepo(repo)

    const sessionOwnedMissingPath = join(testState.dir, 'deleted-session-wt')
    const sessionOwnedMissingId = `${repo.id}::${sessionOwnedMissingPath}`
    const prunableMissingPath = join(testState.dir, 'deleted-prunable-wt')
    const prunableMissingId = `${repo.id}::${prunableMissingPath}`

    store.setWorktreeMeta(hostWorktreeTarget({ id: sessionOwnedMissingId, hostId: 'local' }), {
      displayName: 'SessionGone'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: prunableMissingId, hostId: 'local' }), {
      displayName: 'PrunableGone'
    })
    store.parts.sessionSnapshots.patchWorkspaceSession({
      activeFileIdByWorktree: { [sessionOwnedMissingId]: null },
      activeBrowserTabIdByWorktree: { [sessionOwnedMissingId]: null },
      defaultTerminalTabsAppliedByWorktreeId: { [sessionOwnedMissingId]: true }
    })
    store.updateUI({ lastActiveWorktreeId: sessionOwnedMissingId })
    store.parts.mobileTabSelections.setMobileClientTabSelections({
      'device-1': {
        [sessionOwnedMissingId]: {
          activeTabId: 'tab-1',
          activeGroupId: null,
          activeTabIdByGroupId: {},
          recentTabIds: []
        }
      }
    })

    const result = await createQueries(store, repo, async () => ({
      ok: true,
      worktrees: [
        gitWorktree(repoPath),
        gitWorktree(prunableMissingPath, { isMainWorktree: false, prunable: true })
      ]
    })).listDetected(repo)

    expect(result.authoritative).toBe(true)
    expect(result.worktrees.map((w) => w.path)).toEqual([repoPath])
    expect(store.getWorktreeMeta(sessionOwnedMissingId)).toBeUndefined()
    expect(store.getWorktreeMeta(prunableMissingId)).toBeUndefined()
    expect(
      store.getWorkspaceSession().activeFileIdByWorktree?.[sessionOwnedMissingId]
    ).toBeUndefined()
    expect(store.getUI().lastActiveWorktreeId).toBeNull()
    expect(
      store.parts.mobileTabSelections.getMobileClientTabSelections()['device-1']
    ).toBeUndefined()
  })

  it('returns an authoritative empty listing and prunes metadata when the repo root directory itself is gone', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const goneRepoPath = join(testState.dir, 'gone-repo')
    const store = createStore()
    const repo = makeRepo({ id: 'repo-gone', path: goneRepoPath })
    store.addRepo(repo)
    const mainWorktreeId = `${repo.id}::${goneRepoPath}`
    store.setWorktreeMeta(hostWorktreeTarget({ id: mainWorktreeId, hostId: 'local' }), {
      displayName: 'agy-merge-gate'
    })
    store.parts.sessionSnapshots.patchWorkspaceSession({
      activeFileIdByWorktree: { [mainWorktreeId]: null }
    })

    const result = await createQueries(store, repo, (target) =>
      scanLocalRepoWorktreesForResolution(target.path, {})
    ).listDetected(repo)

    expect(result.authoritative).toBe(true)
    expect(result.worktrees).toEqual([])
    expect(store.getWorktreeMeta(mainWorktreeId)).toBeUndefined()
    expect(store.getWorkspaceSession().activeFileIdByWorktree?.[mainWorktreeId]).toBeUndefined()
  })

  it('keeps a missing workspace that still has an unsaved draft (upstream #42580 draft guard)', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: repoPath })
    store.addRepo(repo)
    const draftedPath = join(testState.dir, 'deleted-drafted-wt')
    const draftedId = `${repo.id}::${draftedPath}`
    const cleanPath = join(testState.dir, 'deleted-clean-wt')
    const cleanId = `${repo.id}::${cleanPath}`
    for (const [id, displayName] of [
      [draftedId, 'DraftedGone'],
      [cleanId, 'CleanGone']
    ]) {
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { displayName })
    }
    const draft = {
      filePath: join(draftedPath, 'notes.md'),
      relativePath: 'notes.md',
      worktreeId: draftedId,
      language: 'markdown',
      dirtyDraftContent: 'unsaved'
    }
    store.parts.sessionSnapshots.patchWorkspaceSession({
      openFilesByWorktree: { [draftedId]: [draft] },
      activeFileIdByWorktree: { [draftedId]: null, [cleanId]: null }
    })
    store.updateUI({ lastActiveWorktreeId: draftedId })

    const result = await createQueries(store, repo, async () => ({
      ok: true,
      worktrees: [gitWorktree(repoPath)]
    })).listDetected(repo)

    expect(result.authoritative).toBe(true)
    expect(store.getWorktreeMeta(cleanId)).toBeUndefined()
    expect(store.getWorktreeMeta(draftedId)?.displayName).toBe('DraftedGone')
    expect(store.getWorkspaceSession().openFilesByWorktree?.[draftedId]).toEqual([draft])
    expect(store.getUI().lastActiveWorktreeId).toBe(draftedId)
  })

  it('skips a workspace whose draft is saved in another host partition', () => {
    const goneId = `repo-1::${join(testState.dir, 'gone')}`
    const draftedId = `repo-1::${join(testState.dir, 'drafted')}`
    const removed: string[] = []
    const session = (files: Record<string, { dirtyDraftContent?: string }[]>) => ({
      openFilesByWorktree: files
    })
    const store = {
      removeWorkspaceSessionStateForWorktree: (target: { id: string }) => removed.push(target.id),
      getWorkspaceSessionHostIds: () => ['local', 'ssh:box'],
      getWorkspaceSession: (hostId?: string | null) =>
        hostId === 'ssh:box'
          ? session({ [draftedId]: [{ dirtyDraftContent: 'unsaved' }] })
          : session({ [goneId]: [{}] })
    }
    prepareMissingLocalWorktreeMetadataPrune(store, [
      { worktreeId: goneId },
      { worktreeId: draftedId }
    ])
    expect(removed).toEqual([goneId])
  })
})
