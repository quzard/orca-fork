// fork: updater collaborator helpers for keeping staged fork updates across failed checks
// and starting background downloads without putting logic into upstream updater files.
import type { UpdaterCollaborators } from '../../main/updater/updater-collaborators'
import { AUTO_UPDATE_RETRY_INTERVAL_MS } from '../../main/updater/lifecycle/updater-state'
import {
  FORK_BACKGROUND_CHECK_FAILURE_LOG,
  armForkBackgroundDownload,
  disarmForkBackgroundDownload,
  forkBackgroundDownloadFollowUp,
  planForkCheckFailure
} from './fork-background-download'

/** A failed check must not drop a downloaded or staging fork update. */
export function keepForkStagedUpdate(
  updater: Pick<UpdaterCollaborators, 'feed' | 'available' | 'check' | 'status' | 'schedule'>,
  userInitiated?: boolean
): boolean {
  const plan = planForkCheckFailure(updater.status.current.state, Boolean(userInitiated), {
    localBuild: updater.feed.source === 'local',
    pinned: updater.feed.isPinnedBuild
  })
  if (plan.kind === 'none') {
    return false
  }
  console.info(FORK_BACKGROUND_CHECK_FAILURE_LOG)
  updater.check.finish()
  updater.available.offer(plan.version)
  if (plan.kind === 'restart') {
    updater.status.send({
      state: 'downloaded',
      version: plan.version,
      releaseUrl: updater.available.releaseUrl ?? undefined
    })
  }
  if (plan.kind === 'staging') {
    updater.status.send({ state: 'downloading', percent: 100, version: plan.version })
  }
  if (!userInitiated) {
    updater.schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
  }
  return true
}

/** Sync or post-async follow-up after download(): disarm and show manual offer if download did not start. */
export function finishForkBackgroundDownloadStart(
  updater: Pick<UpdaterCollaborators, 'status'>,
  version: string
): void {
  const followUp = forkBackgroundDownloadFollowUp(updater.status.current)
  if (followUp === 'started') {
    return
  }
  if (!disarmForkBackgroundDownload(version)) {
    return
  }
  if (
    followUp === 'show-offer' ||
    updater.status.current.state === 'checking' ||
    updater.status.current.state === 'idle'
  ) {
    updater.status.send({ state: 'available', version, changelog: null })
  }
}

/** Disarms an aborted/rejected async Linux installability check and restores the manual offer if still checking/idle. */
export function abortForkLinuxBackgroundDownload(
  updater: Pick<UpdaterCollaborators, 'status'>,
  version: string
): void {
  if (!disarmForkBackgroundDownload(version)) {
    return
  }
  const state = updater.status.current.state
  if (state === 'checking' || state === 'idle') {
    updater.status.send({ state: 'available', version, changelog: null })
  }
}

/** Surfaces an externally managed Linux release as a manual offer instead of an error during background checks. */
export function settleForkExternallyManagedLinux(
  updater: Pick<UpdaterCollaborators, 'status'>,
  version: string
): boolean {
  if (!disarmForkBackgroundDownload(version)) {
    return false
  }
  updater.status.send({
    state: 'available',
    version,
    changelog: null,
    externallyManaged: true
  })
  return true
}

/** fork 源后台下载：先标成可下载再走 download，失败时不把请求错误写进日志。 */
export function downloadForkBackgroundUpdate(
  updater: Pick<UpdaterCollaborators, 'available' | 'status' | 'downloads'>,
  version: string
): void {
  updater.available.offer(version)
  armForkBackgroundDownload(version)
  updater.downloads.download()
  if (updater.downloads.isCheckingLinuxInstallability) {
    return
  }
  finishForkBackgroundDownloadStart(updater, version)
}
