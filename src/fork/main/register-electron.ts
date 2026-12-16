// fork: Electron main only (permission helper, host doc preview, plugin bridge). orcad must not import this file.

import { registerForkModules } from '../register'
import { registerForkMainModules } from './register-main'
import { registerComputerUsePermissionHelperArgs } from '../../shared/fork-hooks/computer-use-permission'
import { FORK_PERMISSION_DRAG_CARD_ARG } from '../computer-use/permission-card'
import { registerHostFileDocPreviewRead } from '../../shared/fork-hooks/host-file-doc-preview'
import { registerDocPreviewOpenAccess } from '../../shared/fork-hooks/doc-preview-access'
import { openWholeRequestBase } from './doc-preview-open-access'
import { registerRemoteRuntimeProxySettingsChangeHandler } from '../../shared/fork-hooks/remote-runtime-proxy'
import { registerForkPluginHostBridge, type ForkPluginHostBridge } from './plugin-host-bridge'
import { clearRemoteRuntimeProxyCache } from './remote-runtime-proxy'
import { registerForkEditorSshHostInElectronMain } from './editor-ssh-host-ipc'

let desktopPluginBridge: ForkPluginHostBridge | null = null

async function loadDesktopPluginHostBridge(): Promise<ForkPluginHostBridge> {
  if (!desktopPluginBridge) {
    const { desktopForkPluginHostBridge } = await import('./plugin-host-desktop')
    desktopPluginBridge ??= desktopForkPluginHostBridge()
  }
  return desktopPluginBridge
}

/** Desktop main process entry (src/main/index.ts), before preflight. Not called from orcad. */
export function registerForkDesktopMain(): void {
  registerForkModules()
  registerForkElectronModules()
  registerForkMainModules()
}

function registerForkElectronModules(): void {
  // F006：权限窗口显示可拖拽的应用卡片，只在还缺权限时出现。
  registerComputerUsePermissionHelperArgs([FORK_PERMISSION_DRAG_CARD_ARG])
  // F046：工作区外的服务器文档在桌面预览，按绝对路径向主机读取。延迟加载避免启动时拉入远端运行时。
  registerHostFileDocPreviewRead(async (grantId, absolutePath, contentType) => {
    const { readGrantedHostDocPreview } = await import('./host-file-doc-preview-read')
    return readGrantedHostDocPreview(grantId, absolutePath, contentType)
  })
  // F051：文档预览读它整个请求根，不弹「允许文件夹」。
  registerDocPreviewOpenAccess(openWholeRequestBase)
  // F053：插件 fork.host.* 复用已配对的 Orca 服务器。延迟加载避免启动时拉入插件与远端运行时。
  registerForkPluginHostBridge({
    async loadSources() {
      return (await loadDesktopPluginHostBridge()).loadSources()
    },
    async callRuntime(envId, method, params, timeoutMs, signal) {
      return (await loadDesktopPluginHostBridge()).callRuntime(
        envId,
        method,
        params,
        timeoutMs,
        signal
      )
    }
  })
  // F058：代理设置变更时刷新远端 Orca 服务器连接与代理缓存。延迟加载避免启动时拉入远端运行时。
  registerRemoteRuntimeProxySettingsChangeHandler((before, after) => {
    clearRemoteRuntimeProxyCache()
    void import('./remote-runtime-proxy-desktop-refresh')
      .then(({ refreshDesktopRemoteRuntimeConnectionsForProxyChange }) => {
        refreshDesktopRemoteRuntimeConnectionsForProxyChange(before, after)
      })
      .catch((error) => {
        console.warn('[remote-runtime-proxy] failed to refresh desktop connections:', error)
      })
  })
  // F059：已配对远端服务器的外部编辑器 SSH 主机绑定与所有权校验。
  registerForkEditorSshHostInElectronMain()
}
