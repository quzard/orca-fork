#!/usr/bin/env python3
"""docs/fork/AUDIT.md: one row for every file that differs from the pinned upstream base.

  python3 fork/scripts/generate-audit.py           rewrite docs/fork/AUDIT.md (formatted with oxfmt)
  python3 fork/scripts/generate-audit.py --check   exit 1 when the committed table is stale

The base is the upstream commit src/fork/skills-source-commit.ts pins; the daily sync moves it to
each merged upstream and reruns this script. The main table is `git diff --no-renames <base>`
against the working tree: every changed, added or deleted tracked file, upstream files included,
and nothing else. Rows get a generic reason from their diff unless REASONS has a note; HISTORY
lists files a past rework put back to upstream or deleted, and each must still not differ.
A note or history entry that no longer matches the tree is an error, so neither can go stale.
Needs git, python3 and the repo's node_modules (oxfmt).
"""
import collections
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TABLE = 'docs/fork/AUDIT.md'
PIN = 'src/fork/skills-source-commit.ts'
FORK_ROOT = re.compile(r'^(src/fork/|src/shared/fork-hooks/|fork/|docs/fork/|FORK-CHANGES\.md$)')

# Ordered: the first matching substring names the feature.
FEATURES = [
    # 上游 #46786 删掉的托管主机 e2e 辅助，fork 的四个 e2e 规格还在用。
    ('tests/e2e/fork-support/', 'INFRA 登记/工程/文档'),
    ('web-document-title', 'F060 Web 动态标签页标题'),
    ('src/fork/web/', 'F060 Web 动态标签页标题'),
    ('src/renderer/src/web/main.tsx', 'F060 Web 动态标签页标题'),
    ('src/renderer/src/web/pairing/web-runtime-environment.ts', 'F060 Web 动态标签页标题'),
    ('src/renderer/src/web/preload-api/preferences/web-preferences-store.ts', 'F060 Web 动态标签页标题'),
    ('bot-runtime-capabilities.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('bot-home-snapshot.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('main-layout-renames.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('session-tab-property-edits.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('session-tab-property-edits-bot-pin.test.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('bot-host-capability.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('bot-host-status.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('bot-side-chat-pin-rule.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('tabs-host-mirroring.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('web-pin-tab-sync.test.ts', 'FIX Web 标签页固定同步（待上游 PR 合并）'),
    ('editor-ssh-host', 'F059 外部编辑器 SSH 主机绑定'),
    ('workspace-editor-ssh-target.ts', 'F059 外部编辑器 SSH 主机绑定'),
    ('shell-editor-ssh-host.ts', 'F059 外部编辑器 SSH 主机绑定'),
    ('WorktreeOpenInMenu.tsx', 'F059 外部编辑器 SSH 主机绑定'),
    ('OpenInContextSubmenu.tsx', 'F059 外部编辑器 SSH 主机绑定'),
    ('runtime-server-row.tsx', 'F059 外部编辑器 SSH 主机绑定'),
    ('runtime-server-row-menu.tsx', 'F059 外部编辑器 SSH 主机绑定'),
    ('shell-api.ts', 'F059 外部编辑器 SSH 主机绑定'),
    ('shell-bridge.ts', 'F059 外部编辑器 SSH 主机绑定'),
    ('remote-runtime-proxy', 'F058 远端服务器代理'),
    ('socks5-proxy-test-fixture', 'F058 远端服务器代理'),
    ('remote-runtime-connect-bound.ts', 'F058 远端服务器代理'),
    ('remote-runtime-request-websocket.ts', 'F058 远端服务器代理'),
    ('remote-runtime-request-own-socket.ts', 'F058 远端服务器代理'),
    ('remote-runtime-subscription-dial.ts', 'F058 远端服务器代理'),
    ('node-relay-client-platform.ts', 'F058 远端服务器代理'),
    ('settings-update-side-effects.ts', 'F058 远端服务器代理'),
    ('src/cli/runtime/connection/websocket-transport.ts', 'F058 远端服务器代理'),
    ('src/cli/runtime/pairing/environment-pairing-exchange.ts', 'F058 远端服务器代理'),
    ('sidebar-card-identity', 'F054 主机目录卡片名字'),
    ('sidebar/card-identity.tsx', 'F054 主机目录卡片名字'),
    ('single-checkout-card', 'F054 主机目录卡片名字'),
    ('use-worktree-card-controller.ts', 'F054 主机目录卡片名字'),
    ('build-workspace-card-facts.ts', 'F054 主机目录卡片名字'),
    ('render-workspace-card-template.ts', 'F054 主机目录卡片名字'),
    ('missing-worktree-metadata', 'F056 缺失目录元数据清理'),
    ('missing-local-worktree-session-pruning.ts', 'F056 缺失目录元数据清理'),
    ('repo-worktree-resolution-scan.ts', 'F056 缺失目录元数据清理'),
    ('runtime-witnessed-worktree-scan.ts', 'F056 缺失目录元数据清理'),
    ('authoritative-local-worktree-metadata-pruning.ts', 'F056 缺失目录元数据清理'),
    ('detected-worktree-scan-cache.ts', 'F056 缺失目录元数据清理'),
    ('missing-repo-root-desktop-listing', 'F056 缺失目录元数据清理'),
    ('plugin-host-', 'F053 插件主机桥'),
    ('src/fork/plugins/', 'F053 插件主机桥'),
    ('workspace-exec', 'F053 插件主机桥'),
    ('bot-offer-account-ready', 'F057 跨机 Bot 提议'),
    ('bot-offer-acceptance', 'F057 跨机 Bot 提议'),
    ('bots/roster/agent-choices.ts', 'F057 跨机 Bot 提议'),
    ('cli-repo-remove', 'F055 orca repo rm'),
    ('src/fork/cli/', 'F055 orca repo rm'),
    ('src/cli/dispatch/handler-group-manifest.ts', 'F055 orca repo rm'),
    ('src/cli/projects/repo.ts', 'F055 orca repo rm'),
    ('src/cli/discovery/root-help-text-', 'F055 orca repo rm'),
    ('src/cli/specs/repo.ts', 'F055 orca repo rm'),
    ('ego-lite', 'F049 Cookie 导入'),
    ('cookie', 'F049 Cookie 导入'),
    ('browser-workspace-types', 'F049 Cookie 导入'),
    ('doc-preview-access', 'F051 文档预览免授权'),
    ('doc-preview-open-access', 'F051 文档预览免授权'),
    ('HtmlDocPreview', 'F051 文档预览免授权'),
    ('doc-preview-grant-ipc', 'F051 文档预览免授权'),
    ('doc-preview', 'F046 终端文件链接'),
    ('host-file', 'F046 终端文件链接'),
    ('csv-file-content', 'F046 终端文件链接'),
    ('runtime-file-range-client', 'F046 终端文件链接'),
    ('runtime-rpc-call-queue', 'F046 终端文件链接'),
    ('runtime-rpc-read-lanes', 'F046 终端文件链接'),
    ('html-preview', 'F046 终端文件链接'),
    ('workspace-doc-address', 'F046 终端文件链接'),
    ('open-html-file-preview', 'F046 终端文件链接'),
    ('lib/file-preview.ts', 'F046 终端文件链接'),
    ('file-link', 'F046 终端文件链接'),
    ('useEditorPanelFileContentLoader.ts', 'F046 终端文件链接'),
    ('disowned-host', 'F046 终端文件链接'),
    ('terminal-path-resolver', 'F046 终端文件链接'),
    ('terminal-file', 'F046 终端文件链接'),
    ('artifact', 'F046 终端文件链接'),
    ('file-command-host', 'F046 终端文件链接'),
    ('orca-runtime-files-test-harness', 'F046 终端文件链接'),
    ('covered-terminal', 'F050 聊天盖层画布'),
    ('RetainedPaneHost.tsx', 'F050 聊天盖层画布'),
    ('reconnect-tui', 'F010 SSH 重连重绘'),
    ('terminal-lifecycle', 'F010 SSH 重连重绘'),
    ('pty-connection/', 'F010 SSH 重连重绘'),
    ('src/fork/git-workspace/', 'F047 工作区仓库（已移除）'),
    ('src/fork/main/git-workspace/', 'F047 工作区仓库（已移除）'),
    ('src/fork/source-control/', 'F047 工作区仓库（已移除）'),
    ('fork-f047', 'F047 工作区仓库（已移除）'),
    ('fork-hooks/git-workspace-capability.ts', 'F047 工作区仓库（已移除）'),
    ('fork-hooks/source-control-scope.ts', 'F047 工作区仓库（已移除）'),
    ('fork-hooks/workspace-repository-diff.ts', 'F047 工作区仓库（已移除）'),
    ('useEditorPanelDiffContentLoader.ts', 'F047 工作区仓库（已移除）'),
    ('source-control/panel/panel.tsx', 'F047 工作区仓库（已移除）'),
    ('src/shared/remote-runtime/protocol/protocol-version.ts', 'F047 工作区仓库（已移除）'),
    ('rpc-params', 'INFRA 登记/工程/文档'),
    ('rpc-method-registry.ts', 'INFRA 登记/工程/文档'),
    ('src/fork/main/rpc-methods.ts', 'INFRA 登记/工程/文档'),
    ('lazy-rpc-method-group', 'INFRA 登记/工程/文档'),
    ('ai-vault', 'AIV 历史会话'),
    ('AiVault', 'AIV 历史会话'),
    ('session-scanner', 'AIV 历史会话'),
    ('session-search', 'AIV 历史会话'),
    ('browser-session-proxy', 'AIV 历史会话'),
    ('browser-session-startup', 'AIV 历史会话'),
    ('computer-use', 'F006 权限窗口'),
    ('ForkPermissionCard', 'F006 权限窗口'),
    ('main.swift', 'F006 权限窗口'),
    ('secret', 'F038 密钥存储'),
    ('safe-storage', 'F038 密钥存储'),
    ('main-process-preflight', 'F038 密钥存储'),
    ('ports/', 'F021/F043 端口转发'),
    ('local-port', 'F021/F043 端口转发'),
    ('local-workspace-ports', 'F021/F043 端口转发'),
    ('updater', 'UPD 应用内更新'),
    ('update-feed', 'UPD 应用内更新'),
    ('release-channel', 'UPD 应用内更新'),
    ('release-reads', 'UPD 应用内更新'),
    ('release-sources', 'UPD 应用内更新'),
    ('live-update', 'UPD 应用内更新'),
    ('bun-aot-staged-rollout', 'UPD 应用内更新'),
    ('daemon-jit-', 'UPD 应用内更新'),
    ('release-file-store.ts', 'UPD 应用内更新'),
    ('release-feed-pin.ts', 'UPD 应用内更新'),
    ('update-check-failures.ts', 'UPD 应用内更新'),
    ('update-downloads.ts', 'UPD 应用内更新'),
    ('i18n', 'I18N 界面中文'),
    ('Ssh', 'SSH 状态'),
    ('ssh', 'SSH 状态'),
    ('skills-source-commit', 'SKL 技能 pin'),
    ('skill', 'SKL 技能 pin'),
    ('Skill', 'SKL 技能 pin'),
    ('orcad', 'F036 orcad 模板'),
    ('packaging', 'F002/F036 打包'),
    ('build-mac-local', 'F002 macOS 本地安装'),
    ('install-mac', 'F002 macOS 本地安装'),
    ('mac-auto-update', 'F040 自用发布'),
    ('publish-', 'F040 自用发布'),
    ('upstream-aligned-version', 'F040 每日同步'),
    ('daily-sync', 'F040 每日同步'),
    ('sync-', 'F040 每日同步'),
    ('directory-browse', 'F007（已移除，守护测试）'),
    ('import/', 'F003/F025 批量导入'),
    ('post-import', 'F003/F025 批量导入'),
    ('imported-worktree-path', 'F003/F025 批量导入'),
    ('use-complete-git-repo-add.ts', 'F003/F025 批量导入'),
    ('project-group-types.ts', 'F003/F025 批量导入'),
    ('NestedImport', 'F003/F025 批量导入'),
    ('external-worktrees', 'F003/F025 批量导入'),
    ('folder-delete', 'F048 删除工作区'),
    ('durable-archive', 'F048 删除工作区'),
    ('durable-workspace-archive', 'F048 删除工作区'),
    ('reused-path', 'F048 删除工作区'),
    ('DeleteWorktree', 'F048 删除工作区'),
    ('delete-worktree', 'F048 删除工作区'),
    ('archived-workspaces', 'F048 删除工作区'),
    ('remove-workspace', 'F048 删除工作区'),
    ('workspace-archive-release', 'F048 删除工作区'),
    ('WorktreeVisibilityDialog.tsx', 'F048 删除工作区'),
    ('worktrees-test-', 'F048 删除工作区'),
    ('provisioned-root-checkout.ts', 'F048 删除工作区'),
    ('fetched-worktree-merge.ts', 'F048 删除工作区'),
    ('known-ssh-worktree-fetch.ts', 'F048 删除工作区'),
    ('dispatch-worktree-removal.ts', 'F048 删除工作区'),
    ('workspace-terminal-placeholders.ts', 'F048 删除工作区'),
    ('workspace-terminal-ssh-placeholders.ts', 'F048 删除工作区'),
    ('sidebar-pending-layer.ts', 'F048 删除工作区'),
    ('project-group', 'SB 侧栏/项目组'),
    ('ProjectGroup', 'SB 侧栏/项目组'),
    ('SettingsProjectNavRow.tsx', 'SB 侧栏'),
    ('sidebar', 'SB 侧栏'),
    ('Sidebar', 'SB 侧栏'),
    ('worktree', 'SB 侧栏/工作区'),
    ('Worktree', 'SB 侧栏/工作区'),
    ('workspace', 'SB 侧栏/工作区'),
    ('Workspace', 'SB 侧栏/工作区'),
    ('folder', 'SB 侧栏/工作区'),
    ('composer', 'SB 侧栏/工作区'),
]

# Optional notes for rows whose generic reason says too little. Keys must differ from the base.
REASONS = {
    'src/main/orcad/host-runtime/orcad-entry.ts': '一行 installForkOrcadHost()（在上游 host adapters 之前）；上游 #42537 拆分后文件变短，不再需要 max-lines 豁免',
    'src/main/updater/lifecycle/updater-setup.ts': 'UPD：不先钉上游地址；退出即装合并 fork 判断（上游重构为 collaborator 组合，不再继承 ForkBackgroundUpdates，也不再需要 max-lines 豁免）',
    'src/main/updater/updater-events.ts': 'UPD：后台下载适配器挂在上游事件上；checking 时的两次清理由适配器决定是否保留已下载版本',
    'src/main/updater/releases/release-feed-pin.ts': 'UPD：pinDefault 开头调用 pinForkUpdateFeed，fork 构建直接钉到 quzard/orca-fork',
    'src/main/updater/lifecycle/update-downloads.ts': 'UPD：后台下载失败时不把请求错误写进状态，改回手动下载卡片',
    'src/main/updater/checks/update-check-failures.ts': 'UPD：检查失败时保留已下载或暂存中的 fork 更新（实现在 updater-background-class.ts）',
    'src/renderer/src/assets/main.css': '一行 @import src/fork/tailwind-sources.css：Tailwind 只扫 src/renderer，不加这行 fork 界面（src/fork/**/*.tsx）独有的工具类不会进样式表',
    'electron.vite.config.ts': '渲染进程的 ORCA_BUILD_COMMIT 取 skill pin（上游渲染进程只用它拼 skills add）',
    'config/scripts/orcad-distribution/template/verify-packaged-orcad-template.cjs': 'F036：默认目标先读 ORCA_ORCAD_TEMPLATE_TARGETS，未设置时仍是全部目标',
    'config/scripts/orcad-distribution/template/packaged-orcad-template.cjs': 'F002：mac.signIgnore 追加 fork 的静态资源排除',
    'config/electron-builder.config.cjs': 'F002：本机 sign.env 设了 Developer ID 身份时，发布签名下仍保留 -local. 版本号，终端宿主的团队 ID 从身份名里取，公证改在 afterSign 里做（mac-notary.cjs，轮询遇网络错误会重试）；未设置时与上游一致',
    'config/scripts/desktop-distribution/macos/build-mac-local.mjs': 'F002：打包前核对基线版本（上游 #74837 已原生支持向 --mac 透传额外参数）',
    'src/main/bun-runtime/bun-aot-rollout-policy-live-update.ts': 'UPD：fork 构建在 startBunAotPolicyLiveUpdates 开头提前返回，不拉取上游 Bun AOT 灰度策略',
    'src/main/bun-runtime/bun-aot-staged-rollout.ts': 'UPD：fork 构建在 startStagedBunAotHelperPolicyLiveUpdates 开头提前返回，不拉取上游 Bun AOT 分阶段辅助进程灰度策略',
    'src/main/bun-runtime/daemon-jit-download.ts': 'UPD：fork 构建在 daemonJitDownloadUrl 未设覆盖 URL 时返回空串，withDownloadedDaemonJit 遇到空串抛 FORK_UPSTREAM_RELEASE_BLOCKED，不访问上游 release',
    'src/main/bun-runtime/daemon-jit-delivery.ts': 'UPD：fork 构建在 startDaemonJitDelivery 开头提前返回，不调度上游 JIT daemon 下载',
    'src/main/bun-runtime/release-file-store.ts': 'UPD：fork 构建在 createReleaseFileStore.download() 未设覆盖 URL 时直接返回 null，不访问上游 release',
    'src/renderer/src/components/settings/advanced/BunAotRuntimeDownloadDialog.tsx': 'UPD：下载对话框将 FORK_UPSTREAM_RELEASE_BLOCKED 转为本地化说明',
    'native/computer-use-macos/Sources/OrcaComputerUseMacOS/main.swift': 'F006：DraggableAppTile 不再 private（fork 子类）、一行 install、带参数时保持窗口显示',
    'package.json': 'fork 基线版本跟随上游稳定版',
    '.gitattributes': '末尾一行：RPC 目录 merge=ours，合并不冲突；daily-sync 合并后重新生成并提交',
    'src/main/runtime/rpc/methods/lazy-rpc-method-groups.ts': 'fork 的 RPC 方法组 FORK_LAZY_RPC_METHOD_GROUP 排在最前，上游 files. 组不会接走 files.hostFile.* / files.hostDocPreview.*',
    'src/main/runtime/rpc/dispatch/rpc-params-type-parity.ts': '类型对齐检查跳过 ForkRpcMethodName（schema 在 src/fork）',
    'src/main/ipc/doc-preview-grant-ipc.ts': 'F051：铸 grant 后一行 openDocPreviewAccess，整个请求根放行，不弹文件夹提示',
    'src/shared/remote-runtime/rpc/runtime-rpc-read-lanes.ts': 'F046：分段读 files.hostDocPreview.readChunk、files.hostFile.readChunk 和上游 files.readDocPreviewChunk 一样走 bulk 通道',
    'src/renderer/src/runtime/files/reads/runtime-remote-file-content.ts': 'F046：授权因文件仍在写入而失效（terminal_file_grant_stale）时交给 readLargeGrantedHostFile；file_too_large / truncated 走上游 #38742 分页，读完后 keepLargeGrantedHostFileReadOnly 把超过 512 KiB 的标签标成只读；对话图片等未开 pageOversizedBinary 的预览仍用 pageLargeGrantedHostPreview',
    'src/renderer/src/components/editor/csv/preview/csv-file-content.ts': 'F046：开头先问 readHostCsv，工作区外的主机 CSV 过了分页阈值用上游的分页预览，否则整份读',
    'src/renderer/src/runtime/files/reads/runtime-file-range-client.ts': 'F046：分页 CSV 预览的 stat 和按段读各在开头一行，工作区外的主机文件按绝对路径读（files.hostFile.*）',
    'src/main/runtime/rpc/methods/bots/roster/agent-choices.ts': 'F057：proposedName 预检的 accountReady 经 resolveBotOfferAccountReady 解析；未登记时与上游一致，登记后仅在 OS 托管认证门禁阻断时为 false',
    'src/shared/remote-runtime/remote-runtime-connect-bound.ts': 'F058：可选 endpoint 参数展开 remoteRuntimeProxyConnectOptions(endpoint)，未登记返回空对象',
    'src/shared/remote-runtime/requests/remote-runtime-request-websocket.ts': 'F058：把 connection.endpoint 传给 remoteRuntimeConnectOptions',
    'src/shared/remote-runtime/requests/remote-runtime-request-own-socket.ts': 'F058：把 connection.endpoint 传给 remoteRuntimeConnectOptions',
    'src/shared/remote-runtime/requests/remote-runtime-subscription-dial.ts': 'F058：把 connection.endpoint 传给 remoteRuntimeConnectOptions',
    'src/shared/remote-runtime/relay/client/node/node-relay-client-platform.ts': 'F058：把 url 传给 remoteRuntimeConnectOptions',
    'src/main/ipc/settings/settings-update-side-effects.ts': 'F058：代理设置变更后一行 notifyRemoteRuntimeProxySettingsChanged(before, result)',
    'src/cli/runtime/connection/websocket-transport.ts': 'F058：CLI 远端拨号前调用 ensureCliRemoteRuntimeProxy() 启用环境变量 HTTP(S)/SOCKS5 代理',
    'src/cli/runtime/pairing/environment-pairing-exchange.ts': 'F058：CLI 配对码交换前调用 ensureCliRemoteRuntimeProxy()',
    'src/preload/api/terminal/shell-api.ts': 'F059：ShellApi 新增可选 forkEditorSshHost 桌面桥接类型',
    'src/preload/api/terminal/shell-bridge.ts': 'F059：暴露 createForkEditorSshHostBridge(ipcRenderer) IPC 桥',
    'src/renderer/src/lib/files/os-open/workspace-editor-ssh-target.ts': 'F059：无上游 SSH 访问时经 resolveRegisteredEditorSshHost 查绑定主机，保留 resolveOwner 与上游优先级',
    'src/renderer/src/components/sidebar/workspace-actions/open/WorktreeOpenInMenu.tsx': 'F059：订阅 useEditorSshHostBindingsVersion()，绑定变化后即时刷新 Open in 菜单',
    'src/renderer/src/components/file-actions/OpenInContextSubmenu.tsx': 'F059：订阅 useEditorSshHostBindingsVersion()，绑定变化后即时刷新右键 Open in 菜单',
    'src/main/ipc/shell/shell-editor-ssh-host.ts': 'F059：无上游 SSH 链接时经 isRegisteredEditorSshHostForOwner 核对磁盘持久化绑定与代次',
    'src/renderer/src/components/settings/runtime-environments/server-rows/runtime-server-row.tsx': 'F059：接入 useRuntimeServerRowEditorSsh 槽位（徽标、菜单项与弹窗）',
    'src/renderer/src/components/settings/runtime-environments/server-rows/runtime-server-row-menu.tsx': 'F059：增加可选 editorSshHostMenuItem 插槽属性，未传时无额外菜单项',
    'src/renderer/src/components/sidebar/worktree-list/listing/use-section-rows.ts': 'SB：preferProjectGrouping 经 preferSidebarProjectGrouping() 解析；未登记时为 true（上游默认），登记为 false 后在「All hosts」视图按主机分区',
    'src/renderer/src/web/main.tsx': 'F060：模块开头调用 registerForkWebClient() 登记轻量 Web 标签页标题同步，并在 HMR 时释放',
    'src/renderer/src/web/pairing/web-runtime-environment.ts': 'F060：保存与清除已配对 Web 运行时环境时通知 observeWebEnvironmentChange（未登记为空操作）',
    'src/renderer/src/web/preload-api/preferences/web-preferences-store.ts': 'F060：写回本地设置与收到主机 settings.get / settings.update 回包时通知 observeWebLocalSettings / observeWebHostSettings（未登记为空操作）',
    'src/shared/bot-runtime-capabilities.ts': '上游缺陷暂修（待上游 PR 合并）：广播 bots.home-pin.v3 能力，标明 session.tabs.setTabProps 支持主布局托管的 Bot 侧聊固定',
    'src/main/runtime/session-tabs/chat/bot-home-snapshot.ts': '上游缺陷暂修（待上游 PR 合并）：botHomeChatPinRefusal 支持可选 allowSideChatPin，始终保留禁止取消固定 Bot Home 的规则',
    'src/main/runtime/session-tabs/layout/main-layout-renames.ts': '上游缺陷暂修（待上游 PR 合并）：对主布局拥有的非队友工作区（windowOwns）允许经 session.tabs.setTabProps 固定 Bot 侧聊（仍通过 leadChatOf 保持 Home 置顶）',
    'src/main/runtime/session-tabs/layout/session-tab-property-edits.ts': '上游缺陷暂修（待上游 PR 合并）：先交 mainLayoutRenames.setTabProps 处理，仅在回退到无主布局路径/队友列表时执行 refuseBotHomePin',
    'src/renderer/src/lib/bot-host-capability.ts': '上游缺陷暂修（待上游 PR 合并）：Orca Web（sessionTabsOnly）按 bots.home-pin.v3 计算 Bot 固定规则，新增 botHostPinsSideChatsOverSessionTabs',
    'src/renderer/src/lib/bot-host-status.ts': '上游缺陷暂修（待上游 PR 合并）：useBotPinRule 在 Orca Web 模式下传入 sessionTabsOnly，避免对仅支持 v2 的旧主机渲染无效的「固定标签」菜单项',
    'src/renderer/src/store/slices/tabs/bot-side-chat-pin-rule.ts': '上游缺陷暂修（待上游 PR 合并）：sideChatPinReachesHost 在缺少 server-layout-frames 的 Web 端支持经 session.tabs.setTabProps 触达具备 v3 能力的主机',
    'src/renderer/src/store/slices/tabs/tabs-host-mirroring.ts': '上游缺陷暂修（待上游 PR 合并）：mirrorTabPinnedToHost 放宽为所有主机托管标签类型（terminal/agent-session/browser/editor/diff），跳过 room 等纯前端虚拟标签',
}

# Files a rework put back to upstream or deleted. Each must not differ from the base.
HISTORY = {
    'src/main/remote-ssh-editor-launch.ts': ('revert-to-upstream', '上游 #33877 用 CLI 打开 SSH 上的 Cursor/VS Code/Zed'),
    'src/main/external-editor-launch.ts': ('revert-to-upstream', '上游 #33877 之后没有 cursor:// URL 启动'),
    'src/renderer/src/components/sidebar/WorktreeOpenInMenu.tsx': ('revert-to-upstream', '上游 #33877 覆盖 Open in 的远端启用'),
    'src/renderer/src/i18n/locales/en.json': ('revert-to-upstream', 'fork 键在 src/fork/i18n/en.json'),
    'src/renderer/src/components/terminal-pane/use-covered-terminal-focus-handoff.ts': ('revert-to-upstream', 'F050 改成 src/fork/terminal/covered-terminal-canvas.tsx 的样式表'),
    'src/renderer/src/components/native-chat/StructuredAgentSessionPaneOverlayLayer.tsx': ('revert-to-upstream', 'F050 智能体会话盖层分支从未生效，已删除'),
    'src/renderer/src/assets/terminal.css': ('revert-to-upstream', 'F050 的规则由 fork 注入'),
    'src/main/host/safe-storage-availability.ts': ('revert-to-upstream', 'F038 登记时把 guardedSafeStorage 路由到文件密钥库'),
    'src/main/host/electron-secret-store.ts': ('revert-to-upstream', 'F038 只在 preflight 一行选择密钥库'),
    'src/main/browser/cookies/sources/browser-cookie-detection.ts': ('revert-to-upstream', 'F049 登记时把 Ego Lite 追加进 CHROMIUM_BROWSERS'),
    'src/main/browser/cookies/sources/browser-cookie-key.ts': ('revert-to-upstream', 'F049 同上'),
    'src/main/updater/updater-menu-checks.ts': ('revert-to-upstream', 'UPD 的 skip 状态在运行更新器的进程里不会出现'),
    'src/main/updater/updater-scheduling.ts': ('revert-to-upstream', 'UPD 同上'),
    'src/main/updater/updater-build-selection.ts': ('revert-to-upstream', 'UPD resolveTargetBuild 已拒绝上游 tag'),
    'src/renderer/src/lib/agent-feature-install-commands.ts': ('revert-to-upstream', 'SKL 渲染进程的 ORCA_BUILD_COMMIT 由构建配置给上游基点'),
    'config/scripts/vitest-node-runtime-files.mjs': ('revert-to-upstream', 'SQLite 扫描已经找到两个 fork 测试'),
    'src/main/runtime/workspaces/workspace-selectors.ts': ('revert-to-upstream', '只多了一行注释'),
    'src/renderer/src/components/browser-pane/workspace-doc/HtmlDocPreview.tsx': ('revert-to-upstream', 'F051 之后文件夹提示不再出现，提示里的目录标签钩子已删'),
    'config/scripts/compact-packaged-orcad-ripgrep.cjs': ('revert-to-upstream', 'F036 在上游校验函数的默认参数里收窄目标'),
    'config/scripts/packaged-orcad-browser.cjs': ('revert-to-upstream', 'F036 同上'),
    'src/renderer/src/components/right-sidebar/ports/local-port-section.tsx': ('revert-to-upstream', 'F021/F043 的 Forward 不再穿过分区传参'),
    'src/renderer/src/components/right-sidebar/ports/local-port-row.tsx': ('revert-to-upstream', 'F021/F043 端口行的 Forward 由上游 #43733 提供'),
    'src/renderer/src/components/right-sidebar/ports/local-workspace-ports-panel.tsx': ('revert-to-upstream', 'F021/F043 面板不再传 fork 的 Forward'),
    'src/main/updater/releases/updater-release-feed.ts': ('revert-to-upstream', 'UPD 更新源改由 ForkBackgroundUpdates 覆盖 pinDefaultReleaseFeed'),
    'src/main/updater-fork-background.ts': ('delete', 'UPD 接线移到 src/fork/main/updater-background-wiring.ts'),
    'src/cli/skills-source-commit.ts': ('delete', 'SKL pin 移到 src/fork/skills-source-commit.ts'),
    'src/fork/ssh/ssh-status-labels.tsx': ('delete', '没有调用方；SSH 状态名用上游 settings.ssh.status.*'),
    'src/fork/main/orcad-serve-bind.ts': ('delete', 'orcad-entry 恢复上游两行'),
    'src/fork/main/sandboxed-preload-runtime.fork.test.ts': ('delete', '上游 createSandboxedScriptBundlesPlugin 单独打包沙箱 preload，主包里不再有这两个入口'),
    'src/fork/main/sandboxed-preload-runtime.ts': ('delete', '上游 createSandboxedScriptBundlesPlugin 单独打包沙箱 preload，主包里不再有这两个入口'),
    'src/main/antigravity/antigravity-acp-launch-spec.ts': ('revert-to-upstream', 'F052 上游 #48305 删了托管的 ACP 服务器，IPv6 参数随之移除'),
    'src/main/antigravity/antigravity-acp-runtime-probe.ts': ('revert-to-upstream', 'F052 同上'),
    'src/fork/main/antigravity-acp-ipv6.ts': ('delete', 'F052 上游 #48305 删了托管的 ACP 服务器'),
    'src/fork/main/antigravity-acp-ipv6.fork.test.ts': ('delete', 'F052 同上'),
    'src/shared/fork-hooks/antigravity-acp-args.ts': ('delete', 'F052 同上'),
    'fork/scripts/release-personal-orca.mjs': ('delete', 'Mac 上从未使用'),
    'src/renderer/src/components/editor/loading/useEditorPanelDiffContentLoader.ts': ('revert-to-upstream', 'F047 已删除，diff 读取回到上游'),
    'src/renderer/src/components/right-sidebar/source-control/panel/panel.tsx': ('revert-to-upstream', 'F047 已删除，源代码管理回到上游单仓库'),
    'src/shared/remote-runtime/protocol/protocol-version.ts': ('revert-to-upstream', 'F047 已删除，不再广播工作区仓库能力'),
    'src/fork/git-workspace/constants.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/git-workspace/params.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/git-workspace/types.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/capability.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/compare-target-store.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/compare-target.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/compare-target.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/discover.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/discover.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/guard.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/guard.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/methods.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/methods.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/reads.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/root-change-list.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/root-status-entries.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/main/git-workspace/route-guard.fork.test.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/branch-compare-due.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/compare-picker.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/desktop-git-route.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/diff-loader.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/diff-read.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/discovered-repos.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/i18n.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/poll-base-advance.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/poll-workspace-repos.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/register.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/repo-order.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/repo-section.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/rpc-client.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/scope-memory.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/scope-panel.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/scope-switch.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/workspace-groups.fork.test.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/fork/source-control/workspace-view.tsx': ('delete', 'F047 工作区仓库已删除'),
    'src/shared/fork-hooks/git-workspace-capability.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/shared/fork-hooks/source-control-scope.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/shared/fork-hooks/workspace-repository-diff.ts': ('delete', 'F047 工作区仓库已删除'),
    'tests/e2e/fork-f047-workspace-repos.spec.ts': ('delete', 'F047 工作区仓库已删除'),
    'src/renderer/src/components/editor/loading/useEditorPanelFileContentLoader.ts': (
        'revert-to-upstream',
        'F046 不再挡住跨工作区标签重挂；旧的只读标记在 fork 里清掉',
    ),
    'src/renderer/src/components/terminal-pane/host-files/terminal-host-workspace-file.ts': (
        'revert-to-upstream',
        'F046 上游 #66220 已将跨工作区 HTML 预览留在点击的工作区',
    ),
    'src/shared/fork-hooks/kept-host-file-view.ts': ('delete', 'F046 上游 #66220 已覆盖跨工作区 HTML 预览'),
    'src/fork/terminal/kept-host-file-view.tsx': ('delete', 'F046 同上'),
    'src/fork/terminal/kept-host-file-view.fork.test.tsx': ('delete', 'F046 同上'),
    'src/fork/terminal/kept-host-file-view-loader.fork.test.tsx': ('delete', 'F046 同上'),
    'src/shared/browser/cookies/browser-cookie-import-sources.ts': (
        'revert-to-upstream',
        'F049 上游 #59881 后 getBrowserCookieImportSourceLabels 已无调用方',
    ),
    'src/shared/fork-hooks/chromium-cookie-browsers.ts': ('delete', 'F049 上游 #59881 后导入提示名单不再使用'),
    'src/fork/directory-browse.fork.test.ts': ('delete', 'F007 已移除，不再保留守护测试'),
    'src/main/startup/main-process-preflight.ts': (
        'revert-to-upstream',
        'F038 已切换 Developer ID 签名，恢复上游钥匙串密钥库',
    ),
    'src/shared/fork-hooks/desktop-secret-store.ts': ('delete', 'F038 已切换 Developer ID 签名，不再替换文件密钥库'),
    'src/fork/main/desktop-secret-store.ts': ('delete', 'F038 同上'),
    'src/fork/main/macos-file-secret-store.ts': ('delete', 'F038 同上'),
    'src/fork/main/desktop-secret-store.fork.test.ts': ('delete', 'F038 同上'),
    'src/fork/main/macos-file-secret-store.fork.test.ts': ('delete', 'F038 同上'),
    'src/renderer/src/components/terminal-pane/pty-connection/connect-pane-pty.ts': (
        'revert-to-upstream',
        'F010 已移除 SSH 重连重绘脉冲',
    ),
    'src/renderer/src/components/terminal-pane/pty-connection/pane-pty-binding.ts': ('revert-to-upstream', 'F010 同上'),
    'src/renderer/src/components/terminal-pane/pty-connection/reattach/reattach-grid-fit.ts': (
        'revert-to-upstream',
        'F010 同上',
    ),
    'src/shared/fork-hooks/terminal-lifecycle.ts': ('delete', 'F010 已移除 SSH 重连重绘脉冲'),
    'src/fork/terminal/reconnect-tui-pulse.ts': ('delete', 'F010 同上'),
    'src/fork/terminal/reconnect-tui-pulse.fork.test.ts': ('delete', 'F010 同上'),
    'src/fork/sidebar/preserve-sidebar-group.ts': (
        'delete',
        'F012 旧远端主机已全部升级，不再兼容省略 sidebarGroupId',
    ),
    'src/fork/sidebar/preserve-sidebar-group.fork.test.ts': ('delete', 'F012 同上'),
    'src/main/runtime/terminal/stop/worktree-terminal-stop-targets.ts': (
        'revert-to-upstream',
        'F041 文件夹 PTY 按 folder:<id>@@ 归档，无需 cwd 扫描且避免误伤停机（#66602）',
    ),
    'src/fork/main/folder-stop-target.ts': ('delete', 'F041 同上'),
    'src/main/runtime/bun-aot-runtime-manager.ts': (
        'revert-to-upstream',
        'UPD 不再在 getStatus() 保留失败状态，上游下载拦截与提示保持不变（#66604）',
    ),
    'src/fork/bun-aot-install-error.ts': ('delete', 'UPD 同上'),
    'src/renderer/src/components/tab-group/retained-pane/RetainedPaneHost.tsx': (
        'revert-to-upstream',
        'F050 撤回聊天盖层画布隐藏规则，待复现后再跟进（#66616）',
    ),
    'src/shared/fork-hooks/covered-terminal-group.ts': ('delete', 'F050 同上'),
    'src/fork/terminal/covered-terminal-canvas.tsx': ('delete', 'F050 同上'),
    'src/fork/terminal/covered-terminal-canvas.fork.test.tsx': ('delete', 'F050 同上'),
    'src/renderer/src/components/settings/navigation/SettingsSidebar.tsx': (
        'revert-to-upstream',
        'F037 已移除设置页批量勾选移除项目',
    ),
    'src/renderer/src/components/settings/navigation/SettingsProjectNavRow.tsx': ('revert-to-upstream', 'F037 同上'),
    'src/fork/sidebar/settings-project-bulk.tsx': ('delete', 'F037 同上'),
    'src/main/agent-hooks/observations/restored-status-dead-terminal-sweep.ts': (
        'revert-to-upstream',
        'F012 已移除删除项目组「仅取消分组」与保留无组文件夹工作区',
    ),
    'src/main/persistence/migrating-orcad-catalog/catalog-commit/orcad-catalog-records.ts': (
        'revert-to-upstream',
        'F012 同上',
    ),
    'src/main/persistence/tracking-repos/project-group-operations.ts': ('revert-to-upstream', 'F012 同上'),
    'src/renderer/src/components/sidebar/worktree-list/rows/ProjectGroupDeleteDialog.tsx': (
        'revert-to-upstream',
        'F012 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/rows/use-project-group-dialogs.ts': (
        'revert-to-upstream',
        'F012 同上',
    ),
    'src/renderer/src/store/project-groups/project-group-removal-state.ts': ('revert-to-upstream', 'F012 同上'),
    'src/shared/sidebar-list/folders/folder-workspace-lanes.ts': ('revert-to-upstream', 'F012 同上'),
    'src/shared/fork-hooks/project-group-delete.ts': ('delete', 'F012 同上'),
    'src/fork/main/project-group-delete.ts': ('delete', 'F012 同上'),
    'src/fork/main/project-group-delete.fork.test.ts': ('delete', 'F012 同上'),
    'src/fork/sidebar/project-group-delete-option.tsx': ('delete', 'F012 同上'),
    'src/main/ai-vault/scan-service/session-scanner-service-spawn.ts': (
        'revert-to-upstream',
        'AIV 已恢复上游扫描进程堆内存与工具输出索引策略',
    ),
    'src/main/ai-vault/scan-service/session-scanner-service-protocol.ts': ('revert-to-upstream', 'AIV 同上'),
    'src/main/ai-vault/scan-service/session-scanner-service-entry.ts': ('revert-to-upstream', 'AIV 同上'),
    'src/main/ai-vault-search/storage/session-search-message-rows.ts': ('revert-to-upstream', 'AIV 同上'),
    'src/main/ai-vault-search/storage/session-search-schema.ts': ('revert-to-upstream', 'AIV 同上'),
    'src/fork/main/ai-vault/heap.ts': ('delete', 'AIV 同上'),
    'src/fork/main/ai-vault/heap.fork.test.ts': ('delete', 'AIV 同上'),
    'src/fork/main/ai-vault/service-policy.ts': ('delete', 'AIV 同上'),
    'src/fork/main/ai-vault/scan-policy.fork.test.ts': ('delete', 'AIV 同上'),
    'src/renderer/src/components/right-sidebar/ai-vault/scope/ai-vault-host-scope.ts': (
        'revert-to-upstream',
        'AIV 已恢复上游默认主机范围，移出 max-lines 基线',
    ),
    'src/fork/ai-vault/host-scope-default.fork.test.tsx': ('delete', 'AIV 同上'),
    'src/renderer/src/components/status-bar/host-connections/SshTargetStatusRow.tsx': (
        'revert-to-upstream',
        'F034 上游 #66607 已给主机类型标签加 shrink-0 保持单行，状态文案在窄弹层中保持可换行',
    ),
    'src/main/ipc/worktrees/worktree-remote.ts': (
        'revert-to-upstream',
        'F048 上游 #70527 已在本地创建传 replaceExisting: true 以新行覆盖旧元数据，不再需要 reusedPathUnarchiveMeta 钩子',
    ),
    'src/main/runtime/workspaces/creation/runtime-local-worktree-materialization.ts': (
        'revert-to-upstream',
        'F048 上游 #70527 已在运行时创建传 replaceExisting: true 以新行覆盖旧元数据，不再需要 reusedPathUnarchiveMeta 钩子',
    ),
    'src/renderer/src/store/slices/ui/ui-slice-preference-actions.ts': (
        'revert-to-upstream',
        'SB 上游 #71142 将 groupBy/setGroupBy 移至 collapsed-group-toggle.ts，默认分组钩子随迁过去',
    ),
    'src/shared/remote-runtime/rpc/runtime-rpc-call-queue.ts': (
        'revert-to-upstream',
        'F046 上游 #76306 将 isBulkReadRuntimeMethod 拆至 runtime-rpc-read-lanes.ts，分段读通道钩子随迁过去',
    ),
    'src/main/runtime/rpc/methods/rpc-method-registry.ts': (
        'revert-to-upstream',
        'INFRA 上游重构为 loadAllRpcMethods()，FORK_LAZY_RPC_METHOD_GROUP 已由 DEFAULT_LAZY_RPC_METHOD_GROUPS 纳入，不再改动 rpc-method-registry.ts',
    ),
    'src/main/runtime/workspaces/metadata/managed-worktree-metadata-updates.ts': (
        'revert-to-upstream',
        'SB 上游将 RequestedWorktreeMetadata 抽至 requested-worktree-metadata.ts，clearFields 类型随迁过去',
    ),
    # 侧栏 host-directory 与 F054 已移除，替换为 use-section-rows.ts 一行 preferProjectGrouping 钩子
    'src/main/ipc/repos/folder-workspace-handlers.ts': (
        'revert-to-upstream',
        'SB 移除 host-directory / sidebarGroupId，改为一行 preferProjectGrouping 钩子',
    ),
    'src/main/ipc/repos/repo-ipc-arg-schemas.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/ipc/worktrees/metadata/register-worktree-metadata-handlers.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/persistence/applying-settings/ui-selection-normalization.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/persistence/restoring-sessions/folder-workspace-operations.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/runtime/rpc/methods/workspaces/folder-workspace.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/runtime/rpc/methods/workspaces/worktree-set-method.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/runtime/workspaces/catalog/runtime-folder-workspace.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/runtime/workspaces/metadata/requested-worktree-metadata.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/runtime/workspaces/metadata/runtime-managed-worktree-metadata.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/workspaces/catalog/folder-workspace-model.ts': ('revert-to-upstream', 'SB 同上'),
    'src/main/workspaces/catalog/worktree-metadata-merge.ts': ('revert-to-upstream', 'SB 同上'),
    'src/preload/api/workspaces/worktree-api.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/folder-workspaces/folder-workspace-types.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/folder-workspaces/folder-workspace-worktree.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/folder-workspaces/folder-workspaces.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/orca-profiles/constants.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/rpc-contract/workspaces/folder-workspace-params.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/rpc-contract/workspaces/worktree-params.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/sidebar-list/catalog/empty-project-placeholder-repos.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/sidebar-list/hosts/host-section-rows.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/sidebar-list/row-types.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/sidebar-list/sidebar-row-plan.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/worktree/meta-types.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/worktree/types.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/automations/authoring/WorkspaceCombobox.tsx': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/chrome/sidebar-header-actions.tsx': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/workspace-actions/context-menu/WorktreeContextMenuPopup.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-actions/context-menu/WorktreeContextMenuSubMenus.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-card/controller/use-worktree-card-controller.ts': (
        'revert-to-upstream',
        'F054 随 host-directory 一并移除',
    ),
    'src/renderer/src/components/sidebar/workspace-card/controller/worktree-card-model.ts': (
        'revert-to-upstream',
        'SB 移除 host-directory / directoryLabel',
    ),
    'src/renderer/src/components/sidebar/workspace-card/surface/WorktreeCard.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-card/template/build-workspace-card-facts.ts': (
        'revert-to-upstream',
        'F054 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-card/template/card-identity-parts.tsx': (
        'revert-to-upstream',
        'F054 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-card/template/render-workspace-card-template.ts': (
        'revert-to-upstream',
        'F054 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-visibility/dialog/WorktreeVisibilityDialogBody.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/workspace-visibility/dialog/worktree-visibility-list-model.ts': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/controls/SidebarGroupByToggle.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/drag/groups.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/drag/pointer-commit.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/drag/use-document-drop.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/drag/worktree-drag-units.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/listing/use-empty-project-placeholders.ts': (
        'revert-to-upstream',
        'SB 移除 host-directory SSR 列表测试后不再需要补 getServerSnapshot',
    ),
    'src/renderer/src/components/sidebar/worktree-list/listing/use-main-list-model.ts': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/listing/use-visible-worktrees.ts': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/rows/HostSectionHeader.tsx': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/rows/HostSectionHeaderMenuBody.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/rows/SectionHeader.tsx': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/rows/SectionHeaderActions.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/components/sidebar/worktree-list/rows/item-row.tsx': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/components/sidebar/worktree-list/rows/virtual-row-dispatch.tsx': (
        'revert-to-upstream',
        'SB 同上',
    ),
    'src/renderer/src/hooks/composer-state/submission/quick-creation-request.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/hooks/composer-state/workspace-target/initial-target-state.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/lib/workspace/creation/pending-worktree-creation.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/lib/workspace/creation/worktree-creation-completion.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/folder-workspaces/folder-workspace-mutations.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/repos/repo-state.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/slices/ui/collapsed-group-toggle.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/slices/ui/ui-slice-hydration-actions.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/slices/worktrees/metadata/update-worktree-meta.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/slices/worktrees/metadata/worktree-meta-persist.ts': ('revert-to-upstream', 'SB 同上'),
    'src/renderer/src/store/slices/worktrees/worktree-slice-contract.ts': ('revert-to-upstream', 'SB 同上'),
    'src/shared/fork-hooks/sidebar-card-identity.ts': ('delete', 'F054 随 host-directory 一并移除'),
    'src/shared/fork-hooks/sidebar-chrome.ts': ('delete', 'SB 移除 host-directory，恢复槽位并入 workspace-durable-archive.ts'),
    'src/shared/fork-hooks/sidebar-field-clear.ts': ('delete', 'SB 移除 host-directory / sidebarGroupId'),
    'src/shared/fork-hooks/sidebar-group-membership.ts': ('delete', 'SB 同上'),
    'src/shared/fork-hooks/sidebar-group-mode.ts': ('delete', 'SB 同上'),
    'src/shared/fork-hooks/workspace-composer-seed.ts': ('delete', 'SB 同上'),
    'src/shared/fork-hooks/worktree-menu-groups.ts': ('delete', 'SB 同上'),
    'tests/e2e/fork-sidebar-host-directory.spec.ts': ('delete', 'SB 移除 host-directory'),
    'src/fork/sidebar/card-identity.tsx': ('delete', 'F054 随 host-directory 一并移除'),
    'src/fork/sidebar/composer-seed-assign.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/composer-seed.fork.test.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/context-menu-multi-select.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/default-group-by.fork.test.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/directory-label.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/directory-prefix-card.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/directory-prefix.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/folder-repo-sidebar-group-load.fork.test.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drag-session.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-display-order.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-display.test-fixture.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-hidden-rows.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-order.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-order.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-precedence.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-rollback-host.fork.test.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/group-drop-rollback-unset.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-lineage-order.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-render-args.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-render.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-rows.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-rows.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-sections.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/host-directory-worktree-list.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/install-row-plan.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/lineage-card-test-fixtures.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/lineage-card-test-harness.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/lineage-fixture-state.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/manual-order.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/membership.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/menu-groups.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/menu-groups.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/mode-labels-rerender.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/mode-labels.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/mode-labels.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/nearest-section-region.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/nearest-section.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/nearest-section.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/pinned-header-language.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/register-composer-seed.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/register-mode.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/section-keys.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/sidebar-field-clear.fork.test.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/sidebar-fields-applied.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/sidebar-fields-applied.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/sidebar-fields-store-result.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/sidebar-menu-slots.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/single-checkout-card-template.fork.test.tsx': ('delete', 'F054 同上'),
    'src/fork/sidebar/single-checkout-card.fork.test.ts': ('delete', 'F054 同上'),
    'src/fork/sidebar/single-checkout-card.ts': ('delete', 'F054 同上'),
    'src/fork/sidebar/workspace-choice.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-choice.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-group-drop-plan.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-group-drop.fork.test.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-group-drop.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-group-labels.tsx': ('delete', 'SB 同上'),
    'src/fork/sidebar/workspace-order.ts': ('delete', 'SB 同上'),
    'src/fork/sidebar/worktrees-slice.test-fixture.tsx': ('delete', 'SB 同上'),
}


def git(*args):
    return subprocess.run(['git', '-C', ROOT, *args], capture_output=True, text=True, check=True).stdout


def upstream_base():
    with open(os.path.join(ROOT, PIN), encoding='utf8') as handle:
        match = re.search(r"FORK_SKILLS_SOURCE_COMMIT = '([0-9a-f]{40})'", handle.read())
    if not match:
        sys.exit(f'{PIN} does not pin a commit')
    base = match.group(1)
    if subprocess.run(['git', '-C', ROOT, 'cat-file', '-e', f'{base}^{{commit}}']).returncode:
        sys.exit(f'pinned upstream base {base} is not in this clone; fetch upstream first')
    return base


def feature(path):
    for needle, label in FEATURES:
        if needle in path:
            return label
    return 'INFRA 登记/工程/文档'


def changed_lines(base, path):
    diff = git('diff', '--no-renames', base, '--', path)
    return sum(1 for line in diff.splitlines() if line[:1] in '+-' and line[:3] not in ('+++', '---'))


def build(base):
    statuses = {}
    for line in git('diff', '--name-status', '--no-renames', base).splitlines():
        status, path = line.split('\t', 1)
        statuses[path] = status[0]
    errors = [f'note for a file that matches the base: {path}' for path in REASONS if path not in statuses]
    errors += [f'history entry that differs from the base again: {path}' for path in HISTORY if path in statuses]
    if errors:
        sys.exit('\n'.join(errors))

    rows, counts, upstream_lines, upstream_files = [], collections.Counter(), 0, 0
    for path in sorted(statuses):
        status, fork_root = statuses[path], bool(FORK_ROOT.match(path))
        if fork_root:
            reason = 'fork 自有文件（测试）' if '.test.' in path else 'fork 自有文件'
        elif status == 'A':
            reason = 'fork 新增文件（上游目录）'
        elif status == 'D':
            reason = 'fork 删除的上游文件'
        else:
            lines = changed_lines(base, path)
            upstream_lines += lines
            upstream_files += 1
            reason = f'上游文件，fork 改动 {lines} 行'
        if path in REASONS:
            reason = f'{reason}。{REASONS[path]}'
        counts['keep'] += 1
        rows.append(f'| `{path}` | {feature(path)} | keep | {reason} |')

    history = [
        f'| `{path}` | {feature(path)} | {decision} | {reason} |'
        for path, (decision, reason) in sorted(HISTORY.items())
    ]
    for _path, (decision, _reason) in HISTORY.items():
        counts[decision] += 1
    summary = '，'.join(f'{name} {count}' for name, count in sorted(counts.items()))
    lines = [
        f'# Fork 文件逐个审计（对比上游 {base[:10]}）',
        '',
        f'由 `python3 fork/scripts/generate-audit.py` 生成（`--check` 只比对）。主表是和上游基点（`{PIN}` 记录的提交）不同的每个文件，一个不多一个不少；末尾另列已恢复成上游或已删除的文件，它们必须和基点相同。`src/fork/audit-table.fork.test.ts` 检查表和仓库一致。',
        '',
        f'共 {len(rows) + len(history)} 行：{summary}。上游文件（不含 fork 目录）里的 fork 改动 {upstream_lines} 行，涉及 {upstream_files} 个文件。',
        '',
        '| 文件 | 功能 | 决定 | 原因 |',
        '| --- | --- | --- | --- |',
        *rows,
        '',
        '## 已恢复成上游或已删除',
        '',
        '| 文件 | 功能 | 决定 | 原因 |',
        '| --- | --- | --- | --- |',
        *history,
        '',
    ]
    return '\n'.join(lines)


def formatted(markdown):
    oxfmt = os.path.join(ROOT, 'node_modules', '.bin', 'oxfmt')
    if not os.path.exists(oxfmt):
        sys.exit('node_modules/.bin/oxfmt is missing; run pnpm install first')
    result = subprocess.run(
        [oxfmt, f'--stdin-filepath={TABLE}'], input=markdown, capture_output=True, text=True, cwd=ROOT
    )
    if result.returncode:
        sys.exit(result.stderr)
    return result.stdout


def main():
    check = sys.argv[1:] == ['--check']
    if sys.argv[1:] not in ([], ['--check']):
        sys.exit(__doc__)
    table = formatted(build(upstream_base()))
    path = os.path.join(ROOT, TABLE)
    with open(path, encoding='utf8') as handle:
        current = handle.read()
    if check:
        if current != table:
            sys.exit(f'{TABLE} is stale: run python3 fork/scripts/generate-audit.py')
        return
    if current != table:
        with open(path, 'w', encoding='utf8') as handle:
            handle.write(table)
    print(table.split('\n')[4])


if __name__ == '__main__':
    main()
