import {
  resolveRegisteredMissingRepoWorktreeScan,
  resolveRegisteredTrueEmptyRepoScan
} from '../../../../shared/fork-hooks/missing-worktree-metadata'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listWorktreesSharedStrictAllowingTrueEmpty } from '../../../git/worktrees/catalog/worktree-scan-cache'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

export type RuntimeWorktreeScanResult =
  | { ok: true; worktrees: GitWorktreeInfo[] }
  | { ok: false; worktrees: GitWorktreeInfo[]; trueEmpty?: boolean; error?: unknown }

/**
 * Runtime readers never treat an empty catalog as success; `trueEmpty` tells the shared owner it was confirmed.
 * A failure keeps Git's error: desktop readers join this flight and explain the failure from it.
 */
export async function scanLocalRepoWorktreesForResolution(
  repoPath: string,
  options: LocalProjectWorktreeGitOptions
): Promise<RuntimeWorktreeScanResult> {
  try {
    // Equivalent requests from other registrations of this path join one Git process.
    const worktrees = options.wslDistro
      ? await listWorktreesSharedStrictAllowingTrueEmpty(repoPath, options)
      : await listWorktreesSharedStrictAllowingTrueEmpty(repoPath)
    return worktrees.length > 0
      ? { ok: true, worktrees }
      : (resolveRegisteredTrueEmptyRepoScan() ?? { ok: false, worktrees: [], trueEmpty: true })
  } catch (error) {
    return (
      (await resolveRegisteredMissingRepoWorktreeScan(repoPath, error)) ?? {
        ok: false,
        worktrees: [],
        error
      }
    )
  }
}
