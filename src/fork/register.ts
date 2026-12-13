// fork: 主进程与渲染进程都会调用。不要在这里静态引入 electron、node:fs 或界面组件。
// 主进程登记在 register-main.ts，界面登记在 register-renderer.tsx。

import { registerForkBuild } from '../shared/fork-hooks/update-feed'
import { registerEgoLiteCookieBrowser } from './ego-lite-cookie-browser'
import { registerHostDirectoryMode } from './sidebar/register-mode'

export function registerForkModules(): void {
  registerForkBuild()
  registerHostDirectoryMode()
  // 渲染进程和桌面发现都要看到 Ego Lite。orcad 再在 register-main 登记一次。
  registerEgoLiteCookieBrowser()
}
