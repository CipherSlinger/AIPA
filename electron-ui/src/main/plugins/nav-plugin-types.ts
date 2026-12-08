/**
 * Manifest types for nav plugins — AIPA's home-grown plugin format, extended
 * with the fields SAO Utils uses so a SAO extension's `package.json` shape can
 * be read with little or no hand editing.
 *
 * A manifest may declare its display text the legacy AIPA way (`name` /
 * `nameEn`, `description` / `descriptionEn` — plain strings) or the SAO way
 * (`title` and `description` as objects keyed by locale). The parser in
 * `nav-plugin-manifest.ts` normalises both into the same shape: the legacy
 * strings stay populated for every existing consumer, while `titleAll` /
 * `descriptionAll` keep every declared translation for live language
 * switching. `name` and `description` are therefore always strings after
 * parsing — never objects.
 */

/** What an extension is for. The first three mirror SAO Utils' package groups. */
export type NavPluginCategory = 'data' | 'widget' | 'theme' | 'tool' | 'page'

/** Locales a manifest may declare. `zh` stands for Simplified Chinese. */
export type NavPluginLocale = 'en' | 'zh' | 'zh-CN' | 'zh_TW' | 'ja' | 'ko'

/** A display string, or a map from locale key to display string. */
export type NavPluginText = string | Partial<Record<NavPluginLocale, string>>

export interface NavPluginPerson {
  name?: string
  email?: string
  url?: string
}

export interface NavPluginBugs {
  email?: string
  url?: string
}

export interface NavPluginManifest {
  id: string
  /**
   * Primary display name (Simplified Chinese when declared, else English).
   * Always a string after normalisation. Kept for consumers that predate
   * `titleAll` — Calendars, Notes, the permission gate and the plugin URL host
   * all read `id`, not this.
   */
  name: string
  /** English display name. */
  nameEn?: string
  /** Every declared title translation, keyed by locale. */
  titleAll: Record<string, string>
  version?: string
  /**
   * Primary one-line description. Always a string after normalisation; the
   * full set of translations lives in `descriptionAll`.
   */
  description?: string
  /** English description. */
  descriptionEn?: string
  /** Every declared description translation, keyed by locale. */
  descriptionAll: Record<string, string>
  /** Declared category, or one derived from the id prefix. */
  category: NavPluginCategory
  icon?: string // Lucide icon name (e.g. 'Blocks', 'Terminal', 'Gauge', 'Zap') or SVG string
  author?: NavPluginPerson
  homepage?: string
  bugs?: NavPluginBugs
  /** SAO-style engine constraints; accepted and preserved, not enforced. */
  engines?: Record<string, string>
  /** SAO-style resource table; accepted and preserved, not consumed. */
  resources?: unknown[]
  location?: 'top' | 'bottom' // Deprecated: NavRail places all plugins in the top section (Plugin Hub stays at bottom)
  order?: number
  main: string // Main entry point file (e.g. "index.html")
  permissions?: string[]
}

/**
 * A discovered plugin as the list endpoint returns it. `title` / `description`
 * are already resolved for `lang` (the current UI language), while
 * `titleAll` / `descriptionAll` let a surface switch language without another
 * round trip.
 */
export interface NavPlugin {
  manifest: NavPluginManifest
  dirPath: string
  entryPath: string // Absolute path to main html file
  source: 'global' | 'workspace'
  valid: boolean
  error?: string
  /** Category, copied from the manifest for a flat row contract. */
  category: NavPluginCategory
  /** Display name resolved for `lang`; falls back to the primary name. */
  title: string
  /** Description resolved for `lang`; `''` when none is declared. */
  description: string
  /** Every declared title translation (en, zh, zh-CN, zh_TW, ja, ko). */
  titleAll: Record<string, string>
  /** Every declared description translation. */
  descriptionAll: Record<string, string>
  /** UI language `title` / `description` were resolved for: en | zh | ko. */
  lang: string
}

/** Counts of valid plugins per category, as the Plugin Center groups them. */
export interface NavPluginCategoryCounts {
  data: number
  widget: number
  theme: number
  tool: number
  page: number
  total: number
}