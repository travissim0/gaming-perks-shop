import schema from '../../scripts/zone-daemon/zone-settings.schema.json';

// The server.xml settings a 'settings' grant covers. The list lives in one file,
// scripts/zone-daemon/zone-settings.schema.json, which the game server's
// zone-settings.py enforces too - that copy is the trust boundary, this one gives
// quick, readable errors. The DB login, zone id, ports and file locations are
// deliberately not in it.
//
// This file is imported by client components, so keep it free of server-only imports.

export type SettingType =
  | 'text' | 'longtext' | 'bool' | 'int' | 'float' | 'enum'
  | 'cfg' //      a .cfg file in the zone's assets folder (choices come from the zone)
  | 'gametype'; // a type declared in the zone's scripts.xml (choices come from the zone)

export interface ZoneSetting {
  path: string;
  group: string;
  label: string;
  type: SettingType;
  help?: string;
  min?: number;
  max?: number;
  options?: string[];
  /** What the engine uses when server.xml does not mention the setting. */
  default?: string;
}

export interface ZoneSettingGroup {
  id: string;
  label: string;
  /** Collapsed until opened. */
  advanced?: boolean;
}

/** What zone-settings.py prints for `get`. */
export interface ZoneSettingsSnapshot {
  ok: true;
  rev: string;
  /** null = not in this zone's server.xml. */
  values: Record<string, string | null>;
  choices: { cfg: string[]; gametype: string[] };
}

export const ZONE_SETTING_GROUPS = schema.groups as ZoneSettingGroup[];
export const ZONE_SETTINGS = schema.settings as ZoneSetting[];
const BY_PATH = new Map(ZONE_SETTINGS.map((s) => [s.path, s]));

/** Error text for one value, or null if it is fine. Mirrors check() in zone-settings.py. */
export function settingError(s: ZoneSetting, value: string, choices?: ZoneSettingsSnapshot['choices']): string | null {
  switch (s.type) {
    case 'text':
    case 'longtext':
      if (!/^[\x20-\x7e]*$/.test(value)) return 'Plain keyboard characters on one line only';
      if (value !== value.trim()) return 'Remove the spaces at the start or end';
      if (value.length < (s.min ?? 0)) return `At least ${s.min} characters`;
      if (value.length > s.max!) return `At most ${s.max} characters (it is ${value.length})`;
      return null;
    case 'bool':
      return value === 'true' || value === 'false' ? null : 'Must be on or off';
    case 'int':
    case 'float': {
      const ok = s.type === 'int' ? /^[0-9]{1,6}$/ : /^[0-9]{1,6}(\.[0-9]{1,3})?$/;
      if (!ok.test(value)) return s.type === 'int' ? 'Must be a whole number' : 'Must be a number';
      return Number(value) < s.min! || Number(value) > s.max! ? `Must be between ${s.min} and ${s.max}` : null;
    }
    case 'enum':
      return s.options!.includes(value) ? null : `Must be one of ${s.options!.join(', ')}`;
    case 'cfg':
    case 'gametype':
      if (choices && !choices[s.type].includes(value)) return `Not in this zone's ${s.type === 'cfg' ? 'assets folder' : 'scripts.xml'}`;
      return s.type === 'cfg' && value.length > 24 ? 'File name must be 24 characters or fewer' : null;
  }
}

/** Check a set-settings request body. Returns an error string, or null. */
export function validateSettingChanges(changes: unknown): string | null {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return 'args.changes must be an object';
  const entries = Object.entries(changes);
  if (entries.length === 0) return 'No changes given';
  for (const [path, value] of entries) {
    const s = BY_PATH.get(path);
    if (!s) return `${path} cannot be changed from the site`;
    if (typeof value !== 'string') return `${s.label}: value must be text`;
    const error = settingError(s, value);
    if (error) return `${s.label}: ${error}`;
  }
  return null;
}

/** The JSON line zone-settings.py printed, out of a command's result_message ("Zone x get-settings completed. {...}"). */
export function parseSettingsResult(message: string): any {
  for (const line of message.split('\n')) {
    const at = line.indexOf('{"ok":');
    if (at < 0) continue;
    try {
      return JSON.parse(line.slice(at));
    } catch {
      // keep looking
    }
  }
  return { ok: false, error: message.trim() || 'No answer from the game server' };
}
