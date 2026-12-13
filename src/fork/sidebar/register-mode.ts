// Registers host-directory. Row rendering is attached later from the renderer.
import { registerSidebarGroupMode } from '../../shared/fork-hooks/sidebar-group-mode'
import { HOST_DIRECTORY_GROUP_BY } from './section-keys'

export function registerHostDirectoryMode(): void {
  registerSidebarGroupMode({
    id: HOST_DIRECTORY_GROUP_BY,
    label: 'Host',
    description: 'Group workspaces by execution host, then by directory.',
    isDefault: true,
    retainHostHeaders: true,
    replacesBuiltinGroupBy: 'repo'
  })
}
