/**
 * @vitest-environment happy-dom
 */
// fork: F059 Settings RuntimeServerRow menu item, dialog, and badge tests.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
import type { EditorSshHostBindingsMap } from '../../shared/fork-hooks/editor-ssh-host'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RuntimeServerRow } from '@/components/settings/runtime-environments/server-rows/runtime-server-row'
import {
  applyEditorSshHostBindingsForTest,
  registerForkEditorSshHostRenderer,
  resetForkEditorSshHostStateForTest
} from './bindings-store'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function makeEnvironment(
  overrides: Partial<PublicKnownRuntimeEnvironment> = {}
): PublicKnownRuntimeEnvironment {
  return {
    id: 'env-lan-1',
    name: 'Studio Linux',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
    runtimeId: 'rt-1',
    endpoints: [
      { id: 'ws-1', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://10.0.0.8:6768' }
    ],
    preferredEndpointId: 'ws-1',
    ...overrides
  }
}

function makeTarget(overrides: Partial<SshTarget> = {}): SshTarget {
  return {
    id: 'ssh-studio',
    label: 'studio-ssh',
    configHost: 'studio-ssh',
    host: '10.0.0.8',
    port: 22,
    username: 'tom',
    source: 'ssh-config',
    generation: 5,
    ...overrides
  }
}

describe('F059 Settings RuntimeServerRow editor SSH host slot', () => {
  const mounted: { container: HTMLDivElement; root: Root }[] = []
  let persistedBindings: EditorSshHostBindingsMap = {}
  const changedListeners = new Set<(bindings: EditorSshHostBindingsMap) => void>()

  const setMock = vi.fn(
    async ({ environmentId, sshTargetId }: { environmentId: string; sshTargetId: string }) => {
      const generation = sshTargetId === 'ssh-pf' ? 9 : 5
      persistedBindings = {
        ...persistedBindings,
        [environmentId]: { sshTargetId, sshTargetGeneration: generation }
      }
      for (const listener of changedListeners) {
        listener(persistedBindings)
      }
      return persistedBindings
    }
  )

  const clearMock = vi.fn(async ({ environmentId }: { environmentId: string }) => {
    const next = { ...persistedBindings }
    delete next[environmentId]
    persistedBindings = next
    for (const listener of changedListeners) {
      listener(persistedBindings)
    }
    return persistedBindings
  })

  const listMock = vi.fn(async () => persistedBindings)

  beforeEach(() => {
    persistedBindings = {}
    changedListeners.clear()
    setMock.mockClear()
    clearMock.mockClear()
    listMock.mockClear()
    resetForkEditorSshHostStateForTest()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...window.api,
        shell: {
          ...window.api?.shell,
          forkEditorSshHost: {
            list: listMock,
            set: setMock,
            clear: clearMock,
            onChanged: (cb: (bindings: EditorSshHostBindingsMap) => void) => {
              changedListeners.add(cb)
              return () => changedListeners.delete(cb)
            }
          }
        }
      }
    })
  })

  afterEach(() => {
    for (const entry of mounted.splice(0)) {
      act(() => {
        entry.root.unmount()
      })
      entry.container.remove()
    }
    resetForkEditorSshHostStateForTest()
  })

  function renderRow(props: {
    environment: PublicKnownRuntimeEnvironment
    sshTargets?: SshTarget[]
    sshAccessApi?: {
      linkSshAccess: () => Promise<never>
      unlinkSshAccess: () => Promise<never>
    } | null
  }) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mounted.push({ container, root })
    act(() => {
      root.render(
        <TooltipProvider>
          <RuntimeServerRow
            environment={props.environment}
            details={undefined}
            isActive={false}
            remoteUpdate={undefined}
            remoteServerUpdatesRunning={false}
            connecting={false}
            switching={false}
            disconnecting={false}
            removing={false}
            isBusy={false}
            sshAccessApi={
              props.sshAccessApi !== undefined
                ? props.sshAccessApi
                : {
                    linkSshAccess: vi.fn(),
                    unlinkSshAccess: vi.fn()
                  }
            }
            sshTargets={props.sshTargets ?? []}
            onDisconnect={vi.fn()}
            onConnect={vi.fn()}
            onRemove={vi.fn()}
          />
        </TooltipProvider>
      )
    })
    return { container, root }
  }

  function openMoreActionsMenu(container: HTMLElement): void {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="More actions"]')
    expect(trigger).not.toBeNull()
    act(() => {
      trigger!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger!.click()
    })
  }

  it('shows menu item on paired server, saves a target with saved port forwards, shows badge, and clears cleanly', async () => {
    registerForkEditorSshHostRenderer()
    const targetWithPortForwards = makeTarget({
      id: 'ssh-pf',
      label: 'Dev Tunnel Box',
      configHost: 'dev-tunnel',
      generation: 9,
      portForwards: [{ localPort: 16768, remoteHost: '127.0.0.1', remotePort: 6768 }]
    })
    const ephemeralTarget = makeTarget({
      id: 'runtime-ssh-vm',
      label: 'Ephemeral VM',
      generation: 1
    })

    const { container } = renderRow({
      environment: makeEnvironment(),
      sshTargets: [targetWithPortForwards, ephemeralTarget]
    })

    openMoreActionsMenu(container)
    const menuItems = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    const editorMenuItem = menuItems.find((item) =>
      item.textContent?.includes('External editor SSH host')
    )
    expect(editorMenuItem).toBeDefined()

    // Click menu item to open dialog.
    act(() => {
      editorMenuItem!.click()
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('External editor SSH host')
    // Only one non-ephemeral target exists (the one with saved port forwards), so it is preselected!
    expect(dialog!.textContent).toContain('Dev Tunnel Box')
    expect(dialog!.textContent).not.toContain('Ephemeral VM')
    // Clear button hidden while unbound.
    expect(
      Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Clear')
    ).toBeUndefined()

    const saveButton = Array.from(dialog!.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Save'
    )!
    expect(saveButton.disabled).toBe(false)

    await act(async () => {
      saveButton.click()
      await Promise.resolve()
    })

    expect(setMock).toHaveBeenCalledWith({
      environmentId: 'env-lan-1',
      sshTargetId: 'ssh-pf'
    })
    // Badge appears immediately on the server row.
    expect(container.textContent).toContain('Editor SSH · Dev Tunnel Box')

    // Reopen dialog and clear.
    openMoreActionsMenu(container)
    const reopenItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.includes('External editor SSH host')
    )!
    act(() => {
      reopenItem.click()
    })

    const reopenedDialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const clearButton = Array.from(
      reopenedDialog.querySelectorAll<HTMLButtonElement>('button')
    ).find((b) => b.textContent?.trim() === 'Clear')!
    expect(clearButton).toBeDefined()

    await act(async () => {
      clearButton.click()
      await Promise.resolve()
    })

    expect(clearMock).toHaveBeenCalledWith({ environmentId: 'env-lan-1' })
    expect(container.textContent).not.toContain('Editor SSH · Dev Tunnel Box')
  })

  it('hides menu item and badge when server has orcadDeployment or sshAccess, or when fork is unregistered', () => {
    // 1. Unregistered fork: hidden on paired server.
    const { container: unregisteredContainer } = renderRow({
      environment: makeEnvironment(),
      sshTargets: [makeTarget()]
    })
    openMoreActionsMenu(unregisteredContainer)
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).some((item) =>
        item.textContent?.includes('External editor SSH host')
      )
    ).toBe(false)

    // Clean up first menu before rendering next rows.
    for (const entry of mounted.splice(0)) {
      act(() => entry.root.unmount())
      entry.container.remove()
    }

    registerForkEditorSshHostRenderer()
    applyEditorSshHostBindingsForTest({
      'env-managed': { sshTargetId: 'ssh-studio', sshTargetGeneration: 5 },
      'env-tunnel': { sshTargetId: 'ssh-studio', sshTargetGeneration: 5 }
    })

    // 2. Managed SSH deployment: hidden.
    const { container: managedContainer } = renderRow({
      environment: makeEnvironment({
        id: 'env-managed',
        orcadDeployment: {
          sshTargetId: 'ssh-studio',
          sshTargetGeneration: 5,
          localPort: 16768,
          remotePort: 6768
        }
      }),
      sshTargets: [makeTarget()]
    })
    expect(managedContainer.textContent).not.toContain('Editor SSH ·')
    openMoreActionsMenu(managedContainer)
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).some((item) =>
        item.textContent?.includes('External editor SSH host')
      )
    ).toBe(false)

    for (const entry of mounted.splice(0)) {
      act(() => entry.root.unmount())
      entry.container.remove()
    }

    // 3. Linked sshAccess: hidden.
    const { container: tunnelContainer } = renderRow({
      environment: makeEnvironment({
        id: 'env-tunnel',
        sshAccess: {
          sshTargetId: 'ssh-studio',
          sshTargetGeneration: 5,
          localPort: 16768,
          remotePort: 6768,
          endpointId: 'ws-1',
          previousPreferredEndpointId: 'ws-0'
        }
      }),
      sshTargets: [makeTarget()]
    })
    expect(tunnelContainer.textContent).not.toContain('Editor SSH ·')
    openMoreActionsMenu(tunnelContainer)
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).some((item) =>
        item.textContent?.includes('External editor SSH host')
      )
    ).toBe(false)
  })
})
