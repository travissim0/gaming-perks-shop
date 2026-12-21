'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import {
  ZONE_SETTINGS,
  ZONE_SETTING_GROUPS,
  parseSettingsResult,
  settingError,
  type ZoneSetting,
  type ZoneSettingsSnapshot,
} from '@/lib/zoneSettings';

interface Props {
  zoneName: string;
  running: boolean;
  canRestart: boolean;
  /** Queue get-settings / set-settings and resolve with the daemon's result text. */
  run: (action: 'settings-get' | 'settings-set', args?: unknown) => Promise<string>;
  restart: () => Promise<void>;
  onClose: () => void;
}

const inputClass = 'w-full p-2 bg-gray-700 border rounded text-white text-sm';

/** Edits the site-editable part of a zone's server.xml ('settings' grant). */
export default function ZoneSettingsModal({ zoneName, running, canRestart, run, restart, onClose }: Props) {
  const [snap, setSnap] = useState<ZoneSettingsSnapshot | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'load' | 'save' | null>('load');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setBusy('load');
    setError('');
    try {
      const res = parseSettingsResult(await run('settings-get'));
      if (!res.ok) throw new Error(res.error);
      setSnap(res);
      setEdits({});
    } catch (e: any) {
      setError(e.message || 'Could not read the settings');
    } finally {
      setBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const edit = (path: string, value: string) =>
    setEdits((prev) => {
      const next = { ...prev, [path]: value };
      if (value === (snap?.values[path] ?? '')) delete next[path];
      return next;
    });

  const changed = ZONE_SETTINGS.filter((s) => s.path in edits);
  const invalid = changed.filter((s) => settingError(s, edits[s.path], snap?.choices));

  const close = () => {
    if (changed.length && !window.confirm('Close without saving your changes?')) return;
    onClose();
  };

  const save = async (thenRestart: boolean) => {
    if (!snap || !changed.length || invalid.length) return;
    if (thenRestart && running && !window.confirm(`Save and restart ${zoneName}?\n\nAnyone playing will be disconnected.`)) return;
    setBusy('save');
    setError('');
    try {
      const res = parseSettingsResult(await run('settings-set', { changes: edits, base: snap.rev }));
      if (!res.ok) throw new Error(res.error);
      if (thenRestart) {
        await restart();
        onClose();
        return;
      }
      toast.success('Saved. The changes load at the next restart.');
      await load();
    } catch (e: any) {
      setError(e.message || 'Save failed');
    } finally {
      setBusy(null);
    }
  };

  const field = (s: ZoneSetting) => {
    const saved = snap!.values[s.path];
    const value = edits[s.path] ?? saved ?? '';
    const dirty = s.path in edits;
    const problem = dirty ? settingError(s, value, snap!.choices) : null;
    const border = problem ? 'border-red-500' : 'border-gray-600';
    const unset = saved === null && !dirty;
    const unsetText = s.default === undefined ? 'Not set' : `Not set (engine uses ${s.default})`;

    let control;
    if (s.type === 'bool' || s.type === 'enum' || s.type === 'cfg' || s.type === 'gametype') {
      const options =
        s.type === 'bool' ? [['true', 'On'], ['false', 'Off']]
        : (s.type === 'enum' ? s.options! : snap!.choices[s.type]).map((o) => [o, o]);
      const known = options.some(([v]) => v === value);
      control = (
        <select id={s.path} value={value} onChange={(e) => edit(s.path, e.target.value)} className={`${inputClass} ${border}`}>
          {!known && <option value={value}>{unset ? unsetText : value || '(empty)'}</option>}
          {options.map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </select>
      );
    } else if (s.type === 'longtext') {
      control = (
        <textarea
          id={s.path} value={value} rows={3} maxLength={s.max}
          onChange={(e) => edit(s.path, e.target.value.replace(/\s*\n\s*/g, ' '))}
          className={`${inputClass} ${border}`}
        />
      );
    } else {
      control = (
        <input
          id={s.path} type="text" value={value} placeholder={unset ? unsetText : undefined}
          inputMode={s.type === 'text' ? 'text' : 'decimal'} maxLength={s.type === 'text' ? s.max : 10}
          onChange={(e) => edit(s.path, e.target.value)}
          className={`${inputClass} ${border}`}
        />
      );
    }
    const range = s.type === 'int' || s.type === 'float' ? `${s.min} to ${s.max}. ` : '';
    return (
      <div key={s.path} className={s.type === 'longtext' ? 'sm:col-span-2' : ''}>
        <label htmlFor={s.path} title={s.path} className="block text-sm font-medium text-gray-300 mb-1">
          {s.label}
          {dirty && <span className="ml-2 text-xs text-amber-300">edited</span>}
        </label>
        {control}
        {problem ? (
          <p className="text-xs text-red-400 mt-1">{problem}</p>
        ) : (
          (range || s.help) && <p className="text-xs text-gray-500 mt-1">{range}{s.help}</p>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div role="dialog" aria-modal="true" aria-label={`Settings for ${zoneName}`} className="bg-gray-900/95 border border-teal-500/20 rounded-2xl shadow-xl max-w-3xl w-full max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between p-6 pb-3">
          <div>
            <h3 className="text-xl font-semibold text-white">⚙️ Settings: {zoneName}</h3>
            <p className="text-sm text-gray-400 mt-1">
              These are saved to the zone&apos;s <code className="text-cyan-400">server.xml</code> and load at the next restart.
            </p>
          </div>
          <button onClick={close} className="text-gray-400 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>

        <div className="px-6 overflow-y-auto flex-1">
          {!snap && busy === 'load' && <div className="text-gray-400 py-10 text-center">Reading the zone&apos;s settings…</div>}
          {snap && ZONE_SETTING_GROUPS.map((g) => {
            const items = ZONE_SETTINGS.filter((s) => s.group === g.id);
            const shown = !g.advanced || open[g.id];
            return (
              <section key={g.id} className="mb-5">
                {g.advanced ? (
                  <button onClick={() => setOpen((p) => ({ ...p, [g.id]: !p[g.id] }))} aria-expanded={!!shown} className="text-sm font-semibold text-teal-300 hover:text-teal-200 mb-2">
                    {shown ? '▾' : '▸'} {g.label} ({items.length})
                  </button>
                ) : (
                  <h4 className="text-sm font-semibold text-teal-300 mb-2">{g.label}</h4>
                )}
                {shown && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{items.map(field)}</div>}
              </section>
            );
          })}
          {snap && (
            <p className="text-xs text-gray-500 mb-4">
              The zone ID, database login, address and port are not shown here. Ask a site admin to change those.
            </p>
          )}
        </div>

        <div className="p-6 pt-3 border-t border-gray-700/60">
          {error && <p role="alert" className="text-sm text-red-400 mb-3">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-sm text-gray-400 mr-auto">
              {busy === 'save' ? 'Saving…' : changed.length ? `${changed.length} unsaved ${changed.length === 1 ? 'change' : 'changes'}` : ''}
            </span>
            <button onClick={load} disabled={!!busy} className="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 text-white rounded-lg">
              Reload
            </button>
            <button onClick={() => save(false)} disabled={!!busy || !changed.length || !!invalid.length} className="px-4 py-2 bg-teal-600 hover:bg-teal-500 disabled:bg-gray-700 disabled:text-gray-400 text-white rounded-lg font-medium">
              Save
            </button>
            {canRestart && (
              <button onClick={() => save(true)} disabled={!!busy || !changed.length || !!invalid.length} className="px-4 py-2 bg-orange-600 hover:bg-orange-500 disabled:bg-gray-700 disabled:text-gray-400 text-white rounded-lg font-medium">
                Save &amp; restart
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
