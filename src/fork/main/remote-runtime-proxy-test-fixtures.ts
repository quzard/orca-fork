import { generateKeyPairSync, sign } from 'node:crypto'
import { createServer as createHttpsServer } from 'node:https'
import { isIP } from 'node:net'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { E2EEChannel } from '../../main/runtime/rpc/mobile/e2ee/e2ee-channel'
import { listeningPort } from '../../shared/network/websocket/connect-proxy.test-fixture'
import {
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/pairing/device-key-capability'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { PAIRING_OFFER_VERSION } from '../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { RUNTIME_PROTOCOL_VERSION } from '../../shared/remote-runtime/protocol/protocol-version'

export { startLocalSocks5Proxy, type RecordedSocks5Connect } from './socks5-proxy-test-fixture'

export async function startPairedE2eeRuntimeServer(): Promise<{
  port: number
  publicKeyB64: string
  token: string
  requests: string[]
  connectionFor: (endpoint: string) => PairedRuntimeConnection
  pairingCodeFor: (endpoint: string) => string
  close: () => Promise<void>
}> {
  const keyPair = nacl.box.keyPair()
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token = 'fork-proxy-test-token'
  const requests: string[] = []
  const capabilities = [
    E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY,
    E2EE_V2_AES256GCM_RUNTIME_CAPABILITY
  ]
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws: WebSocket) => {
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === token
          ? {
              deviceId: 'dev-proxy-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fp-proxy',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: () => {},
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply) => {
      const { id, method } = JSON.parse(plaintext) as { id: string; method: string }
      requests.push(method)
      const result =
        method === 'status.get'
          ? {
              runtimeId: 'rt-proxy-test',
              rendererGraphEpoch: 1,
              graphStatus: 'ready',
              authoritativeWindowId: 1,
              liveTabCount: 0,
              liveLeafCount: 0,
              deviceScope: 'runtime',
              runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
              capabilities
            }
          : { echoed: method }
      reply(JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'rt-proxy-test' } }))
    })
    ws.on('message', (data: Buffer) => channel.handleRawMessage(data.toString()))
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    publicKeyB64,
    token,
    requests,
    connectionFor: (endpoint) => ({
      endpoint,
      hostPublicKeyB64: publicKeyB64,
      credential: { kind: 'token', deviceToken: token }
    }),
    pairingCodeFor: (endpoint) =>
      encodePairingOffer({
        v: PAIRING_OFFER_VERSION,
        endpoint,
        publicKeyB64,
        deviceToken: token,
        scope: 'runtime'
      }),
    close: async () => {
      for (const client of server.clients) {
        client.terminate()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const len: number[] = []
  if (body.length < 0x80) {
    len.push(body.length)
  } else {
    for (let rem = body.length; rem > 0; rem >>= 8) {
      len.unshift(rem & 0xff)
    }
    len.unshift(0x80 | len.length)
  }
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out = [parts[0]! * 40 + parts[1]!]
  for (const value of parts.slice(2)) {
    const enc = [value & 0x7f]
    for (let rem = value >> 7; rem > 0; rem >>= 7) {
      enc.unshift((rem & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecdsaSha256 = tlv(0x30, derOid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, derOid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const sanEntry =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const extensions = tlv(
    0x30,
    tlv(
      0x30,
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]),
      tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
    ),
    tlv(0x30, derOid('2.5.29.17'), tlv(0x04, tlv(0x30, sanEntry)))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    ecdsaSha256,
    cn,
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('491231235959Z', 'ascii'))
    ),
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  )
  const certDer = tlv(
    0x30,
    tbs,
    ecdsaSha256,
    tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  )
  const pemBody = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`
  }
}

export async function startTlsWsEchoServer(tlsHost: string): Promise<{
  port: number
  cert: string
  seenServerNames: string[]
  close: () => Promise<void>
}> {
  const seenServerNames: string[] = []
  const tls = createSelfSignedCertForHost(tlsHost)
  const server = createHttpsServer(tls)
  server.on('secureConnection', (tlsSocket: { servername?: string | false }) => {
    if (typeof tlsSocket.servername === 'string') {
      seenServerNames.push(tlsSocket.servername)
    }
  })
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    cert: tls.cert,
    seenServerNames,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
