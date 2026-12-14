// fork: Electron main only (permission helper, host doc preview, plugin bridge). orcad must not import this file.

import { registerForkModules } from '../register'
import { registerForkMainModules } from './register-main'
import { registerComputerUsePermissionHelperArgs } from '../../shared/fork-hooks/computer-use-permission'
import { FORK_PERMISSION_DRAG_CARD_ARG } from '../computer-use/permission-card'
import { registerHostFileDocPreviewRead } from '../../shared/fork-hooks/host-file-doc-preview'
import { readGrantedHostDocPreview } from './host-file-doc-preview-read'
import { registerDocPreviewOpenAccess } from '../../shared/fork-hooks/doc-preview-access'
import { openWholeRequestBase } from './doc-preview-open-access'
import { registerForkPluginHostBridge } from './plugin-host-methods'
import { desktopForkPluginHostBridge } from './plugin-host-desktop'
import { registerRemoteRuntimeProxyDesktopRefresh } from './remote-runtime-proxy-desktop-refresh'
import { registerForkEditorSshHostInElectronMain } from './editor-ssh-host-ipc'

/** Desktop main process entry (src/main/index.ts), before preflight. Not called from orcad. */
export function registerForkDesktopMain(): void {
  registerForkModules()
  registerForkElectronModules()
  registerForkMainModules()
}

function registerForkElectronModules(): void {
  // F006：权限窗口显示可拖拽的应用卡片，只在还缺权限时出现。
  registerComputerUsePermissionHelperArgs([FORK_PERMISSION_DRAG_CARD_ARG])
  // F046：工作区外的服务器文档在桌面预览，按绝对路径向主机读取。
  registerHostFileDocPreviewRead(readGrantedHostDocPreview)
  // F051：文档预览读它整个请求根，不弹「允许文件夹」。
  registerDocPreviewOpenAccess(openWholeRequestBase)
  // F053：插件 fork.host.* 复用已配对的 Orca 服务器。
  registerForkPluginHostBridge(desktopForkPluginHostBridge())
  // F058：代理设置变更时刷新远端 Orca 服务器连接与代理缓存。
  registerRemoteRuntimeProxyDesktopRefresh()
  // F059：已配对远端服务器的外部编辑器 SSH 主机绑定与所有权校验。
  registerForkEditorSshHostInElectronMain()
}
