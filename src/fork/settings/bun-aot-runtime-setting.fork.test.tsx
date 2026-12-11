// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { BunAotRuntimeStatus } from '../../shared/runtime/bun-aot-runtime-contract'
import { FORK_UPSTREAM_RELEASE_BLOCKED } from '../../shared/fork-hooks/update-feed'
import { BunAotRuntimeExperimentalSetting } from '../../renderer/src/components/settings/advanced/BunAotRuntimeExperimentalSetting'

const status = (
  state: BunAotRuntimeStatus['state'],
  error: string | null = null
): BunAotRuntimeStatus => ({
  state,
  activeInSession: false,
  supported: true,
  downloadedBytes: 0,
  totalBytes: null,
  error,
  binaryPath: null,
  stalledSeconds: state === 'stalled' ? 15 : 0
})

// SAFETY: the component only reads experimentalBunAotRuntime off the settings it is given.
const settings = { experimentalBunAotRuntime: false } as GlobalSettings

function mount(api: {
  getStatus: () => Promise<BunAotRuntimeStatus>
  install: () => Promise<BunAotRuntimeStatus>
}) {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      app: {
        bunAotRuntime: {
          ...api,
          cancel: async () => status('not-installed'),
          remove: async () => status('not-installed'),
          onProgress: () => () => {}
        }
      }
    }
  })
  return render(<BunAotRuntimeExperimentalSetting settings={settings} updateSettings={vi.fn()} />)
}

const dialogOpen = (): boolean => screen.queryByRole('dialog') !== null

beforeAll(() => {
  // Radix dialogs measure and observe their content; happy-dom lacks these.
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

afterEach(cleanup)

describe('Bun AOT runtime setting dialog', () => {
  it('shows the fork block message once the install failed and was polled', async () => {
    const failed = status('error', FORK_UPSTREAM_RELEASE_BLOCKED)
    mount({ getStatus: async () => failed, install: async () => failed })
    fireEvent.click(await screen.findByRole('switch'))
    await waitFor(() => expect(dialogOpen()).toBe(true))
    expect(
      await screen.findByText(/does not download the Bun AOT runtime from upstream/)
    ).toBeTruthy()
    expect(screen.queryByText(FORK_UPSTREAM_RELEASE_BLOCKED)).toBeNull()
    expect(screen.queryByText('Downloading…')).toBeNull()
  })

  it('shows an ordinary download failure as it is', async () => {
    const failed = status('error', 'HTTP 404 downloading x')
    mount({ getStatus: async () => failed, install: async () => failed })
    fireEvent.click(await screen.findByRole('switch'))
    expect(await screen.findByText('HTTP 404 downloading x')).toBeTruthy()
  })

  it('keeps the dialog open when retry is clicked while the download is still running', async () => {
    const stalled = status('stalled')
    const install = vi.fn(async () => stalled)
    mount({ getStatus: async () => status('not-installed'), install })
    fireEvent.click(await screen.findByRole('switch'))
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(dialogOpen()).toBe(true))
    // The install call returns the current status while a download is in progress.
    fireEvent.click(screen.getByRole('button', { name: 'Retry download' }))
    await waitFor(() => expect(install).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialogOpen()).toBe(true)
  })
})
