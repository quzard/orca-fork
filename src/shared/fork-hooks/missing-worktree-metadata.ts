// fork: 本地目录已不存在的工作区在权威扫描时自动清理会话引用与工作区元数据。
import type { GitWorktreeInfo } from '../worktree/types'

export type MissingRepoWorktreeScanFallback = (
  repoPath: string,
  error: unknown
) => Promise<{ ok: boolean; worktrees: GitWorktreeInfo[] } | null>

export type FilterLiveGitWorktrees = (gitWorktrees: readonly GitWorktreeInfo[]) => GitWorktreeInfo[]

export type PrepareMissingLocalWorktreeMetadataPrune = (
  store: unknown,
  missingMetadata: readonly { worktreeId: string }[]
) => Promise<void> | void

type MissingWorktreeMetadataCleanupHooks = {
  resolveMissingRepoScan: MissingRepoWorktreeScanFallback
  filterLiveGitWorktrees: FilterLiveGitWorktrees
  prepareMissingMetadataPrune: PrepareMissingLocalWorktreeMetadataPrune
}

let registeredHooks: MissingWorktreeMetadataCleanupHooks | undefined

export function registerMissingWorktreeMetadataCleanup(
  hooks: MissingWorktreeMetadataCleanupHooks | undefined
): void {
  registeredHooks = hooks
}

export async function resolveRegisteredMissingRepoWorktreeScan(
  repoPath: string,
  error: unknown
): Promise<{ ok: boolean; worktrees: GitWorktreeInfo[] } | null> {
  return registeredHooks ? await registeredHooks.resolveMissingRepoScan(repoPath, error) : null
}

/**
 * 桌面目录扫描：磁盘确认仓库根目录已删除时把失败换成空列表，桌面 listing 走权威空列表和元数据清理；
 * 其他失败照旧抛出（卸载盘保留卡片）。未登记时原样返回同一个 promise。
 */
export function withRegisteredDeletedRepoCatalogFallback(
  scan: Promise<GitWorktreeInfo[]>,
  repoPath: string
): Promise<GitWorktreeInfo[]> {
  const hooks = registeredHooks
  return hooks
    ? scan.catch(async (error: unknown) => {
        const resolved = await hooks.resolveMissingRepoScan(repoPath, error)
        if (resolved?.ok) {
          return resolved.worktrees
        }
        throw error
      })
    : scan
}

/** 上游确认仓库目录不在或已不是仓库时只报 trueEmpty（不算权威）。登记后按权威空列表处理，残留元数据才会清掉。 */
export function resolveRegisteredTrueEmptyRepoScan(): {
  ok: true
  worktrees: GitWorktreeInfo[]
} | null {
  return registeredHooks ? { ok: true, worktrees: [] } : null
}

export function filterRegisteredLiveGitWorktrees<T extends readonly GitWorktreeInfo[]>(
  gitWorktrees: T
): T {
  return registeredHooks
    ? (registeredHooks.filterLiveGitWorktrees(gitWorktrees) as unknown as T)
    : gitWorktrees
}

export function allowRegisteredEmptyScanMetadataPrune(): boolean {
  return Boolean(registeredHooks)
}

export function selectRegisteredProbeableMetadataCandidates<
  TScan extends { metadata: readonly TMetadata[] },
  TMetadata
>(
  store: {
    selectProbeableLocalWorktreeMetadataCandidates?: (scan: TScan) => readonly TMetadata[]
    parts?: {
      metadata?: {
        selectProbeableLocalWorktreeMetadataCandidates?: (scan: TScan) => readonly TMetadata[]
      }
    }
  },
  scan: TScan
): readonly TMetadata[] {
  if (registeredHooks) {
    return scan.metadata
  }
  return (
    store.parts?.metadata?.selectProbeableLocalWorktreeMetadataCandidates?.(scan) ??
    store.selectProbeableLocalWorktreeMetadataCandidates?.(scan) ??
    scan.metadata
  )
}

export function prepareRegisteredMissingLocalWorktreeMetadataPrune(
  store: unknown,
  missingMetadata: readonly { worktreeId: string }[]
): Promise<void> | void {
  return registeredHooks?.prepareMissingMetadataPrune(store, missingMetadata)
}
