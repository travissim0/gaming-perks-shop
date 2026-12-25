// Compares a build running on localhost with the live site: status codes for every plain page, a few read-only
// APIs, and browser errors on the main pages. Usage: node scripts/compare-with-live.mjs [local] [live]
import { execSync } from 'node:child_process';
import { chromium } from 'playwright-core';
const [LOCAL = 'http://localhost:3000', LIVE = 'https://www.freeinf.org'] = process.argv.slice(2);
const pages = execSync("git ls-files 'src/app/**/page.tsx' 'src/app/page.tsx'", { encoding: 'utf8' }).trim().split('\n')
  .map((f) => f.replace(/^src\/app/, '').replace(/\/page\.tsx$/, '').replace(/\/\([^)]+\)/g, '') || '/').filter((p) => !p.includes('['));
const apis = ['/api/population', '/api/usl-mix/leaders', '/api/live', '/api/server-status', '/api/recent-donations', '/api/supporters', '/api/launch-signup', '/_next/image?url=%2Ffavicon.ico&w=64&q=75', '/editors'];
const status = async (base, p, init) => { try { const r = await fetch(base + p, { redirect: 'manual', signal: AbortSignal.timeout(30000), ...init }); await r.arrayBuffer(); return String(r.status); } catch (e) { return 'ERR ' + e.name; } };
let bad = 0; const all = [...new Set([...pages, ...apis])]; const queue = [...all];
await Promise.all(Array.from({ length: 6 }, async () => { for (let p; (p = queue.shift()); ) {
  const [a, b] = await Promise.all([status(LOCAL, p), status(LIVE, p)]); if (a !== b) { bad++; console.log(`DIFFERENT ${p}: new ${a}, live ${b}`); } } }));
console.log(`status codes: ${all.length - bad} of ${all.length} the same`);
const noKey = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
const [pa, pb] = await Promise.all([status(LOCAL, '/api/usl-mix/ingest', noKey), status(LIVE, '/api/usl-mix/ingest', noKey)]);
console.log(`game stats without a key: new ${pa}, live ${pb}`); if (pa !== pb) bad++;
const browser = await chromium.launch({ channel: 'chrome' });
const visit = async (base, p) => { const page = await browser.newPage(); const errs = new Set();
  const clean = (s) => s.replaceAll(base, '').replace(/https?:\/\/[^\s)]+\/_next[^\s)]*/g, '').replace(/[0-9a-f]{8,}/g, '#').slice(0, 160);
  page.on('pageerror', (e) => errs.add('crash: ' + clean(e.message))); page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errs.add('console: ' + clean(m.text())));
  page.on('response', (r) => r.status() >= 400 && errs.add(`${r.status()} ${clean(r.url())}`));
  await page.goto(base + p, { waitUntil: 'load', timeout: 45000 }).catch((e) => errs.add('load: ' + clean(e.message))); await page.waitForTimeout(3500);
  const text = await page.evaluate(() => document.body.innerText.length); await page.close(); return { errs, text }; };
for (const p of ['/', '/squads', '/stats', '/dueling', '/usl-mix', '/news', '/league', '/tools', '/base-planner', '/auth/login', '/perks', '/community/zone-activity']) {
  const [n, l] = await Promise.all([visit(LOCAL, p), visit(LIVE, p)]); const fresh = [...n.errs].filter((e) => !l.errs.has(e)); const shrunk = n.text < l.text * 0.7;
  if (fresh.length || shrunk) bad++; console.log(`${fresh.length || shrunk ? 'CHECK' : 'same '} ${p}: text ${n.text} / live ${l.text}, errors ${n.errs.size} / live ${l.errs.size}`); fresh.slice(0, 4).forEach((e) => console.log('      new: ' + e)); [...n.errs].filter((e) => l.errs.has(e)).forEach((e) => console.log('      on both: ' + e)); }
await browser.close(); console.log(bad ? `${bad} things to look at` : 'NO DIFFERENCES'); process.exit(bad ? 1 : 0);
