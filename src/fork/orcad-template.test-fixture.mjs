// Upstream #46786 deleted config/scripts/orcad-distribution/template/orcad-template-test-fixture.mjs;
// the fork's packaged-template check (packaging.fork.test.ts) keeps this copy.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_PROCESS_QUERY_FILENAME,
  ORCAD_PROCESS_QUERY_SHA256_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { isOrcadNativeBinaryArtifact } from '../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
import {
  COMPAT_SERVER_TARGETS,
  ORCAD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} from '../shared/node-runtime/node-runtime-pin.ts'

async function write(path, contents) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
  return createHash('sha256').update(contents).digest('hex')
}

// The packaged-template check reads the headers of every native binary, so a native file is the
// smallest executable header for its platform and arch.
function nativeBinaryStub(target) {
  const [platform, arch] = target.split('-')
  if (platform === 'darwin') {
    const header = Buffer.alloc(32)
    header.writeUInt32LE(0xfeedfacf, 0)
    header.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4)
    header.writeUInt32LE(2, 12)
    return header
  }
  if (platform === 'win32') {
    const header = Buffer.alloc(0x80)
    header.write('MZ', 0, 'latin1')
    header.writeUInt32LE(0x40, 0x3c)
    header.write('PE\0\0', 0x40, 'latin1')
    header.writeUInt16LE(arch === 'arm64' ? 0xaa64 : 0x8664, 0x44)
    header.writeUInt16LE(0x0002, 0x56)
    return header
  }
  const header = Buffer.alloc(64)
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
  header.writeUInt16LE(2, 16)
  header.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  return header
}

function targetFileContents(target, filename, files) {
  if (isOrcadNativeBinaryArtifact(filename)) {
    return nativeBinaryStub(target)
  }
  if (filename === ORCAD_SERVER_TARGET_FILENAME) {
    return `${target}\n`
  }
  if (filename === ORCAD_NODE_RUNTIME_MARKER_FILENAME) {
    return `${pinnedNodeRuntimeAsset(target).executableSha256}\n`
  }
  if (filename === ORCAD_PROCESS_QUERY_SHA256_FILENAME) {
    return `${files[ORCAD_PROCESS_QUERY_FILENAME]}\n`
  }
  return `${target}:${filename}`
}

export async function writeOrcadTemplateTestFixture(resourcesDir, { compat = false } = {}) {
  const templateDir = join(resourcesDir, 'orcad-template')
  const commonSha256 = {}
  for (const filename of orcadTemplateCommonFilenames(['out/mobile-web/index.html'])) {
    commonSha256[filename] = await write(
      join(templateDir, ...filename.split('/')),
      Buffer.from(
        filename === ORCAD_MOBILE_WEB_MANIFEST
          ? JSON.stringify({ assets: [{ path: 'index.html' }] })
          : `common:${filename}`
      )
    )
  }
  const targets = {}
  for (const target of [...ORCAD_TEMPLATE_TARGETS, ...(compat ? COMPAT_SERVER_TARGETS : [])]) {
    const targetDir = join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target)
    const files = {}
    for (const filename of orcadTemplateTargetFilenames(target)) {
      files[filename] = await write(
        join(targetDir, ...filename.split('/')),
        targetFileContents(target, filename, files)
      )
    }
    targets[target] = { files }
  }
  const browserName = 'agent-browser-linux-x64'
  targets['linux-x64-glibc'] = {
    ...targets['linux-x64-glibc'],
    browserName,
    browserSha256: await write(
      join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, 'linux-x64-glibc', browserName),
      'browser'
    )
  }
  await writeFile(
    join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME),
    JSON.stringify({ schemaVersion: 3, commonSha256, targets })
  )
  return templateDir
}
