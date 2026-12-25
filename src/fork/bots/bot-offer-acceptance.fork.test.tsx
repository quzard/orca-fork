// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptBotOffer, type BotOfferRoute } from '@/components/bots/requests/bot-offer-acceptance'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import type { BotOfferSourceState } from '../../shared/rpc-contract/bot-remote-offer-params'

const LOCAL_INSTALLATION_ID = 'a1111111-b111-4111-8111-111111111111'
const REMOTE_INSTALLATION_ID = 'a2222222-b222-4222-8222-222222222222'
const ENVIRONMENT = {
  id: 'orcad-lan',
  name: 'LAN orcad',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: 'orcad-lan-runtime',
  endpoints: [],
  preferredEndpointId: 'lan'
}
const OFFER = { botId: 'source-bot', offerId: 'offer-1' }
const RESERVATION = {
  offer: OFFER,
  sourceInstallationId: LOCAL_INSTALLATION_ID,
  destinationInstallationId: REMOTE_INSTALLATION_ID,
  attemptId: 'a3333333-b333-4333-8333-333333333333',
  digest: '0'.repeat(64)
}
const RECEIPT: BotOfferSourceState = {
  reservation: RESERVATION,
  result: { state: 'created', botId: 'created-bot' }
}

const sourceRoute: BotOfferRoute = {
  hostId: 'local',
  label: 'This computer',
  installationId: LOCAL_INSTALLATION_ID
}
const destinationRoute: BotOfferRoute = {
  hostId: 'runtime:orcad-lan',
  label: ENVIRONMENT.name,
  installationId: REMOTE_INSTALLATION_ID,
  revision: ENVIRONMENT.createdAt,
  runtimeId: ENVIRONMENT.runtimeId
}

const originalApi: unknown = window.api
const originalStore = useAppStore.getState()

function installRpcFixture(agentChoicesResponse: {
  agents: string[]
  unavailable?: Record<string, string>
  offer?: { botsEnabled: boolean; nameTaken: boolean; accountReady: boolean }
}) {
  const status = createCompatibleRuntimeStatusResponse(ENVIRONMENT.runtimeId).result
  status.hostDescriptor = { installationId: REMOTE_INSTALLATION_ID }
  status.capabilities = [
    ...(status.capabilities ?? []),
    BOTS_CREATE_RUNTIME_CAPABILITY,
    BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
  ]
  useAppStore.setState({
    runtimeEnvironments: [ENVIRONMENT],
    runtimeStatusByEnvironmentId: new Map([[ENVIRONMENT.id, { status, checkedAt: 1 }]])
  })
  replaceRuntimeEnvironmentRevisions([ENVIRONMENT])

  const calls: { host: string; method: string; params: unknown }[] = []
  const dispatch = async (host: string, request: { method: string; params?: unknown }) => {
    calls.push({ host, method: request.method, params: request.params })
    let result: unknown
    switch (`${host}:${request.method}`) {
      case 'orcad-lan:status.get':
        result = status
        break
      case 'orcad-lan:bots.agentChoices':
        result = agentChoicesResponse
        break
      case 'local:bots.offer.reserve':
        result = { reservation: RESERVATION }
        break
      case 'orcad-lan:bots.offer.create':
        result = RECEIPT
        break
      case 'local:bots.offer.settle':
        result = RECEIPT
        break
      default:
        throw new Error(`Unexpected RPC ${host}:${request.method}`)
    }
    return { id: request.method, ok: true, result, _meta: { runtimeId: ENVIRONMENT.runtimeId } }
  }
  Reflect.set(window, 'api', {
    runtime: {
      call: (request: { method: string; params?: unknown }) => dispatch('local', request)
    },
    runtimeEnvironments: {
      call: (request: { method: string; params?: unknown }) => dispatch('orcad-lan', request)
    }
  })
  return { calls }
}

beforeEach(() => {
  clearRuntimeCompatibilityCache()
})

afterEach(() => {
  Reflect.set(window, 'api', originalApi)
  useAppStore.setState(originalStore)
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeCompatibilityCache()
  vi.restoreAllMocks()
})

describe('F057 acceptBotOffer renderer flow', () => {
  it('accepts and settles a cross-host offer when the unsigned-in remote host answers accountReady: true with runnable agents', async () => {
    const { calls } = installRpcFixture({
      agents: ['codex'],
      unavailable: {},
      offer: { botsEnabled: true, nameTaken: false, accountReady: true }
    })

    const settled = await acceptBotOffer(sourceRoute, destinationRoute, OFFER, {
      name: 'Release reader',
      agent: 'codex'
    })

    expect(settled).toEqual(RECEIPT)
    expect(
      calls
        .filter(({ method }) => method !== 'status.get')
        .map(({ host, method }) => [host, method])
    ).toEqual([
      ['orcad-lan', 'bots.agentChoices'],
      ['local', 'bots.offer.reserve'],
      ['orcad-lan', 'bots.offer.create'],
      ['local', 'bots.offer.settle']
    ])
  })

  it.each([
    [
      'an unpatched remote server returning accountReady: false with empty agents',
      { agents: [], offer: { botsEnabled: true, nameTaken: false, accountReady: false } }
    ],
    [
      'a remote server with bots disabled by local or enterprise policy',
      { agents: [], offer: { botsEnabled: false, nameTaken: false, accountReady: true } }
    ],
    [
      'a remote server where the bot name is already taken',
      { agents: [], offer: { botsEnabled: true, nameTaken: true, accountReady: true } }
    ],
    [
      'a remote server where the target agent is unavailable',
      {
        agents: ['codex'],
        unavailable: { codex: 'not-installed' },
        offer: { botsEnabled: true, nameTaken: false, accountReady: true }
      }
    ]
  ])('fails cleanly without writing when destination is %s', async (_label, response) => {
    const { calls } = installRpcFixture(response)

    await expect(
      acceptBotOffer(sourceRoute, destinationRoute, OFFER, {
        name: 'Release reader',
        agent: 'codex'
      })
    ).rejects.toThrow(/LAN orcad/)

    expect(
      calls.some(({ method }) =>
        ['bots.offer.reserve', 'bots.offer.create', 'bots.offer.settle'].includes(method)
      )
    ).toBe(false)
  })
})
