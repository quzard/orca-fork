// Upgrading from the old host-directory fork: persisted groupBy='host-directory' and legacy
// sidebarGroupId fields in worktreeMeta/folderWorkspaces must fall back cleanly without errors or data loss.
import { describe, expect, it } from 'vitest'
import { normalizeGroupBy } from '../../main/persistence/applying-settings/ui-selection-normalization'
import { normalizeWorktreeLinkedItemMetadata } from '../../main/persistence/tracking-repos/worktree-metadata-normalization'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces/folder-workspaces'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'

describe('upgrade fallback from legacy host-directory persisted state', () => {
  it('falls back persisted groupBy="host-directory" to upstream default "repo"', () => {
    expect(normalizeGroupBy('host-directory')).toBe('repo')
    expect(normalizeGroupBy('none')).toBe('none')
    expect(normalizeGroupBy('repo')).toBe('repo')
    expect(normalizeGroupBy('workspace-status')).toBe('workspace-status')
    expect(normalizeGroupBy('pr-status')).toBe('pr-status')
  })

  it('loads legacy folderWorkspaces carrying sidebarGroupId without errors or losing fields', () => {
    const normalized = normalizeFolderWorkspaces(
      [
        {
          id: 'fw-1',
          projectGroupId: 'grp-1',
          name: 'Scratch',
          folderPath: '/srv/scratch',
          sidebarGroupId: 'grp-legacy',
          isArchived: false,
          isPinned: true,
          comment: 'keep me',
          sortOrder: 100
        },
        {
          id: 'fw-2',
          projectGroupId: 'grp-1',
          name: 'Ungrouped',
          folderPath: '/srv/ungrouped',
          sidebarGroupId: null,
          isArchived: true,
          sortOrder: 50
        }
      ],
      [
        {
          id: 'grp-1',
          name: 'Work',
          parentPath: '/srv',
          connectionId: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ]
    )

    expect(normalized).toHaveLength(2)
    expect(normalized[0]).toMatchObject({
      id: 'fw-1',
      projectGroupId: 'grp-1',
      name: 'Scratch',
      folderPath: '/srv/scratch',
      isPinned: true,
      comment: 'keep me'
    })
    expect('sidebarGroupId' in normalized[0]!).toBe(false)
    expect(normalized[1]).toMatchObject({
      id: 'fw-2',
      projectGroupId: 'grp-1',
      name: 'Ungrouped',
      folderPath: '/srv/ungrouped',
      isArchived: true
    })
    expect('sidebarGroupId' in normalized[1]!).toBe(false)
  })

  it('preserves persisted worktreeMeta carrying legacy sidebarGroupId without errors', () => {
    const state = getDefaultPersistedState('/tmp')
    const legacyMeta = {
      displayName: 'Feature Branch',
      comment: 'preserve note',
      isArchived: true,
      isUnread: false,
      isPinned: true,
      sortOrder: 42,
      lastActivityAt: 1000,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      sidebarGroupId: 'grp-legacy'
    }
    // SAFETY: simulates legacy JSON read from disk with an extra fork field.
    state.worktreeMeta['repo-1::/srv/repo-1/wt'] =
      legacyMeta as unknown as (typeof state.worktreeMeta)[string]

    expect(() => normalizeWorktreeLinkedItemMetadata(state)).not.toThrow()
    expect(state.worktreeMeta['repo-1::/srv/repo-1/wt']).toMatchObject({
      displayName: 'Feature Branch',
      comment: 'preserve note',
      isArchived: true,
      isPinned: true,
      sortOrder: 42
    })
  })
})
