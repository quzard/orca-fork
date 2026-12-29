import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type {
  IdleEviction,
  StructuredAgentSessionIdleSweepDeps
} from './structured-agent-session-idle-sweep'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

export const STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS = 60_000

/** Stat-only check for retiring an idle child whose CLI binary was replaced on disk. */
export function createCliUpgradeNotIdleSweeper(deps: {
  now: () => number
  awaitsSchedule?: (sessionId: string, now: number, anyTime?: boolean) => boolean
  isCliBinaryOutdated: (sessionId: string) => Promise<boolean> | boolean
  cliUpgradeSweepGraceMs?: number
  stopAgent: (sessionId: string, evictedBy: IdleEviction, onlyIf?: () => boolean) => Promise<void>
}): NonNullable<StructuredAgentSessionIdleSweepDeps['sweepNotIdle']> {
  return async (
    sessionId: string,
    child: RunningChild | null,
    confirmed: RunningChild | null,
    idleForMs: number,
    releasing: boolean,
    onlyIf: (() => boolean) | undefined
  ): Promise<RunningChild | null> => {
    if (
      releasing ||
      !child ||
      child.phase === 'starting' ||
      child.close ||
      idleForMs <
        (deps.cliUpgradeSweepGraceMs ?? STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS) ||
      deps.awaitsSchedule?.(sessionId, deps.now()) === true
    ) {
      return null
    }
    let outdated = false
    try {
      outdated = (await deps.isCliBinaryOutdated(sessionId)) === true
    } catch {
      return null
    }
    if (!outdated) {
      return null
    }
    if (child !== confirmed) {
      return child
    }
    await deps.stopAgent(sessionId, 'cli-upgrade-sweep', onlyIf)
    return null
  }
}
