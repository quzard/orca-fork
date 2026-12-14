// fork: F057. Keep unsigned-in hosts (headless orcad or LAN desktop) eligible for cross-host bot
// creation offers unless an OS managed auth gate blocks the host. Local botsEnabled and governing
// team policies remain enforced via runtime.bots.enabled().
import { isActiveManagedAuthBlocked } from '../../main/orca-profiles/cloud-auth/active-team-capabilities'
import { registerBotOfferAccountReady } from '../../shared/fork-hooks/bot-offer-account-ready'

export function isForkBotOfferAccountReady(_upstreamAccountReady: boolean): boolean {
  return !isActiveManagedAuthBlocked()
}

export function registerBotOfferAccountReadyInMain(): void {
  registerBotOfferAccountReady(isForkBotOfferAccountReady)
}
