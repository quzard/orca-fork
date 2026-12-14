// fork: main-process registrations. Imported from the desktop and from orcad, before scans.

import { registerDeferBrowserSessionProxy } from '../../shared/fork-hooks/startup'
import { getGitRepoRootAsync } from '../../main/git/repositories/discovery/repo-detection'
import { registerImportedWorktreePath } from '../../shared/fork-hooks/imported-worktree-path'
import { registerForkBuild } from '../../shared/fork-hooks/update-feed'
import { registerReusedPathUnarchive } from '../../shared/fork-hooks/reused-path-unarchive'
import { registerMissingWorktreeMetadataCleanupInMain } from './missing-worktree-metadata-cleanup'
import { registerBotOfferAccountReadyInMain } from './bot-offer-account-ready'
import { registerEgoLiteCookieBrowser } from '../ego-lite-cookie-browser'
import { registerEgoLiteCookieDetection } from './ego-lite-cookie-detection'
import { registerRemoteRuntimeProxyInMain } from './remote-runtime-proxy'

/** Desktop and orcad. The renderer must not import this file. */
export function registerForkMainModules(): void {
  // orcad 不走 registerForkModules，这里也登记，免得它去拉上游的 agent 状态规则。
  registerForkBuild()
  // orcad 不走 registerForkModules。远端导入在这台机器上发现浏览器，所以这里也登记。
  registerEgoLiteCookieBrowser()
  registerEgoLiteCookieDetection()
  registerDeferBrowserSessionProxy(true)
  registerImportedWorktreePath(getGitRepoRootAsync)
  registerReusedPathUnarchive()
  registerMissingWorktreeMetadataCleanupInMain()
  registerBotOfferAccountReadyInMain()
  registerRemoteRuntimeProxyInMain()
}

/** orcad only, before upstream installs its host adapters. */
export function installForkOrcadHost(): void {
  registerForkMainModules()
}
