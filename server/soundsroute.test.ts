// GET /api/sounds/:id streams the file. A path that is there but cannot be read (mode 000, or a
// directory put in its place) must answer 404 and leave the process up. createReadStream().pipe()
// emitted 'error' with no listener and exited the service (EACCES, EISDIR).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sounds-route-'));
process.env.TASKDESK_DATA = data;
const { DATA_DIR } = await import('./store.ts');
const { addSound } = await import('./sounds.ts');
const { LOCAL_CTX } = await import('./ctx.ts');
const { Router } = await import('./routes/router.ts');
const soundsRoute = await import('./routes/sounds.ts');
assert.equal(DATA_DIR, data);

const uncaught: string[] = [];
const onUncaught = (e: Error) => uncaught.push((e as NodeJS.ErrnoException).code ?? e.message);
process.on('uncaughtException', onUncaught);

const router = new Router();
soundsRoute.register(router);
const server = http.createServer((req, res) => {
  void router.handle(LOCAL_CTX, req, res, new URL(req.url ?? '/', 'http://127.0.0.1'));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

after(() => {
  process.off('uncaughtException', onUncaught);
  server.closeAllConnections();
  server.close();
  fs.rmSync(data, { recursive: true, force: true });
});

const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)]);

async function get(p: string) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 2000);
  try {
    const r = await fetch(base + p, { signal: ac.signal });
    return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), body: Buffer.from(await r.arrayBuffer()) };
  } catch (e) {
    throw new Error(`GET ${p} did not finish (${(e as Error).message}); uncaught: ${uncaught.join(', ') || 'none'}`);
  } finally {
    clearTimeout(t);
  }
}

test('a readable sound is the audio file; an unreadable one or a directory answers 404 and the process stays up', async () => {
  const s = addSound(mp3, 'fahhhh.mp3', 'alice', data);
  const ok = await get(`/api/sounds/${s.id}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.type, 'audio/mpeg');
  assert.equal(ok.cache, 'private, max-age=86400');
  assert.ok(ok.body.equals(mp3));
  assert.deepEqual(uncaught, []);

  const file = path.join(data, 'sounds', `${s.id}.bin`);
  // root reads every file: mode 000 only fails for a normal user. A directory fails for everyone.
  if (process.getuid?.() !== 0) {
    fs.chmodSync(file, 0o000);
    const denied = await get(`/api/sounds/${s.id}`);
    assert.equal(denied.status, 404);
    assert.equal(denied.type, 'application/json');
    assert.deepEqual(JSON.parse(denied.body.toString()), { error: 'No such sound.' });
    assert.deepEqual(uncaught, []);
    fs.chmodSync(file, 0o644);
  }
  fs.rmSync(file);
  fs.mkdirSync(file);
  const dir = await get(`/api/sounds/${s.id}`);
  assert.equal(dir.status, 404);
  assert.equal(dir.type, 'application/json');
  assert.deepEqual(JSON.parse(dir.body.toString()), { error: 'No such sound.' });
  assert.deepEqual(uncaught, []);

  const other = addSound(mp3, 'other.mp3', 'alice', data);
  const still = await get(`/api/sounds/${other.id}`);
  assert.equal(still.status, 200);
  assert.ok(still.body.equals(mp3));
  const missing = await get('/api/sounds/s-nope');
  assert.equal(missing.status, 404);
  assert.deepEqual(uncaught, []);
});
