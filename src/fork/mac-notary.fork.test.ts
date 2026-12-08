import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

type RunResult = { status: number; stdout: string; stderr: string }
type Notary = {
  isTransientNotaryError: (text: string) => boolean
  notarizeFile: (options: {
    file: string
    profile: string
    run: (args: string[]) => RunResult
    sleep: (seconds: number) => Promise<void>
    now?: () => number
    log: (line: string) => void
    pollSeconds?: number
    timeoutSeconds?: number
    maxTransientFailures?: number
  }) => Promise<{ id: string; status: string }>
}

const require = createRequire(import.meta.url)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mac-notary.cjs exports these functions.
const { isTransientNotaryError, notarizeFile } = require('./mac-notary.cjs') as Notary

// What notarytool printed when the 2026-12-07 trial pack died mid-poll.
const TLS_ERROR =
  'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1200 "A TLS error caused the secure connection to fail."'
const ID = '00000000-0000-0000-0000-000000000000'
const ok = (body: object): RunResult => ({ status: 0, stdout: JSON.stringify(body), stderr: '' })
const fail = (stderr: string): RunResult => ({ status: 1, stdout: '', stderr })

function fakeNotary(responses: Record<string, RunResult[]>) {
  const calls: string[][] = []
  const run = (args: string[]): RunResult => {
    calls.push(args)
    const queue = responses[args[1]]
    const next = queue?.shift()
    if (!next) {
      throw new Error(`unexpected notarytool ${args[1]}`)
    }
    return next
  }
  return { calls, run }
}

const quiet = { sleep: async () => {}, log: () => {} }

describe('fork notarization polling', () => {
  it('treats network failures as transient and verdicts or auth errors as final', () => {
    expect(isTransientNotaryError(TLS_ERROR)).toBe(true)
    expect(isTransientNotaryError('The network connection was lost.')).toBe(true)
    expect(isTransientNotaryError('HTTPError(statusCode: 503, error: ...)')).toBe(true)
    expect(isTransientNotaryError('HTTPError(statusCode: 401, error: Unauthenticated)')).toBe(false)
    expect(isTransientNotaryError('No Keychain password item found for profile')).toBe(false)
    expect(isTransientNotaryError('')).toBe(false)
  })

  it('keeps polling with notarytool info through TLS errors until Accepted', async () => {
    const { calls, run } = fakeNotary({
      submit: [ok({ id: ID, message: 'Successfully uploaded file' })],
      info: [
        ok({ id: ID, status: 'In Progress' }),
        fail(TLS_ERROR),
        fail(TLS_ERROR),
        ok({ id: ID, status: 'In Progress' }),
        ok({ id: ID, status: 'Accepted' })
      ]
    })
    await expect(notarizeFile({ file: 'Orca.zip', profile: 'p', run, ...quiet })).resolves.toEqual({
      id: ID,
      status: 'Accepted'
    })
    // No --wait: one poll error can no longer end the build.
    expect(calls[0]).toEqual([
      'notarytool',
      'submit',
      'Orca.zip',
      '--keychain-profile',
      'p',
      '--output-format',
      'json'
    ])
    expect(calls.slice(1).every((args) => args[1] === 'info' && args[2] === ID)).toBe(true)
    expect(calls).toHaveLength(6)
  })

  it('retries a submit that failed on the network, but not one that failed otherwise', async () => {
    const retried = fakeNotary({
      submit: [fail(TLS_ERROR), ok({ id: ID })],
      info: [ok({ id: ID, status: 'Accepted' })]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: retried.run, ...quiet })
    ).resolves.toMatchObject({ status: 'Accepted' })
    const denied = fakeNotary({
      submit: [fail('HTTPError(statusCode: 401, error: Unauthenticated)')]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: denied.run, ...quiet })
    ).rejects.toThrow(/submit failed \(attempt 1\)/)
  })

  it('fails with the submission id on Invalid, on a final info error, and on too many network errors', async () => {
    const invalid = fakeNotary({
      submit: [ok({ id: ID })],
      info: [ok({ id: ID, status: 'Invalid' })],
      log: [ok({ issues: [{ path: 'Orca.app/Contents/MacOS/x', message: 'not signed' }] })]
    })
    const lines: string[] = []
    await expect(
      notarizeFile({
        file: 'a.dmg',
        profile: 'p',
        run: invalid.run,
        sleep: async () => {},
        log: (line) => lines.push(line)
      })
    ).rejects.toThrow(`notarization ${ID} ended Invalid`)
    expect(lines.join('\n')).toContain('not signed')

    const unauthorized = fakeNotary({
      submit: [ok({ id: ID })],
      info: [fail('HTTPError(statusCode: 401, error: Unauthenticated)')]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: unauthorized.run, ...quiet })
    ).rejects.toThrow(`notarytool info ${ID} failed`)

    const offline = fakeNotary({
      submit: [ok({ id: ID })],
      info: [fail(TLS_ERROR), fail(TLS_ERROR), fail(TLS_ERROR)]
    })
    await expect(
      notarizeFile({
        file: 'a.dmg',
        profile: 'p',
        run: offline.run,
        ...quiet,
        maxTransientFailures: 3
      })
    ).rejects.toThrow(`notarytool info ${ID} failed 3 times in a row`)
  })

  it('stops at the deadline and names the submission to check later', async () => {
    let clock = 0
    const slow = fakeNotary({
      submit: [ok({ id: ID })],
      info: Array.from({ length: 5 }, () => ok({ id: ID, status: 'In Progress' }))
    })
    await expect(
      notarizeFile({
        file: 'a.dmg',
        profile: 'p',
        run: slow.run,
        log: () => {},
        now: () => clock,
        sleep: async (seconds) => {
          clock += seconds * 1000
        },
        pollSeconds: 30,
        timeoutSeconds: 90
      })
    ).rejects.toThrow(`notarization ${ID} still In Progress after 90s`)
    expect(slow.calls.filter((args) => args[1] === 'info')).toHaveLength(4)
  })
})
