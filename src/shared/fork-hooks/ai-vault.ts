// fork: 历史会话的目录标题。未注册时保持上游。

let folderLabelHook: ((pathValue: string | null) => string | null) | undefined

export function registerAiVaultFolderLabel(
  next: (pathValue: string | null) => string | null
): void {
  folderLabelHook = next
}

export function readAiVaultFolderLabel(pathValue: string | null): string | null {
  return folderLabelHook ? folderLabelHook(pathValue) : null
}

export function resetAiVaultForkHooksForTests(): void {
  folderLabelHook = undefined
}
