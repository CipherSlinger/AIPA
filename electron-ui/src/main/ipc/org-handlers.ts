// IPC surface for the org chart: tree, active department, manual filings.
//
// These four channels are the whole surface. The document is user-owned and
// the renderer is its only writer, exactly like the typed preference store, so
// there is no separate permission gate: the process boundary is the trust
// boundary here. The store validates both directions, so an invoke cannot
// persist a dangling parentId or read one back into the app.
import { safeHandle } from './register/safe-handle'
import {
  getActiveDepartment,
  readOrgStore,
  setActiveDepartment,
  writeOrgStore,
} from '../org/org-store'

export function registerOrgHandlers(): void {
  // The whole document plus `exists`, which tells the renderer whether a
  // legacy localStorage tree may be imported (only when no file has ever been
  // written).
  safeHandle('org:load', () => readOrgStore())

  // Whole-document save. The tree is small, and replacing the document is the
  // only write shape the renderer needs; validation happens inside the store.
  safeHandle('org:save', (_e, document: unknown) => writeOrgStore(document))

  // Narrow read/write of the active department, for callers that do not hold
  // the tree (a future pet-side org panel).
  safeHandle('org:getActive', () => ({ activeDepartmentId: getActiveDepartment() }))
  safeHandle('org:setActive', (_e, id: unknown) => setActiveDepartment(id))
}
