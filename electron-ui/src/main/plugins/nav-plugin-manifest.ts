/**
 * Manifest v2: parse and normalise nav plugin manifests.
 *
 * Two formats are accepted side by side:
 *
 *   AIPA legacy   `name` / `nameEn`, `description` / `descriptionEn` (strings)
 *   SAO Utils     `title` / `description` as `{ en, zh, zh_TW, ja, … }` objects
 *                 plus `category`, `author`, `homepage`, `bugs`, `icon`
 *
 * `normalizeManifest` turns either (or a mix) into one shape: legacy string
 * fields stay populated so every existing consumer keeps working, while
 * `titleAll` / `descriptionAll` preserve every declared translation. Category
 * comes from a declared field when it is valid, otherwise from the id — the
 * SAO convention (`com.gpbeta.data.weather`, `*.widget.*`, `*.theme.*`).
 *
 * Everything here is pure: the scanner hands in the parsed JSON, and the
 * functions return a manifest, so a harness can exercise the rules without
 * booting Electron.
 */
import type {
  NavPluginCategory,
  NavPluginLocale,
  NavPluginManifest,
  NavPluginPerson,
  NavPluginBugs,
} from './nav-plugin-types'

const CATEGORIES: readonly NavPluginCategory[] = ['data', 'widget', 'theme', 'tool', 'page']
const CATEGORY_SET = new Set<string>(CATEGORIES)

/** Locale keys a manifest may use, in canonical spelling. */
export const MANIFEST_LOCALES: readonly NavPluginLocale[] = ['en', 'zh', 'zh-CN', 'zh_TW', 'ja', 'ko']
const LOCALE_SET = new Set<string>(MANIFEST_LOCALES)

/** Text maxima, so one absurd manifest cannot bloat every list reply. */
const TITLE_MAX = 200
const DESCRIPTION_MAX = 600
const URL_MAX = 500

/** Normalise a locale key: `zh-cn` / `zh_CN` / `zhHant` → a canonical key. */
export function normalizeLocaleKey(key: string): string {
  const raw = String(key || '').trim()
  if (!raw) return ''
  if (LOCALE_SET.has(raw)) return raw
  const lower = raw.toLowerCase().replace(/-/g, '_')
  if (lower === 'en' || lower.startsWith('en_')) return 'en'
  if (lower === 'ja' || lower.startsWith('ja_')) return 'ja'
  if (lower === 'ko' || lower.startsWith('ko_')) return 'ko'
  if (lower === 'zh' || lower === 'zh_cn' || lower === 'zh_hans' || lower === 'zh_hans_cn') return 'zh'
  if (lower === 'zh_tw' || lower === 'zh_hk' || lower === 'zh_hant' || lower === 'zh_hant_tw') return 'zh_TW'
  return ''
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

/**
 * Read a text field that may be a plain string (legacy) or a locale map
 * (SAO). Unrecognised keys are kept under their trimmed original spelling so
 * a future locale is not silently dropped, but only known keys are used for
 * resolution.
 *
 * `plainKey` is the locale a bare string stands for. The legacy `name` /
 * `description` pair is Chinese-primary, while `nameEn` / `descriptionEn` is
 * English — passing the wrong key would let the English string overwrite the
 * Chinese one in the merged map.
 */
function readTextAll(value: unknown, max: number, plainKey: 'zh' | 'en' = 'zh'): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof value === 'string') {
    const text = cleanText(value, max)
    if (text) out[plainKey] = text
    return out
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const text = cleanText(raw, max)
    if (!text) continue
    const canonical = normalizeLocaleKey(key)
    out[canonical || key.trim()] = text
  }
  return out
}

/** Merge maps left-to-right; a later non-empty string wins per key. */
function mergeTextAll(...maps: Array<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const map of maps) {
    for (const [key, text] of Object.entries(map)) {
      if (text) out[key] = text
    }
  }
  return out
}

/** Primary text: Simplified Chinese first (AIPA's historical primary), else English, else any. */
function primaryText(all: Record<string, string>): string {
  return all.zh || all.en || all.zh_TW || all.ja || all.ko || Object.values(all)[0] || ''
}

/**
 * The set of locale keys to try, best first. Simplified Chinese readers get
 * `zh` / `zh-CN`; Traditional Chinese readers prefer `zh_TW` and fall back to
 * Simplified; Japanese falls back to English (per product rule), and an
 * unknown language falls back to English. English itself is the last resort
 * for the zh and ko readers too.
 */
function localeChain(lang: string): string[] {
  const normalized = String(lang || '').trim().toLowerCase().replace(/_/g, '-')
  if (normalized.startsWith('zh')) {
    if (normalized.includes('tw') || normalized.includes('hk') || normalized.includes('hant')) {
      return ['zh_TW', 'zh-CN', 'zh', 'en']
    }
    return ['zh-CN', 'zh', 'zh_TW', 'en']
  }
  if (normalized.startsWith('ko')) return ['ko', 'en']
  if (normalized.startsWith('ja')) return ['ja', 'en']
  // An unknown language is English-first; the last-resort `primaryText` below
  // still finds a translation when the manifest has no English at all.
  return ['en', 'zh-CN', 'zh', 'zh_TW']
}

/** Resolve one text map against a UI language. */
function resolveText(all: Record<string, string>, lang: string): string {
  for (const key of localeChain(lang)) {
    const text = all[key]
    if (text) return text
  }
  return primaryText(all)
}

/**
 * Resolve a normalised manifest's display name and description for a UI
 * language. The same rules apply to both: exact locale, then `zh` / `en`
 * fallbacks, then the primary string. Never throws and never returns an
 * object — a caller can print the result directly.
 */
export function localizedManifest(
  manifest: Pick<NavPluginManifest, 'name' | 'description' | 'titleAll' | 'descriptionAll'>,
  lang: string,
): { name: string; description: string } {
  const titleAll = manifest.titleAll || {}
  const descriptionAll = manifest.descriptionAll || {}
  const name = resolveText(titleAll, lang) || manifest.name || ''
  const description = resolveText(descriptionAll, lang) || manifest.description || ''
  return { name, description }
}

/**
 * Category from a declared field first, then from the id. `com.gpbeta.data.*`
 * is a data source, `*.widget.*` a widget, `*.theme.*` a theme; everything
 * else is a tool. The id is split on the usual separators, and the *first*
 * matching token wins so `com.example.data.theme` stays a data source.
 */
export function deriveCategory(declared: unknown, id: string): NavPluginCategory {
  if (typeof declared === 'string') {
    const value = declared.trim().toLowerCase()
    if (CATEGORY_SET.has(value)) return value as NavPluginCategory
    // SAO's resource `catalog` uses the same vocabulary; accept the common
    // aliases so a copy-pasted value does not silently become a tool.
    if (value === 'datasource' || value === 'source') return 'data'
    if (value === 'app' || value === 'utility') return 'tool'
    if (value === 'panel') return 'page'
  }
  const tokens = String(id || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  for (const token of tokens) {
    if (CATEGORY_SET.has(token)) return token as NavPluginCategory
  }
  return 'tool'
}

function readPerson(value: unknown): NavPluginPerson | undefined {
  if (typeof value === 'string') {
    const name = cleanText(value, TITLE_MAX)
    return name ? { name } : undefined
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const person: NavPluginPerson = {}
  const name = cleanText(raw.name, TITLE_MAX)
  const email = cleanText(raw.email, TITLE_MAX)
  const url = cleanText(raw.url, URL_MAX)
  if (name) person.name = name
  if (email) person.email = email
  if (url) person.url = url
  return Object.keys(person).length ? person : undefined
}

function readBugs(value: unknown): NavPluginBugs | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const bugs: NavPluginBugs = {}
  const email = cleanText(raw.email, TITLE_MAX)
  const url = cleanText(raw.url, URL_MAX)
  if (email) bugs.email = email
  if (url) bugs.url = url
  return Object.keys(bugs).length ? bugs : undefined
}

/**
 * Turn parsed JSON into the normalised manifest. Returns the manifest and, when
 * it is unusable, a reason the scanner reports on the row.
 *
 * A manifest needs an id and *some* display text. A SAO package has `title`
 * and no id; the scanner passes the folder name as `id`, which mirrors how the
 * rest of the app already treats the folder as the fallback identity.
 */
export function normalizeManifest(raw: unknown, fallbackId = ''): {
  manifest: NavPluginManifest
  error?: string
} {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}

  const declaredId = cleanText(input.id, TITLE_MAX)
  const id = declaredId || cleanText(fallbackId, TITLE_MAX)

  // SAO Utils uses `name` for the reverse-domain package id and `title` for
  // display text. When a `title` exists, a `name` that is not an explicit
  // AIPA id is therefore the *id*, not a Chinese display name — reading it as
  // one would show `com.gpbeta.data.weather` everywhere.
  const hasTitleObject = !!input.title && typeof input.title === 'object'
  const nameIsSaOId = hasTitleObject && typeof input.name === 'string' &&
    (/^[A-Za-z][\w-]*(?:\.[\w-]+)+$/.test(input.name.trim()) || input.name.trim() === id)
  const legacyName = nameIsSaOId ? undefined : input.name

  // Names: legacy fields are merged with the SAO-style objects. `name` is the
  // Chinese/primary string and `nameEn` the English one, which is exactly what
  // every pre-v2 consumer expects. A declared `title` map is merged last so an
  // explicit translation wins over the legacy pseudo-locale.
  const titleAll = mergeTextAll(
    readTextAll(legacyName, TITLE_MAX, 'zh'),
    readTextAll(input.nameEn, TITLE_MAX, 'en'),
    readTextAll(input.title, TITLE_MAX, 'en'),
  )
  const name = primaryText(titleAll)
  const nameEn = titleAll.en || name

  // A string `description` is Chinese in an AIPA manifest and English when the
  // manifest is SAO-shaped (`title` object + package id); a locale object is
  // read key by key either way.
  const descriptionPlainKey = nameIsSaOId ? 'en' : 'zh'
  const descriptionAll = mergeTextAll(
    readTextAll(input.description, DESCRIPTION_MAX, descriptionPlainKey),
    readTextAll(input.descriptionEn, DESCRIPTION_MAX, 'en'),
  )
  const description = primaryText(descriptionAll)

  const main = cleanText(input.main, TITLE_MAX) || 'index.html'
  const version = cleanText(input.version, 40) || undefined
  const icon = cleanText(input.icon, TITLE_MAX) || undefined
  const homepage = cleanText(input.homepage, URL_MAX) || undefined

  const permissions = Array.isArray(input.permissions)
    ? input.permissions.filter((p): p is string => typeof p === 'string' && !!p.trim()).map(p => p.trim())
    : undefined

  const orderValue = Number(input.order)
  // `title` fails to parse only when there is no usable display text at all;
  // a legacy manifest always has `name`, so nothing that worked before stops.
  const idError = !id ? 'Manifest missing "id"' : ''
  const titleError = !Object.keys(titleAll).length ? 'Manifest missing "name" or "title"' : ''
  const manifest: NavPluginManifest = {
    id,
    name: name || id,
    nameEn,
    titleAll,
    version,
    description: description || undefined,
    descriptionEn: descriptionAll.en || undefined,
    descriptionAll,
    category: deriveCategory(input.category, id),
    icon,
    author: readPerson(input.author),
    homepage,
    bugs: readBugs(input.bugs),
    engines: input.engines && typeof input.engines === 'object' && !Array.isArray(input.engines)
      ? Object.fromEntries(
          Object.entries(input.engines as Record<string, unknown>)
            .filter(([, v]) => typeof v === 'string')
            .map(([k, v]) => [k, String(v)]),
        )
      : undefined,
    resources: Array.isArray(input.resources) ? input.resources : undefined,
    location: input.location === 'top' || input.location === 'bottom' ? input.location : undefined,
    order: Number.isFinite(orderValue) ? orderValue : undefined,
    main,
    permissions,
  }

  const error = idError || titleError
  return error ? { manifest, error } : { manifest }
}