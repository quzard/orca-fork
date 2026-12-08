#!/usr/bin/env node
// Usage: node fork/scripts/notarize-mac-dmg.mjs <dist-dir> <dmg-name>
// electron-builder notarizes and staples the app before it builds the zip and dmg, but it does not
// sign or notarize the dmg itself. This signs the dmg with ORCA_MAC_SIGN_IDENTITY, notarizes it
// with the ORCA_NOTARY_KEYCHAIN_PROFILE notarytool profile (polling through network errors), staples it, then rebuilds the dmg's
// blockmap and its latest-mac.yml entry, which electron-builder computed before the ticket was added.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { developerIdSigning } = require('../../src/fork/packaging.cjs')
const { codesignWithTimestamp, notarizeFile, staple } = require('../../src/fork/mac-notary.cjs')

/** Replaces sha512 and size of one `files:` entry. Throws unless exactly one entry names the file. */
export function patchUpdateInfoEntry(yml, name, { sha512, size }) {
  const lines = yml.split('\n')
  const starts = lines.flatMap((line, index) => (line === `  - url: ${name}` ? [index] : []))
  if (starts.length !== 1) {
    throw new Error(`latest-mac.yml must list ${name} once, found ${starts.length}`)
  }
  const [start] = starts
  const fields = { sha512: false, size: false }
  for (let index = start + 1; index < lines.length && lines[index].startsWith('    '); index++) {
    const match = /^ {4}(sha512|size): /.exec(lines[index])
    if (match) {
      lines[index] = `    ${match[1]}: ${match[1] === 'sha512' ? sha512 : size}`
      fields[match[1]] = true
    }
  }
  if (!fields.sha512 || !fields.size) {
    throw new Error(`latest-mac.yml entry for ${name} lacks sha512 or size`)
  }
  return lines.join('\n')
}

/**
 * electron-builder's own blockmap writer. It is not a public export: this reaches the internal
 * app-builder-lib/out/targets/blockmap/blockmap module that electron-builder itself resolves, and
 * developer-id-signing.fork.test.ts fails if an electron-builder upgrade moves or renames it.
 */
export function loadBuildBlockMap() {
  const builderRequire = createRequire(require.resolve('electron-builder'))
  const { buildBlockMap } = createRequire(builderRequire.resolve('app-builder-lib'))(
    'app-builder-lib/out/targets/blockmap/blockmap'
  )
  if (typeof buildBlockMap !== 'function') {
    throw new Error(
      'app-builder-lib no longer exports buildBlockMap from out/targets/blockmap/blockmap'
    )
  }
  return buildBlockMap
}

async function main([dist, dmgName]) {
  const signing = developerIdSigning()
  if (!signing || !dist || !dmgName) {
    throw new Error(
      'Usage: ORCA_MAC_SIGN_IDENTITY=… ORCA_NOTARY_KEYCHAIN_PROFILE=… notarize-mac-dmg.mjs <dist> <dmg>'
    )
  }
  const dmg = join(dist, dmgName)
  // Retries while Apple's timestamp server is unavailable. codesignIdentity is the certificate's
  // SHA-1 when install-mac-release.sh resolved one, so a look-alike name cannot be picked.
  await codesignWithTimestamp(signing.codesignIdentity, dmg)
  // Polls with notarytool info and retries transient network errors (src/fork/mac-notary.cjs).
  await notarizeFile({ file: dmg, profile: signing.notaryProfile })
  await staple(dmg)
  // Stapling appended the ticket, so the blockmap and the update entry describe stale bytes.
  const buildBlockMap = loadBuildBlockMap()
  const info = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
  const ymlPath = join(dist, 'latest-mac.yml')
  writeFileSync(ymlPath, patchUpdateInfoEntry(readFileSync(ymlPath, 'utf8'), basename(dmg), info))
  console.log(`[mac-notary] stapled ${dmg}; blockmap and latest-mac.yml updated`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
