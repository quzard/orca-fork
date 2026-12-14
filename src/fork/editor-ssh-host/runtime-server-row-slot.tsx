// fork: F059 Settings UI slot (row badge, menu item, and binding dialog) for paired server editor SSH host.
import { useId, useState, type ReactNode } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { isRuntimeOwnedSshTargetId } from '../../shared/execution-host/execution-host'
import {
  isEphemeralVmRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { sanitizeSshTargetGeneration } from '../../shared/remote-runtime/ssh/ssh-target-generation'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
import { isEditorSshHostResolverRegistered } from '../../shared/fork-hooks/editor-ssh-host'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { ServerRowTag } from '@/components/settings/host-rows/ServerListRow'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { forkTranslate } from '../i18n/fork-translate'
import {
  clearForkEditorSshHostBinding,
  getCachedEditorSshHostBinding,
  setForkEditorSshHostBinding
} from './bindings-store'
import { useEditorSshHostBindingsVersion } from './use-bindings-version'

export type RuntimeServerRowEditorSshSlots = {
  badge: ReactNode
  menuItem: ReactNode
  dialog: ReactNode
}

const EMPTY_SLOTS: RuntimeServerRowEditorSshSlots = {
  badge: null,
  menuItem: null,
  dialog: null
}

function isSelectableSshTarget(target: SshTarget): boolean {
  return (
    !isRuntimeOwnedSshTargetId(target.id) &&
    target.owner?.type !== 'on-demand-runtime' &&
    sanitizeSshTargetGeneration(target.generation) !== undefined
  )
}

function toHostOption(target: SshTarget): HostComboboxOption {
  const rawDetail = target.configHost?.trim() || target.host.trim()
  const detail = rawDetail && rawDetail !== target.label ? rawDetail : undefined
  return {
    id: target.id,
    label: target.label,
    detail
  }
}

export function useRuntimeServerRowEditorSsh({
  environment,
  sshTargets,
  canConfigure,
  onRefreshSshTargets,
  menuTriggerRef
}: {
  environment: PublicKnownRuntimeEnvironment
  sshTargets: readonly SshTarget[]
  canConfigure: boolean
  onRefreshSshTargets?: () => void
  menuTriggerRef?: { current: HTMLButtonElement | null }
}): RuntimeServerRowEditorSshSlots {
  useEditorSshHostBindingsVersion()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [selectedTargetId, setSelectedTargetId] = useState('')
  const [busy, setBusy] = useState(false)
  const fieldId = useId()

  const eligible =
    isEditorSshHostResolverRegistered() &&
    canConfigure &&
    !environment.orcadDeployment &&
    !environment.sshAccess &&
    !isEphemeralVmRuntimeEnvironment(environment)

  if (!eligible) {
    return EMPTY_SLOTS
  }

  const selectableTargets = sshTargets.filter(isSelectableSshTarget)
  const binding = getCachedEditorSshHostBinding(environment.id)
  const boundTarget = binding
    ? selectableTargets.find(
        (target) =>
          target.id === binding.sshTargetId && target.generation === binding.sshTargetGeneration
      )
    : undefined

  const openDialog = (): void => {
    onRefreshSshTargets?.()
    const initialId =
      boundTarget?.id ??
      (binding && selectableTargets.length === 0
        ? binding.sshTargetId
        : selectableTargets.length === 1
          ? (selectableTargets[0]?.id ?? '')
          : '')
    setSelectedTargetId(initialId)
    setDialogOpen(true)
  }

  const handleSave = async (): Promise<void> => {
    const chosen = selectableTargets.find((target) => target.id === selectedTargetId)
    if (!chosen || busy) {
      return
    }
    setBusy(true)
    try {
      await setForkEditorSshHostBinding({
        environmentId: environment.id,
        sshTargetId: chosen.id
      })
      const store = useAppStore.getState()
      if (
        selectableTargets.length > 0 &&
        store.sshTargetGenerations.get(chosen.id) !== chosen.generation
      ) {
        store.setSshTargetsMetadata(selectableTargets)
      }
      setDialogOpen(false)
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleClear = async (): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    try {
      await clearForkEditorSshHostBinding({ environmentId: environment.id })
      setDialogOpen(false)
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    } finally {
      setBusy(false)
    }
  }

  const hostOptions = selectableTargets.map(toHostOption)
  const canSave =
    selectedTargetId !== '' && selectableTargets.some((t) => t.id === selectedTargetId)

  const badge = boundTarget ? (
    <ServerRowTag>
      {forkTranslate('fork.editorSshHost.rowBadge', 'Editor SSH · {{host}}', {
        host: boundTarget.label
      })}
    </ServerRowTag>
  ) : null

  const menuItem = (
    <DropdownMenuItem onSelect={openDialog}>
      <ExternalLink />
      {forkTranslate('fork.editorSshHost.menuItem', 'External editor SSH host…')}
    </DropdownMenuItem>
  )

  const dialog = (
    <Dialog open={dialogOpen} onOpenChange={(next) => !busy && setDialogOpen(next)}>
      <DialogContent
        size="form"
        busy={busy}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const trigger = menuTriggerRef?.current
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {forkTranslate('fork.editorSshHost.dialogTitle', 'External editor SSH host')}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSave && !busy) {
              void handleSave()
            }
          }}
        >
          <HostCombobox
            id={fieldId}
            ariaLabel={forkTranslate('fork.editorSshHost.hostLabel', 'SSH host')}
            options={hostOptions}
            value={selectedTargetId}
            onChange={setSelectedTargetId}
            placeholder={forkTranslate('fork.editorSshHost.chooseHost', 'Choose SSH host')}
            disabled={busy}
          />
          <DialogFooter
            start={
              binding ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleClear()}
                >
                  {forkTranslate('fork.editorSshHost.clear', 'Clear')}
                </Button>
              ) : undefined
            }
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setDialogOpen(false)}
            >
              {forkTranslate('fork.editorSshHost.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy || !canSave}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {forkTranslate('fork.editorSshHost.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )

  return { badge, menuItem, dialog }
}
