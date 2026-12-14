import { connect as netConnect, createServer as createNetServer, type Socket } from 'node:net'
import { listeningPort } from '../../shared/network/websocket/connect-proxy.test-fixture'

export type RecordedSocks5Connect = {
  atyp: number
  host: string
  port: number
  username?: string
  password?: string
}

export async function startLocalSocks5Proxy(options: {
  forwardPort: number
  expectedAuth?: { username: string; password: string }
  rejectReplyCode?: number
}): Promise<{
  port: number
  connects: RecordedSocks5Connect[]
  close: () => Promise<void>
}> {
  const connects: RecordedSocks5Connect[] = []
  const openSockets = new Set<Socket>()
  const server = createNetServer((client) => {
    openSockets.add(client)
    client.once('close', () => openSockets.delete(client))
    client.on('error', () => {})

    let phase: 'greeting' | 'auth' | 'connect' | 'piped' = 'greeting'
    let buf: Buffer = Buffer.alloc(0)
    let authCreds: { username?: string; password?: string } = {}

    const onData = (chunk: Buffer): void => {
      if (phase === 'piped') {
        return
      }
      buf = Buffer.concat([buf, chunk])
      if (phase === 'greeting') {
        if (buf.length < 2) {
          return
        }
        const nmethods = buf[1]!
        if (buf.length < 2 + nmethods) {
          return
        }
        const methods = buf.subarray(2, 2 + nmethods)
        buf = buf.subarray(2 + nmethods)
        if (options.expectedAuth) {
          if (!methods.includes(0x02)) {
            client.end(Buffer.from([0x05, 0xff]))
            return
          }
          phase = 'auth'
          client.write(Buffer.from([0x05, 0x02]))
        } else {
          phase = 'connect'
          client.write(Buffer.from([0x05, 0x00]))
        }
      }
      if (phase === 'auth') {
        if (buf.length < 2) {
          return
        }
        const ulen = buf[1]!
        if (buf.length < 3 + ulen) {
          return
        }
        const plen = buf[2 + ulen]!
        if (buf.length < 3 + ulen + plen) {
          return
        }
        const username = buf.subarray(2, 2 + ulen).toString('utf8')
        const password = buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        buf = buf.subarray(3 + ulen + plen)
        authCreds = { username, password }
        if (
          username !== options.expectedAuth!.username ||
          password !== options.expectedAuth!.password
        ) {
          client.end(Buffer.from([0x01, 0x01]))
          return
        }
        phase = 'connect'
        client.write(Buffer.from([0x01, 0x00]))
      }
      if (phase === 'connect') {
        if (buf.length < 5) {
          return
        }
        const atyp = buf[3]!
        let host = ''
        let end = 0
        if (atyp === 0x01) {
          if (buf.length < 10) {
            return
          }
          host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
          end = 8
        } else if (atyp === 0x03) {
          const dlen = buf[4]!
          if (buf.length < 7 + dlen) {
            return
          }
          host = buf.subarray(5, 5 + dlen).toString('utf8')
          end = 5 + dlen
        } else if (atyp === 0x04) {
          if (buf.length < 22) {
            return
          }
          const groups: string[] = []
          for (let i = 0; i < 8; i += 1) {
            groups.push(buf.readUInt16BE(4 + i * 2).toString(16))
          }
          host = groups.join(':')
          end = 20
        } else {
          client.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          return
        }
        const port = buf.readUInt16BE(end)
        const leftover = buf.subarray(end + 2)
        buf = Buffer.alloc(0)
        connects.push({ atyp, host, port, ...authCreds })
        if (options.rejectReplyCode) {
          client.end(Buffer.from([0x05, options.rejectReplyCode, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          return
        }
        phase = 'piped'
        client.off('data', onData)
        const upstream = netConnect(options.forwardPort, '127.0.0.1', () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]))
          if (leftover.length > 0) {
            upstream.write(leftover)
          }
          upstream.pipe(client)
          client.pipe(upstream)
        })
        openSockets.add(upstream)
        const teardown = (): void => {
          openSockets.delete(upstream)
          client.destroy()
          upstream.destroy()
        }
        upstream.on('error', teardown)
        client.on('error', teardown)
        upstream.once('close', () => openSockets.delete(upstream))
      }
    }
    client.on('data', onData)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    connects,
    close: async () => {
      for (const socket of openSockets) {
        socket.destroy()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
