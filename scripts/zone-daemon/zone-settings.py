#!/usr/bin/env python3
"""zone-settings.py - read / change the site-editable settings in a zone's server.xml.

Called by zone-daemon.sh for the website's 'settings' grant:
    zone-settings.py get <zone_dir>              -> one line of JSON: current values
    zone-settings.py set <zone_dir> < args.json  -> {"changes": {path: value}, "base": "<rev>"}

This is the trust boundary, so it does not rely on the site's own checks:
  * only paths listed in zone-settings.schema.json (next to this script) can be read or
    written; the DB password, zone id, ports and file locations are not in that list;
  * the edit replaces just the value="..." text, so comments and layout survive, and the
    result is re-parsed and compared with the original: if anything other than the
    requested paths differs, nothing is written;
  * "base" is the rev from the last get. If the values changed since, the save is refused.
The old file is kept in <zone_dir>/settings-backups/ (newest 20).
"""
import hashlib, json, os, re, shutil, sys, time
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape, unescape

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMA = os.path.join(HERE, 'zone-settings.schema.json')
KEEP_BACKUPS = 20
QUOTES = {'"': '&quot;'}
UNQUOTES = {'&quot;': '"', '&apos;': "'"}


class Refuse(Exception):
    pass


def out(obj, code=0):
    print(json.dumps(obj, separators=(',', ':')))
    sys.exit(code)


# ---- reading -----------------------------------------------------------------
def tree_values(text):
    """{'a[1]/b[1]': value-or-None} for every element: the full content, for comparison."""
    vals = {}

    def walk(node, prefix):
        seen = {}
        for child in node:
            if not isinstance(child.tag, str):
                continue
            seen[child.tag] = seen.get(child.tag, 0) + 1
            key = f'{prefix}{child.tag}[{seen[child.tag]}]'
            vals[key] = tuple(sorted(child.attrib.items()))
            walk(child, key + '/')
    walk(ET.fromstring(text), '')
    return vals


def key_of(path):
    """The engine always takes the first element of a name, so 'a/b' means a[1]/b[1]."""
    return '/'.join(f'{p}[1]' for p in path.split('/'))


TOKEN = re.compile(r'<!--.*?-->|<\?.*?\?>|<!\[CDATA\[.*?\]\]>|<!DOCTYPE[^>]*>|'
                   r'<(?P<close>/)?(?P<name>[A-Za-z_][\w.-]*)(?P<attrs>(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|\'[^\']*\'))*)\s*(?P<self>/)?>',
                   re.S)
VALUE = re.compile(r'(?<=\s)value\s*=\s*(?:"(?P<d>[^"]*)"|\'(?P<s>[^\']*)\')')


def scan(text):
    """Element positions: key -> {'value': (start, end) or None, 'open_end', 'close', 'self'}."""
    found, stack = {}, []
    for m in TOKEN.finditer(text):
        name = m.group('name')
        if not name:
            continue
        if m.group('close'):
            if not stack or stack[-1]['name'] != name:
                raise Refuse('server.xml has mismatched tags')
            frame = stack.pop()
            if frame['key'] is not None:
                found[frame['key']]['close'] = m.start()
            continue
        if stack:
            counts = stack[-1]['counts']
            counts[name] = counts.get(name, 0) + 1
            parent = stack[-1]['key']
            key = f'{parent}/{name}[{counts[name]}]' if parent else f'{name}[{counts[name]}]'
            v = VALUE.search(m.group('attrs') or '')
            span = None
            if v:
                g = 'd' if v.group('d') is not None else 's'
                span = (m.start('attrs') + v.start(g), m.start('attrs') + v.end(g), v.group(g))
            found[key] = {'value': span, 'start': m.start(), 'end': m.end(), 'self': bool(m.group('self')), 'close': None}
        else:
            key = None
        if not m.group('self'):
            stack.append({'name': name, 'key': key, 'counts': {}})
    if stack:
        raise Refuse('server.xml has unclosed tags')
    return found


def load(zone_dir):
    path = os.path.join(zone_dir, 'server.xml')
    with open(path, 'rb') as f:
        raw = f.read()
    try:
        text = raw.decode('utf-8')
        tree = tree_values(text.lstrip('\ufeff'))
    except (UnicodeDecodeError, ET.ParseError) as e:
        raise Refuse(f'server.xml could not be read as XML: {e}')
    return path, raw, text, tree


def current(schema, tree):
    vals = {}
    for s in schema['settings']:
        attrs = tree.get(key_of(s['path']))
        vals[s['path']] = None if attrs is None else dict(attrs).get('value', '')
    return vals


def rev_of(vals):
    # A hash of the exposed values only. Hashing the whole file would hand out a way to
    # test guesses at the DB password that is in it.
    return hashlib.sha256(json.dumps(vals, sort_keys=True).encode()).hexdigest()[:16]


def choices(zone_dir):
    assets, cfgs, types = os.path.join(zone_dir, 'assets'), [], []
    if os.path.isdir(assets):
        cfgs = sorted(f for f in os.listdir(assets) if f.lower().endswith('.cfg'))
    try:
        root = ET.parse(os.path.join(zone_dir, 'scripts.xml')).getroot()
        types = sorted({t.get('value') for t in root.iter('type') if t.get('value')})
    except (OSError, ET.ParseError):
        pass
    return {'cfg': cfgs, 'gametype': types}


# ---- checking ----------------------------------------------------------------
def check(s, value, opts):
    if not isinstance(value, str):
        raise Refuse(f"{s['label']}: value must be text")
    t = s['type']
    if t in ('text', 'longtext'):
        if not re.fullmatch(r'[\x20-\x7e]*', value):
            raise Refuse(f"{s['label']}: plain keyboard characters on one line only")
        if value != value.strip():
            raise Refuse(f"{s['label']}: remove the spaces at the start or end")
        if not s.get('min', 0) <= len(value) <= s['max']:
            raise Refuse(f"{s['label']}: must be {s.get('min', 0)}-{s['max']} characters (it is {len(value)})")
    elif t == 'bool':
        if value not in ('true', 'false'):
            raise Refuse(f"{s['label']}: must be true or false")
    elif t in ('int', 'float'):
        if not re.fullmatch(r'[0-9]{1,6}' if t == 'int' else r'[0-9]{1,6}(\.[0-9]{1,3})?', value):
            raise Refuse(f"{s['label']}: must be a {'whole ' if t == 'int' else ''}number")
        if not s['min'] <= float(value) <= s['max']:
            raise Refuse(f"{s['label']}: must be between {s['min']} and {s['max']}")
    elif t == 'enum':
        if value not in s['options']:
            raise Refuse(f"{s['label']}: must be one of {', '.join(s['options'])}")
    elif t in ('cfg', 'gametype'):
        if value not in opts[t]:
            where = 'the assets folder' if t == 'cfg' else 'scripts.xml'
            raise Refuse(f"{s['label']}: '{value}' is not in {where}")
        if t == 'cfg' and len(value) > 24:   # SC_Login writes it into a 24-byte field
            raise Refuse(f"{s['label']}: file name must be 24 characters or fewer")
    else:
        raise Refuse(f"{s['label']}: unknown type {t}")


# ---- writing -----------------------------------------------------------------
def with_value(text, path, value):
    """Return text with path's value set, adding the element (and parents) if missing."""
    quoted = escape(value, QUOTES)
    found = scan(text)
    el = found.get(key_of(path))
    if el:
        if el['value']:
            a, b, _ = el['value']
            return text[:a] + quoted + text[b:]
        at = el['start'] + 1 + len(path.split('/')[-1])
        return f'{text[:at]} value="{quoted}"{text[at:]}'
    parts, depth = path.split('/'), 0
    while depth < len(parts) - 1 and key_of('/'.join(parts[:depth + 1])) in found:
        depth += 1
    if depth == 0:
        raise Refuse(f'server.xml has no <{parts[0]}> section')
    parent = found[key_of('/'.join(parts[:depth]))]
    nl = '\r\n' if '\r\n' in text else '\n'
    pad = '\t' * (depth + 1)
    new = f'<{parts[-1]} value="{quoted}" />'
    for name in reversed(parts[depth:-1]):
        new = f'<{name}>{new}</{name}>'
    if parent['self']:   # <routing /> -> <routing>...</routing>
        name = parts[depth - 1]
        head = re.sub(r'\s*/>$', '>', text[parent['start']:parent['end']])
        return f"{text[:parent['start']]}{head}{nl}{pad}{new}{nl}{pad[:-1]}</{name}>{text[parent['end']:]}"
    at = parent['close']
    line = text.rfind('\n', 0, at) + 1
    if text[line:at].strip() == '':
        return f'{text[:line]}{pad}{new}{nl}{text[line:]}'
    return text[:at] + new + text[at:]


def verify(before, after, changes):
    """Everything except the requested values must be exactly as it was."""
    wanted = {key_of(p): v for p, v in changes.items()}
    parents = {k.rsplit('/', n)[0] for k in wanted for n in range(1, k.count('/') + 1)}
    for k in set(before) | set(after):
        if k in wanted:
            if dict(after.get(k, ())).get('value') != wanted[k]:
                raise Refuse(f'edit check failed for {k}')
            rest = lambda t: [x for x in t.get(k, ()) if x[0] != 'value']
            if rest(before) != rest(after):
                raise Refuse(f'edit check failed for {k}')
        elif before.get(k) != after.get(k) and not (k in parents and k not in before and after[k] == ()):
            raise Refuse(f'edit would also change {k.replace("[1]", "")}; nothing was written')


def backup(zone_dir, path):
    d = os.path.join(zone_dir, 'settings-backups')
    os.makedirs(d, mode=0o700, exist_ok=True)
    name = time.strftime('server.xml.%Y%m%d-%H%M%S', time.gmtime())
    n, dest = 1, os.path.join(d, name)
    while os.path.exists(dest):
        n += 1
        dest = os.path.join(d, f'{name}-{n}')
    shutil.copy2(path, dest)
    old = sorted((f for f in os.listdir(d) if re.fullmatch(r'server\.xml\.\d{8}-\d{6}(-\d+)?', f)), reverse=True)
    for f in old[KEEP_BACKUPS:]:
        os.remove(os.path.join(d, f))
    return os.path.basename(dest)


def do_get(schema, zone_dir):
    _, _, _, tree = load(zone_dir)
    vals = current(schema, tree)
    out({'ok': True, 'rev': rev_of(vals), 'values': vals, 'choices': choices(zone_dir)})


def do_set(schema, zone_dir):
    try:
        args = json.load(sys.stdin)
    except ValueError:
        raise Refuse('bad request')
    changes = args.get('changes') if isinstance(args, dict) else None
    if not isinstance(changes, dict) or not changes:
        raise Refuse('no changes given')
    by_path = {s['path']: s for s in schema['settings']}
    path, raw, text, tree = load(zone_dir)
    vals = current(schema, tree)
    if args.get('base') != rev_of(vals):
        raise Refuse('the settings changed since you opened them - reload and try again')
    opts = choices(zone_dir)
    for p, v in changes.items():
        if p not in by_path:
            raise Refuse(f'{p} cannot be changed from the site')
        check(by_path[p], v, opts)
    changes = {p: v for p, v in changes.items() if vals[p] != v}
    if not changes:
        out({'ok': True, 'rev': rev_of(vals), 'changed': []})
    new = text
    for p, v in changes.items():
        new = with_value(new, p, v)
    after = tree_values(new.lstrip('\ufeff'))
    verify(tree, after, changes)
    saved = backup(zone_dir, path)
    tmp = path + '.site-tmp'
    with open(tmp, 'wb') as f:
        f.write(new.encode('utf-8'))
        f.flush()
        os.fsync(f.fileno())
    shutil.copymode(path, tmp)
    os.replace(tmp, path)
    out({'ok': True, 'rev': rev_of(current(schema, after)), 'backup': saved,
         'changed': [{'path': p, 'from': vals[p], 'to': v} for p, v in changes.items()]})


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in ('get', 'set'):
        out({'ok': False, 'error': 'usage: zone-settings.py get|set <zone_dir>'}, 2)
    try:
        with open(SCHEMA, encoding='utf-8') as f:
            schema = json.load(f)
        (do_get if sys.argv[1] == 'get' else do_set)(schema, sys.argv[2])
    except Refuse as e:
        out({'ok': False, 'error': str(e)}, 1)
    except (OSError, ET.ParseError) as e:
        out({'ok': False, 'error': f'{type(e).__name__}: {e}'}, 1)


if __name__ == '__main__':
    main()
