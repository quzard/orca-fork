// Upstream #46786 deleted worktrees-slice-test-harness. The fork's group-drop and sidebar-field tests
// keep this much of it: upstream's app-store fixture plus the window.api and runtime calls they drive.
import { vi, type Mock } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { DetectedWorktreeListResult, Worktree } from '../../shared/worktree/types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type {
  HostQualifiedDetectedWorktreeResult,
  ListDetectedWorktreesArgs
} from '../../shared/worktree/catalog/detected-worktree-provider-contract'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '../../renderer/src/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache } from '../../renderer/src/runtime/rpc/compatibility/runtime-compatibility-cache'
import { resetAuthoritativelyRemovedWorktreeMemoryForTests } from '../../renderer/src/store/slices/worktrees/listing/authoritative-worktree-removal-memory'

export { createTestStore } from '../../renderer/src/store/testing/app-store-test-fixture'

export const runtimeEnvironmentCall: Mock<(args: RuntimeEnvironmentCallRequest) => unknown> =
  vi.fn()
const runtimeEnvironmentTransportCall: Mock<(args: RuntimeEnvironmentCallRequest) => unknown> =
  vi.fn()
export const worktreeListMock: Mock<(args: { repoId: string }) => Promise<Worktree[]>> = vi
  .fn()
  .mockResolvedValue([])

function detectedResult(args: ListDetectedWorktreesArgs, worktrees: Worktree[]) {
  const result: DetectedWorktreeListResult = {
    repoId: args.repoId,
    authoritative: true,
    source: 'git',
    worktrees: worktrees.map((worktree) => ({
      ...worktree,
      ownership: 'orca-managed' as const,
      selectedCheckout: false,
      visible: true
    }))
  }
  const qualified: HostQualifiedDetectedWorktreeResult = {
    status: 'complete',
    providerRequestId: args.providerRequestId,
    repoId: args.repoId,
    authority:
      args.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? { kind: 'local', executionHostId: LOCAL_EXECUTION_HOST_ID }
        : { kind: 'direct-ssh', executionHostId: args.executionHostId, ...args.expectedAuthority },
    result
  }
  return qualified
}

export const mockApi = {
  worktrees: {
    listDetected: vi.fn(async (args: ListDetectedWorktreesArgs) =>
      detectedResult(args, await worktreeListMock({ repoId: args.repoId }))
    ),
    listKnownForExecutionHost: vi.fn(async (args: object) => ({ status: 'rejected', ...args })),
    cancelListDetected: vi.fn(async () => undefined),
    updateMeta: vi.fn<
      (args: { worktreeId: string; updates: Partial<WorktreeMeta> }) => Promise<undefined>
    >(async () => undefined)
  },
  runtimeEnvironments: { call: runtimeEnvironmentTransportCall }
}

// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

export function resetRemoteRuntimeMocks(): void {
  clearRuntimeCompatibilityCache()
  runtimeEnvironmentCall.mockReset()
  runtimeEnvironmentTransportCall.mockReset()
  runtimeEnvironmentTransportCall.mockImplementation(
    (args) => createCompatibleRuntimeStatusResponseIfNeeded(args) ?? runtimeEnvironmentCall(args)
  )
}

/** Removal memory is module state; a leaked entry would hide rows from the next case. */
export function resetWorktreeSliceModuleMemory(): void {
  resetAuthoritativelyRemovedWorktreeMemoryForTests()
}
