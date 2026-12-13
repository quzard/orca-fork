// fork: 历史会话的目录标题和默认主机。未注册时保持上游。

import type { ExecutionHostScope } from '../execution-host/execution-host'

let folderLabelHook: ((pathValue: string | null) => string | null) | undefined
let defaultHostScope: ExecutionHostScope | undefined

export function registerAiVaultFolderLabel(
  next: (pathValue: string | null) => string | null
): void {
  folderLabelHook = next
}

export function readAiVaultFolderLabel(pathValue: string | null): string | null {
  return folderLabelHook ? folderLabelHook(pathValue) : null
}

export function registerAiVaultDefaultHostScope(scope: ExecutionHostScope): void {
  defaultHostScope = scope
}

export function readAiVaultDefaultHostScope(): ExecutionHostScope | undefined {
  return defaultHostScope
}

export function resetAiVaultForkHooksForTests(): void {
  folderLabelHook = undefined
  defaultHostScope = undefined
}
