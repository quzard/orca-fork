import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type RunResult = {
  status: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
  signal?: string
}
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
    expect(result.timedOut).toBe(true)
    expect(result.stderr).toBe('sleep timed out after 0s')
    expect(isTransientNotaryError(result.stderr)).toBe(true)
  })

  it('flags only a call it killed itself as timed out, and reports any other signal', () => {
    const done = runCommand('true', [], 5000)
    expect(done.status).toBe(0)
    expect(done.timedOut).toBeUndefined()
    expect(done.signal).toBeUndefined()
    const failed = runCommand('false', [], 5000)
    expect(failed.status).toBe(1)
    expect(failed.timedOut).toBeUndefined()
    expect(failed.signal).toBeUndefined()
    const terminated = runCommand('bash', ['-c', 'kill -TERM $$'], 5000)
    expect(terminated.status).toBeNull()
    expect(terminated.signal).toBe('SIGTERM')
    expect(terminated.timedOut).toBeUndefined()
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

  it('never retries a codesign that any signal ended', async () => {
    let calls = 0
    for (const signal of ['SIGTERM', 'SIGABRT', 'SIGSEGV', 'SIGKILL']) {
      await expect(
        codesignWithTimestamp('HASH', 'a.dmg', {
          run: () => {
            calls += 1
            return {
              status: null,
              signal,
              stdout: '',
              stderr: 'a.dmg: The timestamp service is not available.'
            }
          },
          ...quiet
        })
      ).rejects.toThrow(
        `codesign a.dmg failed (attempt 1): a.dmg: The timestamp service is not available. (killed by ${signal})`
      )
    }
    expect(calls).toBe(4)
  })

  it('reports an outside SIGKILL as killed by that signal, not as a timeout', async () => {
    const killed = runCommand('bash', ['-c', 'kill -KILL $$'], 5000)
    expect(killed.status).toBeNull()
    expect(killed.signal).toBe('SIGKILL')
    expect(killed.timedOut).toBeUndefined()
    expect(killed.stderr).toBe('')

    const dir = mkdtempSync(join(tmpdir(), 'orca-codesign-kill-'))
    const saved = process.env.ORCA_REAL_CODESIGN
    try {
      const fake = join(dir, 'codesign')
      process.env.ORCA_REAL_CODESIGN = fake
      // Killed from outside before printing anything: the message names the signal, no double space.
      writeFileSync(fake, '#!/bin/bash\nkill -KILL $$\n', { mode: 0o755 })
      await expect(codesignWithTimestamp('HASH', 'a.dmg', { ...quiet })).rejects.toThrow(
        /^codesign a\.dmg failed \(attempt 1\): \(killed by SIGKILL\)$/
      )
      // Killed from outside after printing the outage text: still not retried, and not a timeout.
      writeFileSync(
        fake,
        '#!/bin/bash\necho "The timestamp service is not available." >&2\nkill -KILL $$\n',
        { mode: 0o755 }
      )
      await expect(
        codesignWithTimestamp('HASH', 'a.dmg', { attempts: 3, waitSeconds: 0, ...quiet })
      ).rejects.toThrow(
        /^codesign a\.dmg failed \(attempt 1\): The timestamp service is not available\. \(killed by SIGKILL\)$/
      )
    } finally {
      if (saved === undefined) {
        delete process.env.ORCA_REAL_CODESIGN
      } else {
        process.env.ORCA_REAL_CODESIGN = saved
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves no double or trailing space when a failed codesign printed nothing', async () => {
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => ({ status: null, signal: 'SIGTERM', stdout: '', stderr: '' }),
        ...quiet
      })
    ).rejects.toThrow(/^codesign a\.dmg failed \(attempt 1\): \(killed by SIGTERM\)$/)
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => ({ status: 1, stdout: '', stderr: '  \n' }),
        ...quiet
      })
    ).rejects.toThrow(/^codesign a\.dmg failed \(attempt 1\)$/)
  })

  it('reports its own time limit as a timeout, with the seconds it allowed', async () => {
    const result = runCommand('sleep', ['30'], 300)
    expect(result.timedOut).toBe(true)
    expect(result.signal).toBeUndefined()
    await expect(
      codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => runCommand('sleep', ['30'], 1200),
        attempts: 3,
        waitSeconds: 0,
        ...quiet
      })
    ).rejects.toThrow(/^codesign a\.dmg failed \(attempt 1\): sleep timed out after 1s$/)
  })

  it('does not retry a real codesign that a signal ended, but retries one that exited', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codesign-signal-'))
    const saved = process.env.ORCA_REAL_CODESIGN
    try {
      const count = join(dir, 'count')
      const fake = (name: string, tail: string): string => {
        const file = join(dir, name)
        writeFileSync(
          file,
          `#!/bin/bash\necho x >>"${count}"\necho "The timestamp service is not available." >&2\n${tail}\n`,
          { mode: 0o755 }
        )
        return file
      }
      const calls = (): number => {
        try {
          return readFileSync(count, 'utf8').trim().split('\n').length
        } catch {
          return 0
        }
      }
      const attemptsMade = async (tail: string): Promise<number> => {
        rmSync(count, { force: true })
        process.env.ORCA_REAL_CODESIGN = fake('codesign', tail)
        await expect(
          codesignWithTimestamp('HASH', 'a.dmg', { attempts: 3, waitSeconds: 0, ...quiet })
        ).rejects.toThrow(/failed \(attempt \d\)/)
        return calls()
      }
      // The same outage message, four ways to end: only an exit code is retried.
      expect(await attemptsMade('exit 1')).toBe(3)
      expect(await attemptsMade('kill -TERM $$')).toBe(1)
      expect(await attemptsMade('kill -HUP $$')).toBe(1)
      // SIGUSR1 ends the process without the crash report SIGABRT would write on macOS.
      expect(await attemptsMade('kill -USR1 $$')).toBe(1)
    } finally {
      if (saved === undefined) {
        delete process.env.ORCA_REAL_CODESIGN
      } else {
        process.env.ORCA_REAL_CODESIGN = saved
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('kills a real codesign at the time left in the budget and never starts it again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codesign-budget-'))
    const saved = process.env.ORCA_REAL_CODESIGN
    try {
      const count = join(dir, 'count')
      const fake = join(dir, 'codesign')
      // Prints the outage text on stdout (runCommand keeps it for a killed call), then hangs.
      writeFileSync(
        fake,
        `#!/bin/bash\necho x >>"${count}"\necho "The timestamp service is not available."\nexec sleep 60\n`,
        { mode: 0o755 }
      )
      process.env.ORCA_REAL_CODESIGN = fake
      const started = Date.now()
      // The 15-minute per-call limit would let this call hang; the 1-second budget must end it.
      await expect(
        codesignWithTimestamp('HASH', 'a.dmg', {
          attempts: 4,
          waitSeconds: 0,
          maxSeconds: 1,
          ...quiet
        })
      ).rejects.toThrow(/codesign a.dmg failed \(attempt 1\): .* timed out after 1s/)
      expect(Date.now() - started).toBeLessThan(15_000)
      expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1)
    } finally {
      if (saved === undefined) {
        delete process.env.ORCA_REAL_CODESIGN
      } else {
        process.env.ORCA_REAL_CODESIGN = saved
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retries only while the next wait ends before the budget does', async () => {
    const outage = (): RunResult => fail('a.dmg: The timestamp service is not available.')
    const run = (spent: number) => {
      let clock = 0
      let calls = 0
      const result = codesignWithTimestamp('HASH', 'a.dmg', {
        run: () => {
          calls += 1
          clock += spent
          return outage()
        },
        now: () => clock,
        sleep: async (seconds) => {
          clock += seconds * 1000
        },
        log: () => {},
        attempts: 2,
        waitSeconds: 10,
        maxSeconds: 100
      })
      return { result, calls: () => calls }
    }
    // The first call ends 10s before the deadline: its wait would end exactly at it, so no retry.
    const exact = run(90_000)
    await expect(exact.result).rejects.toThrow(/attempt 1/)
    expect(exact.calls()).toBe(1)
    // One millisecond earlier the wait still ends inside the budget: retried.
    const inside = run(89_999)
    await expect(inside.result).rejects.toThrow(/attempt 2/)
    expect(inside.calls()).toBe(2)
    // A first call that uses the whole budget ends the sequence the same way.
    const spent = run(100_000)
    await expect(spent.result).rejects.toThrow(/attempt 1/)
    expect(spent.calls()).toBe(1)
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
