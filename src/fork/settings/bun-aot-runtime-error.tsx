// fork: the Bun AOT download refuses in fork builds; the settings dialog shows that refusal in the UI language.
import { FORK_UPSTREAM_RELEASE_BLOCKED } from '../../shared/fork-hooks/update-feed'
import { forkTranslate } from '../i18n/fork-translate'

export function bunAotRuntimeErrorText(error: string): string {
  if (error === FORK_UPSTREAM_RELEASE_BLOCKED) {
    return forkTranslate(
      'fork.settings.bunAotRuntimeBlocked',
      'This fork build does not download the Bun AOT runtime from upstream, so it cannot be enabled here.'
    )
  }
  return error
}
