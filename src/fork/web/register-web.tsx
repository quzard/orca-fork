import { installForkWebDocumentTitle } from './document-title'

/** Web client entry (src/renderer/src/web/main.tsx): keeps boot chunk light and desktop-free. */
export function registerForkWebClient(): () => void {
  return installForkWebDocumentTitle()
}
