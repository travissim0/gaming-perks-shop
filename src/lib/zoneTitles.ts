// Live population (/api/server-status) is keyed by the in-game zone TITLE, but
// every zone-control surface (admin console, /test-zone) keys rows by the
// zone-daemon TAG (= the screen name, see scripts/zone-daemon/*.conf).
//
// Titles track a zone's <zoneName>/active map, so update these when a zone's
// map or name changes. Keep this list as the single source of truth - it is
// shared by /admin/zones and /api/user-zone-control.
export const ZONE_TITLE_TO_TAG: Readonly<Record<string, string>> = {
  'Sports - Soccer Brawl': 'sb',
  "KOTH - Chambert's Tournament": 'ct',
  'SKX - Triple Threat': 'tt',
  'SK - Minimaps': 'minimaps',
  'USL - KS10': 'usl',
  'USL - Megamaps': 'usl2',
  'Eol - Pioneer Station (Bots)': 'eol',
  'Cosmic Rift - Rogue Trader': 'cr-rt',
  'CTF - Mini': 'ctfmini',
  'CTF - Twin Peaks 2.0': 'ctf',
  'CTF:X Halloween Edition w/ Bots': 'ctfx',
  'The Arena (bots)': 'arenabots',
  'CTF - Twin Peaks Pub': 'tppub',
  'CTF - Tethys City': 'tethys',
  // The Pub borrows zoneid 151, whose game-DB row is still named "CTF - Combined"; the zone list may report that.
  'CTF - Combined': 'tppub',
  'CA - Quarantine (Bots)': 'qca',
};

/** Zone tag for a live population title, or undefined if unmapped. */
export function tagForZoneTitle(title: string): string | undefined {
  return ZONE_TITLE_TO_TAG[title];
}

/**
 * { tag: playerCount } from an /api/server-status zones array.
 *
 * `known` is the per-tag view from getZoneOverview(): the daemon reports each
 * zone's current in-game name, so a zone renamed on the settings page keeps its
 * player count without an edit to the list above.
 */
export function playerCountsByTag(
  zones: Array<{ title?: string; playerCount?: number }> | undefined,
  known: Record<string, { title?: string | null; status?: string }> = {}
): Record<string, number> {
  const live: Record<string, string> = {};
  for (const [tag, z] of Object.entries(known)) {
    if (z.title && z.status === 'RUNNING') live[z.title.slice(0, 31)] = tag; // the zone list cuts names at 31
  }
  const counts: Record<string, number> = {};
  for (const zone of zones || []) {
    const tag = zone.title ? live[zone.title] || tagForZoneTitle(zone.title) : undefined;
    if (tag) counts[tag] = zone.playerCount || 0;
  }
  return counts;
}
