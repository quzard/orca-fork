import { describe, expect, it, vi } from 'vitest'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { Worktree } from '../../shared/worktree/types'

const onBox: Repo = {
  id: 'web',
  path: '/srv/web',
  displayName: 'web',
  badgeColor: '#000',
  addedAt: 0,
  connectionId: 'box',
  projectGroupId: 'g-box'
}
const group: ProjectGroup = {
  id: 'g-box',
  name: 'Services',
  parentPath: '/srv',
  executionHostId: 'ssh:box',
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

vi.mock('../../renderer/src/store', () => ({
  useAppStore: {
    getState: () => ({
      // A same-id local registration listed first must not stand in for the SSH one.
      repos: [{ ...onBox, connectionId: undefined, projectGroupId: undefined }, onBox],
      projectGroups: [group]
    })
  }
}))

import {
  filterRegisteredWorkspaceChoices,
  formatRegisteredWorkspaceChoice
} from '../../shared/fork-hooks/sidebar-chrome'
import { filterWorkspaceComboboxOptions } from '../../renderer/src/components/automations/authoring/automation-picker-search'
import { registerWorkspaceChoice } from './workspace-choice'

const baseWorktree: Worktree = {
  id: 'web::/srv/web/feature',
  repoId: 'web',
  path: '/srv/web/feature',
  branch: 'refs/heads/feature',
  head: 'abc',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: 'feature',
  sortOrder: 0,
  lastActivityAt: 0,
  hostId: 'ssh:box'
}

describe('workspace picker choice', () => {
  it('passes through to the upstream filter when unregistered', () => {
    expect(
      filterRegisteredWorkspaceChoices([baseWorktree], 'Services', filterWorkspaceComboboxOptions)
    ).toEqual([])
    expect(
      filterRegisteredWorkspaceChoices([baseWorktree], 'feature', filterWorkspaceComboboxOptions)
    ).toEqual([baseWorktree])
  })

  it('names the branch without refs/heads and the group of the row host', () => {
    registerWorkspaceChoice()
    const choice = formatRegisteredWorkspaceChoice(baseWorktree)
    expect(choice?.label).toContain('feature · Services')
    expect(choice?.label).not.toContain('refs/heads/')
  })

  it('filters by registered choice value while preserving upstream NFC-composed matching', () => {
    registerWorkspaceChoice()
    const decomposed: Worktree = {
      ...baseWorktree,
      id: 'web::/srv/web/cafe',
      path: `/srv/web/${'Cafe\u0301'}`,
      displayName: 'Cafe\u0301'
    }
    expect(
      filterRegisteredWorkspaceChoices(
        [baseWorktree, decomposed],
        'Services',
        filterWorkspaceComboboxOptions
      ).map((worktree) => worktree.id)
    ).toEqual([baseWorktree.id, decomposed.id])
    expect(
      filterRegisteredWorkspaceChoices(
        [baseWorktree, decomposed],
        'Café',
        filterWorkspaceComboboxOptions
      ).map((worktree) => worktree.id)
    ).toEqual([decomposed.id])
  })
})
