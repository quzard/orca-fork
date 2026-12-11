import type { BunAotRuntimeStatus } from '../shared/runtime/bun-aot-runtime-contract'

/**
 * A failed install keeps its error until the next install, cancel or remove; the settings poll
 * (`getStatus`) must not turn it back into `not-installed` and erase the message. Returns the
 * status to keep, or null when upstream's recomputation should run.
 */
export function forkKeptInstallError(
  current: BunAotRuntimeStatus,
  installedFileExists: boolean
): BunAotRuntimeStatus | null {
  return !installedFileExists && current.state === 'error' ? current : null
}
