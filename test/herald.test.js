import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { test } from 'node:test';
import { call, formatFingerprint, identify, parseAddress } from '../src/herald.js';
import { createFakeTv } from './helpers/fake-tv.js';

test('reads the addresses a user types', () => {
  assert.deepEqual(parseAddress(' 192.168.1.20 '), { host: '192.168.1.20', port: 7979 });
  assert.deepEqual(parseAddress('tv.lan:8000'), { host: 'tv.lan', port: 8000 });
  assert.deepEqual(parseAddress('[fd00::1]:7979'), { host: 'fd00::1', port: 7979 });
  for (const bad of ['', 'https://tv', 'tv/path', 'tv:0', 'tv:70000', '[nope]', 'a b']) {
    assert.throws(() => parseAddress(bad), /address of the TV/, bad);
  }
});

test('shows the fingerprint like the TV does', () => {
  assert.equal(formatFingerprint('3fa901bc77d2e410ffff'), '3FA9 01BC 77D2 E410');
});

test('the name of a TV is one short line', async (t) => {
  const tv = await createFakeTv({ name: `Living\r\nroom \u202e${'x'.repeat(100)}` });
  t.after(() => tv.close());
  assert.equal((await identify(tv)).name, `Living room ${'x'.repeat(48)}`);
  tv.name = ' \n ';
  assert.equal((await identify(tv)).name, 'TV');
});

test('sends nothing to a device whose key is not the pinned one', async (t) => {
  const [tv, impostor] = [await createFakeTv(), await createFakeTv()];
  t.after(() => Promise.all([tv.close(), impostor.close()]));
  const { pin } = await identify(tv);
  await assert.rejects(
    call({ host: '127.0.0.1', port: impostor.port, pin, token: 'secret' }, 'cards', { body: {} }),
    /Another device answered/,
  );
  assert.equal(impostor.requests.length, 0);
});

test('never talks to an unknown TV beyond its public identity', async () => {
  await assert.rejects(call({ host: '127.0.0.1', port: 1 }, 'pair/start'), /key is unknown/);
});

test('refuses a TV that lies about its certificate', async (t) => {
  const tv = await createFakeTv();
  t.after(() => tv.close());
  tv.fingerprint = 'f'.repeat(64);
  await assert.rejects(identify(tv), /not a supported Herald TV/);
});

test('reports a device that accepts the connection but never answers', async (t) => {
  const sockets = [];
  const server = net.createServer((socket) => sockets.push(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    sockets.forEach((socket) => socket.destroy());
    server.close();
  });
  const target = { host: '127.0.0.1', port: server.address().port };
  await assert.rejects(call(target, 'info', { timeout: 100 }), (error) => error.offline === true);
});

test('translates what the TV refuses', async (t) => {
  const tv = await createFakeTv();
  t.after(() => tv.close());
  const target = await identify(tv);
  tv.refuse['pair/start'] = [429, 'try later'];
  await assert.rejects(call(target, 'pair/start', { body: {} }), /Wait one minute.*Attendez/);
  // It could repeat what it was sent.
  for (const text of ['HRLD1.household.signature', 'bad\nBearer token-1', 'constructor']) {
    tv.refuse['pair/start'] = [418, text];
    await assert.rejects(call(target, 'pair/start', { body: {} }), {
      message: 'The TV refused the request (418). / La TV a refusé la demande (418).',
    });
  }
  tv.refuse['pair/start'] = [402, 'Herald Pro required'];
  await assert.rejects(call(target, 'pair/start', { body: {} }), /needs Herald Pro/);
  await assert.rejects(call(target, 'status'), (error) => error.unpaired === true);
});
