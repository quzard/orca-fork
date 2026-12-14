// fork: F059 atomic userData persistence for paired server external-editor SSH host bindings.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isRuntimeOwnedSshTargetId } from '../../shared/execution-host/execution-host'
import { sanitizeSshTargetGeneration } from '../../shared/remote-runtime/ssh/ssh-target-generation'
import type {
  EditorSshHostBinding,
  EditorSshHostBindingsMap
} from '../../shared/fork-hooks/editor-ssh-host'

export const EDITOR_SSH_HOSTS_FILE_NAME = 'fork-editor-ssh-hosts.json'

const STORE_VERSION = 1
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const writeQueues = new Map<string, Promise<unknown>>()

export function editorSshHostsFilePath(userDataPath: string): string {
  return join(userDataPath, EDITOR_SSH_HOSTS_FILE_NAME)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseBinding(value: unknown): EditorSshHostBinding | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const sshTargetId = typeof value.sshTargetId === 'string' ? value.sshTargetId.trim() : ''
  if (!sshTargetId || isRuntimeOwnedSshTargetId(sshTargetId)) {
    return null
  }
  const sshTargetGeneration = sanitizeSshTargetGeneration(value.sshTargetGeneration)
  if (sshTargetGeneration === undefined) {
    return null
  }
  return { sshTargetId, sshTargetGeneration }
}

function parseBindingsPayload(raw: unknown): Record<string, EditorSshHostBinding> {
  if (!isPlainRecord(raw) || raw.version !== STORE_VERSION || !isPlainRecord(raw.bindings)) {
    return {}
  }
  const sanitized: Record<string, EditorSshHostBinding> = {}
  for (const [rawKey, rawValue] of Object.entries(raw.bindings)) {
    const environmentId = rawKey.trim()
    if (!environmentId || environmentId !== rawKey || FORBIDDEN_KEYS.has(environmentId)) {
      continue
    }
    const parsed = parseBinding(rawValue)
    if (parsed) {
      sanitized[environmentId] = parsed
    }
  }
  return sanitized
}

export async function readEditorSshHostBindings(
  userDataPath: string
): Promise<EditorSshHostBindingsMap> {
  try {
    const text = await readFile(editorSshHostsFilePath(userDataPath), 'utf8')
    return parseBindingsPayload(JSON.parse(text))
  } catch {
    return {}
  }
}

export async function getEditorSshHostBinding(
  userDataPath: string,
  environmentId: string
): Promise<EditorSshHostBinding | null> {
  const key = environmentId.trim()
  if (!key || FORBIDDEN_KEYS.has(key)) {
    return null
  }
  const bindings = await readEditorSshHostBindings(userDataPath)
  return Object.hasOwn(bindings, key) ? (bindings[key] ?? null) : null
}

async function writeBindingsAtomically(
  userDataPath: string,
  bindings: Record<string, EditorSshHostBinding>
): Promise<void> {
  await mkdir(userDataPath, { recursive: true })
  const targetPath = editorSshHostsFilePath(userDataPath)
  const tmpPath = join(
    userDataPath,
    `.${EDITOR_SSH_HOSTS_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`
  )
  const serialized = `${JSON.stringify({ version: STORE_VERSION, bindings }, null, 2)}\n`
  try {
    await writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 })
    await rename(tmpPath, targetPath)
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    throw error
  }
}

function serializeWrite<T>(userDataPath: string, work: () => Promise<T>): Promise<T> {
  const key = resolve(userDataPath)
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(work)
  const tracked = next.finally(() => {
    if (writeQueues.get(key) === tracked) {
      writeQueues.delete(key)
    }
  })
  writeQueues.set(key, tracked)
  return next
}

export async function setEditorSshHostBindingRecord(
  userDataPath: string,
  environmentId: string,
  binding: EditorSshHostBinding
): Promise<EditorSshHostBindingsMap> {
  const key = environmentId.trim()
  if (!key || FORBIDDEN_KEYS.has(key)) {
    throw new Error('Invalid runtime environment id.')
  }
  const validated = parseBinding(binding)
  if (!validated) {
    throw new Error('Invalid external editor SSH host binding.')
  }
  return serializeWrite(userDataPath, async () => {
    const current = { ...(await readEditorSshHostBindings(userDataPath)) }
    current[key] = validated
    await writeBindingsAtomically(userDataPath, current)
    return current
  })
}

export async function clearEditorSshHostBindingRecord(
  userDataPath: string,
  environmentId: string
): Promise<EditorSshHostBindingsMap> {
  const key = environmentId.trim()
  if (!key || FORBIDDEN_KEYS.has(key)) {
    throw new Error('Invalid runtime environment id.')
  }
  return serializeWrite(userDataPath, async () => {
    const current = { ...(await readEditorSshHostBindings(userDataPath)) }
    if (Object.hasOwn(current, key)) {
      delete current[key]
      await writeBindingsAtomically(userDataPath, current)
    }
    return current
  })
}
