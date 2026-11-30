import { describe, expect, it } from 'vitest'
import { eraseRpcMethods } from '../../main/runtime/rpc/core'
import { LazyRpcMethodLoader } from '../../main/runtime/rpc/lazy-rpc-method-group'
import {
  DEFAULT_LAZY_RPC_METHOD_GROUPS,
  EAGER_RPC_METHODS
} from '../../main/runtime/rpc/methods/eager-rpc-method-registry'
import { FORK_RPC_METHODS } from './rpc-methods'

describe('fork RPC methods under lazy dispatch', () => {
  it('loads every fork method on demand, ahead of the files. group', async () => {
    const names = eraseRpcMethods(FORK_RPC_METHODS).map((method) => method.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'files.hostDocPreview.read',
        'files.hostDocPreview.readChunk',
        'files.hostFile.stat',
        'files.hostFile.readChunk',
        'fork.workspace.exec'
      ])
    )
    for (const name of names) {
      // A fresh loader per name: the first group that matches must be the one that serves it.
      const loader = new LazyRpcMethodLoader(EAGER_RPC_METHODS, DEFAULT_LAZY_RPC_METHOD_GROUPS)
      expect(loader.registry.has(name)).toBe(false)
      await loader.ensureMethodLoaded(name)
      expect(loader.registry.has(name), name).toBe(true)
    }
  })
})
