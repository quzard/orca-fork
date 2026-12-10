import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type RunResult = { status: number; stdout: string; stderr: string; timedOut?: boolean }
type Notary = {
  isTransientNotaryError: (text: string) => boolean
  isTransientTimestampError: (text: string) => boolean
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
  runCommand: (command: string, args: string[], timeoutMs: number) => RunResult
  staple: (path: string, options: StepOptions) => Promise<void>
  codesignWithTimestamp: (
    identity: string,
    path: string,
    options: Partial<StepOptions> & {
      now?: () => number
      attempts?: number
      waitSeconds?: number
      maxSeconds?: number
    }
  ) => Promise<void>
}
type StepOptions = {
  run: (args: string[], options?: { timeoutMs?: number }) => RunResult
  sleep: (seconds: number) => Promise<void>
  log: (line: string) => void
}

const require = createRequire(import.meta.url)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mac-notary.cjs exports these functions.
const {
  codesignWithTimestamp,
  isTransientNotaryError,
  isTransientTimestampError,
  notarizeFile,
  runCommand,
  staple
} = require('./mac-notary.cjs') as Notary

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

  it('resubmits after a network error only when notarytool history shows Apple got nothing', async () => {
    const retried = fakeNotary({
      submit: [fail(TLS_ERROR), ok({ id: ID })],
      history: [ok({ history: [] })],
      info: [ok({ id: ID, status: 'Accepted' })]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: retried.run, ...quiet })
    ).resolves.toMatchObject({ status: 'Accepted' })
    expect(retried.calls.map((args) => args[1])).toEqual(['submit', 'history', 'submit', 'info'])

    const denied = fakeNotary({
      submit: [fail('HTTPError(statusCode: 401, error: Unauthenticated)')]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: denied.run, ...quiet })
    ).rejects.toThrow(/submit failed \(attempt 1\)/)
  })

  it('adopts the upload Apple received instead of submitting the same file twice', async () => {
    const OTHER = '11111111-1111-1111-1111-111111111111'
    const received = fakeNotary({
      // The upload went through but the response was lost (or notarytool was killed at its limit).
      submit: [fail('notarytool timed out after 2700s')],
      history: [
        ok({
          history: [
            // An older pack of the same file name, and another file from this run.
            { id: OTHER, name: 'a.dmg', createdDate: '2020-01-01T00:00:00Z', status: 'Accepted' },
            {
              id: OTHER,
              name: 'Orca.zip',
              createdDate: new Date().toISOString(),
              status: 'In Progress'
            },
            { id: ID, name: 'a.dmg', createdDate: new Date().toISOString(), status: 'In Progress' }
          ]
        })
      ],
      info: [ok({ id: ID, status: 'Accepted' })]
    })
    await expect(
      notarizeFile({ file: '/dist/a.dmg', profile: 'p', run: received.run, ...quiet })
    ).resolves.toEqual({ id: ID, status: 'Accepted' })
    expect(received.calls.filter((args) => args[1] === 'submit')).toHaveLength(1)

    // History unreadable: whether Apple got it is unknown, so it stops instead of resubmitting.
    const unknown = fakeNotary({
      submit: [fail(TLS_ERROR)],
      history: [fail('HTTPError(statusCode: 401, error: Unauthenticated)')]
    })
    await expect(
      notarizeFile({ file: 'a.dmg', profile: 'p', run: unknown.run, ...quiet })
    ).rejects.toThrow(/history could not show whether Apple received it; not resubmitting/)
    expect(unknown.calls.filter((args) => args[1] === 'submit')).toHaveLength(1)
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

  it('kills a hung child at its own time limit and reports it as a network-style timeout', () => {
    const started = Date.now()
    const result = runCommand('sleep', ['30'], 300)
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(result.status).toBe(-1)
    expect(result.stderr).toBe('sleep timed out after 0s')
    expect(isTransientNotaryError(result.stderr)).toBe(true)
  })

  it('retries stapling until the ticket is available, and codesign while the timestamp server is down', async () => {
    const stapleCalls: string[][] = []
    const stapleResults = [fail('Could not validate ticket'), ok({}), ok({})]
    await staple('a.dmg', {
      run: (args) => {
        stapleCalls.push(args)
        return stapleResults.shift() ?? fail('extra call')
      },
      ...quiet
    })
    expect(stapleCalls.map((args) => args[1])).toEqual(['staple', 'staple', 'validate'])

    const signCalls: string[][] = []
    const signResults = [fail('a.dmg: The timestamp service is not available.'), ok({})]
    await codesignWithTimestamp('HASH', 'a.dmg', {
      run: (args) => {
        signCalls.push(args)
        return signResults.shift() ?? fail('extra call')
      },
      ...quiet
    })
    expect(signCalls).toEqual([
      ['codesign', '--force', '--sign', 'HASH', '--timestamp', 'a.dmg'],
      ['codesign', '--force', '--sign', 'HASH', '--timestamp', 'a.dmg']
    ])
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => fail('a.dmg: errSecInternalComponent'),
        ...quiet
      })
    ).rejects.toThrow(/codesign a.dmg failed \(attempt 1\): a.dmg: errSecInternalComponent/)
  })

  it('does not treat a bare timeout as a timestamp outage', () => {
    expect(isTransientTimestampError('The timestamp service is not available.')).toBe(true)
    expect(isTransientTimestampError('timestamp server unavailable')).toBe(true)
    expect(isTransientTimestampError('codesign timed out after 900s')).toBe(false)
    expect(isTransientTimestampError('operation timed out')).toBe(false)
  })

  it('never retries a codesign that was killed at its time limit', async () => {
    let calls = 0
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => {
          calls += 1
          return { status: -1, timedOut: true, stdout: '', stderr: 'codesign timed out after 900s' }
        },
        ...quiet
      })
    ).rejects.toThrow(/codesign a.dmg failed \(attempt 1\): codesign timed out after 900s/)
    // Even when the killed call had already printed the timestamp error.
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => {
          calls += 1
          return {
            status: -1,
            timedOut: true,
            stdout: '',
            stderr: 'The timestamp service is not available.'
          }
        },
        ...quiet
      })
    ).rejects.toThrow(/attempt 1/)
    expect(calls).toBe(2)
  })

  it('stops retrying the timestamp server after its attempt and time bounds', async () => {
    const outage = () => fail('a.dmg: The timestamp service is not available.')
    let calls = 0
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => {
          calls += 1
          return outage()
        },
        attempts: 3,
        ...quiet
      })
    ).rejects.toThrow(/attempt 3/)
    expect(calls).toBe(3)

    let clock = 0
    calls = 0
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => {
          calls += 1
          clock += 20 * 60 * 1000
          return outage()
        },
        now: () => clock,
        attempts: 10,
        waitSeconds: 30,
        maxSeconds: 40 * 60,
        ...quiet
      })
    ).rejects.toThrow(/attempt 2/)
    expect(calls).toBe(2)
  })

  it('gives each codesign only the time left in its budget', async () => {
    let clock = 0
    const limits: number[] = []
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: (_args, options) => {
          limits.push(options?.timeoutMs ?? -1)
          clock += 7 * 60 * 1000
          return fail('a.dmg: The timestamp service is not available.')
        },
        now: () => clock,
        sleep: async (seconds) => {
          clock += seconds * 1000
        },
        log: () => {},
        attempts: 10,
        waitSeconds: 60,
        maxSeconds: 20 * 60
      })
    ).rejects.toThrow(/attempt 3/)
    // 20 minutes in all: 20, 12 then 4 minutes left for the three calls, and no fourth.
    expect(limits).toEqual([20 * 60 * 1000, 12 * 60 * 1000, 4 * 60 * 1000])
    expect(clock).toBeLessThanOrEqual(23 * 60 * 1000)
  })

  it('signs through the real codesign, not the retrying wrapper on PATH', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codesign-layers-'))
    try {
      const log = join(dir, 'calls')
      const script = (name: string, body: string): string => {
        const file = join(dir, name)
        writeFileSync(file, `#!/bin/bash\necho ${name} >>"${log}"\n${body}\n`, { mode: 0o755 })
        return file
      }
      // The wrapper stand-in is what a PATH lookup of "codesign" would hit.
      mkdirSync(join(dir, 'path'))
      writeFileSync(
        join(dir, 'path', 'codesign'),
        `#!/bin/bash\necho wrapper >>"${log}"\nexit 0\n`,
        { mode: 0o755 }
      )
      const real = script('real', 'echo "The timestamp service is not available." >&2; exit 1')
      const env = { ...process.env }
      process.env.PATH = `${join(dir, 'path')}:${process.env.PATH}`
      process.env.ORCA_REAL_CODESIGN = real
      try {
        await expect(
          codesignWithTimestamp('HASH', 'a.dmg', { attempts: 3, waitSeconds: 0, ...quiet })
        ).rejects.toThrow(/attempt 3/)
      } finally {
        process.env.PATH = env.PATH
        if (env.ORCA_REAL_CODESIGN === undefined) {
          delete process.env.ORCA_REAL_CODESIGN
        } else {
          process.env.ORCA_REAL_CODESIGN = env.ORCA_REAL_CODESIGN
        }
      }
      // Three attempts by this module, none through the wrapper: one retry layer.
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['real', 'real', 'real'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
