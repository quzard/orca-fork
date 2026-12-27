import { vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../../../main/runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'

export type WorktreeRuntimeStub = {
  resolveRemoteTrackingBase: ReturnType<typeof vi.fn>
  hasRemoteTrackingRef: ReturnType<typeof vi.fn>
  getOrStartRemoteTrackingBaseRefresh: ReturnType<typeof vi.fn>
  getOrStartRemoteFetch: ReturnType<typeof vi.fn>
  fetchRemoteWithCache: ReturnType<typeof vi.fn>
  remoteFetches: {
    resolveRemoteTrackingBase: ReturnType<typeof vi.fn>
    hasRemoteTrackingRef: ReturnType<typeof vi.fn>
    getOrStartRemoteTrackingBaseRefresh: ReturnType<typeof vi.fn>
    getOrStartRemoteFetch: ReturnType<typeof vi.fn>
    fetchRemoteWithCache: ReturnType<typeof vi.fn>
  }
  emitWorktreeBaseStatus: ReturnType<typeof vi.fn>
  recordOptimisticReconcileToken: ReturnType<typeof vi.fn>
  reconcileWorktreeBaseStatus: ReturnType<typeof vi.fn>
  clearOptimisticReconcileToken: ReturnType<typeof vi.fn>
  releaseRemovedWorktreeHostSessions: ReturnType<typeof vi.fn>
  resolveManagedMrBase: ReturnType<typeof vi.fn>
  getSetupTerminalTitle: ReturnType<typeof vi.fn>
  createTerminal: ReturnType<typeof vi.fn>
  invalidateWorktreeCatalog: ReturnType<typeof vi.fn>
  splitTerminal: ReturnType<typeof vi.fn>
  notifyWorktreesChangedForRemoteClients: ReturnType<typeof vi.fn>
  closeFileWatchersForRemoval: ReturnType<typeof vi.fn>
  acquireFileWatcherRemoval: ReturnType<typeof vi.fn>
  publishWorktreeRemovalChange: ReturnType<typeof vi.fn>
  windowOwnership: {
    reconcileNewProjectWorkspacesIfDirty: ReturnType<typeof vi.fn>
    claim: ReturnType<typeof vi.fn>
  }
  resolveWorkspaceIdentity: ReturnType<typeof vi.fn>
  workspaceLifecycle: WorkspaceLifecycleQueue | null
  parts: {
    events: {
      notifyWorktreesChangedForRemoteClients: ReturnType<typeof vi.fn>
    }
    workspaceCreation: {
      noteWorkspaceCreated: ReturnType<typeof vi.fn>
    }
  }
}

/** Minimal create-flow runtime. */
export function createWorktreeRuntimeStub(mainWindow?: {
  webContents: { send: (channel: string, ...args: unknown[]) => unknown }
}): WorktreeRuntimeStub {
  const resolveRemoteTrackingBase = vi.fn().mockResolvedValue(null)
  const hasRemoteTrackingRef = vi.fn().mockResolvedValue(false)
  const getOrStartRemoteTrackingBaseRefresh = vi.fn().mockResolvedValue({ ok: true })
  const getOrStartRemoteFetch = vi.fn().mockResolvedValue({ ok: true })
  const fetchRemoteWithCache = vi.fn().mockResolvedValue(undefined)
  const notifyWorktreesChangedForRemoteClients = vi.fn()
  const runtimeStub: WorktreeRuntimeStub = {
    workspaceLifecycle: ORCA_SIDEBAR_INPUTS_IS_MAIN ? new WorkspaceLifecycleQueue() : null,
    resolveRemoteTrackingBase,
    hasRemoteTrackingRef,
    getOrStartRemoteTrackingBaseRefresh,
    getOrStartRemoteFetch,
    fetchRemoteWithCache,
    remoteFetches: {
      resolveRemoteTrackingBase,
      hasRemoteTrackingRef,
      getOrStartRemoteTrackingBaseRefresh,
      getOrStartRemoteFetch,
      fetchRemoteWithCache
    },
    emitWorktreeBaseStatus: vi.fn(),
    recordOptimisticReconcileToken: vi.fn().mockReturnValue('token-1'),
    reconcileWorktreeBaseStatus: vi.fn(),
    clearOptimisticReconcileToken: vi.fn(),
    releaseRemovedWorktreeHostSessions: vi.fn(),
    resolveManagedMrBase: vi.fn().mockResolvedValue({ baseBranch: 'origin/mr-branch' }),
    getSetupTerminalTitle: vi.fn().mockReturnValue('Setup'),
    createTerminal: vi.fn().mockResolvedValue({
      handle: 'term-startup',
      worktreeId: 'repo-1::/workspace/improve-dashboard',
      title: null,
      surface: 'visible'
    }),
    invalidateWorktreeCatalog: vi.fn(),
    splitTerminal: vi.fn().mockResolvedValue({
      handle: 'term-setup',
      tabId: 'tab-startup',
      paneRuntimeId: -1
    }),
    notifyWorktreesChangedForRemoteClients,
    closeFileWatchersForRemoval: vi.fn().mockResolvedValue(undefined),
    acquireFileWatcherRemoval: vi.fn(),
    publishWorktreeRemovalChange: vi.fn((repoId: string) => {
      mainWindow?.webContents.send('worktrees:changed', { repoId })
    }),
    windowOwnership: {
      reconcileNewProjectWorkspacesIfDirty: vi.fn(() => false),
      claim: vi.fn().mockResolvedValue({ ok: true })
    },
    resolveWorkspaceIdentity: vi.fn((workspaceKey: string, hostId: string) => ({
      hostId,
      workspaceKey
    })),
    parts: {
      events: {
        notifyWorktreesChangedForRemoteClients
      },
      workspaceCreation: {
        noteWorkspaceCreated: vi.fn().mockResolvedValue(undefined)
      }
    }
  }
  runtimeStub.acquireFileWatcherRemoval.mockImplementation(
    async (worktreePath: string, connectionId?: string) => {
      await (
        runtimeStub.closeFileWatchersForRemoval as (
          worktreePath: string,
          connectionId?: string
        ) => Promise<void>
      )(worktreePath, connectionId)
      return {
        finish: vi.fn().mockResolvedValue(undefined)
      }
    }
  )
  return runtimeStub
}
