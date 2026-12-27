import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { createFakeTv } from './helpers/fake-tv.js';
import { refused, run, setup, until } from './helpers/setup.js';

test('pairs the only TV found on the network', async (t) => {
  const { fake, app, deviceId } = await setup(t, 0);
  const tv = await createFakeTv({ name: 'Bedroom' });
  t.after(() => tv.close());
  fake.scanResults.mdns = [tv.service, { name: 'other', addresses: [], port: 1, txt: [] }];

  assert.equal(fake.connectionStatus.connected, false);
  const { message } = await run(fake.action('start_pairing', {}));
  const digits = tv.fingerprint.slice(0, 4).toUpperCase();
  assert.match(message.en, new RegExp(`Bedroom.*${digits}`));
  assert.match(message.fr, new RegExp(`Bedroom.*${digits}`));
  await run(fake.action('finish_pairing', { code: '123 456' }));

  assert.equal(app.store.tvs.get(tv.id).token, 'token-1');
  assert.equal(fake.connectionStatus.connected, true);
  assert.deepEqual(
    fake.discoveredDevices.map((device) => device.external_id),
    [deviceId(tv)],
  );
});

test('lists the TVs when several are found, and explains when none is', async (t) => {
  const { fake } = await setup(t, 0);
  assert.match((await refused(fake.action('start_pairing', {}))).en, /No new TV found/);
  const service = (id) => ({ name: id, addresses: ['10.0.0.1'], port: 7979, txt: [`id=${id}`] });
  fake.scanResults.mdns = [service('Kitchen'), service('Attic')];
  const { en: error } = await refused(fake.action('start_pairing', {}));
  assert.match(error, /Kitchen \(10\.0\.0\.1\), Attic/);
});

test('keeps the pairing open after a wrong code', async (t) => {
  const { fake, app } = await setup(t, 0);
  const tv = await createFakeTv();
  t.after(() => tv.close());
  assert.match(
    (await refused(fake.action('finish_pairing', { code: '123456' }))).en,
    /Show a code/,
  );
  await run(fake.action('start_pairing', { address: tv.address }));
  assert.match((await refused(fake.action('finish_pairing', { code: '12' }))).en, /6 digits/);
  assert.match((await refused(fake.action('finish_pairing', { code: '000000' }))).en, /Wrong code/);
  await run(fake.action('finish_pairing', { code: tv.code }));
  assert.equal(app.store.tvs.size, 1);
});

test('accepts a code opened on the TV when it cannot show one itself', async (t) => {
  const { fake, app } = await setup(t, 0);
  const tv = await createFakeTv();
  t.after(() => tv.close());
  tv.refuse['pair/start'] = [409, 'overlay not allowed'];
  const { message } = await run(fake.action('start_pairing', { address: tv.address }));
  assert.match(message.en, /Open the pairing code in Herald/);
  await run(fake.action('finish_pairing', { code: tv.code }));
  assert.equal(app.store.tvs.size, 1);
});

test('pairing again replaces the access on the TV', async (t) => {
  const { fake, tv, app } = await setup(t);
  await run(fake.action('start_pairing', { address: tv.address }));
  await run(fake.action('finish_pairing', { code: tv.code }));
  assert.deepEqual([...tv.tokens], ['token-2']);
  assert.equal(app.store.tvs.get(tv.id).token, 'token-2');
});

test('keeps the tokens in a private file and out of Gladys', async (t) => {
  const { fake, tv, dataDirectory } = await setup(t);
  const file = join(dataDirectory, 'herald.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.match(await readFile(file, 'utf8'), /token-1/);
  assert.doesNotMatch(JSON.stringify([fake.requests, fake.wsMessages]), /token-1/);

  const restarted = new Store(dataDirectory);
  await restarted.load();
  assert.equal(restarted.tvs.get(tv.id).token, 'token-1');
});

test('cleans the name of a TV that an older version kept, and nothing else', async (t) => {
  const { app, tv, dataDirectory } = await setup(t);
  // As the file has it.
  const known = JSON.parse(JSON.stringify(app.store.tvs.get(tv.id)));
  for (const [name, shown] of [
    ['Living\nroom\u202e  TV', 'Living room TV'],
    ['\u0000', 'TV'],
  ]) {
    await app.store.update(tv.id, { name });
    const restarted = new Store(dataDirectory);
    await restarted.load();
    assert.deepEqual([...restarted.tvs], [[tv.id, { ...known, name: shown }]]);
  }
});

test('unpairs on the TV too, and says so when it could not', async (t) => {
  const { fake, app, tvs, deviceId } = await setup(t, 2);
  assert.match((await refused(fake.action('unpair_tv', {}))).en, /Choose a TV/);
  const first = await run(fake.action('unpair_tv', { tv: deviceId(tvs[0]) }));
  assert.match(first.message.en, /is unpaired/);
  assert.equal(tvs[0].tokens.size, 0);
  await tvs[1].close();
  const second = await run(fake.action('unpair_tv', {}));
  assert.match(second.message.en, /did not answer/);
  assert.equal(app.store.tvs.size, 0);
  assert.equal(fake.discoveredDevices.length, 0);
  assert.equal(fake.connectionStatus.connected, false);
});

/** A TV added to Gladys, and the last state of its features. */
async function added(t) {
  const context = await setup(t);
  const { fake, gladys, tv } = context;
  const [device] = fake.discoveredDevices;
  const id = (key) => gladys.externalIds('tv', tv.id).feature(key);
  const state = (key) => fake.lastState(id(key));
  await fake.deviceCreated(device);
  await until(() => state('screen') === 1, 'the screen');
  return { ...context, device, id, state };
}

test('reads the screen, and shows a silent TV as off', async (t) => {
  const { fake, tv, device, state } = await added(t);
  await fake.poll(device);
  assert.equal(fake.transports.length, 1, 'an unchanged badge is not sent again');
  await tv.close();
  await fake.poll(device);
  assert.equal(state('screen'), 0);
  assert.equal(fake.transports.at(-1).transport, 'unreachable');
});

test('follows the screen without waiting for a poll', async (t) => {
  const { tv, state } = await added(t);
  tv.turn(false);
  await until(() => state('screen') === 0, 'the screen to go off');
  tv.turn(true);
  await until(() => state('screen') === 1, 'the screen to go on');
});

test('publishes nothing for a TV the user did not add', async (t) => {
  const { fake, tv } = await setup(t);
  tv.turn(false);
  tv.setDnd(true);
  await until(() => tv.waiting.size && tv.sent('events').length > 0, 'the events to be read');
  assert.equal(fake.states.length, 0);
});

test('reads and changes Do Not Disturb', async (t) => {
  const { fake, tv, device, id, state } = await added(t);
  await until(() => state('do_not_disturb') === 0, 'Do Not Disturb');
  tv.setDnd(true);
  await until(() => state('do_not_disturb') === 1, 'the change made on the TV');
  const feature = device.features.find(({ external_id: item }) => item === id('do_not_disturb'));
  await run(fake.setValue(device, feature, 0));
  assert.equal(tv.dnd, false);
  assert.equal(state('do_not_disturb'), 0);
});

test('plays the spoken messages of Gladys', async (t) => {
  const { fake, tv, device, id } = await added(t);
  const feature = device.features.find(({ external_id: item }) => item === id('speaker'));
  await run(fake.setValue(device, feature, 'https://gladys.local/tts/1.mp3'));
  assert.equal(tv.sent('announce')[0].body.url, 'https://gladys.local/tts/1.mp3');
  tv.setDnd(true);
  const silent = await fake.setValue(device, feature, 'https://a/1.mp3');
  assert.match(silent.error, /Do Not Disturb is on/);
  await tv.close();
  assert.match((await fake.setValue(device, feature, 'https://a/1.mp3')).error, /did not answer/);
});

test('fires the trigger of a remote key', async (t) => {
  const { fake, tv, deviceId } = await setup(t);
  const key = (gesture) => tv.emit('remote.key', { key: 'red', name: 'Red', gesture, count: 1 });
  key('single_press');
  key('someday');
  key('long_press_start');
  await until(() => fake.sceneEvents.length === 2, 'the triggers');
  const data = { tv: deviceId(tv), tv_name: 'TV 1', key: 'Red' };
  assert.deepEqual(fake.sceneEvents, [
    { key: 'remote_key', data: { ...data, gesture: 'press' } },
    { key: 'remote_key', data: { ...data, gesture: 'hold' } },
  ]);
});

test('the name of a remote key is the one a scene looks for, or nothing', async (t) => {
  const { fake, tv } = await setup(t);
  const names = ['Porch  light', 'Porch light', ' Porch light', 'Porte d’entrée 🚪'];
  // Without its line break or its mark, a key would pass for another one.
  const unsafe = [
    'Porch\nlight',
    'Porch light\u202e',
    'Porch light\ud83d',
    'x'.repeat(201),
    ' ',
    7,
  ];
  for (const name of [...unsafe, ...names]) {
    tv.emit('remote.key', { key: 'red', name, gesture: 'single_press', count: 1 });
  }
  await until(() => fake.sceneEvents.length >= names.length, 'the triggers');
  assert.deepEqual(
    fake.sceneEvents.map(({ data }) => data.key),
    names,
  );
});

test('says when Herald may not draw over other apps', async (t) => {
  const { fake, tv, device } = await added(t);
  tv.overlay = false;
  await fake.poll(device);
  assert.equal(fake.transports.at(-1).transport, 'local');
  assert.match(fake.transports.at(-1).message.fr, /pas autorisé/);
});

test('listens to no TV any more once it stops', async (t) => {
  const { app, fake } = await setup(t);
  app.tvs.streams.close();
  // What was still being read ends by publishing the TVs.
  await fake.scanRequest();
  assert.equal(app.tvs.streams.streams.size, 0);
});

test('stops listening to an unpaired TV', async (t) => {
  const { fake, app, tv } = await setup(t);
  await run(fake.action('unpair_tv', {}));
  assert.equal(app.tvs.streams.streams.size, 0);
  await until(() => tv.waiting.size === 0, 'the long poll to stop');
});

test('says when the TV removed Gladys', async (t) => {
  const { fake, tv } = await setup(t);
  const [device] = fake.discoveredDevices;
  await fake.deviceCreated(device);
  tv.tokens.clear();
  await fake.poll(device);
  assert.equal(fake.transports.at(-1).degraded, true);
  assert.match(fake.transports.at(-1).message.fr, /n'accepte plus/);
  const { error } = await fake.sceneAction('show_notification', { title: 'Hi' });
  assert.match(error, /no longer accepts Gladys/);
});

test('follows a TV whose address changed, and only that TV', async (t) => {
  const { fake, tv, app } = await setup(t);
  const oldPort = tv.port;
  await tv.close();
  await tv.listen();
  assert.notEqual(tv.port, oldPort);
  const impostor = await createFakeTv({ id: tv.id });
  t.after(() => impostor.close());

  fake.scanResults.mdns = [impostor.service];
  const { error } = await fake.sceneAction('show_notification', { title: 'Hi' });
  assert.match(error, /Another device answered/);
  assert.equal(impostor.requests.length, 0);
  assert.equal(app.store.tvs.get(tv.id).port, oldPort);

  app.tvs.scan.at = -Infinity;
  fake.scanResults.mdns = [tv.service];
  const { outputs } = await run(fake.sceneAction('show_notification', { title: 'Hi' }));
  assert.equal(outputs.tv_count, 1);
  assert.equal(app.store.tvs.get(tv.id).port, tv.port);
});
