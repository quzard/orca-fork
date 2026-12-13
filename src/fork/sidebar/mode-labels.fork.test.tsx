import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { lookupSidebarGroupMode } from '../../shared/fork-hooks/sidebar-group-mode'
import { installForkLocaleOverlays } from '../i18n/locale-overlay'
import { registerHostDirectoryMode } from './register-mode'
import { registerForkModeLabels } from './mode-labels'
import { HOST_DIRECTORY_GROUP_BY } from './section-keys'

describe('fork mode labels', () => {
  beforeAll(() => {
    installForkLocaleOverlays(i18n)
    registerHostDirectoryMode()
    registerForkModeLabels()
  })
  afterEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('shows the host mode in Chinese', async () => {
    await i18n.changeLanguage('zh')
    const mode = lookupSidebarGroupMode(HOST_DIRECTORY_GROUP_BY)
    expect(mode?.label).toBe('主机')
    expect(mode?.description).toBe('先按执行主机、再按目录给工作区分组。')
  })

  it('keeps the original English in English', () => {
    const mode = lookupSidebarGroupMode(HOST_DIRECTORY_GROUP_BY)
    expect(mode?.label).toBe('Host')
    expect(mode?.description).toBe('Group workspaces by execution host, then by directory.')
  })

  it('follows a language change without registering again', async () => {
    const mode = lookupSidebarGroupMode(HOST_DIRECTORY_GROUP_BY)
    await i18n.changeLanguage('zh')
    expect(mode?.label).toBe('主机')
  })
})
