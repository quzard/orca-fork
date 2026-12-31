// fork: keep per-host sections in the "All hosts" sidebar view when registered.
// Unregistered: upstream default (`preferProjectGrouping: true`).

let preferProjectGroupingOverride: boolean | undefined

export function registerSidebarPreferProjectGrouping(prefer: boolean | undefined): void {
  preferProjectGroupingOverride = prefer
}

export function preferSidebarProjectGrouping(): boolean {
  return preferProjectGroupingOverride ?? true
}
