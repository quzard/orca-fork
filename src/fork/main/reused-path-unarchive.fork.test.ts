import { describe, expect, it, vi } from 'vitest'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { Repo } from '../../shared/repository/repo-types'

vi.mock('../../main/ipc/worktrees/linked-paths/worktree-symlinks', () => ({
  createWorktreeCopiedPaths: vi.fn(),
  createWorktreeLinkedPaths: vi.fn(),
  createWorktreeSharedPaths: vi.fn()
}))
vi.mock('../../main/git/worktrees/content-paths/worktree-include-file', () => ({
  resolveWorktreeIncludePaths: vi.fn(async () => [])
}))
vi.mock('../../main/git/worktrees/content-paths/worktree-shared-directories', () => ({
  resolveWorktreeSharedDirectories: vi.fn(async () => [])
}))

import {
  mergeWorktreeMetaForWrite,
  type WorktreeMetaUpdateInput
} from '../../main/persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { materializeRuntimeLocalWorktree } from '../../main/runtime/workspaces/creation/runtime-local-worktree-materialization'
import { buildProvisionedRootMeta } from '../../main/workspaces/catalog/provisioned-root-checkout'
import { createWorktreeCreateTimingRecorder } from '../../main/workspaces/creation/worktree-create-timing'
import { registerReusedPathUnarchive } from '../../shared/fork-hooks/reused-path-unarchive'

const repo: Repo = {
  id: 'repo-1',
  path: '/srv/wt/project',
  displayName: 'Project',
  badgeColor: '#000000',
  addedAt: 1
}

// The runtime create a remote orcad runs: upstream #70527 passes replaceExisting with a fresh instanceId.
async function runtimeCreateWrites(): Promise<WorktreeMetaUpdateInput> {
  const setWorktreeMeta = vi.fn(
    (_target: HostWorktreeTarget, updates: WorktreeMetaUpdateInput) => ({
      ...updates,
      hostId: 'local'
    })
  )
  const store = {
    getProjectHostSetups: () => [],
    getRepos: () => [repo],
    setWorktreeMeta,
    updateRepo: vi.fn()
  }
  await materializeRuntimeLocalWorktree({
    request: { repoSelector: 'id:repo-1', name: 'checkout' },
    repo,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: create reads only getProjectHostSetups, getRepos, setWorktreeMeta, and updateRepo from the store.
    store: store as never,
    settings: { workspaceDir: '/srv/wt', nestWorkspaces: true },
    created: {
      path: '/srv/wt/project/checkout',
      head: 'abc123',
      branch: 'checkout',
      isBare: false,
      isMainWorktree: false
    },
    remoteTrackingBase: null,
    sparseDirectories: [],
    checkoutExistingBranch: false,
    baseBranch: 'main',
    branchName: 'checkout',
    effectiveRequestedName: 'checkout',
    effectiveSanitizedName: 'checkout',
    displayNameKind: undefined,
    localWorktreeGitOptions: {},
    onMetadataPersisted: () => null,
    timing: createWorktreeCreateTimingRecorder()
  })
  const written = setWorktreeMeta.mock.calls[0]?.[1]
  expect(written?.instanceId).toEqual(expect.any(String))
  return written ?? {}
}

function provisionedRootMeta(): Partial<WorktreeMeta> {
  return buildProvisionedRootMeta(
    { getSettings: () => ({ workspaceDir: '/srv/wt', nestWorkspaces: false }) },
    repo,
    { name: 'checkout' },
    { branchName: 'checkout', now: 1, source: 'desktop' }
  )
}

// Same repo+path metadata merges; a create on a soft-deleted path must not inherit isArchived.
describe('creating on a reused path', () => {
  it('keeps upstream metadata while the fork is unregistered', async () => {
    const runtimeWrite = await runtimeCreateWrites()
    expect(runtimeWrite.replaceExisting).toBe(true)
    expect('isArchived' in runtimeWrite).toBe(false)
    expect('isArchived' in provisionedRootMeta()).toBe(false)
  })

  it('clears isArchived on runtime create via upstream replaceExisting and on provisioned root via hook', async () => {
    registerReusedPathUnarchive()
    const archived = mergeWorktreeMetaForWrite(undefined, {
      isArchived: true,
      instanceId: 'stale-instance'
    })
    const runtimeMerged = mergeWorktreeMetaForWrite(archived, await runtimeCreateWrites())
    expect(runtimeMerged.isArchived).toBe(false)
    expect(runtimeMerged.instanceId).not.toBe('stale-instance')

    const provisioned = provisionedRootMeta()
    expect(provisioned.isArchived).toBe(false)
    expect(provisioned.instanceId).toEqual(expect.any(String))
  })
})
