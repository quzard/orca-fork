import { afterAll, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { installForkLocaleOverlays } from '../i18n/locale-overlay'
import { FORK_UPSTREAM_RELEASE_BLOCKED } from '../../shared/fork-hooks/update-feed'
import { bunAotRuntimeErrorText } from './bun-aot-runtime-error'

describe('Bun AOT runtime error text', () => {
  afterAll(async () => {
    await i18n.changeLanguage('en')
  })

  it('shows the fork block in the UI language and passes other errors through', async () => {
    installForkLocaleOverlays(i18n)
    await i18n.changeLanguage('en')
    expect(bunAotRuntimeErrorText(FORK_UPSTREAM_RELEASE_BLOCKED)).toContain('Bun AOT runtime')
    await i18n.changeLanguage('zh')
    expect(bunAotRuntimeErrorText(FORK_UPSTREAM_RELEASE_BLOCKED)).toContain('无法在这里启用')
    expect(bunAotRuntimeErrorText('HTTP 404 downloading x')).toBe('HTTP 404 downloading x')
  })
})
