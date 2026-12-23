// Copies every bucket file from the hosted project to the new one. Run through `move-data.sh files`.
// The database restore already created the rows; this puts the bytes behind them.
const { OLD_URL, OLD_SECRET_KEY, NEW_URL, NEW_SECRET_KEY } = process.env;
for (const [k, v] of Object.entries({ OLD_URL, OLD_SECRET_KEY, NEW_URL, NEW_SECRET_KEY })) {
  if (!v) throw new Error(`${k} is not set`);
}
const auth = (key) => ({ apikey: key, Authorization: `Bearer ${key}` });
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function call(url, opts, what) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(300_000) });
      if (r.ok) return r;
      throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    } catch (e) {
      if (attempt === 3) throw new Error(`${what}: ${e.message}`);
      await new Promise((s) => setTimeout(s, attempt * 1000));
    }
  }
}

async function list(bucket) {
  const files = [];
  const folders = [''];
  while (folders.length) {
    const prefix = folders.pop();
    for (let offset = 0; ; offset += 1000) {
      const r = await call(`${OLD_URL}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
        method: 'POST',
        headers: { ...auth(OLD_SECRET_KEY), 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, offset }),
      }, `list ${bucket}/${prefix}`);
      const rows = await r.json();
      for (const o of rows) {
        const path = prefix ? `${prefix}/${o.name}` : o.name;
        if (o.id === null) folders.push(path);
        else files.push({ bucket, path, size: o.metadata?.size ?? 0, meta: o.metadata ?? {} });
      }
      if (rows.length < 1000) break;
    }
  }
  return files;
}

async function copy(f) {
  const at = `${encodeURIComponent(f.bucket)}/${enc(f.path)}`;
  const src = await call(`${OLD_URL}/storage/v1/object/${at}`, { headers: auth(OLD_SECRET_KEY) }, `download ${at}`);
  const body = Buffer.from(await src.arrayBuffer());
  if (body.length !== f.size) throw new Error(`${at}: got ${body.length} bytes, expected ${f.size}`);
  await call(`${NEW_URL}/storage/v1/object/${at}`, {
    method: 'POST',
    headers: {
      ...auth(NEW_SECRET_KEY),
      'x-upsert': 'true',
      'Content-Type': f.meta.mimetype || 'application/octet-stream',
      'Cache-Control': f.meta.cacheControl || 'max-age=3600',
    },
    body,
  }, `upload ${at}`);
}

const buckets = await (await call(`${OLD_URL}/storage/v1/bucket`, { headers: auth(OLD_SECRET_KEY) }, 'buckets')).json();
const files = (await Promise.all(buckets.map((b) => list(b.name)))).flat();
const BIG = 20 * 1024 * 1024;
const small = files.filter((f) => f.size < BIG);
const big = files.filter((f) => f.size >= BIG); // one at a time, to stay inside the box's memory
const failed = [];
let done = 0;
const run = (queue, workers) => Promise.all(Array.from({ length: workers }, async () => {
  for (let f; (f = queue.shift()); ) {
    try { await copy(f); done++; } catch (e) { failed.push(e.message); }
  }
}));
await run(small, 4);
await run(big, 1);
const mb = files.reduce((a, f) => a + f.size, 0) / 1048576;
console.log(`${done} of ${files.length} files copied, ${mb.toFixed(0)} MB in total.`);
if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}
