// fork: F053 desktop plugin host bridge registry. Kept dependency-free so register-electron.ts
// stays out of plugin/runtime-environment chunks before app.whenReady().
import type { ForkHostSources } from './plugin-host-catalog'

export class ForkRuntimeCallError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ForkRuntimeCallError'
  }
}

export type ForkPluginHostBridge = {
  /** 上游 #42253 起已保存服务器在 worker 里读，桌面实现是异步的。 */
  loadSources(): ForkHostSources | Promise<ForkHostSources>
  /** 对一台已保存的 Orca 服务器发运行时 RPC。超时是整次调用的预算。 */
  callRuntime(
    envId: string,
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown>
}

let bridge: ForkPluginHostBridge | null = null

export function registerForkPluginHostBridge(next: ForkPluginHostBridge): void {
  bridge = next
}

export function getForkPluginHostBridge(): ForkPluginHostBridge | null {
  return bridge
}

export function resetForkPluginHostBridge(): void {
  bridge = null
}
