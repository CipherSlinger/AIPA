/**
 * Where the pet's four panels live.
 *
 * `true` — the brief, notice log, week review and capture bar are hosted in
 * the pet-menu window. Every main-side entry point (chords, tray rows,
 * attention cards, notice log rows, Settings) routes to that window.
 *
 * `false` — the rollback path: those entry points go back to the standalone
 * windows, exactly as they did before the panels were hosted. The standalone
 * pages, preloads and IPC stay compiled either way; flipping this one line is
 * the whole revert on the main-process side.
 *
 * The menu page carries its own host flags (hostBrief/hostNotices/hostReview/
 * hostCapture). They live with the page because the page owns the slot.
 */
const PANELS_IN_MENU = true

module.exports = { PANELS_IN_MENU }
