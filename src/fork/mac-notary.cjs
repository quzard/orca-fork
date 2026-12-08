'use strict'
// fork: notarytool submit + poll that survives transient network failures. electron-builder's
// built-in notarize (@electron/notarize) runs `notarytool submit --wait`, and one TLS or
// connection error while it polls (NSURLErrorDomain -1200 on 2026-12-07) fails the whole pack even
// though Apple keeps processing the submission. Here a failed poll is retried with
// `notarytool info` until Apple reports a final status or the deadline passes.
const { spawnSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

// notarytool prints these for network trouble, not for an Apple verdict or bad credentials.
const TRANSIENT_NOTARY_ERROR =
  /NSURLErrorDomain|kCFErrorDomainCFNetwork|HTTPError\(statusCode: nil|statusCode: (?:408|429|5\d\d)\b|timed out|network connection was lost|appears to be offline|ECONNRESET|ETIMEDOUT/i

function isTransientNotaryError(text) {
  return TRANSIENT_NOTARY_ERROR.test(text ?? '')
}

function xcrun(args) {
  const result = spawnSync('xcrun', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return {
    status: result.error ? -1 : result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? String(result.error ?? '')
  }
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
 * Submits `file` to the notary service and waits for a final status. Throws on Invalid/Rejected
 * (after printing Apple's log), on a non-transient notarytool failure, after `maxTransientFailures`
 * consecutive transient failures, or when `timeoutSeconds` passes; each message carries the
 * submission id so the same submission can be checked or stapled later.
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
  maxSubmitAttempts = 3
}) {
  const auth = ['--keychain-profile', profile, '--output-format', 'json']
  let id
  for (let attempt = 1; !id; attempt++) {
    const submit = run(['notarytool', 'submit', file, ...auth])
    if (submit.status === 0) {
      id = parseJson(submit.stdout, 'submit').id
      if (!id) {
        throw new Error(`notarytool submit returned no id: ${firstLine(submit.stdout)}`)
      }
      break
    }
    const detail = firstLine(submit.stderr || submit.stdout)
    if (!isTransientNotaryError(submit.stderr + submit.stdout) || attempt >= maxSubmitAttempts) {
      throw new Error(`notarytool submit failed (attempt ${attempt}): ${detail}`)
    }
    log(`[mac-notary] submit attempt ${attempt} hit a network error, retrying: ${detail}`)
    await sleep(pollSeconds)
  }
  log(`[mac-notary] submitted ${file} as ${id}`)
  const deadline = now() + timeoutSeconds * 1000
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
          `notarytool info ${id} failed ${transientFailures} times in a row; Apple may still accept it: ${detail}`
        )
      }
      log(`[mac-notary] ${id}: poll ${transientFailures} hit a network error, retrying: ${detail}`)
    }
    if (now() >= deadline) {
      throw new Error(
        `notarization ${id} still ${lastStatus} after ${timeoutSeconds}s; check it with notarytool info, then staple`
      )
    }
    await sleep(pollSeconds)
  }
}

function staple(path, run = xcrun) {
  for (const action of ['staple', 'validate']) {
    const result = run(['stapler', action, path])
    if (result.status !== 0) {
      throw new Error(
        `stapler ${action} ${path} failed: ${firstLine(result.stderr || result.stdout)}`
      )
    }
  }
}

/**
 * electron-builder afterSign hook for the fork's Developer ID packs. The config turns off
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
      const ditto = spawnSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip], {
        encoding: 'utf8'
      })
      if (ditto.status !== 0) {
        throw new Error(`ditto could not zip ${app}: ${firstLine(ditto.stderr ?? '')}`)
      }
      await notarizeFile({ file: zip, profile: signing.notaryProfile })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    staple(app)
  }
}

module.exports = { afterSignNotarize, isTransientNotaryError, notarizeFile, staple }
