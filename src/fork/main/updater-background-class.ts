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

/** fork 源后台下载：先标成可下载再走 download，失败时不把请求错误写进日志。 */
export function downloadForkBackgroundUpdate(
  updater: Pick<UpdaterCollaborators, 'available' | 'status' | 'downloads'>,
  version: string
): void {
  updater.available.offer(version)
  armForkBackgroundDownload(version)
  updater.downloads.download()
  const followUp = forkBackgroundDownloadFollowUp(updater.status.current)
  if (followUp === 'started') {
    return
  }
  disarmForkBackgroundDownload()
  if (
    followUp === 'show-offer' ||
    updater.status.current.state === 'checking' ||
    updater.status.current.state === 'idle'
  ) {
    updater.status.send({ state: 'available', version, changelog: null })
  }
}
