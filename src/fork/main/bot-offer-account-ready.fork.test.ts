import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { BotCreateOfferSchema, proposalCreateParams } from '../../shared/bots/create/bot-proposal'
import { registerBotOfferAccountReady } from '../../shared/fork-hooks/bot-offer-account-ready'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import {
  createEnvironmentFromPairingOffer,
  getPreferredPairedRuntimeConnection
} from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironmentFromStore } from '../../shared/remote-runtime/host-store/runtime-environment-selection'
import { PAIRING_OFFER_VERSION } from '../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { pairedRuntimeConnectionIdentity } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { BotRemoteOfferReservation } from '../../shared/rpc-contract/bot-remote-offer-params'
import { BotController } from '../../main/bots/core/bot-controller'
import { deleteAutomationsOfBot } from '../../main/bots/automations/bot-automations-removal'
import { type botHomeFolder, localBotHomeFilesystem } from '../../main/bots/workspaces/bot-home'
import { runtimeEnvironmentRevisionFailure } from '../../main/runtime/environments/requests/runtime-environment-revision-guard'
import { storedItemBody } from '../../main/native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import type { StructuredAgentSessionHost } from '../../main/native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getActivePolicyRefreshState,
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../main/orca-profiles/cloud-auth/active-team-capabilities'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../main/orca-profiles/managed-policy/managed-policy-state'
import { Store } from '../../main/persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../main/persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../main/runtime/orca-runtime'
import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentTransport
} from '../../main/runtime/orchestration/federation/environment-transport'
import type { StructuredSessionTurnOutcome } from '../../main/runtime/orchestration/turn-delivery/send-agent-turn'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../main/runtime/rpc/callers/rpc-caller-identity'
import { defineMethod } from '../../main/runtime/rpc/core'
import type { RpcDispatchStreamingOptions } from '../../main/runtime/rpc/dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../../main/runtime/rpc/dispatcher'
import { BOT_AGENT_CHOICES_METHOD } from '../../main/runtime/rpc/methods/bots/roster/agent-choices'
import { BOT_CREATE_OFFER_METHOD } from '../../main/runtime/rpc/methods/bots/requests/create-offer'
import { BOT_REMOTE_OFFER_METHODS } from '../../main/runtime/rpc/methods/bots/requests/remote-offers'
import { installForkOrcadHost } from './register-main'

const { appendAgentStart, sendToChat, admitted } = vi.hoisted(() => ({
  appendAgentStart: vi.fn<StructuredAgentSessionHost['appendAgentStart']>(async () => true),
  sendToChat: vi.fn<(botId: string) => Promise<{ outcome: StructuredSessionTurnOutcome }>>(),
  admitted: {
    outcome: {
      kind: 'sent',
      clientMessageId: 'first',
      commandFingerprint: 'first',
      submission: undefined
    }
  } as const
}))

const homes = new AsyncLocalStorage<string>()
vi.mock('../../main/bots/bot-home', async (importOriginal) => {
  const original = await importOriginal<{ botHomeFolder: typeof botHomeFolder }>()
  return {
    ...original,
    botsRootFolder: () => homes.getStore(),
    botHomeFolder: (bot: Parameters<typeof botHomeFolder>[0], root?: string) =>
      original.botHomeFolder(bot, root ?? homes.getStore())
  }
})
vi.mock('../../main/bots/bot-chat-session', () => ({
  runtimeBotChats: () => ({ sendToChat }),
  requireStructuredHost: async () => ({
    journalReads: async () => ({ sendFingerprints: async () => [] })
  })
}))
vi.mock('../../main/preflight/workspace-agent-detection', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  detectAgentsOnHost: vi.fn(async () => ['claude', 'codex'])
}))
vi.mock('../../main/native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        getConversation: (id: string) =>
          id === 'asking-chat' ? { location: { workspaceId: 'folder:w1' } } : null
      }
    },
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart
  })
}))

const SOURCE_ID = 'a3726ef1-0613-47a4-831c-ce0764261a9e'
const DESTINATION_ID = 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
const ALIAS = 'Remote orcad'
const PROFILE_ROOT = '/orca-fork-bot-offer-test'
const PROPOSER = makeTestBot({ id: 'proposer-bot', name: 'Atlas', agent: 'codex' })

let root: string
let hostSeq = 0

function resetSignedOutLocalProfile(): void {
  const localProfile = createDefaultLocalOrcaProfile(1)
  initializeActiveTeamProfile(PROFILE_ROOT, localProfile)(undefined)
  observeActiveTeamSession(PROFILE_ROOT, localProfile.id, undefined)
  resetManagedPolicyStateForTests()
}

function signInGovernedEnterpriseOrg(botsAllowed: boolean): void {
  const cloud = {
    userId: 'user_ent',
    cloudProfileId: 'cloud_ent',
    email: 'member@acme.test',
    linkedAt: 1,
    activeOrgId: 'org_acme'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    PROFILE_ROOT,
    profile
  )({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: {
      flags: {
        team_settings: true,
        [ORCA_CLOUD_TEAM_POLICY_FLAGS.bots]: botsAllowed
      },
      teamPolicy: { orgIds: ['org_acme'] },
      refreshedAt: Date.now()
    }
  })
}

function makePairing(id: string, now: number) {
  return createEnvironmentFromPairingOffer({
    id,
    name: ALIAS,
    now,
    offer: {
      v: PAIRING_OFFER_VERSION,
      endpoint: 'ws://127.0.0.1:19340',
      deviceToken: `token-${now}`,
      publicKeyB64: Buffer.alloc(32, now).toString('base64')
    }
  })
}

function createHost(
  role: 'source' | 'destination',
  options: {
    botsEnabled?: boolean
    disabledTuiAgents?: GlobalSettings['disabledTuiAgents']
    existingBotName?: string
    unpatchedDestination?: boolean
    transport?: OrchestrationEnvironmentTransport
  } = {}
) {
  const dir = join(root, `${role}-${++hostSeq}`)
  const home = join(dir, 'Bots')
  const store = createSqliteTestStore(Store, { dataFile: join(dir, 'orca-data.json') })
  if (options.botsEnabled === false || options.disabledTuiAgents) {
    store.updateSettings({
      ...(options.botsEnabled === false ? { botsEnabled: false } : {}),
      ...(options.disabledTuiAgents ? { disabledTuiAgents: options.disabledTuiAgents } : {})
    })
  }
  const runtime = new OrcaRuntimeService(
    store,
    undefined,
    options.transport ? { orchestrationEnvironmentTransport: options.transport } : undefined
  )
  const installationId = role === 'source' ? SOURCE_ID : DESTINATION_ID
  vi.spyOn(runtime.parts.host, 'readStoreInstallationId').mockResolvedValue(installationId)
  vi.spyOn(runtime.parts.chats, 'subscribeStructuredAgentAvailability').mockImplementation(
    (read) => {
      read(['claude', 'codex'].map((agent) => ({ agent, state: 'available' as const })))
      return () => {}
    }
  )
  const bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (input) => store.createFolderWorkspace(input),
    deleteFolderWorkspace: async (id) => store.removeFolderWorkspace(id),
    deleteBotAutomations: (botId) =>
      deleteAutomationsOfBot(store.listAutomations(), botId, (id) =>
        runtime.parts.commands.automations.delete(id)
      ),
    botsRoot: () => home,
    slackIconsRoot: () => join(dir, 'bot-slack-icons'),
    shareRolesFile: () => join(dir, 'bot-share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  Object.assign(runtime.parts.bots, { records: bots })
  if (role === 'source') {
    store.saveBot(PROPOSER)
  } else if (options.existingBotName) {
    store.saveBot(makeTestBot({ id: 'existing-bot', name: options.existingBotName }))
  }
  const agentChoicesMethod = options.unpatchedDestination
    ? defineMethod({
        name: 'bots.agentChoices',
        permission: 'workspace',
        share: 'not-shared',
        callers: BOT_AGENT_CHOICES_METHOD.callers,
        params: BOT_AGENT_CHOICES_METHOD.params,
        handler: ({ proposedName }) =>
          proposedName === undefined
            ? { agents: ['claude', 'codex'], newChatAgents: [], unavailable: {} }
            : {
                agents: [],
                offer: { botsEnabled: true, nameTaken: false, accountReady: false }
              }
      })
    : BOT_AGENT_CHOICES_METHOD
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      defineMethod({
        name: 'status.get',
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'execution-host', teammate: 'refused' },
        params: null,
        handler: () => ({
          capabilities: [BOTS_CREATE_RUNTIME_CAPABILITY],
          hostDescriptor: { installationId }
        })
      }),
      agentChoicesMethod,
      BOT_CREATE_OFFER_METHOD,
      ...BOT_REMOTE_OFFER_METHODS
    ]
  })
  const ownerCaller: RpcDispatchStreamingOptions =
    role === 'source'
      ? { caller: DESKTOP_RPC_CALLER }
      : {
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'owner-pairing'
        }
  const rpc = (
    method: string,
    params: unknown,
    caller: RpcDispatchStreamingOptions = ownerCaller
  ) =>
    homes.run(home, () =>
      dispatcher.dispatch({ id: method, authToken: 'fixture', method, params }, caller)
    )
  return { store, runtime, bots, rpc, home }
}

function createPairedSetup(
  options: {
    botsEnabled?: boolean
    disabledTuiAgents?: GlobalSettings['disabledTuiAgents']
    existingBotName?: string
    unpatchedDestination?: boolean
    mutatePairingMidCheck?: 'replace' | 'fingerprint'
  } = {}
) {
  const initial = makePairing('remote-env', 1)
  const replacement = makePairing('replacement-env', 2)
  const envStore = { environments: [initial] }
  const destination = createHost('destination', options)
  const transport: OrchestrationEnvironmentTransport = {
    resolve: (selector) => {
      const saved = resolveEnvironmentFromStore(envStore, selector)
      const connection = getPreferredPairedRuntimeConnection(saved)
      return {
        environmentId: saved.id,
        name: saved.name,
        pairingRevision: saved.pairingRevision,
        ...pairedOrchestrationPeers(
          connection.hostPublicKeyB64,
          pairedRuntimeConnectionIdentity(connection)
        )
      }
    },
    call: async (selector, method, params, _timeout, _envelope, revision, send) => {
      send?.signal?.throwIfAborted()
      const saved = resolveEnvironmentFromStore(envStore, selector)
      const failure = runtimeEnvironmentRevisionFailure(saved, revision, method)
      if (failure) {
        return failure
      }
      const response = await destination.rpc(method, params, {
        pairedDeviceId: 'fixture-device',
        clientKind: 'runtime'
      })
      if (options.mutatePairingMidCheck === 'replace' && method === 'status.get') {
        envStore.environments = [{ ...initial, name: 'Renamed server' }, replacement]
      }
      if (options.mutatePairingMidCheck === 'fingerprint' && method === 'bots.agentChoices') {
        envStore.environments = [
          {
            ...initial,
            endpoints: initial.endpoints.map((endpoint) => ({
              ...endpoint,
              publicKeyB64: Buffer.alloc(32, 99).toString('base64')
            }))
          }
        ]
      }
      return response
    }
  }
  const source = createHost('source', { transport })
  const propose = (params: Record<string, unknown> = {}) =>
    source.rpc(
      'bots.createOffer',
      {
        callerSessionId: 'asking-chat',
        name: 'Release reader',
        purpose: 'Watches releases.',
        agent: 'codex',
        on: ALIAS,
        ...params
      },
      {}
    )
  return { source, destination, propose }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-fork-bot-offer-'))
  installFakeAppEnvironment({ getPath: () => root })
  appendAgentStart.mockClear()
  sendToChat.mockReset().mockResolvedValue(admitted)
  registerBotOfferAccountReady(undefined)
  resetSignedOutLocalProfile()
})

afterEach(async () => {
  registerBotOfferAccountReady(undefined)
  resetSignedOutLocalProfile()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('F057 cross-host bot offers without remote Orca Cloud sign-in', () => {
  it('preserves upstream sign-in requirement while unregistered', async () => {
    expect(getActivePolicyRefreshState()).toBeUndefined()
    const { destination, propose } = createPairedSetup()

    const choices = await destination.rpc('bots.agentChoices', { proposedName: 'Release reader' })
    expect(choices).toMatchObject({
      ok: true,
      result: {
        agents: [],
        offer: { botsEnabled: true, nameTaken: false, accountReady: false }
      }
    })
    expect(await propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/sign in to Orca/i) }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()
  })

  it('activates the hook on the headless orcad and desktop main registration paths', async () => {
    const orcadEntry = readFileSync(resolve('src/main/orcad/host-runtime/orcad-entry.ts'), 'utf8')
    const desktopMain = readFileSync(resolve('src/main/index.ts'), 'utf8')
    const registerElectron = readFileSync(resolve('src/fork/main/register-electron.ts'), 'utf8')
    const registerMain = readFileSync(resolve('src/fork/main/register-main.ts'), 'utf8')

    expect(orcadEntry).toContain('installForkOrcadHost()')
    expect(desktopMain).toContain('registerForkDesktopMain()')
    expect(registerElectron).toContain('registerForkMainModules()')
    expect(registerMain).toContain('registerBotOfferAccountReadyInMain()')

    const { destination } = createPairedSetup()
    expect(
      await destination.rpc('bots.agentChoices', { proposedName: 'Release reader' })
    ).toMatchObject({
      ok: true,
      result: { agents: [], offer: { accountReady: false } }
    })

    installForkOrcadHost()

    expect(
      await destination.rpc('bots.agentChoices', { proposedName: 'Release reader' })
    ).toMatchObject({
      ok: true,
      result: {
        agents: expect.arrayContaining(['claude', 'codex']),
        offer: { botsEnabled: true, nameTaken: false, accountReady: true }
      }
    })
  })

  it('completes the full offer -> preflight -> reserve -> create -> settle loop on an unsigned-in remote server', async () => {
    installForkOrcadHost()
    expect(getActivePolicyRefreshState()).toBeUndefined()
    const { source, destination, propose } = createPairedSetup()

    const offered = await propose()
    expect(offered).toMatchObject({ ok: true, result: { offered: true } })
    expect(appendAgentStart).toHaveBeenCalledTimes(1)
    const entry = appendAgentStart.mock.calls[0]?.[1]
    const raw = JSON.parse(JSON.stringify(entry && 'body' in entry ? entry.body : entry))
    const body = storedItemBody.parse(raw)
    expect(body.kind).toBe('status')
    const savedOffer = BotCreateOfferSchema.parse(
      JSON.parse(body.kind === 'status' ? (body.providerFrame?.payload.head ?? '') : '')
    )
    expect(savedOffer.proposal.destination).toEqual({
      version: 1,
      installationId: DESTINATION_ID,
      label: ALIAS
    })

    const acceptanceChoices = await destination.rpc('bots.agentChoices', {
      proposedName: savedOffer.proposal.name
    })
    expect(acceptanceChoices).toMatchObject({
      ok: true,
      result: {
        agents: expect.arrayContaining(['codex']),
        offer: { botsEnabled: true, nameTaken: false, accountReady: true }
      }
    })

    const create = proposalCreateParams(savedOffer.proposal, 'codex', { templatePackages: true })
    const reserved = await source.rpc('bots.offer.reserve', {
      offer: { botId: savedOffer.botId, offerId: savedOffer.offerId },
      destinationInstallationId: DESTINATION_ID,
      create
    })
    expect(reserved.ok).toBe(true)
    const reservation = z
      .object({ reservation: BotRemoteOfferReservation })
      .parse(reserved.ok ? reserved.result : null).reservation

    const created = await destination.rpc('bots.offer.create', { reservation, create })
    expect(created).toMatchObject({
      ok: true,
      result: { reservation, result: { state: 'created', botId: expect.any(String) } }
    })

    const settled = await source.rpc('bots.offer.settle', created.ok ? created.result : null)
    expect(settled).toMatchObject({
      ok: true,
      result: { reservation, result: { state: 'created' } }
    })
    expect(destination.bots.list().map((bot) => ({ name: bot.name, agent: bot.agent }))).toEqual([
      { name: 'Release reader', agent: 'codex' }
    ])
  })

  it('still blocks offers and creation when enterprise org policy disables bots', async () => {
    installForkOrcadHost()
    signInGovernedEnterpriseOrg(false)
    const { source, destination, propose } = createPairedSetup()

    expect(
      await destination.rpc('bots.agentChoices', { proposedName: 'Release reader' })
    ).toMatchObject({
      ok: true,
      result: { agents: [], offer: { botsEnabled: false, nameTaken: false } }
    })
    expect(await propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/bots.*turned off/i) }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()

    signInGovernedEnterpriseOrg(true)
    const create = { name: 'Release reader', agent: 'codex' as const }
    const reserved = await source.rpc('bots.offer.reserve', {
      offer: { botId: PROPOSER.id, offerId: 'ent-offer' },
      destinationInstallationId: DESTINATION_ID,
      create
    })
    const reservation = z
      .object({ reservation: BotRemoteOfferReservation })
      .parse(reserved.ok ? reserved.result : null).reservation

    signInGovernedEnterpriseOrg(false)
    expect(await destination.rpc('bots.offer.create', { reservation, create })).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/turned off by your team/i) }
    })
    expect(destination.bots.list()).toEqual([])
  })

  it('still blocks unsigned-in hosts under an OS managed auth gate (active requireSignIn or invalid policy)', async () => {
    installForkOrcadHost()
    const { destination, propose } = createPairedSetup()

    setManagedPolicyStateForTests({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'macos-mdm'
      }
    })
    expect(
      await destination.rpc('bots.agentChoices', { proposedName: 'Release reader' })
    ).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    const directActive = await BOT_AGENT_CHOICES_METHOD.handler(
      { proposedName: 'Release reader' },
      { runtime: destination.runtime }
    )
    expect(directActive).toEqual({
      agents: [],
      offer: { botsEnabled: false, nameTaken: false, accountReady: false }
    })
    expect(await propose()).toMatchObject({ ok: false })
    expect(appendAgentStart).not.toHaveBeenCalled()

    setManagedPolicyStateForTests({
      status: 'invalid',
      source: 'macos-mdm',
      error: 'malformed managed policy'
    })
    const directInvalid = await BOT_AGENT_CHOICES_METHOD.handler(
      { proposedName: 'Release reader' },
      { runtime: destination.runtime }
    )
    expect(directInvalid).toEqual({
      agents: [],
      offer: { botsEnabled: false, nameTaken: false, accountReady: false }
    })
  })

  it('still enforces local botsEnabled, nameTaken, and target agent availability', async () => {
    installForkOrcadHost()

    const disabled = createPairedSetup({ botsEnabled: false })
    expect(await disabled.propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/bots.*turned off/i) }
    })

    const taken = createPairedSetup({ existingBotName: 'RELEASE READER' })
    expect(await taken.propose()).toMatchObject({
      ok: true,
      result: { offered: false, message: expect.stringContaining(ALIAS) }
    })

    const noAgent = createPairedSetup({ disabledTuiAgents: ['codex'] })
    expect(await noAgent.propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/cannot run/i) }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()
  })

  it('keeps ownerOnly, installationId, pairing revision, and digest checks intact', async () => {
    installForkOrcadHost()

    const mutated = createPairedSetup({ mutatePairingMidCheck: 'replace' })
    expect(await mutated.propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/pairing.*changed/i) }
    })

    const rotatedKey = createPairedSetup({ mutatePairingMidCheck: 'fingerprint' })
    expect(await rotatedKey.propose()).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/pairing.*changed/i) }
    })

    const { source, destination } = createPairedSetup()
    const offer = { botId: PROPOSER.id, offerId: 'sec-offer' }
    const create = { name: 'Release reader', agent: 'codex' as const }
    const reserved = await source.rpc('bots.offer.reserve', {
      offer,
      destinationInstallationId: DESTINATION_ID,
      create
    })
    const reservation = z
      .object({ reservation: BotRemoteOfferReservation })
      .parse(reserved.ok ? reserved.result : null).reservation

    // Wrong installationId
    expect(await source.rpc('bots.offer.create', { reservation, create })).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/different Orca installation/i) }
    })
    // Tampered create parameters (digest mismatch)
    expect(
      await destination.rpc('bots.offer.create', {
        reservation,
        create: { ...create, name: 'Tampered' }
      })
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/do not match/i) }
    })
    // Non-owner callers refused
    for (const caller of [
      { caller: LOCAL_CLI_RPC_CALLER },
      { caller: { kind: 'paired-device', deviceId: 'agent', agent: true } } as const,
      { clientKind: 'runtime' } as const
    ]) {
      expect(
        await destination.rpc('bots.offer.create', { reservation, create }, caller)
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Only your owner/i) } })
      expect(
        await source.rpc(
          'bots.offer.reserve',
          { offer, destinationInstallationId: DESTINATION_ID, create },
          caller
        )
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Only your owner/i) } })
      expect(
        await source.rpc(
          'bots.offer.settle',
          { reservation, result: { state: 'abandoned' } },
          caller
        )
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Only your owner/i) } })
    }
    expect(destination.bots.list()).toEqual([])
  })

  it('fails cleanly with an understandable error against an unpatched remote server returning accountReady: false', async () => {
    installForkOrcadHost()
    const { propose } = createPairedSetup({ unpatchedDestination: true })

    expect(await propose()).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: `Ask your owner to sign in to Orca on ${ALIAS} first.`
      }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()
  })
})
