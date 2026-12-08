/**
 * Give an org tree that predates `presetName` its second language back.
 *
 * The built-in templates are bilingual: applying one today stores the pair
 * beside the resolved name, so the chart follows the interface language and a
 * rename drops the link. A tree created before that field existed (or written
 * by a pass that only knew the English names) has no pair, so it stayed
 * English even after the app switched to Chinese — the panel's own strings
 * were translated, the departments were not.
 *
 * At startup the stored name is matched against the templates' English names
 * and the missing pair is attached. The stored `name` is never rewritten, and a
 * node the user renamed by hand simply finds no match: their wording wins.
 */
import { createLogger } from '../utils/logger'
import { readOrgStore, writeOrgStore } from './org-store'
import { ORG_PRESET_NAMES, ORG_PRESET_POSITIONS } from './org-preset-names'

const log = createLogger('org-presets')

function isPair(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function backfillOrgPresets(): void {
  try {
    const read = readOrgStore()
    if (!read.exists) return
    const document = read.document
    let names = 0
    let titles = 0
    for (const department of document.departments) {
      const name = typeof department.name === 'string' ? department.name : ''
      const zh = ORG_PRESET_NAMES[name]
      if (zh && !isPair(department.presetName)) {
        department.presetName = { en: name, zh }
        names += 1
      }
      for (const position of department.positions || []) {
        const preset = ORG_PRESET_POSITIONS[position.title]
        if (!preset || isPair(position.presetTitle)) continue
        position.presetTitle = { en: position.title, zh: preset.zh }
        if (preset.briefZh && !isPair(position.presetBrief)) {
          position.presetBrief = { en: position.brief, zh: preset.briefZh }
        }
        titles += 1
      }
    }
    if (!names && !titles) return
    const result = writeOrgStore(document)
    if (!result.ok) {
      log.warn('Org preset backfill could not be written:', result.error)
      return
    }
    log.info(`Org preset backfill: ${names} name(s), ${titles} position(s)`)
  } catch (err) {
    log.warn('Org preset backfill failed (non-fatal):', String(err))
  }
}
