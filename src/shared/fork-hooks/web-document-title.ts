import type { HostSettingsReply } from '../rpc-contract/client-ui/client-settings-rpc-results'
import type { GlobalSettings } from '../settings/global-settings-types'

export type WebDocumentTitleEnvironment = {
  id: string
  name: string
  createdAt: number
  pairingRevision?: number
}

export type WebDocumentTitleHostSettings = Pick<
  HostSettingsReply,
  'hostSettingOverrides' | 'machineName'
>

export type WebDocumentTitleLocalSettings = Pick<GlobalSettings, 'hostSettingOverrides'>

export type WebDocumentTitleObservers = {
  onEnvironmentChange: (environment: WebDocumentTitleEnvironment | null) => void
  onHostSettings: (
    environment: WebDocumentTitleEnvironment,
    hostSettings: WebDocumentTitleHostSettings
  ) => void
  onLocalSettings: (settings: WebDocumentTitleLocalSettings) => void
}

let registeredObservers: WebDocumentTitleObservers | null = null

export function registerWebDocumentTitleObservers(
  observers: WebDocumentTitleObservers | null
): void {
  registeredObservers = observers
}

export function observeWebEnvironmentChange(environment: WebDocumentTitleEnvironment | null): void {
  registeredObservers?.onEnvironmentChange(environment)
}

export function observeWebHostSettings(
  environment: WebDocumentTitleEnvironment,
  hostSettings: WebDocumentTitleHostSettings
): void {
  registeredObservers?.onHostSettings(environment, hostSettings)
}

export function observeWebLocalSettings(settings: WebDocumentTitleLocalSettings): void {
  registeredObservers?.onLocalSettings(settings)
}
