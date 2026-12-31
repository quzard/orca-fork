import { i18n } from '@/i18n/i18n'
import { registerPostImportHook } from '../shared/fork-hooks/post-import'
import { registerSidebarPreferProjectGrouping } from '../shared/fork-hooks/sidebar-host-sections'
import {
  registerDurableWorkspaceArchive,
  registerDurableWorkspaceArchiveRelease,
  registerImportedWorktreeReactivate,
  registerRemovedWorkspaceArchiveRelease
} from '../shared/fork-hooks/workspace-durable-archive'
import { registerForkRendererModules as registerAiVaultRendererModules } from './ai-vault/register-renderer'
import { registerArchivedWorkspaceSlot } from './sidebar/archived-workspaces'
import {
  releaseDurableArchiveForWorkspace,
  stampWorkspaceArchive
} from './sidebar/durable-workspace-archive'
import {
  reactivateImportedWorktrees,
  releaseRemovedWorkspaceArchive
} from './sidebar/workspace-archive-release'
import { registerForkWorkspaceFolderDelete } from './sidebar/workspace-folder-delete'
import { installForkLocaleOverlays } from './i18n/locale-overlay'
import { registerNestedCopyDemotion } from './terminal/file-link-nested-demotion'
import { registerHostFileDocPreviews } from './terminal/host-file-doc-preview'
import { registerLargeHostFileReads } from './terminal/large-host-file-read'
import { registerHostCsvPreviews } from './terminal/host-file-csv-preview'
import { registerForkEditorSshHostRenderer } from './editor-ssh-host/bindings-store'
import { registerForkModules } from './register'

/** Renderer hooks. Kept out of the node program so it can read the app store. */
export function registerForkRendererModules(): void {
  installForkLocaleOverlays(i18n)
  registerSidebarPreferProjectGrouping(false)
  registerArchivedWorkspaceSlot()
  registerForkWorkspaceFolderDelete()
  registerDurableWorkspaceArchive(stampWorkspaceArchive)
  registerDurableWorkspaceArchiveRelease(releaseDurableArchiveForWorkspace)
  registerRemovedWorkspaceArchiveRelease(releaseRemovedWorkspaceArchive)
  registerImportedWorktreeReactivate(reactivateImportedWorktrees)
  registerNestedCopyDemotion()
  registerHostFileDocPreviews()
  registerLargeHostFileReads()
  registerHostCsvPreviews()
  registerForkEditorSshHostRenderer()
  registerPostImportHook((details) =>
    import('./import/apply-post-import').then((module) => module.applyForkPostImport(details))
  )
  registerAiVaultRendererModules()
}

/** Renderer entry (src/renderer/src/main.tsx): shared flags first, then renderer hooks. */
export function registerForkRenderer(): void {
  registerForkModules()
  registerForkRendererModules()
}
