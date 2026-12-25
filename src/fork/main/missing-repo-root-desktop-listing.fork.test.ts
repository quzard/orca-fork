import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerMissingWorktreeMetadataCleanup } from '../../shared/fork-hooks/missing-worktree-metadata'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../shared/worktree/id'
import type { Repo } from '../../shared/repository/repo-types'
import type { Store } from '../../main/persistence/loading-store/store'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readPersistedState,
  testState
} from '../../main/persistence/persistence-test-harness'
import { listDetectedWorktreesForCapturedRepo } from '../../main/ipc/worktrees/listing/detected-provider-listing'
import { invalidateDetectedWorktreeScanCache } from '../../main/ipc/worktrees/listing/detected-worktree-scan-cache'
import { setWorktreeCatalogRouteResolver } from '../../main/workspaces/catalog/repo-worktree-catalog-route'
import { installRealWorkerThreadChildProcesses } from '../../main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  registerMissingWorktreeMetadataCleanupInMain,
  resolveMissingRepoWorktreeScan
} from './missing-worktree-metadata-cleanup'

const { statFailures } = vi.hoisted(() => ({ statFailures: new Map<string, string>() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wrapper forwards every overload to the real stat and only adds injected failures.
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      const code = statFailures.get(String(args[0]))
      if (code) {
        throw Object.assign(new Error(`${code}: ${String(args[0])}`), { code })
      }
      return actual.stat(...args)
    }) as typeof actual.stat
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: vi.fn() }
}))
vi.mock('../../main/ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(),
  sshConfigHostsToTargets: vi.fn()
}))
vi.mock('../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../main/telemetry/cohort-classifier', () => ({
  getCohortAtEmit: vi.fn().mockReturnValue({})
}))

const git = promisify(execFile)
installRealWorkerThreadChildProcesses()

async function initRepo(repoPath: string): Promise<void> {
  await mkdir(repoPath, { recursive: true })
  await git('git', ['init', '-qb', 'main'], { cwd: repoPath })
  await git(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'seed'
    ],
    { cwd: repoPath }
  )
}

type Listing = Awaited<ReturnType<typeof listDetectedWorktreesForCapturedRepo>>

function rows(listing: Listing): string[] {
  return listing && 'worktrees' in listing ? listing.worktrees.map((row) => row.path) : []
}

describe('F056 desktop listing when the repo root goes away', () => {
  let scratch = ''

  beforeEach(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-f056-desktop-')))
    testState.dir = join(scratch, 'profile')
    await mkdir(testState.dir, { recursive: true })
    setWorktreeCatalogRouteResolver(null)
  })

  afterEach(async () => {
    registerMissingWorktreeMetadataCleanup(undefined)
    statFailures.clear()
    await closeTestStores()
    await rm(scratch, { recursive: true, force: true })
  })

  async function seed(
    repoPath: string,
    repoId: string
  ): Promise<{ store: Store; repo: Repo; mainId: string }> {
    await initRepo(repoPath)
    const store = createStore()
    const repo = makeRepo({ id: repoId, path: repoPath, kind: 'git' })
    store.addRepo(repo)
    const mainId = composeWorktreeId(repo.id, repoPath)
    store.setWorktreeMeta(hostWorktreeTarget({ id: mainId, hostId: 'local' }), {
      displayName: 'Doomed'
    })
    store.parts.sessionSnapshots.patchWorkspaceSession({
      activeFileIdByWorktree: { [mainId]: null }
    })
    const live = await listDetectedWorktreesForCapturedRepo(store, repo, () => true)
    expect(live).toMatchObject({ authoritative: true, source: 'git' })
    expect(rows(live)).toEqual([repoPath])
    return { store, repo, mainId }
  }

  async function relist(store: Store, repo: Repo): Promise<Listing> {
    invalidateDetectedWorktreeScanCache(repo.id)
    return listDetectedWorktreesForCapturedRepo(store, repo, () => true)
  }

  it('lists a deleted repo root as authoritative empty, prunes its metadata, and keeps it gone after restart', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const projects = join(scratch, 'projects')
    const repoPath = join(projects, 'doomed')
    await mkdir(join(projects, 'neighbor'), { recursive: true })
    const { store, repo, mainId } = await seed(repoPath, 'repo-doomed')

    await rm(repoPath, { recursive: true, force: true })
    // Upstream #54951 would keep the stored card as an unmounted-drive row here.
    let gone = await relist(store, repo)
    expect(gone).toMatchObject({ authoritative: true, source: 'git' })
    expect(rows(gone)).toEqual([])
    if (store.getWorktreeMeta(mainId)) {
      // The prune gate re-arms from the changed listing; the next pass owns the metadata cleanup.
      gone = await relist(store, repo)
      expect(gone).toMatchObject({ authoritative: true, source: 'git' })
    }
    expect(store.getWorktreeMeta(mainId)).toBeUndefined()
    expect(store.getWorkspaceSession().activeFileIdByWorktree?.[mainId]).toBeUndefined()

    store.flush()
    await closeTestStores()
    expect(readPersistedState().worktreeMeta?.[mainId]).toBeUndefined()
    const restarted = createStore()
    const restartedRepo = restarted.getRepo(repo.id)
    if (!restartedRepo) {
      throw new Error('repo registration must survive the restart')
    }
    expect(restarted.getWorktreeMeta(mainId)).toBeUndefined()
    const afterRestart = await relist(restarted, restartedRepo)
    expect(afterRestart).toMatchObject({ authoritative: true, source: 'git' })
    expect(rows(afterRestart)).toEqual([])
    expect(restarted.getWorktreeMeta(mainId)).toBeUndefined()
  })

  it('keeps upstream unmounted-drive rows when unregistered', async () => {
    const projects = join(scratch, 'projects')
    const repoPath = join(projects, 'doomed')
    await mkdir(join(projects, 'neighbor'), { recursive: true })
    const { store, repo, mainId } = await seed(repoPath, 'repo-unregistered')
    await rm(repoPath, { recursive: true, force: true })
    const listing = await relist(store, repo)
    expect(listing).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    expect(rows(listing)).toEqual([repoPath])
    expect(store.getWorktreeMeta(mainId)?.displayName).toBe('Doomed')
  })

  it('keeps the cards when the whole drive directory is gone (unmounted volume)', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const drive = join(scratch, 'drive')
    const repoPath = join(drive, 'project')
    await writeFile(join(scratch, 'marker'), 'x')
    const { store, repo, mainId } = await seed(repoPath, 'repo-drive')
    await rename(drive, join(scratch, 'offline'))
    const listing = await relist(store, repo)
    expect(listing).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    expect(rows(listing)).toEqual([repoPath])
    expect(store.getWorktreeMeta(mainId)?.displayName).toBe('Doomed')
  })

  it('keeps the cards when the parent directory exists but is empty (bare mount point)', async () => {
    registerMissingWorktreeMetadataCleanupInMain()
    const mountPoint = join(scratch, 'mnt')
    const repoPath = join(mountPoint, 'project')
    const { store, repo, mainId } = await seed(repoPath, 'repo-mount')
    await rm(repoPath, { recursive: true, force: true })
    const listing = await relist(store, repo)
    expect(listing).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    expect(rows(listing)).toEqual([repoPath])
    expect(store.getWorktreeMeta(mainId)?.displayName).toBe('Doomed')
  })

  it.each(['ENODEV', 'ESTALE'])('keeps the cards when the root stat reports %s', async (code) => {
    registerMissingWorktreeMetadataCleanupInMain()
    const projects = join(scratch, 'projects')
    const repoPath = join(projects, 'stale')
    await mkdir(join(projects, 'neighbor'), { recursive: true })
    const { store, repo, mainId } = await seed(repoPath, `repo-${code.toLowerCase()}`)
    await rm(repoPath, { recursive: true, force: true })
    statFailures.set(repoPath, code)
    const listing = await relist(store, repo)
    expect(listing).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    expect(rows(listing)).toEqual([repoPath])
    expect(store.getWorktreeMeta(mainId)?.displayName).toBe('Doomed')
  })

  it('classifies the root only from disk evidence', async () => {
    const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    const notRepo = new Error(
      'fatal: not a git repository (or any of the parent directories): .git'
    )
    const parent = join(scratch, 'parent')
    await mkdir(join(parent, 'sibling'), { recursive: true })
    const emptyRoot = join(parent, 'empty-root')
    await mkdir(emptyRoot)
    const plainRoot = join(parent, 'plain-root')
    await mkdir(plainRoot)
    await writeFile(join(plainRoot, 'file.txt'), 'x')
    const deleted = { ok: true, worktrees: [] }
    expect(await resolveMissingRepoWorktreeScan(join(parent, 'gone'), enoent)).toEqual(deleted)
    expect(await resolveMissingRepoWorktreeScan(join(parent, 'gone'), notRepo)).toEqual(deleted)
    expect(await resolveMissingRepoWorktreeScan(plainRoot, notRepo)).toEqual(deleted)
    expect(await resolveMissingRepoWorktreeScan(emptyRoot, notRepo)).toBeNull()
    expect(await resolveMissingRepoWorktreeScan(plainRoot, enoent)).toBeNull()
    expect(
      await resolveMissingRepoWorktreeScan(join(scratch, 'no-parent', 'gone'), enoent)
    ).toBeNull()
    expect(
      await resolveMissingRepoWorktreeScan(join(parent, 'gone'), new Error('timeout'))
    ).toBeNull()
  })
})
