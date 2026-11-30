// fork: upstream dispatches only its eager methods plus lazy groups (#51252), so ALL_RPC_METHODS no
// longer reaches a host. This group serves FORK_RPC_METHODS on desktop, orcad and `orca serve`. It
// sits ahead of upstream's `files.` group, which would otherwise claim files.hostFile.* and
// files.hostDocPreview.* and answer method_not_found.
import { prefixRpcMethodGroup } from '../../main/runtime/rpc/lazy-rpc-method-group'
import {
  HOST_DOC_PREVIEW_READ_CHUNK_METHOD,
  HOST_DOC_PREVIEW_READ_METHOD,
  HOST_FILE_READ_CHUNK_METHOD,
  HOST_FILE_STAT_METHOD
} from '../../shared/fork-hooks/host-file-doc-preview'

export const FORK_LAZY_RPC_METHOD_GROUP = prefixRpcMethodGroup(
  // F053 fork.workspace.exec
  ['fork.'],
  async () => (await import('./rpc-methods')).FORK_RPC_METHODS,
  {
    // F046 host reads
    exactNames: [
      HOST_DOC_PREVIEW_READ_METHOD,
      HOST_DOC_PREVIEW_READ_CHUNK_METHOD,
      HOST_FILE_STAT_METHOD,
      HOST_FILE_READ_CHUNK_METHOD
    ]
  }
)
