// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../shared/remote-runtime/host-status/runtime-host-status'
import {
  observeWebEnvironmentChange,
  observeWebHostSettings,
  observeWebLocalSettings,
  registerWebDocumentTitleObservers,
  type WebDocumentTitleEnvironment
} from '../../shared/fork-hooks/web-document-title'
import {
  DEFAULT_WEB_DOCUMENT_TITLE,
  GENERIC_WEB_SERVER_NAME,
  installForkWebDocumentTitle,
  resolveWebDocumentTitle
} from './document-title'

function makeEnv(
  overrides: Partial<WebDocumentTitleEnvironment> = {}
): WebDocumentTitleEnvironment {
  return {
    id: 'web-env-1',
    name: GENERIC_WEB_SERVER_NAME,
    createdAt: 1_000,
    ...overrides
  }
}

function makeStatusSnapshot(
  env: WebDocumentTitleEnvironment,
  overrides: Partial<RuntimeHostStatusSnapshot> & { machineName?: string } = {}
): RuntimeHostStatusSnapshot {
  const { machineName, ...rest } = overrides
  return {
    environmentId: env.id,
    pairingRevision: env.pairingRevision ?? env.createdAt,
    sequence: 1,
    checkedAt: 2_000,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 0,
      liveLeafCount: 0,
      ...(machineName !== undefined ? { machineName } : {})
    },
    ...rest
  }
}

function createStatusFeed() {
  let listener: ((snapshot: RuntimeHostStatusSnapshot) => void) | null = null
  const unsubscribe = vi.fn(() => {
    listener = null
  })
  return {
    subscribe: (next: (snapshot: RuntimeHostStatusSnapshot) => void) => {
      listener = next
      return unsubscribe
    },
    emit: (snapshot: RuntimeHostStatusSnapshot) => {
      listener?.(snapshot)
    },
    unsubscribe
  }
}

afterEach(() => {
  registerWebDocumentTitleObservers(null)
})

describe('resolveWebDocumentTitle priority', () => {
  it('prefers server local host display label over all lower-priority sources', () => {
    expect(
      resolveWebDocumentTitle({
        environmentId: 'web-env-1',
        serverHostLabelOverride: '  Studio Mac  ',
        serverConfiguredMachineName: 'Lab Host',
        localHostOverrides: {
          [toRuntimeExecutionHostId('web-env-1')]: { displayLabel: 'Browser Rename' },
          local: { displayLabel: 'Local Browser Rename' }
        },
        savedServerName: 'Build Box',
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Studio Mac')
  })

  it('falls back through server machineName, browser-local override, non-generic saved name, runtime machineName, and Orca Web', () => {
    const envId = 'web-env-1'
    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        serverHostLabelOverride: '   ',
        serverConfiguredMachineName: 'Lab Host',
        localHostOverrides: { [toRuntimeExecutionHostId(envId)]: { displayLabel: 'Local Alias' } },
        savedServerName: 'Build Box',
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Lab Host')

    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        localHostOverrides: { [toRuntimeExecutionHostId(envId)]: { displayLabel: 'Local Alias' } },
        savedServerName: 'Build Box',
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Local Alias')

    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        localHostOverrides: { local: { displayLabel: 'Fallback Local Alias' } },
        savedServerName: 'Build Box',
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Fallback Local Alias')

    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        savedServerName: 'Build Box',
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Build Box')

    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        savedServerName: GENERIC_WEB_SERVER_NAME,
        runtimeStatusMachineName: 'Detected Mac'
      })
    ).toBe('Detected Mac')

    expect(
      resolveWebDocumentTitle({
        environmentId: envId,
        savedServerName: GENERIC_WEB_SERVER_NAME,
        runtimeStatusMachineName: '   '
      })
    ).toBe(DEFAULT_WEB_DOCUMENT_TITLE)
  })
})

describe('web document title hook unregistered behavior', () => {
  it('is a synchronous no-op when unregistered and leaves document.title untouched', () => {
    document.title = 'Orca Web'
    const env = makeEnv({ name: 'Studio Mac' })
    observeWebEnvironmentChange(env)
    observeWebHostSettings(env, {
      hostSettingOverrides: { local: { displayLabel: 'Studio Mac' } },
      machineName: 'Lab Host'
    })
    observeWebLocalSettings({
      hostSettingOverrides: { local: { displayLabel: 'Build Box' } }
    })
    expect(document.title).toBe('Orca Web')
  })
})

describe('installForkWebDocumentTitle reactivity', () => {
  it('updates document.title across pairing, status.get, settings.get, local rename, and clear', () => {
    const doc = { title: DEFAULT_WEB_DOCUMENT_TITLE }
    const statusFeed = createStatusFeed()

    const dispose = installForkWebDocumentTitle({
      documentTarget: doc,
      readEnvironment: () => null,
      readLocalSettings: () => ({}),
      readStatusSnapshots: () => [],
      subscribeStatus: statusFeed.subscribe
    })

    // Unpaired startup stays at Orca Web.
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    // Auto-saved generic server stays Orca Web until server metadata arrives.
    const env = makeEnv({ id: 'web-1', name: GENERIC_WEB_SERVER_NAME, createdAt: 100 })
    observeWebEnvironmentChange(env)
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    // status.get reports the host's detected computer name.
    statusFeed.emit(makeStatusSnapshot(env, { machineName: 'Detected Mac' }))
    expect(doc.title).toBe('Detected Mac')

    // settings.get reports configured machineName.
    observeWebHostSettings(env, { machineName: 'Studio Mac', hostSettingOverrides: {} })
    expect(doc.title).toBe('Studio Mac')

    // Server custom local display label outranks machineName.
    observeWebHostSettings(env, {
      machineName: 'Studio Mac',
      hostSettingOverrides: { local: { displayLabel: 'Workstation' } }
    })
    expect(doc.title).toBe('Workstation')

    // Same-pairing persistence refresh (e.g. lastUsedAt / runtimeId) keeps server-derived title.
    observeWebEnvironmentChange({ ...env })
    expect(doc.title).toBe('Workstation')

    // Clearing server overrides falls back cleanly to browser-local rename, then runtime status.
    observeWebLocalSettings({
      hostSettingOverrides: {
        [toRuntimeExecutionHostId(env.id)]: { displayLabel: 'Tab Alias' }
      }
    })
    observeWebHostSettings(env, { machineName: '', hostSettingOverrides: {} })
    expect(doc.title).toBe('Tab Alias')

    observeWebLocalSettings({ hostSettingOverrides: {} })
    expect(doc.title).toBe('Detected Mac')

    // Clearing saved server resets to Orca Web even if local overrides exist.
    observeWebLocalSettings({
      hostSettingOverrides: { local: { displayLabel: 'Leftover Alias' } }
    })
    observeWebEnvironmentChange(null)
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    dispose()
    expect(statusFeed.unsubscribe).toHaveBeenCalledTimes(1)

    // After dispose, hook calls are no-ops.
    observeWebEnvironmentChange(makeEnv({ name: 'Should Not Apply' }))
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)
  })

  it('drops old server hints and ignores stale replies when re-pairing or switching servers', () => {
    const doc = { title: DEFAULT_WEB_DOCUMENT_TITLE }
    const statusFeed = createStatusFeed()
    const env1 = makeEnv({ id: 'web-1', name: 'Studio Mac', createdAt: 100, pairingRevision: 100 })

    const dispose = installForkWebDocumentTitle({
      documentTarget: doc,
      readEnvironment: () => env1,
      readLocalSettings: () => ({}),
      readStatusSnapshots: () => [],
      subscribeStatus: statusFeed.subscribe
    })

    expect(doc.title).toBe('Studio Mac')
    observeWebHostSettings(env1, {
      hostSettingOverrides: { local: { displayLabel: 'Studio Custom' } }
    })
    expect(doc.title).toBe('Studio Custom')

    // Re-pair same id with newer pairingRevision clears cached hints from previous pairing.
    const env1Repaired = makeEnv({
      id: 'web-1',
      name: GENERIC_WEB_SERVER_NAME,
      createdAt: 100,
      pairingRevision: 200
    })
    observeWebEnvironmentChange(env1Repaired)
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    // Late settings.get / status.get from old pairing must be ignored.
    observeWebHostSettings(env1, {
      hostSettingOverrides: { local: { displayLabel: 'Stale Custom' } },
      machineName: 'Stale Machine'
    })
    statusFeed.emit(makeStatusSnapshot(env1, { machineName: 'Stale Status' }))
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    // Fresh status from new pairing applies immediately.
    statusFeed.emit(makeStatusSnapshot(env1Repaired, { machineName: 'Lab Host' }))
    expect(doc.title).toBe('Lab Host')

    // Blocked/retired status clears the status-derived title.
    statusFeed.emit(
      makeStatusSnapshot(env1Repaired, {
        machineName: 'Lab Host',
        verification: 'blocked',
        blockedReason: 'access-revoked'
      })
    )
    expect(doc.title).toBe(DEFAULT_WEB_DOCUMENT_TITLE)

    dispose()
  })

  it('does not clobber temporary document.title overrides when resolved host title is unchanged', () => {
    const doc = { title: DEFAULT_WEB_DOCUMENT_TITLE }
    const statusFeed = createStatusFeed()
    const env = makeEnv({ id: 'web-1', name: 'Studio Mac', createdAt: 100 })

    const dispose = installForkWebDocumentTitle({
      documentTarget: doc,
      readEnvironment: () => env,
      readLocalSettings: () => ({}),
      readStatusSnapshots: () => [],
      subscribeStatus: statusFeed.subscribe
    })

    expect(doc.title).toBe('Studio Mac')

    // Simulate web-export-api.ts temporarily overriding document.title for PDF print.
    const savedTitle = doc.title
    doc.title = 'Quarterly Report'
    statusFeed.emit(makeStatusSnapshot(env, { machineName: 'Detected Mac' }))
    observeWebHostSettings(env, { machineName: '', hostSettingOverrides: {} })
    // Resolved host title is still 'Studio Mac' -> must not overwrite 'Quarterly Report'.
    expect(doc.title).toBe('Quarterly Report')
    doc.title = savedTitle
    expect(doc.title).toBe('Studio Mac')

    // Genuine host title change still updates document.title.
    observeWebHostSettings(env, {
      hostSettingOverrides: { local: { displayLabel: 'Build Box' } }
    })
    expect(doc.title).toBe('Build Box')

    dispose()
  })
})
