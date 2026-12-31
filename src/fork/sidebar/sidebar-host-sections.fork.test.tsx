// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { Repo } from '../../shared/repository/repo-types'
import type { Worktree } from '../../shared/worktree/types'
import {
  preferSidebarProjectGrouping,
  registerSidebarPreferProjectGrouping
} from '../../shared/fork-hooks/sidebar-host-sections'
import { useAppStore } from '../../renderer/src/store'
import { useSidebarSectionRows } from '../../renderer/src/components/sidebar/worktree-list/listing/use-section-rows'
import type { SectionRowsArgs } from '../../renderer/src/components/sidebar/worktree-list/listing/sidebar-list-model'

const ENV_A = 'env-alpha'
const ENV_B = 'env-beta'
const HOST_A = toRuntimeExecutionHostId(ENV_A)
const HOST_B = toRuntimeExecutionHostId(ENV_B)

function makeRepo(id: string, hostId: ExecutionHostId): Repo {
  return {
    id,
    path: `/srv/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0,
    ...(hostId === LOCAL_EXECUTION_HOST_ID
      ? {}
      : {
          executionHostId: hostId,
          runtimeEnvironmentId: hostId.replace(/^runtime:/, '')
        })
  }
}

function makeWorktree(id: string, repoId: string, hostId: ExecutionHostId): Worktree {
  return {
    id,
    repoId,
    path: `/srv/${repoId}/${id}`,
    branch: 'refs/heads/main',
    head: 'abc',
    isBare: false,
    isMainWorktree: true,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    comment: '',
    isUnread: false,
    isPinned: false,
    displayName: id,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId
  }
}

function makeSectionRowsArgs(repos: readonly Repo[], worktrees: Worktree[]): SectionRowsArgs {
  const repoMap = new Map<string, Repo>()
  for (const repo of repos) {
    if (!repoMap.has(repo.id)) {
      repoMap.set(repo.id, repo)
    }
  }
  return {
    groupBy: 'repo',
    hideDefaultBranchWorkspace: false,
    sortBy: 'manual',
    projectOrderBy: 'manual',
    pinnedDisplayPolicy: 'single-location',
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    worktrees,
    doneLaneOrder: [],
    repos,
    repoMap,
    worktreeMap: new Map(worktrees.map((worktree) => [worktree.id, worktree])),
    worktreeLineageById: {},
    prCache: null,
    settings: getDefaultSettings('/tmp'),
    workspaceStatuses: [],
    effectiveCollapsedGroups: new Set(),
    projectGrouping: {
      projects: [],
      projectHostSetups: [],
      groupingSettings: {}
    },
    visibleReposForRows: repos,
    visibleProjectGroupsForRows: [],
    visibleFolderWorkspacesForRows: [],
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    filterRepoIds: [],
    sweepsSleepingMainWorktrees: false,
    visibleWorkspaceHostIds: null,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE
  }
}

describe('sidebar host sections hook (preferProjectGrouping)', () => {
  beforeEach(() => {
    registerSidebarPreferProjectGrouping(undefined)
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {},
      runtimeEnvironments: [
        {
          id: ENV_A,
          name: 'Alpha Server',
          endpoints: [],
          preferredEndpointId: 'ep-a',
          lastUsedAt: null,
          runtimeId: null,
          createdAt: 0,
          updatedAt: 0
        },
        {
          id: ENV_B,
          name: 'Beta Server',
          endpoints: [],
          preferredEndpointId: 'ep-b',
          lastUsedAt: null,
          runtimeId: null,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      workspaceHostOrder: [LOCAL_EXECUTION_HOST_ID, HOST_A, HOST_B]
    })
  })

  afterEach(() => {
    registerSidebarPreferProjectGrouping(undefined)
    cleanup()
  })

  it('defaults to upstream preferProjectGrouping=true when unregistered', () => {
    expect(preferSidebarProjectGrouping()).toBe(true)

    const repos = [
      makeRepo('orca', LOCAL_EXECUTION_HOST_ID),
      makeRepo('orca', HOST_A),
      makeRepo('orca', HOST_B)
    ]
    const worktrees = [
      makeWorktree('orca::local', 'orca', LOCAL_EXECUTION_HOST_ID),
      makeWorktree('orca::alpha', 'orca', HOST_A),
      makeWorktree('orca::beta', 'orca', HOST_B)
    ]

    const { result } = renderHook(() =>
      useSidebarSectionRows(makeSectionRowsArgs(repos, worktrees))
    )

    expect(result.current.sectionRows.some((row) => row.type === 'host-header')).toBe(false)
    expect(
      result.current.sectionRows.filter((row) => row.type === 'item').map((row) => row.worktree.id)
    ).toEqual(['orca::local', 'orca::alpha', 'orca::beta'])
  })

  it('separates workspaces by host section in All hosts scope once registered as false', () => {
    registerSidebarPreferProjectGrouping(false)
    expect(preferSidebarProjectGrouping()).toBe(false)

    const repos = [
      makeRepo('orca', LOCAL_EXECUTION_HOST_ID),
      makeRepo('orca', HOST_A),
      makeRepo('orca', HOST_B)
    ]
    const worktrees = [
      makeWorktree('orca::local', 'orca', LOCAL_EXECUTION_HOST_ID),
      makeWorktree('orca::alpha', 'orca', HOST_A),
      makeWorktree('orca::beta', 'orca', HOST_B)
    ]

    const { result } = renderHook(() =>
      useSidebarSectionRows(makeSectionRowsArgs(repos, worktrees))
    )

    const hostHeaders = result.current.sectionRows.filter((row) => row.type === 'host-header')
    expect(hostHeaders.map((row) => row.hostId)).toEqual([LOCAL_EXECUTION_HOST_ID, HOST_A, HOST_B])
    expect(
      result.current.sectionRows.filter((row) => row.type === 'item').map((row) => row.worktree.id)
    ).toEqual(['orca::local', 'orca::alpha', 'orca::beta'])
  })

  it('separates workspaces by host section under None grouping as well when registered as false', () => {
    registerSidebarPreferProjectGrouping(false)

    const repos = [
      makeRepo('orca', LOCAL_EXECUTION_HOST_ID),
      makeRepo('orca', HOST_A),
      makeRepo('orca', HOST_B)
    ]
    const worktrees = [
      makeWorktree('orca::local', 'orca', LOCAL_EXECUTION_HOST_ID),
      makeWorktree('orca::alpha', 'orca', HOST_A),
      makeWorktree('orca::beta', 'orca', HOST_B)
    ]

    const { result } = renderHook(() =>
      useSidebarSectionRows({ ...makeSectionRowsArgs(repos, worktrees), groupBy: 'none' })
    )

    const hostHeaders = result.current.sectionRows.filter((row) => row.type === 'host-header')
    expect(hostHeaders.map((row) => row.hostId)).toEqual([LOCAL_EXECUTION_HOST_ID, HOST_A, HOST_B])
  })

  it('keeps upstream single-host behavior (no host header) when only one host has rows', () => {
    registerSidebarPreferProjectGrouping(false)

    const repos = [makeRepo('orca', LOCAL_EXECUTION_HOST_ID)]
    const worktrees = [makeWorktree('orca::local', 'orca', LOCAL_EXECUTION_HOST_ID)]

    const { result } = renderHook(() =>
      useSidebarSectionRows(makeSectionRowsArgs(repos, worktrees))
    )

    expect(result.current.sectionRows.some((row) => row.type === 'host-header')).toBe(false)
  })
})
