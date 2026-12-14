// fork: F058 CLI env-based HTTP(S)+SOCKS5 WebSocket proxy bootstrap.
// Kept under src/shared/fork-hooks/node/ so CLI stays in out/shared without leaking Node built-ins to the renderer.
import {
  hasMainRemoteRuntimeProxyAgentSelector,
  registerCliRemoteRuntimeProxyAgentSelector,
  type RemoteRuntimeProxyAgentSelector
} from '../remote-runtime-proxy'
import { createRemoteRuntimeAgentSelector } from './remote-runtime-proxy-agent'
import { resolveEnvProxyRouteForRemoteRuntime } from './remote-runtime-proxy-rules'

let cliEnvSelector: RemoteRuntimeProxyAgentSelector | null = null

/** CLI runs without src/fork registration; install env-based HTTP(S)+SOCKS5 routing on first remote dial. */
export function ensureCliRemoteRuntimeProxy(): void {
  if (hasMainRemoteRuntimeProxyAgentSelector()) {
    return
  }
  cliEnvSelector ??= createRemoteRuntimeAgentSelector(async (target) =>
    resolveEnvProxyRouteForRemoteRuntime(target)
  ).selectAgent
  registerCliRemoteRuntimeProxyAgentSelector(cliEnvSelector)
}
