// Upstream #46786 deleted the terminal link test doubles and harness. F046's kept-host test still
// needs them, so the fork keeps a copy of the parts it uses.
import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { Tab, TabGroup } from '../../shared/workspace-layout/tab-groups/tab-types'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { registerHttpLinkStoreAccessor } from '@/lib/browser/navigation/http-link-routing'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache as clearRuntimeCompatibilityCacheForTests } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'

export type TerminalLinkStoreSettings = {
  openLinksInApp?: boolean
  openLinksInAppPreferencePrompted?: boolean
  activeRuntimeEnvironmentId?: string | null
}

export type TerminalLinkStoreState = {
  settings: TerminalLinkStoreSettings | undefined
  activeWorktreeId: string | null
  setActiveWorktree: Mock
  createBrowserTab: Mock
  openFile: Mock
  openFileForLink: Mock
  revealInExplorer: Mock
  setPendingEditorReveal: Mock
  setMarkdownViewMode: Mock
  activeFileIdByWorktree: Record<string, string | null>
  openFiles: { filePath: string; worktreeId: string }[]
  groupsByWorktree: Record<string, TabGroup[]>
  unifiedTabsByWorktree: Record<
    string,
    (Pick<Tab, 'id' | 'entityId' | 'groupId'> &
      Partial<Pick<Tab, 'contentType' | 'executionHostId'>>)[]
  >
  worktreesByRepo: Record<
    string,
    {
      id: string
      path: string
      repoId?: string
      hostId?: ExecutionHostId
      runtimeOwnerEnvironmentId?: string
    }[]
  >
  folderWorkspaces: []
}

export type TerminalLinkTestDoubles = {
  openUrlMock: Mock
  openFileUriMock: Mock
  openFilePathMock: Mock
  openFileMock: Mock
  openFileForLinkMock: Mock
  revealInExplorerMock: Mock
  statMock: Mock
  fsPathExistsMock: Mock
  runtimeEnvironmentCallMock: Mock
  runtimeEnvironmentTransportCallMock: Mock
  setActiveWorktreeMock: Mock
  createBrowserTabMock: Mock
  setPendingEditorRevealMock: Mock
  setMarkdownViewModeMock: Mock
  deps: { worktreeId: string; worktreePath: string }
  storeState: TerminalLinkStoreState
}

/** Store/IPC doubles the terminal link-routing specs assert against. */
export function createTerminalLinkTestDoubles(): TerminalLinkTestDoubles {
  const openUrlMock = vi.fn()
  const openFileUriMock = vi.fn()
  const openFilePathMock = vi.fn()
  const openFileMock = vi.fn()
  const statMock = vi.fn().mockResolvedValue({ isDirectory: false })
  const fsPathExistsMock = vi.fn().mockResolvedValue(true)
  const runtimeEnvironmentCallMock = vi.fn()
  const runtimeEnvironmentTransportCallMock = vi.fn()
  const setActiveWorktreeMock = vi.fn()
  const createBrowserTabMock = vi.fn()
  const setPendingEditorRevealMock = vi.fn()
  const setMarkdownViewModeMock = vi.fn()
  const revealInExplorerMock = vi.fn()

  const deps = { worktreeId: 'wt-1', worktreePath: '/tmp' }
  // Adapt legacy openFile assertions while recording the opened view for guarded reveal.
  const openFileForLinkMock = vi.fn(
    (
      file: { filePath: string; worktreeId: string },
      options: unknown,
      _intent: unknown,
      onShown?: (shown: { fileId: string; viewStateId: string; groupId: string }) => void
    ) => {
      const returned: unknown = openFileMock(file, options)
      const fileId =
        typeof returned === 'string'
          ? returned
          : (storeState.activeFileIdByWorktree[file.worktreeId] ?? file.filePath)
      const view = { id: `view:${fileId}`, entityId: fileId, groupId: 'group-1' }
      storeState.unifiedTabsByWorktree = {
        ...storeState.unifiedTabsByWorktree,
        [file.worktreeId]: [...(storeState.unifiedTabsByWorktree[file.worktreeId] ?? []), view]
      }
      const shown = { fileId, viewStateId: view.id, groupId: view.groupId }
      // As today's store: the view is drawn at once.
      onShown?.(shown)
      return shown
    }
  )
  const storeState: TerminalLinkStoreState = {
    settings: undefined as TerminalLinkStoreSettings | undefined,
    activeWorktreeId: null,
    setActiveWorktree: setActiveWorktreeMock,
    createBrowserTab: createBrowserTabMock,
    openFile: openFileMock,
    openFileForLink: openFileForLinkMock,
    revealInExplorer: revealInExplorerMock,
    setPendingEditorReveal: setPendingEditorRevealMock,
    setMarkdownViewMode: setMarkdownViewModeMock,
    activeFileIdByWorktree: {} as Record<string, string | null>,
    openFiles: [],
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    worktreesByRepo: {},
    folderWorkspaces: []
  }

  return {
    openUrlMock,
    openFileUriMock,
    openFilePathMock,
    openFileMock,
    openFileForLinkMock,
    revealInExplorerMock,
    statMock,
    fsPathExistsMock,
    runtimeEnvironmentCallMock,
    runtimeEnvironmentTransportCallMock,
    setActiveWorktreeMock,
    createBrowserTabMock,
    setPendingEditorRevealMock,
    setMarkdownViewModeMock,
    deps,
    storeState
  }
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

export async function flushDoubleRaf(): Promise<void> {
  await flushAsyncWork()
  await flushAsyncWork()
}

/** Per-spec window/IPC stubs plus mock resets every terminal link suite shares. */
export function installTerminalLinkTestEnvironment(doubles: TerminalLinkTestDoubles): void {
  const {
    openUrlMock,
    openFileUriMock,
    openFilePathMock,
    statMock,
    fsPathExistsMock,
    runtimeEnvironmentCallMock,
    runtimeEnvironmentTransportCallMock,
    storeState
  } = doubles

  beforeEach(() => {
    replaceRuntimeEnvironmentRevisions([])
    clearRuntimeCompatibilityCacheForTests()
    vi.clearAllMocks()
    runtimeEnvironmentTransportCallMock.mockReset()
    runtimeEnvironmentTransportCallMock.mockImplementation(
      (args: RuntimeEnvironmentCallRequest) => {
        return (
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? runtimeEnvironmentCallMock(args)
        )
      }
    )
    vi.mocked(getConnectionId).mockReturnValue(null)
    openFilePathMock.mockResolvedValue(true)
    storeState.settings = undefined
    storeState.activeWorktreeId = null
    storeState.activeFileIdByWorktree = {}
    storeState.openFiles = []
    storeState.unifiedTabsByWorktree = {}
    storeState.groupsByWorktree = {}
    storeState.worktreesByRepo = {}
    registerHttpLinkStoreAccessor(() => storeState)
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      api: {
        shell: {
          openUrl: openUrlMock,
          openFileUri: openFileUriMock,
          openFilePath: openFilePathMock,
          pathExists: vi.fn().mockResolvedValue(true)
        },
        fs: {
          pathExists: fsPathExistsMock,
          stat: statMock
        },
        runtimeEnvironments: { call: runtimeEnvironmentTransportCallMock }
      }
    })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
      return setTimeout(() => callback(0), 0) as unknown as number
    })
    vi.stubGlobal('cancelAnimationFrame', (handle: number): void => {
      clearTimeout(handle)
    })
  })

  afterEach(() => {
    replaceRuntimeEnvironmentRevisions([])
    vi.unstubAllGlobals()
  })
}
