'use strict'
// fork: notarytool submit + poll that survives transient network failures. electron-builder's
// built-in notarize (@electron/notarize) runs `notarytool submit --wait`, and one TLS or
// connection error while it polls (NSURLErrorDomain -1200 on 2026-12-07) fails the whole pack even
// though Apple keeps processing the submission. Here a failed poll is retried with
// `notarytool info` until Apple reports a final status or the deadline passes. Every
// child process has its own time limit, so a hung notarytool, stapler or codesign cannot outlast it.
const { spawnSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')

// notarytool prints these for network trouble, not for an Apple verdict or bad credentials.
// "timed out" also covers a call this module killed at its own time limit.
const TRANSIENT_NOTARY_ERROR =
  /NSURLErrorDomain|kCFErrorDomainCFNetwork|HTTPError\(statusCode: nil|statusCode: (?:408|429|5\d\d)\b|timed out|network connection was lost|appears to be offline|ECONNRESET|ETIMEDOUT/i
// codesign --timestamp needs Apple's timestamp server; these are its outage messages. A bare
// "timed out" is not one: it is also what runCommand reports after killing a hung codesign, and a
// call killed at its limit must fail, not start over.
const TRANSIENT_TIMESTAMP_ERROR =
  /timestamp service is not available|timestamp.*(?:timed out|unavailable)/i

function isTransientNotaryError(text) {
  return TRANSIENT_NOTARY_ERROR.test(text ?? '')
}

function isTransientTimestampError(text) {
  return TRANSIENT_TIMESTAMP_ERROR.test(text ?? '')
}

const MINUTE = 60 * 1000
// Per-call limits. An upload of a 260 MB zip takes a few minutes; queries take seconds.
const CALL_TIMEOUT_MS = {
  submit: 45 * MINUTE,
  info: 2 * MINUTE,
  history: 2 * MINUTE,
  log: 2 * MINUTE,
  stapler: 5 * MINUTE,
  codesign: 15 * MINUTE
}

/**
 * Runs a command with a hard time limit (SIGKILL); a call killed at that limit reports
 * "timed out" and sets timedOut. A child that a signal ended some other way, an outside SIGKILL
 * included, reports that signal in 'signal'.
 */
function runCommand(command, args, timeoutMs) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: 'SIGKILL'
  })
  // Only spawnSync's own timeout sets ETIMEDOUT; a SIGKILL from anywhere else is not a timeout.
  if (result.error?.code === 'ETIMEDOUT') {
    return {
      status: -1,
      timedOut: true,
      stdout: result.stdout ?? '',
      stderr: `${command} timed out after ${Math.round(timeoutMs / 1000)}s`
    }
  }
  return {
    status: result.error ? -1 : result.status,
    // Any other signal (SIGTERM, SIGKILL, a crash): status is null and nothing was waited out.
    ...(result.signal ? { signal: result.signal } : {}),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? String(result.error ?? '')
  }
}

/**
 * The real codesign, never the PATH lookup: Developer ID packs put fork/scripts/codesign-retry
 * first on PATH, and that wrapper retries timestamp outages too. Calling it from here would stack
 * this module's retry on top of the wrapper's (4 x 4 attempts); this module is the one retry
 * layer for the dmg signature. ORCA_REAL_CODESIGN is the wrapper's override as well.
 */
function realCodesign() {
  return process.env.ORCA_REAL_CODESIGN || '/usr/bin/codesign'
}

/**
 * Default runner: args[0] picks the per-call limit (notarytool subcommand, stapler, codesign).
 * options.timeoutMs lowers that limit for one call (the dmg codesign retry budget).
 */
function xcrun(args, { timeoutMs } = {}) {
  if (args[0] === 'codesign') {
    return runCommand(
      realCodesign(),
      args.slice(1),
      Math.min(timeoutMs ?? Infinity, CALL_TIMEOUT_MS.codesign)
    )
  }
  const kind = args[0] === 'notarytool' ? args[1] : args[0]
  return runCommand('xcrun', args, CALL_TIMEOUT_MS[kind] ?? 5 * MINUTE)
}

const sleepSeconds = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

// Credentials stay in the keychain profile; no output below names the profile or the account.
function firstLine(text) {
  return (text.trim().split('\n')[0] ?? '').slice(0, 300)
}

function parseJson(stdout, what) {
  try {
    return JSON.parse(stdout)
  } catch {
    throw new Error(`notarytool ${what} printed no JSON: ${firstLine(stdout)}`)
  }
}

/**
 * After a submit whose outcome is unknown (network error or time limit), looks in
 * `notarytool history` for a submission of the same file name created since the attempt began.
 * Returns its id, null when there is none, or undefined when history could not be read.
 * Packs run one at a time (mac-auto-update.sh holds a lock), so a match is this upload.
 */
async function findSubmissionSince({
  name,
  since,
  auth,
  run,
  sleep,
  log,
  attempts = 5,
  pollSeconds
}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const history = run(['notarytool', 'history', ...auth])
    if (history.status === 0) {
      const entries = parseJson(history.stdout, 'history').history ?? []
      const match = entries
        .filter((entry) => entry.name === name && Date.parse(entry.createdDate) >= since)
        .sort((a, b) => Date.parse(b.createdDate) - Date.parse(a.createdDate))[0]
      return match ? match.id : null
    }
    if (!isTransientNotaryError(history.stderr + history.stdout)) {
      return undefined
    }
    log(
      `[mac-notary] history attempt ${attempt} hit a network error: ${firstLine(
        history.stderr || history.stdout
      )}`
    )
    await sleep(pollSeconds)
  }
  return undefined
}

/**
 * Submits `file` to the notary service and waits for a final status. Throws on Invalid/Rejected
 * (after printing Apple's log), on a non-transient notarytool failure, after `maxTransientFailures`
 * consecutive transient failures, or when `timeoutSeconds` passes; each message carries the
 * submission id so the same submission can be checked or stapled later.
 * A submit that failed on the network is only repeated when `notarytool history` shows Apple did
 * not receive it; if history cannot tell, it stops rather than risk a duplicate submission.
 */
async function notarizeFile({
  file,
  profile,
  run = xcrun,
  sleep = sleepSeconds,
  now = () => Date.now(),
  log = console.log,
  pollSeconds = 30,
  timeoutSeconds = Number(process.env.ORCA_NOTARY_TIMEOUT_SECONDS) || 6 * 60 * 60,
  maxTransientFailures = 40,
  maxSubmitAttempts = 3,
  // Apple's createdDate and this Mac's clock can differ by a little.
  clockSkewMs = 5 * MINUTE
}) {
  const auth = ['--keychain-profile', profile, '--output-format', 'json']
  const deadline = now() + timeoutSeconds * 1000
  let id
  for (let attempt = 1; !id; attempt++) {
    const started = now()
    const submit = run(['notarytool', 'submit', file, ...auth])
    if (submit.status === 0) {
      id = parseJson(submit.stdout, 'submit').id
      if (!id) {
        throw new Error(`notarytool submit returned no id: ${firstLine(submit.stdout)}`)
      }
      break
    }
    const detail = firstLine(submit.stderr || submit.stdout)
    if (!isTransientNotaryError(submit.stderr + submit.stdout)) {
      throw new Error(`notarytool submit failed (attempt ${attempt}): ${detail}`)
    }
    log(`[mac-notary] submit attempt ${attempt} hit a network error: ${detail}`)
    await sleep(pollSeconds)
    const found = await findSubmissionSince({
      name: basename(file),
      since: started - clockSkewMs,
      auth,
      run,
      sleep,
      log,
      pollSeconds
    })
    if (found) {
      log(`[mac-notary] Apple did receive attempt ${attempt} as ${found}; not resubmitting`)
      id = found
      break
    }
    if (found === undefined) {
      throw new Error(
        `notarytool submit failed (attempt ${
          attempt
        }) and history could not show whether Apple received it; not resubmitting: ${detail}`
      )
    }
    if (attempt >= maxSubmitAttempts) {
      throw new Error(`notarytool submit failed (attempt ${attempt}): ${detail}`)
    }
  }
  log(`[mac-notary] submitted ${file} as ${id}`)
  let transientFailures = 0
  let lastStatus = 'In Progress'
  while (true) {
    const info = run(['notarytool', 'info', id, ...auth])
    if (info.status === 0) {
      transientFailures = 0
      const status = parseJson(info.stdout, 'info').status
      if (status === 'Accepted') {
        log(`[mac-notary] ${id}: Accepted`)
        return { id, status }
      }
      if (status !== 'In Progress') {
        const notaryLog = run(['notarytool', 'log', id, '--keychain-profile', profile])
        // Apple's log names each rejected file; it holds no credentials.
        log(notaryLog.stdout || notaryLog.stderr)
        throw new Error(`notarization ${id} ended ${status}`)
      }
      if (status !== lastStatus) {
        log(`[mac-notary] ${id}: ${status}`)
      }
      lastStatus = status
    } else {
      const detail = firstLine(info.stderr || info.stdout)
      if (!isTransientNotaryError(info.stderr + info.stdout)) {
        throw new Error(`notarytool info ${id} failed: ${detail}`)
      }
      transientFailures++
      if (transientFailures >= maxTransientFailures) {
        throw new Error(
          `notarytool info ${id} failed ${
            transientFailures
          } times in a row; Apple may still accept it: ${detail}`
        )
      }
      log(`[mac-notary] ${id}: poll ${transientFailures} hit a network error, retrying: ${detail}`)
    }
    if (now() >= deadline) {
      throw new Error(
        `notarization ${id} still ${lastStatus} after ${
          timeoutSeconds
        }s; check it with notarytool info, then staple`
      )
    }
    await sleep(pollSeconds)
  }
}

/**
 * Staples and validates. The ticket can take a little while to reach Apple's CDN after Accepted,
 * and the fetch can fail on the network, so stapling is retried; it is idempotent.
 */
async function staple(
  path,
  { run = xcrun, sleep = sleepSeconds, log = console.log, attempts = 6, waitSeconds = 30 } = {}
) {
  for (let attempt = 1; ; attempt++) {
    const stapled = run(['stapler', 'staple', path])
    if (stapled.status === 0) {
      break
    }
    if (attempt >= attempts) {
      throw new Error(
        `stapler staple ${path} failed ${attempt} times: ${firstLine(
          stapled.stderr || stapled.stdout
        )}`
      )
    }
    log(
      `[mac-notary] staple attempt ${attempt} failed, retrying: ${firstLine(
        stapled.stderr || stapled.stdout
      )}`
    )
    await sleep(waitSeconds)
  }
  const validated = run(['stapler', 'validate', path])
  if (validated.status !== 0) {
    throw new Error(
      `stapler validate ${path} failed: ${firstLine(validated.stderr || validated.stdout)}`
    )
  }
}

/**
 * codesign --timestamp, retried while Apple's timestamp server is unavailable: at most `attempts`
 * tries, and the whole sequence (calls and waits) ends within `maxSeconds` of its start. Each call
 * gets only the time left in that budget (never more than the 15-minute per-call limit), so a slow
 * call cannot push the total past it: 20 minutes by default. A call killed at its time limit is
 * never retried, and neither is one that any signal ended (the watchdog's kill, SIGTERM, a crash):
 * a signal is no timestamp refusal, whatever the call printed before it died.
 *
 * The codesign watchdog (mac-auto-update.sh) times each real codesign on its own and kills the build
 * when one passes 900s, so no single call here outlives it. The notary deadline (6 hours) starts
 * after this signature and is far longer.
 */
async function codesignWithTimestamp(
  identity,
  path,
  {
    run = xcrun,
    sleep = sleepSeconds,
    log = console.log,
    now = () => Date.now(),
    attempts = 4,
    waitSeconds = 30,
    maxSeconds = 20 * 60
  } = {}
) {
  const deadline = now() + maxSeconds * 1000
  for (let attempt = 1; now() < deadline; attempt++) {
    const signed = run(['codesign', '--force', '--sign', identity, '--timestamp', path], {
      timeoutMs: Math.max(1, deadline - now())
    })
    if (signed.status === 0) {
      return
    }
    const output = firstLine(signed.stderr || signed.stdout)
    const detail = [output, signed.signal ? `(killed by ${signed.signal})` : '']
      .filter(Boolean)
      .join(' ')
    const outOfTime = now() + waitSeconds * 1000 >= deadline
    if (
      signed.timedOut ||
      signed.signal ||
      !isTransientTimestampError(signed.stderr + signed.stdout) ||
      attempt >= attempts ||
      outOfTime
    ) {
      throw new Error(
        `codesign ${path} failed (attempt ${attempt})` + (detail ? `: ${detail}` : '')
      )
    }
    log(`[mac-notary] codesign attempt ${attempt} could not get a timestamp, retrying: ${detail}`)
    await sleep(waitSeconds)
  }
  throw new Error(`codesign ${path} failed: no time left in the ${maxSeconds}s retry budget`)
}

/**
 * electron-builder afterSign hook for the fork's Developer ID release packs. The config turns off
 * mac.notarize for them, so this notarizes and staples the app before the zip and dmg are built.
 */
function afterSignNotarize(signing) {
  return async (context) => {
    if (context.electronPlatformName !== 'darwin') {
      return
    }
    const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
    const work = mkdtempSync(join(tmpdir(), 'orca-notarize-'))
    try {
      const zip = join(work, 'Orca.zip')
      const ditto = runCommand(
        'ditto',
        ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip],
        15 * MINUTE
      )
      if (ditto.status !== 0) {
        throw new Error(`ditto could not zip ${app}: ${firstLine(ditto.stderr)}`)
      }
      await notarizeFile({ file: zip, profile: signing.notaryProfile })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    await staple(app)
  }
}

module.exports = {
  afterSignNotarize,
  codesignWithTimestamp,
  isTransientNotaryError,
  isTransientTimestampError,
  notarizeFile,
  runCommand,
  staple
}
