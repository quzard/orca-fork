// fork: main-process registrations. Imported from the desktop and from orcad, before scans.

import { registerDeferBrowserSessionProxy } from '../../shared/fork-hooks/startup'
import { registerImportedWorktreePath } from '../../shared/fork-hooks/imported-worktree-path'
import { registerMissingWorktreeMetadataCleanup } from '../../shared/fork-hooks/missing-worktree-metadata'
import { registerForkBuild } from '../../shared/fork-hooks/update-feed'
import { registerReusedPathUnarchive } from '../../shared/fork-hooks/reused-path-unarchive'
import { registerBotOfferAccountReadyInMain } from './bot-offer-account-ready'
import { registerEgoLiteCookieBrowser } from '../ego-lite-cookie-browser'
import { registerRemoteRuntimeProxyInMain } from './remote-runtime-proxy'

/** Desktop and orcad. The renderer must not import this file. */
export function registerForkMainModules(): void {
  // orcad 不走 registerForkModules，这里也登记，免得它去拉上游的 agent 状态规则。
  registerForkBuild()
  // orcad 不走 registerForkModules。远端导入在这台机器上发现浏览器，所以这里也登记。
  // 延迟加载避免把 browser-cookie-source-profiles 拉进 index.ts 静态启动闭包（影响 worker 预算）。
  registerEgoLiteCookieBrowser()
  void import('./ego-lite-cookie-detection')
    .then(({ registerEgoLiteCookieDetection }) => {
      registerEgoLiteCookieDetection()
    })
    .catch((error) => {
      console.warn('[ego-lite-cookie-detection] failed to register:', error)
    })
  registerDeferBrowserSessionProxy(true)
  // 延迟加载 repo-detection 和 missing-worktree-metadata-cleanup，避免把持久化与工作区布局拉进 index.ts 静态启动闭包。
  registerImportedWorktreePath(async (repoPath) =>
    (await import('../../main/git/repositories/discovery/repo-detection')).getGitRepoRootAsync(
      repoPath
    )
  )
  registerReusedPathUnarchive()
  registerMissingWorktreeMetadataCleanup({
    resolveMissingRepoScan: async (repoPath, error) =>
      (await import('./missing-worktree-metadata-cleanup')).resolveMissingRepoWorktreeScan(
        repoPath,
        error
      ),
    filterLiveGitWorktrees: (gitWorktrees) =>
      gitWorktrees.filter((worktree) => !worktree.prunable || Boolean(worktree.removalError)),
    prepareMissingMetadataPrune: async (store, missingMetadata) =>
      (
        await import('./missing-worktree-metadata-cleanup')
      ).prepareMissingLocalWorktreeMetadataPrune(store, missingMetadata)
  })
  registerBotOfferAccountReadyInMain()
  registerRemoteRuntimeProxyInMain()
}

/** orcad only, before upstream installs its host adapters. */
export function installForkOrcadHost(): void {
  registerForkMainModules()
}
