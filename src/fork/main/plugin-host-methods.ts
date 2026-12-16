// 插件 fork.hosts.list / fork.workspaces.list / fork.host.exec。桌面在启动时登记 bridge。
// 不静态 import src/main/plugins/*，保持 main-lazy-misc 与 plugin chunks 隔离。
import type { z } from 'zod'
import type {
  BoundPluginHostMethod,
  PluginHostMethodContext
} from '../../main/plugins/workers/host-api/plugin-host-method-bind'
import type { PluginHostMethodSpec } from '../../shared/plugins/workers/plugin-host-method-spec'
import {
  createForkPluginHostCallError,
  isFallbackPluginHostCallError,
  type PluginHostCallErrorConstructor
} from './plugin-host-call-error'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  FORK_EXEC_OUTPUT_DEFAULT_BYTES,
  FORK_EXEC_TIMEOUT_DEFAULT_MS,
  FORK_EXEC_TRANSPORT_MARGIN_MS,
  FORK_HOST_ERROR_HOST_UNREACHABLE,
  FORK_HOST_ERROR_SERVER_METHOD_MISSING,
  FORK_HOST_ERROR_SSH_NOT_SERVED,
  FORK_PLUGIN_HOST_API,
  FORK_WORKSPACE_EXEC_METHOD,
  FORK_WORKSPACE_LIST_LIMIT
} from '../plugins/host-api-spec'
import {
  collectForkWorkspaces,
  forkWorkspaceSelector,
  projectForkWorkspaces
} from './plugin-host-workspaces'
import {
  listForkHosts,
  type ForkHostRow,
  type ForkHostSources,
  type ForkWorkspaceRow
} from './plugin-host-catalog'
import {
  ForkRuntimeCallError,
  getForkPluginHostBridge,
  registerForkPluginHostBridge,
  resetForkPluginHostBridge,
  type ForkPluginHostBridge
} from './plugin-host-bridge'
import {
  getPluginHostMethodSpec,
  PLUGIN_HOST_API
} from '../../shared/plugins/workers/plugin-host-api'
import { registerPluginHostApiMethods } from '../../shared/plugins/workers/plugin-host-api-registry'

// 主进程的 capability gate 和 dispatch 读登记表。worker 进程各自再登记一次。
registerPluginHostApiMethods(FORK_PLUGIN_HOST_API, Object.keys(PLUGIN_HOST_API))

const api = FORK_PLUGIN_HOST_API
const LIST_TIMEOUT_MS = 15_000

export { ForkRuntimeCallError, registerForkPluginHostBridge, type ForkPluginHostBridge }

const execUnavailableEnvIds = new Set<string>()
let hostCallErrorClass: PluginHostCallErrorConstructor | undefined

function bindForkMethod<P extends z.ZodType, R extends z.ZodType>(
  spec: PluginHostMethodSpec<P, R>,
  handler: (params: z.output<P>, ctx: PluginHostMethodContext) => Promise<z.input<R>>
): BoundPluginHostMethod {
  return {
    spec,
    prepare(raw) {
      const parsed = spec.params.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const path = issue?.path.join('.') || '(root)'
        return { ok: false, issue: `${path}: ${issue?.message ?? 'invalid params'}` }
      }
      return {
        ok: true,
        params: parsed.data,
        async execute(ctx) {
          const result = spec.result.safeParse(await handler(parsed.data, ctx))
          return result.success ? { value: result.data } : null
        }
      }
    }
  }
}

function isCodedRpcError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof ForkRuntimeCallError ||
    (error instanceof Error && 'code' in error && typeof error.code === 'string')
  )
}

export function resetForkPluginHostForTests(): void {
  resetForkPluginHostBridge()
  execUnavailableEnvIds.clear()
}

async function sources(): Promise<ForkHostSources> {
  return (
    (await getForkPluginHostBridge()?.loadSources()) ?? {
      localPlatform: process.platform,
      runtimes: [],
      sshTargets: []
    }
  )
}

async function hosts(): Promise<ForkHostRow[]> {
  return listForkHosts(await sources(), execUnavailableEnvIds)
}

function refuseRpc(error: unknown, envId?: string): never {
  if (
    isFallbackPluginHostCallError(error) ||
    (hostCallErrorClass && error instanceof hostCallErrorClass)
  ) {
    throw error
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.message === 'aborted')) {
    throw createForkPluginHostCallError(hostCallErrorClass, 'cancelled', 'cancelled')
  }
  const coded = isCodedRpcError(error) ? error : null
  if (!coded) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  if (coded.code === 'method_not_found') {
    if (envId) {
      execUnavailableEnvIds.add(envId)
    }
    throw createForkPluginHostCallError(
      hostCallErrorClass,
      'unavailable',
      'This Orca server does not implement fork.workspace.exec. Update the Orca server on this host.',
      FORK_HOST_ERROR_SERVER_METHOD_MISSING
    )
  }
  if (coded.code === 'invalid_argument') {
    const marker = 'not_permitted:'
    if (coded.message.startsWith(marker)) {
      throw createForkPluginHostCallError(
        hostCallErrorClass,
        'not_permitted',
        'This host cannot run fork.host.exec.',
        coded.message.slice(marker.length)
      )
    }
    throw createForkPluginHostCallError(hostCallErrorClass, 'invalid_params', coded.message)
  }
  if (coded.code === 'selector_not_found') {
    throw createForkPluginHostCallError(hostCallErrorClass, 'invalid_params', coded.message)
  }
  throw createForkPluginHostCallError(
    hostCallErrorClass,
    'unavailable',
    coded.message,
    FORK_HOST_ERROR_HOST_UNREACHABLE
  )
}

async function callLocal(
  ctx: PluginHostMethodContext,
  method: string,
  params: unknown
): Promise<unknown> {
  const call = ctx.services.runtimeRpc
  if (!call) {
    throw createForkPluginHostCallError(
      hostCallErrorClass,
      'unavailable',
      'this Orca host cannot run workspace actions',
      FORK_HOST_ERROR_HOST_UNREACHABLE
    )
  }
  ctx.scope.assertActive()
  return call(method, params, {
    ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {}),
    beforeEffect: () => ctx.scope.assertActive()
  })
}

async function listOnHost(
  host: ForkHostRow,
  ctx: PluginHostMethodContext
): Promise<{ rows: ForkWorkspaceRow[]; truncated: boolean }> {
  if (host.kind === 'runtime') {
    const bridge = getForkPluginHostBridge()
    if (!host.envId || !bridge) {
      throw new ForkRuntimeCallError('host_unreachable', 'runtime bridge is not registered')
    }
    const call = (method: string, params: unknown) =>
      bridge.callRuntime(host.envId!, method, params, LIST_TIMEOUT_MS, ctx.scope.signal)
    const [listed, repos, folders] = await Promise.all([
      call('worktree.list', { limit: FORK_WORKSPACE_LIST_LIMIT }),
      call('repo.list', {}),
      call('folderWorkspace.list', undefined)
    ])
    return projectForkWorkspaces(listed, repos, folders, { hostId: host.hostId, envId: host.envId })
  }
  const [listed, repos, folders] = await Promise.all([
    callLocal(ctx, 'worktree.list', { limit: FORK_WORKSPACE_LIST_LIMIT }),
    callLocal(ctx, 'repo.list', {}),
    callLocal(ctx, 'folderWorkspace.list', undefined)
  ])
  return projectForkWorkspaces(listed, repos, folders)
}

const handlers = {
  'fork.hosts.list': bindForkMethod(api['fork.hosts.list'], async () => ({ hosts: await hosts() })),
  'fork.workspaces.list': bindForkMethod(api['fork.workspaces.list'], async (params, ctx) => {
    const known = await hosts()
    return collectForkWorkspaces({
      hostId: params?.hostId,
      hosts: known,
      listOnHost: (host) => listOnHost(host, ctx)
    })
  }),
  'fork.host.exec': bindForkMethod(api['fork.host.exec'], async (params, ctx) => {
    ctx.scope.assertActive()
    const parsed = parseExecutionHostId(params.hostId)
    if (!parsed) {
      throw createForkPluginHostCallError(hostCallErrorClass, 'invalid_params', 'unknown hostId')
    }
    if (parsed.kind === 'ssh') {
      throw createForkPluginHostCallError(
        hostCallErrorClass,
        'not_permitted',
        'SSH hosts are not served here. Call fork.host.exec with the runtime host.',
        FORK_HOST_ERROR_SSH_NOT_SERVED
      )
    }
    const timeoutMs = params.timeoutMs ?? FORK_EXEC_TIMEOUT_DEFAULT_MS
    const rpcParams = {
      worktree: forkWorkspaceSelector(params.workspaceId),
      argv: params.argv,
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      ...(params.env ? { env: params.env } : {}),
      ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
      timeoutMs,
      maxOutputBytes: params.maxOutputBytes ?? FORK_EXEC_OUTPUT_DEFAULT_BYTES
    }
    try {
      if (parsed.kind === 'local') {
        return api['fork.host.exec'].result.parse(
          await callLocal(ctx, FORK_WORKSPACE_EXEC_METHOD, rpcParams)
        )
      }
      const bridge = getForkPluginHostBridge()
      if (!bridge) {
        throw new ForkRuntimeCallError('host_unreachable', 'runtime bridge is not registered')
      }
      ctx.scope.assertActive()
      return api['fork.host.exec'].result.parse(
        await bridge.callRuntime(
          parsed.environmentId,
          FORK_WORKSPACE_EXEC_METHOD,
          rpcParams,
          timeoutMs + FORK_EXEC_TRANSPORT_MARGIN_MS,
          ctx.scope.signal
        )
      )
    } catch (error) {
      if (ctx.scope.signal?.aborted) {
        throw createForkPluginHostCallError(hostCallErrorClass, 'cancelled', 'cancelled')
      }
      return refuseRpc(error, parsed.kind === 'runtime' ? parsed.environmentId : undefined)
    }
  })
} satisfies Record<keyof typeof FORK_PLUGIN_HOST_API, BoundPluginHostMethod>

export const FORK_PLUGIN_HOST_HANDLERS = handlers

// 规格在登记表里，和 handler 必须是同一个对象。
for (const [name, handler] of Object.entries(FORK_PLUGIN_HOST_HANDLERS)) {
  if (handler.spec !== getPluginHostMethodSpec(name)) {
    throw new Error(`plugin host API binding for ${name} uses another method's spec`)
  }
}

/** 上游方法表之外、已登记规格的 fork 方法；没有就是 null。 */
export function forkBoundPluginHostMethod(
  name: string,
  errorClass?: PluginHostCallErrorConstructor
): BoundPluginHostMethod | null {
  if (errorClass) {
    hostCallErrorClass = errorClass
  }
  if (!getPluginHostMethodSpec(name)) {
    return null
  }
  for (const [method, handler] of Object.entries(FORK_PLUGIN_HOST_HANDLERS)) {
    if (method === name) {
      return handler
    }
  }
  return null
}

/** 审计日志只记目标，不记 stdin 和环境。 */
export function summarizeForkPluginHostCall(
  method: string,
  record: Record<string, unknown>
): string {
  if (method !== 'fork.host.exec') {
    return ''
  }
  const argv = Array.isArray(record.argv) ? record.argv : []
  const argv0 = typeof argv[0] === 'string' ? argv[0] : ''
  return `host=${String(record.hostId)} workspace=${String(record.workspaceId)} argv0=${argv0}`
}

export { forkPluginHostErrorReason } from './plugin-host-call-error'
