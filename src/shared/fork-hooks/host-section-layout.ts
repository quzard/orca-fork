// fork: lets a registered sidebar mode keep the previous host-section layout (host headers even for
// one host, directory and project-group headers placed under their host). Unregistered, host
// sections follow upstream's Group by Host layout.
import type { ExecutionHostId } from '../execution-host/execution-host'

export type ForkHostSectionLayoutArgs = {
  retainSingleHostHeader?: boolean
  preferProjectGrouping?: boolean
  getProjectGroupHostIds?: (groupId: string) => readonly ExecutionHostId[]
}

type ForkHostSectionLayout<TArgs, TRow> = (args: TArgs) => TRow[]

let layout: ForkHostSectionLayout<unknown, unknown> | undefined

export function registerForkHostSectionLayout<TArgs, TRow>(
  next: ForkHostSectionLayout<TArgs, TRow>
): void {
  layout = next as ForkHostSectionLayout<unknown, unknown>
}

/** Returns the fork layout's rows when the caller asks to retain host headers; otherwise undefined. */
export function takeForkHostSectionLayout<TArgs extends ForkHostSectionLayoutArgs, TRow>(
  args: TArgs
): TRow[] | undefined {
  if (!layout || !args.retainSingleHostHeader) {
    return undefined
  }
  return layout(args) as TRow[]
}
