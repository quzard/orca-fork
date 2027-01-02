// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../shared/browser/workspaces/browser-workspace-types'

// 上游 #59881 把设置行和页面里的「从某浏览器导入」菜单换成统一的导入弹窗。这里测弹窗里的 Ego Lite。
const { sessionImportDataFromBrowser } = vi.hoisted(() => ({
  sessionImportDataFromBrowser: vi.fn(async () => ({
    ok: true as const,
    categories: {
      cookies: {
        status: 'success' as const,
        summary: { totalCookies: 1, importedCookies: 1, skippedCookies: 0, domains: ['a.com'] }
      }
    }
  }))
}))

vi.mock('@/components/ui/dialog', () => dialogStubs())
vi.mock('@/store/index', () => ({ useAppStore: appStoreStub() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/browser/cookies/browser-cookie-import-toast', () => ({
  emitBrowserCookieImportToast: vi.fn()
}))

import { ConfirmationDialogProvider } from '../renderer/src/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '../renderer/src/components/ui/tooltip'
import { BrowserDataImportDialog } from '../renderer/src/components/browser-pane/import/BrowserDataImportDialog'
import { BrowserProfileRow } from '../renderer/src/components/settings/browser/profiles/BrowserProfileRow'
import { registerEgoLiteCookieBrowser } from './ego-lite-cookie-browser'

const profile: BrowserSessionProfile = {
  id: 'default',
  scope: 'default',
  partition: 'persist:orca-browser',
  label: 'Default',
  source: { browserFamily: 'ego-lite', profileName: 'Personal', importedAt: 1 }
}

const chrome = {
  family: 'chrome',
  label: 'Google Chrome',
  profiles: [{ name: 'Default', directory: 'Default' }],
  selectedProfile: 'Default'
}

const egoLite = {
  family: 'ego-lite',
  label: 'Ego Lite',
  profiles: [
    { name: 'Personal', directory: 'Default' },
    { name: 'Work', directory: 'Profile 1' }
  ],
  selectedProfile: 'Default'
}

function renderDialog(detectedBrowsers: (typeof chrome)[]): void {
  render(
    <TooltipProvider>
      <BrowserDataImportDialog
        open
        onOpenChange={vi.fn()}
        profileId="default"
        detectedBrowsers={detectedBrowsers}
        detectedBrowsersLoaded
        onFetchDetectedBrowsers={vi.fn()}
      />
    </TooltipProvider>
  )
}

describe('browser import dialog — Ego Lite', () => {
  // The renderer registration names the family in the settings row.
  beforeAll(() => {
    registerEgoLiteCookieBrowser()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { browser: { sessionImportDataFromBrowser } }
    })
  })

  afterEach(() => {
    cleanup()
    sessionImportDataFromBrowser.mockClear()
  })

  it('names the imported Ego Lite profile in the settings row', () => {
    render(
      <ConfirmationDialogProvider>
        <BrowserProfileRow
          profile={profile}
          detectedBrowsers={[]}
          importState={null}
          isActive
          onSelect={vi.fn()}
        />
      </ConfirmationDialogProvider>
    )
    expect(screen.getByText('Ego Lite (Personal)')).toBeTruthy()
  })

  it('lists every discovered Ego Lite profile next to Chrome', () => {
    renderDialog([chrome, egoLite])
    expect(screen.getByRole('button', { name: /Google Chrome\s+Default/ })).toBeTruthy()
    const egoLiteRow = screen.getByRole('button', { name: /Ego Lite.*Personal and Work/ })
    expect(egoLiteRow).toBeTruthy()
    fireEvent.click(egoLiteRow)
    expect(screen.getByRole('button', { name: /Personal/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Work/ })).toBeTruthy()
  })

  it('hides Ego Lite when it was not discovered, same as a missing browser', () => {
    renderDialog([chrome])
    expect(screen.getByRole('button', { name: /Google Chrome/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Ego Lite/ })).toBeNull()
  })

  it('imports cookies from the chosen Ego Lite profile through the unified import', async () => {
    renderDialog([chrome, egoLite])
    fireEvent.click(screen.getByRole('button', { name: /Ego Lite/ }))
    fireEvent.click(screen.getByRole('button', { name: /Work/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    await waitFor(() => expect(sessionImportDataFromBrowser).toHaveBeenCalledTimes(1))
    expect(sessionImportDataFromBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: 'default',
        browserFamily: 'ego-lite',
        browserProfile: 'Profile 1',
        categories: expect.objectContaining({ cookies: true })
      })
    )
  })
})

function dialogStubs(): Record<string, unknown> {
  const passthrough = ({ children }: { children?: ReactNode }): ReactNode => <div>{children}</div>
  return {
    Dialog: passthrough,
    DialogClose: passthrough,
    DialogContent: passthrough,
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogTitle: passthrough
  }
}

function appStoreStub(): unknown {
  const state = {
    detectedBrowsers: [],
    detectedBrowsersLoaded: true,
    activeOrcaProfileId: null,
    orcaProfileAuthStatus: null,
    orcaProfiles: [],
    fetchDetectedBrowsers: vi.fn(),
    importCookiesFromBrowser: vi.fn(),
    importCookiesToProfile: vi.fn(),
    setContextualToursBlockingSurfaceVisible: vi.fn()
  }
  const useAppStore = (selector?: (value: typeof state) => unknown): unknown =>
    selector ? selector(state) : state
  useAppStore.getState = (): typeof state => state
  useAppStore.subscribe = (): (() => void) => () => {}
  return useAppStore
}
