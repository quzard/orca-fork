// fork: 插件 host 调用失败时带一个稳定原因（例如 server-method-missing）。
// 不静态 import src/main/plugins/*，避免 main-lazy-misc 反向依赖 plugin chunk；
// 由 plugin-host-method-bindings 传入 PluginHostCallError 构造器，原因用 WeakMap 附着在实例上。
import type { PluginErrorCode } from '../../shared/plugins/frames/plugin-protocol'

export type PluginHostCallErrorConstructor = new (
  code: PluginErrorCode,
  message: string
) => Error & { readonly code: PluginErrorCode }

class FallbackPluginHostCallError extends Error {
  constructor(
    readonly code: PluginErrorCode,
    message: string
  ) {
    super(message)
  }
}

const forkErrorReasons = new WeakMap<Error, string>()

export function createForkPluginHostCallError(
  ErrorClass: PluginHostCallErrorConstructor | undefined,
  code: PluginErrorCode,
  message: string,
  reason?: string
): Error & { readonly code: PluginErrorCode } {
  const Ctor = ErrorClass ?? FallbackPluginHostCallError
  const error = new Ctor(code, message)
  if (reason !== undefined) {
    forkErrorReasons.set(error, reason)
  }
  return error
}

export function isFallbackPluginHostCallError(error: unknown): boolean {
  return error instanceof FallbackPluginHostCallError
}

/** 上游 host 调用的错误没有原因，返回 undefined。 */
export function forkPluginHostErrorReason(error: Error): string | undefined {
  return forkErrorReasons.get(error)
}
