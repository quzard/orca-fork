// fork: F059 reactive subscription hook for paired-server external-editor SSH host bindings.
import { useSyncExternalStore } from 'react'
import {
  getEditorSshHostBindingsVersion,
  subscribeEditorSshHostBindings
} from '../../shared/fork-hooks/editor-ssh-host'

/** Re-renders callers when paired-server external-editor SSH host bindings change; constant while unregistered. */
export function useEditorSshHostBindingsVersion(): number {
  return useSyncExternalStore(
    subscribeEditorSshHostBindings,
    getEditorSshHostBindingsVersion,
    getEditorSshHostBindingsVersion
  )
}
