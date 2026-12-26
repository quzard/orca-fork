/**
 * @vitest-environment happy-dom
 */
// fork: F059 getWorkspaceEditorSshHost, getExternalEditorOpenCapability, and reactive Open-In menu tests.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Worktree } from '../../shared/worktree/types'
import { getExternalEditorOpenCapability } from '@/lib/files/os-open/external-editor-open-capability'
import { getWorkspaceEditorSshHost } from '@/lib/files/os-open/workspace-editor-ssh-target'
import {
  WorktreeOpenInMenuItems,
  openWorktreePath
} from '@/components/sidebar/workspace-actions/open/WorktreeOpenInMenu'
import { OpenInContextSubmenu } from '@/components/file-actions/OpenInContextSubmenu'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useAppStore } from '@/store'
import {
  applyEditorSshHostBindingsForTest,
  registerForkEditorSshHostRenderer,
  resetForkEditorSshHostStateForTest
} from './bindings-store'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function makePairedEnvironment(
  overrides: Partial<PublicKnownRuntimeEnvironment> = {}
): PublicKnownRuntimeEnvironment {
  return {
    id: 'env-paired-1',
    name: 'LAN Server',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
    runtimeId: 'rt-1',
    endpoints: [
      { id: 'ws-1', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://10.0.0.5:6768' }
    ],
    preferredEndpointId: 'ws-1',
    ...overrides
  }
}

function makeServerWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/srv/app',
    repoId: 'repo-1',
    path: '/srv/app',
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'app',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: 'runtime:env-paired-1',
    runtimeOwnerEnvironmentId: 'env-paired-1',
    ...overrides
  }
}

function baseResolverState(overrides: Record<string, unknown> = {}) {
  const worktree = makeServerWorktree()
  return {
    activeWorktreeId: worktree.id,
    activeWorkspaceExecutionHostId: 'runtime:env-paired-1' as const,
    repos: [
      {
        id: 'repo-1',
        path: '/srv/app',
        displayName: 'app',
        badgeColor: 'gray',
        addedAt: 0,
        executionHostId: 'runtime:env-paired-1' as const
      }
    ],
    folderWorkspaces: [],
    projectGroups: [],
    worktreesByRepo: { 'repo-1': [worktree] },
    detectedWorktreesByRepo: {},
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    settings: { activeRuntimeEnvironmentId: null },
    runtimeEnvironments: [makePairedEnvironment()],
    sshTargetLabels: new Map([['ssh-dev', 'Dev Box']]),
    sshTargetGenerations: new Map([['ssh-dev', 3]]),
    ...overrides
  }
}

describe('F059 getWorkspaceEditorSshHost & capability checks', () => {
  afterEach(() => {
    resetForkEditorSshHostStateForTest()
  })

  it('returns null when fork resolver is unregistered (upstream behavior)', () => {
    const state = baseResolverState()
    const host = getWorkspaceEditorSshHost(state, {
      workspaceId: 'repo-1::/srv/app',
      hostId: 'runtime:env-paired-1'
    })
    expect(host).toBeNull()
    expect(
      getExternalEditorOpenCapability({
        command: 'cursor',
        runtimeEnvironmentId: 'env-paired-1',
        runtimeSshHost: host
      })
    ).toEqual({ allowed: false, reason: 'remote-runtime' })
  })

  it('resolves bound SSH host for directly paired server and enables VS Code/Cursor/Zed only', () => {
    registerForkEditorSshHostRenderer()
    applyEditorSshHostBindingsForTest({
      'env-paired-1': { sshTargetId: 'ssh-dev', sshTargetGeneration: 3 }
    })

    const state = baseResolverState()
    const host = getWorkspaceEditorSshHost(state, {
      workspaceId: 'repo-1::/srv/app',
      hostId: 'runtime:env-paired-1'
    })
    expect(host).toEqual({ environmentId: 'env-paired-1', sshTargetId: 'ssh-dev' })

    expect(
      getExternalEditorOpenCapability({
        command: 'cursor',
        runtimeEnvironmentId: 'env-paired-1',
        runtimeSshHost: host
      })
    ).toEqual({ allowed: true, remote: true, sshTargetId: 'ssh-dev' })

    expect(
      getExternalEditorOpenCapability({
        command: 'code',
        runtimeEnvironmentId: 'env-paired-1',
        runtimeSshHost: host
      })
    ).toEqual({ allowed: true, remote: true, sshTargetId: 'ssh-dev' })

    expect(
      getExternalEditorOpenCapability({
        command: 'zed',
        runtimeEnvironmentId: 'env-paired-1',
        runtimeSshHost: host
      })
    ).toEqual({ allowed: true, remote: true, sshTargetId: 'ssh-dev' })

    expect(
      getExternalEditorOpenCapability({
        command: 'subl',
        runtimeEnvironmentId: 'env-paired-1',
        runtimeSshHost: host
      })
    ).toEqual({ allowed: false, reason: 'local-only-editor' })
  })

  it('preserves upstream precedence for orcadDeployment and sshAccess', () => {
    registerForkEditorSshHostRenderer()
    applyEditorSshHostBindingsForTest({
      'env-paired-1': { sshTargetId: 'ssh-dev', sshTargetGeneration: 3 }
    })

    const deployedState = baseResolverState({
      runtimeEnvironments: [
        makePairedEnvironment({
          orcadDeployment: {
            sshTargetId: 'ssh-upstream-managed',
            sshTargetGeneration: 9,
            localPort: 16768,
            remotePort: 6768
          }
        })
      ]
    })
    expect(
      getWorkspaceEditorSshHost(deployedState, {
        workspaceId: 'repo-1::/srv/app',
        hostId: 'runtime:env-paired-1'
      })
    ).toEqual({ environmentId: 'env-paired-1', sshTargetId: 'ssh-upstream-managed' })

    const linkedState = baseResolverState({
      runtimeEnvironments: [
        makePairedEnvironment({
          sshAccess: {
            sshTargetId: 'ssh-upstream-tunnel',
            sshTargetGeneration: 8,
            localPort: 16768,
            remotePort: 6768,
            endpointId: 'ws-1',
            previousPreferredEndpointId: 'ws-0'
          }
        })
      ]
    })
    expect(
      getWorkspaceEditorSshHost(linkedState, {
        workspaceId: 'repo-1::/srv/app',
        hostId: 'runtime:env-paired-1'
      })
    ).toEqual({ environmentId: 'env-paired-1', sshTargetId: 'ssh-upstream-tunnel' })
  })

  it('rejects nested SSH behind the server, missing/deleted targets, stale generations, and ephemeral targets/VMs', () => {
    registerForkEditorSshHostRenderer()
    applyEditorSshHostBindingsForTest({
      'env-paired-1': { sshTargetId: 'ssh-dev', sshTargetGeneration: 3 }
    })

    // Nested SSH workspace behind the paired server (match.owner.at !== 'local').
    const nestedState = baseResolverState({
      repos: [
        {
          id: 'repo-1',
          path: '/srv/app',
          displayName: 'app',
          badgeColor: 'gray',
          addedAt: 0,
          executionHostId: 'runtime:env-paired-1' as const,
          connectionId: 'nested-ssh-box'
        }
      ],
      worktreesByRepo: {
        'repo-1': [
          makeServerWorktree({
            hostId: 'ssh:nested-ssh-box',
            runtimeOwnerEnvironmentId: 'env-paired-1'
          })
        ]
      }
    })
    expect(
      getWorkspaceEditorSshHost(nestedState, {
        workspaceId: 'repo-1::/srv/app',
        hostId: 'runtime:env-paired-1'
      })
    ).toBeNull()

    // Missing/deleted SSH target.
    expect(
      getWorkspaceEditorSshHost(
        baseResolverState({
          sshTargetLabels: new Map(),
          sshTargetGenerations: new Map()
        }),
        { workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' }
      )
    ).toBeNull()

    // Generation mismatch.
    expect(
      getWorkspaceEditorSshHost(
        baseResolverState({
          sshTargetGenerations: new Map([['ssh-dev', 4]])
        }),
        { workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' }
      )
    ).toBeNull()

    // Ephemeral VM environment.
    expect(
      getWorkspaceEditorSshHost(
        baseResolverState({
          runtimeEnvironments: [makePairedEnvironment({ source: 'ephemeral-vm' })]
        }),
        { workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' }
      )
    ).toBeNull()

    // Ephemeral runtime-ssh- target id.
    applyEditorSshHostBindingsForTest({
      'env-paired-1': { sshTargetId: 'runtime-ssh-ephemeral', sshTargetGeneration: 3 }
    })
    expect(
      getWorkspaceEditorSshHost(
        baseResolverState({
          sshTargetLabels: new Map([['runtime-ssh-ephemeral', 'VM']]),
          sshTargetGenerations: new Map([['runtime-ssh-ephemeral', 3]])
        }),
        { workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' }
      )
    ).toBeNull()
  })
})

describe('F059 reactive Open-In menus on bind/clear', () => {
  const mounted: { container: HTMLDivElement; root: Root }[] = []
  const openInExternalEditorMock = vi.fn(async () => ({ ok: true as const }))
  const initialStore = useAppStore.getState()

  beforeEach(() => {
    openInExternalEditorMock.mockClear()
    resetForkEditorSshHostStateForTest()
    const worktree = makeServerWorktree()
    useAppStore.setState({
      activeWorktreeId: worktree.id,
      activeWorkspaceExecutionHostId: 'runtime:env-paired-1',
      repos: [
        {
          id: 'repo-1',
          path: '/srv/app',
          displayName: 'app',
          badgeColor: 'gray',
          addedAt: 0,
          executionHostId: 'runtime:env-paired-1'
        }
      ],
      worktreesByRepo: { 'repo-1': [worktree] },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      projectGroups: [],
      runtimeEnvironments: [makePairedEnvironment()],
      sshTargetLabels: new Map([['ssh-dev', 'Dev Box']]),
      sshTargetGenerations: new Map([['ssh-dev', 3]]),
      settings: {
        ...initialStore.settings!,
        activeRuntimeEnvironmentId: null,
        openInApplications: [{ id: 'cursor', label: 'Cursor', command: 'cursor' }]
      }
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...window.api,
        shell: {
          ...window.api?.shell,
          openInExternalEditor: openInExternalEditorMock,
          openInFileManager: vi.fn(async () => ({ ok: true as const }))
        }
      }
    })
    registerForkEditorSshHostRenderer()
  })

  afterEach(() => {
    for (const entry of mounted.splice(0)) {
      act(() => {
        entry.root.unmount()
      })
      entry.container.remove()
    }
    resetForkEditorSshHostStateForTest()
    useAppStore.setState(initialStore)
  })

  it('re-renders WorktreeOpenInMenuItems immediately on bind and clear and passes bound sshTargetId', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mounted.push({ container, root })

    act(() => {
      root.render(
        <DropdownMenu open>
          <DropdownMenuContent>
            <WorktreeOpenInMenuItems
              worktreePath="/srv/app"
              runtimeEnvironmentId="env-paired-1"
              workspace={{ workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )
    })

    const cursorItem = (): HTMLElement =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
        el.textContent?.includes('Cursor')
      )!

    expect(cursorItem().getAttribute('aria-disabled')).toBe('true')
    expect(cursorItem().textContent).toContain('Local only')

    act(() => {
      applyEditorSshHostBindingsForTest({
        'env-paired-1': { sshTargetId: 'ssh-dev', sshTargetGeneration: 3 }
      })
    })

    expect(cursorItem().getAttribute('aria-disabled')).not.toBe('true')
    expect(cursorItem().textContent).toContain('Remote SSH')

    await openWorktreePath({
      target: 'external-editor',
      worktreePath: '/srv/app',
      runtimeEnvironmentId: 'env-paired-1',
      workspace: { workspaceId: 'repo-1::/srv/app', hostId: 'runtime:env-paired-1' },
      openInApplicationId: 'cursor',
      command: 'cursor'
    })
    expect(openInExternalEditorMock).toHaveBeenCalledWith({
      path: '/srv/app',
      openInApplicationId: 'cursor',
      connectionId: 'ssh-dev',
      ownerHostId: 'runtime:env-paired-1'
    })

    act(() => {
      applyEditorSshHostBindingsForTest({})
    })
    expect(cursorItem().getAttribute('aria-disabled')).toBe('true')
    expect(cursorItem().textContent).toContain('Local only')
  })

  it('re-renders OpenInContextSubmenu immediately on bind and clear', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mounted.push({ container, root })

    act(() => {
      root.render(
        <ContextMenu>
          <ContextMenuTrigger>
            <div data-testid="ctx-target">README.md</div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <OpenInContextSubmenu
              path="/srv/app/README.md"
              workspaceId="repo-1::/srv/app"
              owner="runtime:env-paired-1"
            />
          </ContextMenuContent>
        </ContextMenu>
      )
    })

    const target = container.querySelector<HTMLElement>('[data-testid="ctx-target"]')!
    act(() => {
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })

    const subTrigger = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes('Open in')
    )
    expect(subTrigger).toBeDefined()

    act(() => {
      subTrigger!.focus()
      subTrigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })

    const findCursor = (): HTMLElement | undefined =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
        el.textContent?.includes('Cursor')
      )

    expect(findCursor()).toBeDefined()
    expect(findCursor()!.getAttribute('aria-disabled')).toBe('true')
    expect(findCursor()!.textContent).toContain('Local only')

    act(() => {
      applyEditorSshHostBindingsForTest({
        'env-paired-1': { sshTargetId: 'ssh-dev', sshTargetGeneration: 3 }
      })
    })
    expect(findCursor()!.getAttribute('aria-disabled')).not.toBe('true')
    expect(findCursor()!.textContent).toContain('Remote SSH')

    act(() => {
      applyEditorSshHostBindingsForTest({})
    })
    expect(findCursor()!.getAttribute('aria-disabled')).toBe('true')
    expect(findCursor()!.textContent).toContain('Local only')
  })
})
