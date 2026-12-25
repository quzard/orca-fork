// fork: 本地目录已不存在的仓库或工作区，在权威扫描确认路径缺失（ENOENT/ENOTDIR）后自动清理残留会话与元数据。
import { readdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { registerMissingWorktreeMetadataCleanup } from '../../shared/fork-hooks/missing-worktree-metadata'
import type {
  PersistedMobileClientTabSelections,
  PersistedState
} from '../../shared/orca-profiles/persisted-state-types'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../shared/worktree/host-qualified-identity'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import {
  getErrorCode,
  isNotGitRepositoryError
} from '../../main/git/worktrees/worktree-operation-options'
import {
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../main/workspaces/removal/worktree-removal-table'
import { draftedCandidateKeys } from '../../main/persistence/tracking-repos/missing-local-worktree-session-pruning'
import { worktreeRetentionIdComparisonKey } from '../../main/workspaces/catalog/worktree-retention-path-comparison'

type PruneSessionStore = {
  removeWorkspaceSessionStateForWorktree?: (target: HostWorktreeTarget) => void
  getUI?: () => { lastActiveWorktreeId?: string | null }
  updateUI?: (updates: { lastActiveWorktreeId: null }) => void
  getMobileClientTabSelections?: () => PersistedMobileClientTabSelections
  setMobileClientTabSelections?: (next: PersistedMobileClientTabSelections) => void
  getWorkspaceSession?: (hostId?: string | null) => PersistedState['workspaceSession']
  getWorkspaceSessionHostIds?: () => ExecutionHostId[]
  parts?: {
    sessions?: {
      removeWorkspaceSessionStateForWorktree?: (target: HostWorktreeTarget) => void
    }
    mobileTabSelections?: {
      getMobileClientTabSelections?: () => PersistedMobileClientTabSelections
      setMobileClientTabSelections?: (next: PersistedMobileClientTabSelections) => void
    }
  }
}

/** 上游 #42580 的草稿保护：任一主机分区里还有未保存草稿的工作区不释放会话，元数据也就留着。 */
function worktreeIdsWithUnsavedDrafts(
  store: PruneSessionStore,
  worktreeIds: readonly string[],
  platform: NodeJS.Platform
): Set<string> {
  if (typeof store.getWorkspaceSession !== 'function') {
    return new Set()
  }
  const sessionFor = store.getWorkspaceSession.bind(store)
  const hostIds = store.getWorkspaceSessionHostIds?.() ?? [LOCAL_EXECUTION_HOST_ID]
  const sessions: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'> = {
    workspaceSession: sessionFor(LOCAL_EXECUTION_HOST_ID),
    workspaceSessionsByHostId: Object.fromEntries(
      hostIds
        .filter((hostId) => hostId !== LOCAL_EXECUTION_HOST_ID)
        .map((hostId) => [hostId, sessionFor(hostId)])
    )
  }
  const keyOf = (worktreeId: string): string | null =>
    worktreeRetentionIdComparisonKey(worktreeId, platform)
  const candidateKeys = new Set(worktreeIds.flatMap((id) => keyOf(id) ?? []))
  const drafted = draftedCandidateKeys(sessions, candidateKeys, platform)
  return new Set(
    worktreeIds.filter((worktreeId) => {
      const key = keyOf(worktreeId)
      return key !== null && drafted.has(key)
    })
  )
}

async function isNonEmptyDirectory(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length > 0
  } catch {
    return false
  }
}

/**
 * 只有磁盘确认仓库已删除才返回权威空列表；拿不准就返回 null，保留上游的卸载盘行为。
 * 已删除：根路径 `ENOTDIR`、根路径不是目录、根路径 `ENOENT` 且父目录存在并非空、根目录非空但已不是仓库。
 * 视为卸载盘：stat 报 `ENODEV`/`ESTALE`/`EIO` 等、父目录也不在或是空目录（挂载点）、根目录是空目录。
 */
export async function resolveMissingRepoWorktreeScan(
  repoPath: string,
  error: unknown
): Promise<{ ok: boolean; worktrees: GitWorktreeInfo[] } | null> {
  const notRepository = isNotGitRepositoryError(error)
  if (getErrorCode(error) !== 'ENOENT' && !notRepository) {
    return null
  }
  const deleted = { ok: true, worktrees: [] }
  try {
    const info = await stat(repoPath)
    if (!info.isDirectory()) {
      return deleted
    }
  } catch (statErr) {
    const code = getErrorCode(statErr)
    if (code === 'ENOTDIR') {
      return deleted
    }
    return code === 'ENOENT' && (await isNonEmptyDirectory(dirname(repoPath))) ? deleted : null
  }
  return notRepository && (await isNonEmptyDirectory(repoPath)) ? deleted : null
}

export function filterLiveGitWorktrees(
  gitWorktrees: readonly GitWorktreeInfo[]
): GitWorktreeInfo[] {
  return gitWorktrees.filter((worktree) => !worktree.prunable || Boolean(worktree.removalError))
}

export function prepareMissingLocalWorktreeMetadataPrune(
  rawStore: unknown,
  missingMetadata: readonly { worktreeId: string }[],
  platform: NodeJS.Platform = process.platform
): void {
  if (!rawStore || typeof rawStore !== 'object' || missingMetadata.length === 0) {
    return
  }
  const store = rawStore as PruneSessionStore
  const settledIds = missingMetadata
    .map(({ worktreeId }) => worktreeId)
    .filter(
      (worktreeId) =>
        !pendingWorktreeRemovals.has(worktreeId) && !failedWorktreeRemovals.has(worktreeId)
    )
  const drafted = worktreeIdsWithUnsavedDrafts(store, settledIds, platform)
  const removableIds = settledIds.filter((worktreeId) => !drafted.has(worktreeId))
  if (removableIds.length === 0) {
    return
  }
  const removableSet = new Set(removableIds)
  const removeSessionState = store.parts?.sessions?.removeWorkspaceSessionStateForWorktree
    ? store.parts.sessions.removeWorkspaceSessionStateForWorktree.bind(store.parts.sessions)
    : store.removeWorkspaceSessionStateForWorktree?.bind(store)
  if (removeSessionState) {
    for (const worktreeId of removableIds) {
      removeSessionState(hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }))
    }
  }
  if (typeof store.getUI === 'function' && typeof store.updateUI === 'function') {
    const lastActive = store.getUI().lastActiveWorktreeId
    if (lastActive && removableSet.has(lastActive)) {
      store.updateUI({ lastActiveWorktreeId: null })
    }
  }
  const mobilePart = store.parts?.mobileTabSelections
  const getMobileTabs = mobilePart?.getMobileClientTabSelections
    ? mobilePart.getMobileClientTabSelections.bind(mobilePart)
    : store.getMobileClientTabSelections?.bind(store)
  const setMobileTabs = mobilePart?.setMobileClientTabSelections
    ? mobilePart.setMobileClientTabSelections.bind(mobilePart)
    : store.setMobileClientTabSelections?.bind(store)
  if (getMobileTabs && setMobileTabs) {
    const current = getMobileTabs()
    let mutated = false
    const next: PersistedMobileClientTabSelections = {}
    for (const [deviceId, selections] of Object.entries(current)) {
      const filteredEntries = Object.entries(selections).filter(
        ([worktreeId]) => !removableSet.has(worktreeId)
      )
      if (filteredEntries.length !== Object.keys(selections).length) {
        mutated = true
      }
      if (filteredEntries.length > 0) {
        next[deviceId] = Object.fromEntries(filteredEntries)
      }
    }
    if (mutated) {
      setMobileTabs(next)
    }
  }
}

export function registerMissingWorktreeMetadataCleanupInMain(): void {
  registerMissingWorktreeMetadataCleanup({
    resolveMissingRepoScan: resolveMissingRepoWorktreeScan,
    filterLiveGitWorktrees,
    prepareMissingMetadataPrune: prepareMissingLocalWorktreeMetadataPrune
  })
}
