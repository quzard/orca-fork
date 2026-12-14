// fork: F057. Allow cross-host bot creation offers on hosts not signed in to Orca Cloud.
// Unregistered, upstream's accountReady value is returned unchanged.

export type BotOfferAccountReadyResolver = (upstreamAccountReady: boolean) => boolean

let resolver: BotOfferAccountReadyResolver | undefined

export function registerBotOfferAccountReady(next: BotOfferAccountReadyResolver | undefined): void {
  resolver = next
}

export function resolveBotOfferAccountReady(upstreamAccountReady: boolean): boolean {
  return resolver ? resolver(upstreamAccountReady) : upstreamAccountReady
}
