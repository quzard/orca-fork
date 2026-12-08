import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadBuildBlockMap, patchUpdateInfoEntry } from '../../fork/scripts/notarize-mac-dmg.mjs'

const require = createRequire(import.meta.url)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: packaging.cjs exports this function.
const { developerIdSigning } = require('./packaging.cjs') as {
  developerIdSigning: (env?: NodeJS.ProcessEnv) => {
    identity: string
    notaryProfile: string
    teamId: string
    codesignIdentity: string
  } | null
}

// A made-up account. The real names stay in the Mac's sign.env (check-no-signing-identifiers.sh).
const IDENTITY = 'Developer ID Application: Test Person (ABCDE12345)'

function builderConfig(env: Record<string, string>): {
  version?: string
  hardenedRuntime: boolean
  notarize: boolean
  afterSign: string
} {
  const script = `
    const config = require('./config/electron-builder.config.cjs')
    process.stdout.write(JSON.stringify({
      version: config.extraMetadata?.version,
      hardenedRuntime: config.mac.hardenedRuntime,
      notarize: config.mac.notarize,
      afterSign: typeof config.afterSign
    }))`
  const clean = { ...process.env }
  for (const key of [
    'ORCA_MAC_SIGN_IDENTITY',
    'ORCA_NOTARY_KEYCHAIN_PROFILE',
    'ORCA_MAC_RELEASE'
  ]) {
    delete clean[key]
  }
  const out = execFileSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { ...clean, ORCA_LOCAL_BUILD_VERSION: '1.4.300-local.1.abc', ...env }
  })
  return JSON.parse(out)
}

describe('fork Developer ID signing', () => {
  it('stays off without the machine-local identity and validates it when set', () => {
    expect(developerIdSigning({})).toBeNull()
    expect(developerIdSigning({ ORCA_MAC_SIGN_IDENTITY: '  ' })).toBeNull()
    expect(
      developerIdSigning({
        ORCA_MAC_SIGN_IDENTITY: IDENTITY,
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile'
      })
    ).toEqual({
      identity: IDENTITY,
      notaryProfile: 'test-profile',
      teamId: 'ABCDE12345',
      codesignIdentity: IDENTITY
    })
    // install-mac-release.sh resolves the certificate's SHA-1 so codesign cannot pick a look-alike.
    const HASH = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    expect(
      developerIdSigning({
        ORCA_MAC_SIGN_IDENTITY: IDENTITY,
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile',
        ORCA_MAC_SIGN_HASH: HASH
      })?.codesignIdentity
    ).toBe(HASH)
    expect(() =>
      developerIdSigning({
        ORCA_MAC_SIGN_IDENTITY: IDENTITY,
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile',
        ORCA_MAC_SIGN_HASH: 'Test Person'
      })
    ).toThrow(/ORCA_MAC_SIGN_HASH/)
    expect(() => developerIdSigning({ ORCA_MAC_SIGN_IDENTITY: IDENTITY })).toThrow(
      /ORCA_NOTARY_KEYCHAIN_PROFILE/
    )
    expect(() =>
      developerIdSigning({
        ORCA_MAC_SIGN_IDENTITY: 'Orca Local Signing',
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile'
      })
    ).toThrow(/Developer ID Application/)
  })

  it('keeps the local update version under the release signing policy', () => {
    expect(builderConfig({})).toMatchObject({
      version: '1.4.300-local.1.abc',
      hardenedRuntime: false,
      notarize: false,
      afterSign: 'undefined'
    })
    // Upstream release CI: no fork identity, so the package.json version ships.
    // JSON drops an undefined version, so the key is absent.
    expect(builderConfig({ ORCA_MAC_RELEASE: '1' })).toEqual({
      hardenedRuntime: true,
      notarize: true,
      afterSign: 'undefined'
    })
    expect(
      builderConfig({
        ORCA_MAC_RELEASE: '1',
        ORCA_MAC_SIGN_IDENTITY: IDENTITY,
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile'
      })
    ).toEqual({
      version: '1.4.300-local.1.abc',
      hardenedRuntime: true,
      // electron-builder's notarize fails the pack on one poll error; afterSign polls through them.
      notarize: false,
      afterSign: 'function'
    })
    // An identity alone (no release signing policy) neither notarizes nor adds the hook.
    expect(
      builderConfig({
        ORCA_MAC_SIGN_IDENTITY: IDENTITY,
        ORCA_NOTARY_KEYCHAIN_PROFILE: 'test-profile'
      })
    ).toEqual({
      version: '1.4.300-local.1.abc',
      hardenedRuntime: false,
      notarize: false,
      afterSign: 'undefined'
    })
    const config = readFileSync(resolve('config/electron-builder.config.cjs'), 'utf8')
    expect(config).toContain("const ORCA_MAC_TEAM_ID = forkDeveloperId?.teamId ?? '6CX3WHS9HZ'")
  })

  it('turns on release signing and notarization only in the Developer ID branch', () => {
    const installer = readFileSync(resolve('fork/scripts/install-mac-release.sh'), 'utf8')
    const branch = installer.indexOf('if [[ "$DEVELOPER_ID" == true ]]; then\n  # Upstream')
    expect(branch).toBeGreaterThan(0)
    expect(installer.indexOf('export ORCA_MAC_RELEASE=1')).toBeGreaterThan(branch)
    expect(installer.indexOf('export ORCA_MAC_RELEASE=1')).toBeLessThan(
      installer.indexOf('export ORCA_MAC_RELEASE=0')
    )
    // electron-builder's own notarize stays off for these packs (mac-notary.cjs afterSign).
    expect(installer).not.toContain('export APPLE_KEYCHAIN_PROFILE=')
    // Developer ID packs sign by the certificate's SHA-1 (one exact-name match, mac-signing.sh).
    expect(installer).toContain(
      'SIGNING_HASH="$(orca_signing_identity_hash "$ORCA_MAC_SIGN_IDENTITY")"'
    )
    expect(installer).toContain('export CSC_NAME="$SIGNING_HASH"')
    expect(installer).toContain('export ORCA_COMPUTER_MACOS_SIGN_IDENTITY="$SIGNING_HASH"')
    expect(installer).toContain('export ORCA_MAC_SIGN_HASH="$SIGNING_HASH"')
    expect(installer).toContain('export PATH="$REPO_ROOT/fork/scripts/codesign-retry:$PATH"')
    // The kept build log names neither the notary profile nor the Developer ID identity.
    expect(installer).toContain(
      'xcrun notarytool history --keychain-profile "$ORCA_NOTARY_KEYCHAIN_PROFILE" >/dev/null 2>&1'
    )
    expect(installer).not.toMatch(
      /echo[^\n]*\$\{?ORCA_(?:MAC_SIGN_IDENTITY|NOTARY_KEYCHAIN_PROFILE)/
    )
    expect(installer).toContain('${ORCA_MAC_SIGNING_ENV:-$HOME/orca-signing/sign.env}')
    expect(installer).toContain('bash fork/scripts/verify/check-no-signing-identifiers.sh')
    expect(installer).toContain('node fork/scripts/notarize-mac-dmg.mjs "$OUTPUT_DIR" "$BUILT_DMG"')
    expect(installer).toContain('spctl -a -vv -t exec "$BUILT_APP"')
    // The dmg name is upstream's dmg.artifactName for the one arch this Mac builds.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only dmg.artifactName is read.
    const builder = require('../../config/electron-builder.config.cjs') as {
      dmg: { artifactName: string }
    }
    expect(builder.dmg.artifactName.replace('${arch}', 'arm64').replace('${ext}', 'dmg')).toBe(
      'orca-macos-arm64.dmg'
    )
    execFileSync('bash', ['-n', resolve('fork/scripts/install-mac-release.sh')])
    execFileSync('bash', [resolve('fork/scripts/check-no-signing-identifiers.test.sh')], {
      stdio: 'inherit'
    })
    execFileSync('bash', [resolve('fork/scripts/mac-signing.test.sh')], { stdio: 'inherit' })
  })

  it('still finds the electron-builder blockmap writer that notarize-mac-dmg.mjs reaches into', () => {
    // app-builder-lib/out/targets/blockmap/blockmap is internal; an electron-builder upgrade that
    // moves it must fail here, not in the first signed pack after a sync.
    const buildBlockMap = loadBuildBlockMap()
    expect(typeof buildBlockMap).toBe('function')
    // (file, compressionFormat, blockmapPath)
    expect(buildBlockMap.length).toBe(3)
  })

  it('rewrites only the stapled dmg entry of latest-mac.yml', () => {
    const yml = [
      'version: 1.4.300-local.1.abc',
      'files:',
      '  - url: Orca-1.4.300-local.1.abc-arm64-mac.zip',
      '    sha512: zip-hash',
      '    size: 10',
      '  - url: orca-macos-arm64.dmg',
      '    sha512: old-dmg-hash',
      '    size: 20',
      'path: Orca-1.4.300-local.1.abc-arm64-mac.zip',
      'sha512: zip-hash',
      ''
    ].join('\n')
    const patched = patchUpdateInfoEntry(yml, 'orca-macos-arm64.dmg', {
      sha512: 'new-dmg-hash',
      size: 21
    })
    expect(patched).toBe(
      yml.replace('sha512: old-dmg-hash', 'sha512: new-dmg-hash').replace('size: 20', 'size: 21')
    )
    expect(() => patchUpdateInfoEntry(yml, 'missing.dmg', { sha512: 'x', size: 1 })).toThrow(
      /found 0/
    )
  })
})
