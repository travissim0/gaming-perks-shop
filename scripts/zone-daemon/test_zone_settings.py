#!/usr/bin/env python3
"""Tests for zone-settings.py.   python3 scripts/zone-daemon/test_zone_settings.py"""
import json, os, re, subprocess, sys, tempfile, unittest
import xml.etree.ElementTree as ET

HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'zone-settings.py')
XML = '''<!-- Main configuration file -->
<xml>
	<server>
		<zoneConfig value="a.cfg" />
		<!-- <zoneName value="decoy" /> -->
		<gameType value="GameType_A" />
		<zoneName value="CTF - Tethys City" />
		<zoneDescription value="Tom &amp; &quot;Jerry&quot;" />
		<bindPort value="9124" />
		<managerPassword value="mgr-secret" />
		<maxPlayers value="5000" />   <!-- keep me -->
	</server>
	<server><zoneName value="second block" /></server>
	<database>
		<zoneid value="77" />
		<password value="db-secret" />
	</database>
	<modules>
		<ctftactics value="true" />
	</modules>
	<arena>
		<persistentArena value="false" />
		<routing />
	</arena>
</xml>
'''


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.z = os.path.join(self.tmp.name, 'My Zone')
        os.makedirs(os.path.join(self.z, 'assets'))
        for f in ('a.cfg', 'b.cfg', 'a-name-longer-than-24-chars.cfg', 'map.lvl'):
            open(os.path.join(self.z, 'assets', f), 'w').close()
        with open(os.path.join(self.z, 'scripts.xml'), 'w') as f:
            f.write('<xml><scripts><type value="GameType_A"/><type value="GameType_B"/></scripts></xml>')
        self.write(XML)

    def tearDown(self):
        self.tmp.cleanup()

    @property
    def path(self):
        return os.path.join(self.z, 'server.xml')

    def write(self, text):
        with open(self.path, 'wb') as f:
            f.write(text.encode())

    def read(self):
        with open(self.path, 'rb') as f:
            return f.read().decode()

    def run_helper(self, mode, stdin=''):
        r = subprocess.run([sys.executable, HELPER, mode, self.z], input=stdin, capture_output=True, text=True)
        self.assertEqual(r.stderr, '')
        self.assertEqual(r.stdout.count('\n'), 1)
        return json.loads(r.stdout), r

    def get(self):
        d, _ = self.run_helper('get')
        self.assertTrue(d['ok'], d)
        return d

    def set(self, changes, base=None):
        return self.run_helper('set', json.dumps({'changes': changes, 'base': base or self.get()['rev']}))[0]

    def refused(self, changes, contains, base=None):
        before = self.read()
        d = self.set(changes, base)
        self.assertFalse(d['ok'], d)
        self.assertIn(contains, d['error'])
        self.assertEqual(self.read(), before)
        self.assertFalse(os.path.exists(os.path.join(self.z, 'settings-backups')))


class Get(Base):
    def test_values_choices_and_no_secrets(self):
        d, r = self.run_helper('get')
        self.assertEqual(d['values']['server/zoneName'], 'CTF - Tethys City')      # not the decoy, not block 2
        self.assertEqual(d['values']['server/zoneDescription'], 'Tom & "Jerry"')
        self.assertIsNone(d['values']['server/BotCounting'])
        self.assertEqual(d['choices']['gametype'], ['GameType_A', 'GameType_B'])
        self.assertIn('b.cfg', d['choices']['cfg'])
        for secret in ('db-secret', 'mgr-secret', '9124', '77'):
            self.assertNotIn(secret, r.stdout)

    def test_rev_does_not_depend_on_secrets(self):
        a = self.get()['rev']
        self.write(XML.replace('db-secret', 'other'))
        self.assertEqual(self.get()['rev'], a)


class Set(Base):
    def test_only_the_value_text_changes(self):
        d = self.set({'server/zoneName': 'New Name', 'server/maxPlayers': '4800'})
        self.assertTrue(d['ok'], d)
        self.assertEqual(self.read(), XML.replace('"CTF - Tethys City"', '"New Name"').replace('"5000"', '"4800"'))
        self.assertEqual({c['path']: (c['from'], c['to']) for c in d['changed']},
                         {'server/zoneName': ('CTF - Tethys City', 'New Name'), 'server/maxPlayers': ('5000', '4800')})
        with open(os.path.join(self.z, 'settings-backups', d['backup'])) as f:
            self.assertEqual(f.read(), XML)
        self.assertEqual(self.get()['rev'], d['rev'])

    def test_crlf_is_kept(self):
        self.write(XML.replace('\n', '\r\n'))
        self.assertTrue(self.set({'server/BotCounting': 'true', 'server/zoneName': 'New'})['ok'])
        t = self.read()
        self.assertEqual(t.count('\n'), t.count('\r\n'))
        self.assertEqual(self.get()['values']['server/BotCounting'], 'true')

    def test_quotes_and_markup_stay_text(self):
        evil = '"/><managerPassword value="x"/><a b="&amp;<!--'
        self.assertTrue(self.set({'server/zoneDescription': evil})['ok'])
        self.assertEqual(self.get()['values']['server/zoneDescription'], evil)
        root = ET.fromstring(self.read())
        self.assertEqual([e.get('value') for e in root.iter('managerPassword')], ['mgr-secret'])
        self.assertEqual([e.get('value') for e in root.iter('password')], ['db-secret'])
        self.assertTrue(self.set({'server/zoneDescription': 'plain again'})['ok'])
        self.assertEqual(self.read(), XML.replace('Tom &amp; &quot;Jerry&quot;', 'plain again'))

    def test_missing_elements_are_added(self):
        ch = {'server/BotCounting': 'true', 'modules/ctftacticsSettings/skill': 'ace', 'modules/ctftacticsSettings/dodge': 'false',
              'modules/botThrottle/seekEvalMs': '200', 'arena/routing/routeRange': '700', 'arena/routing/routeRadarRange': '1000'}
        d = self.set(ch)
        self.assertTrue(d['ok'], d)
        vals = self.get()['values']
        for p, v in ch.items():
            self.assertEqual(vals[p], v)
        root = ET.fromstring(self.read())
        self.assertEqual(len(root.findall('modules/ctftacticsSettings')), 1)
        self.assertEqual(len(root.findall('arena/routing')), 1)
        self.assertIn('<!-- keep me -->', self.read())
        self.assertIn('<!-- <zoneName value="decoy" /> -->', self.read())

    def test_no_change_writes_nothing(self):
        self.assertEqual(self.set({'server/maxPlayers': '5000'})['changed'], [])
        self.assertEqual(self.read(), XML)
        self.assertFalse(os.path.exists(os.path.join(self.z, 'settings-backups')))

    def test_empty_element_gets_a_value(self):
        self.write(XML.replace('<maxPlayers value="5000" />', '<maxPlayers/>'))
        self.assertTrue(self.set({'server/maxPlayers': '300'})['ok'])
        self.assertEqual(self.get()['values']['server/maxPlayers'], '300')

    def test_backups_are_pruned(self):
        for i in range(24):
            self.assertTrue(self.set({'server/maxPlayers': str(1000 + i)})['ok'])
        self.assertEqual(len(os.listdir(os.path.join(self.z, 'settings-backups'))), 20)

    @unittest.skipIf(os.name == 'nt', 'POSIX modes')
    def test_file_mode_is_kept(self):
        os.chmod(self.path, 0o640)
        self.assertTrue(self.set({'server/maxPlayers': '300'})['ok'])
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o640)


class Refusals(Base):
    def test_unlisted_paths(self):
        for p in ('database/password', 'database/zoneid', 'database/ip', 'server/bindPort', 'server/bindIP', 'server/managerPassword',
                  'assets/location', 'server/updateGlobalNws', 'server/copyServerFrom', 'modules/botactionsConfig', '../x', 'server/nope', ''):
            self.refused({p: '1'}, 'cannot be changed from the site')

    def test_one_bad_value_blocks_the_whole_save(self):
        self.refused({'server/zoneName': 'Fine Name', 'server/maxPlayers': '99999'}, 'between')

    def test_bad_values(self):
        for p, v, msg in (('server/zoneName', 'x' * 32, '3-31'), ('server/zoneName', 'ab', '3-31'), ('server/zoneName', 'caf\u00e9 zone', 'plain keyboard'),
                          ('server/zoneName', 'two\nlines', 'plain keyboard'), ('server/zoneName', ' padded', 'spaces'), ('server/maxPlayers', '-5', 'whole'),
                          ('server/maxPlayers', '1e3', 'whole'), ('server/maxPlayers', '4800 ', 'whole'), ('server/BotCounting', 'True', 'true or false'),
                          ('modules/ctftacticsSettings/skill', 'god', 'one of'), ('server/zoneConfig', '../a.cfg', 'not in'), ('server/zoneConfig', 'map.lvl', 'not in'),
                          ('server/zoneConfig', 'a-name-longer-than-24-chars.cfg', '24'), ('server/gameType', 'GameType_Z', 'not in'),
                          ('arena/maxPacketLoss', 'nan', 'number'), ('server/maxPlayers', 4800, 'text'), ('server/maxPlayers', '\u0665\u0660\u0660', 'whole')):
            self.refused({p: v}, msg)

    def test_stale_page(self):
        base = self.get()['rev']
        self.write(XML.replace('"5000"', '"4900"'))
        self.refused({'server/maxPlayers': '4800'}, 'reload', base)
        self.refused({'server/maxPlayers': '4800'}, 'reload', 'x')

    def test_broken_files_and_requests(self):
        good = self.get()['rev']
        for bad in (XML.replace('</server>', '', 1), 'not xml', XML.replace('</xml>', '')):
            self.write(bad)
            self.refused_raw(json.dumps({'changes': {'server/maxPlayers': '4800'}, 'base': good}))
        self.write(XML)
        for req in ('', '[]', '{}', '{"changes":[]}', '{"changes":{}}', 'null'):
            self.refused_raw(req)

    def refused_raw(self, stdin):
        before = self.read()
        d, r = self.run_helper('set', stdin)
        self.assertFalse(d['ok'])
        self.assertEqual(r.returncode, 1)
        self.assertEqual(self.read(), before)


class SchemaIsSane(unittest.TestCase):
    def test_schema(self):
        with open(os.path.join(os.path.dirname(HELPER), 'zone-settings.schema.json')) as f:
            s = json.load(f)
        paths = [x['path'] for x in s['settings']]
        self.assertEqual(len(paths), len(set(paths)))
        for x in s['settings']:
            self.assertIn(x['group'], {g['id'] for g in s['groups']})
            self.assertRegex(x['path'], r'^(server|arena|modules)(/[A-Za-z]+)+$')
            self.assertNotRegex(x['path'], re.compile('password|bindIP|bindPort|location|copyServerFrom|updateGlobalNws|botactionsConfig|zoneid', re.I))
            if x['type'] in ('int', 'float'):
                self.assertLess(x['min'], x['max'])


if __name__ == '__main__':
    unittest.main()
