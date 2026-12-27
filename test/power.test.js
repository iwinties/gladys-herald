import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanMac } from '../src/power.js';
import { TIMES, run, setup, until } from './helpers/setup.js';

const MAC = 'a0:b1:c2:d3:e4:f5';

/** A TV of a make with Herald Pro. It answers a search on the network with `mac`. */
async function added(t, make, { mac = MAC, source = '127.0.0.1', pro = true, times } = {}) {
  const context = await setup(t, 0, { make, ...(times && { times }) });
  const { app, fake, gladys, pair } = context;
  // Another device of the home answers first.
  fake.scanResults.ssdp = [
    { source_ip: '192.0.2.9', source_mac: '02:00:00:00:00:09', headers: {} },
    { source_ip: source, source_mac: mac, headers: {} },
  ];
  const tv = await pair((it) => {
    it.pro = pro;
  });
  const [device] = fake.discoveredDevices;
  await fake.deviceCreated(device);
  await fake.poll(device);
  const button = device.features.find(
    ({ external_id: id }) => id === gladys.externalIds('tv', tv.id).feature('turn_on'),
  );
  return {
    ...context,
    tv,
    device,
    push: () => fake.setValue(device, button, 1),
    wake: (fields) => fake.sceneAction('control_tv', { command: 'wake', ...fields }),
    known: () => app.store.tvs.get(tv.id).mac,
    learned: () => until(() => app.store.tvs.get(tv.id).mac, 'the network address of the TV'),
    packets: () => fake.bodies('POST', '/network/wake').map(({ mac: to }) => to),
  };
}

test('Android turns its own screen on', async (t) => {
  const { tv, push, wake, packets } = await added(t, 'android');
  tv.turn(false);
  await run(push());
  assert.equal(tv.screenOn, true);
  tv.turn(false);
  assert.deepEqual((await run(wake())).outputs, { tv_count: 1, turned_on: 1 });
  // A scene can so tell whether it is the one that turned the TV on.
  assert.deepEqual((await run(wake())).outputs, { tv_count: 1, turned_on: 0 });
  assert.equal(tv.sent('tv/media').length, 2);
  assert.deepEqual(packets(), []);
});

test('LG and Samsung are woken over the network, at the address they were seen at', async (t) => {
  for (const make of ['webos', 'tizen']) {
    const { tv, learned, wake, packets } = await added(t, make);
    assert.equal(await learned(), MAC);
    const { port } = tv;
    await tv.close();
    const waking = wake();
    await until(() => packets().length === 3, 'the packets');
    assert.deepEqual(packets(), [MAC, MAC, MAC]);
    await tv.listen(port);
    assert.deepEqual((await run(waking)).outputs, { tv_count: 1, turned_on: 1 });
    assert.equal(tv.sent('tv/media').length, 0);
  }
});

test('a TV that answers with its screen off is woken too', async (t) => {
  const { tv, learned, push, packets } = await added(t, 'webos');
  await learned();
  tv.turn(false);
  await run(push());
  assert.equal(packets()[0], MAC);
});

test('says how to turn the TV on when its address is not known', async (t) => {
  const { tv, wake, known, packets } = await added(t, 'webos', { source: '192.0.2.8' });
  await tv.close();
  assert.match((await wake()).error, /Turn it on once with its remote.*Allumez-la une fois/);
  assert.equal(known(), undefined);
  assert.deepEqual(packets(), []);
});

test('an Android TV that does not answer is not told to wait for an address', async (t) => {
  const { tv, wake } = await added(t, 'android');
  await tv.close();
  assert.match((await wake()).error, /did not answer/);
});

test('turning a TV on needs Herald Pro, even when the TV cannot say it', async (t) => {
  const android = await added(t, 'android', { pro: false });
  android.tv.turn(false);
  assert.match((await android.push()).error, /needs Herald Pro/);
  const { tv, learned, push, packets } = await added(t, 'webos', { pro: false });
  await learned();
  await tv.close();
  assert.match((await push()).error, /needs Herald Pro/);
  assert.deepEqual(packets(), []);
});

test('the scene fails when the TV does not come on', async (t) => {
  const { tv, learned, wake } = await added(t, 'tizen', { times: { ...TIMES, limit: 50 } });
  await learned();
  await tv.close();
  assert.match((await wake()).error, /TV 1 did not come on.*ne s'est pas allumée/);
});

test('a notification turns on Android, which needs no Pro for that', async (t) => {
  const { fake, tv } = await added(t, 'android', { pro: false });
  const show = (priority) => fake.sceneAction('show_notification', { title: 'Water', priority });
  tv.turn(false);
  assert.equal((await run(show('critical'))).outputs.tv_count, 0);
  assert.equal((await run(show('critical_on'))).outputs.tv_count, 1);
  assert.equal(tv.screenOn, true);
  const [critical, waking] = tv.sent('cards').map(({ body }) => body);
  assert.equal('wake' in critical, false);
  assert.deepEqual([waking.priority, waking.wake], ['critical', true]);
  assert.deepEqual(tv.sent('tv/media'), []);
});

test('a notification waits until LG and Samsung are on', async (t) => {
  for (const make of ['webos', 'tizen']) {
    const { fake, tv, learned, packets } = await added(t, make);
    const show = () =>
      fake.sceneAction('show_notification', { title: 'Water', priority: 'critical_on' });
    await learned();
    // One that is on gets it at once.
    assert.equal((await run(show())).outputs.tv_count, 1);
    assert.deepEqual(packets(), []);
    const { port } = tv;
    await tv.close();
    const showing = show();
    await until(() => packets().length > 0, 'the packets');
    await tv.listen(port);
    assert.equal((await run(showing)).outputs.tv_count, 1);
    const sent = tv.sent('cards').map(({ body }) => body);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].priority, 'critical');
    assert.equal('wake' in sent[1], false);
  }
});

test('a notification says why it cannot turn a TV on', async (t) => {
  const { fake, tv } = await added(t, undefined);
  const show = () =>
    fake.sceneAction('show_notification', { title: 'Water', priority: 'critical_on' });
  assert.equal((await run(show())).outputs.tv_count, 1);
  assert.equal('wake' in tv.sent('cards')[0].body, false);
  tv.turn(false);
  assert.match((await show()).error, /too old to turn the screen on.*trop ancien/);
  assert.equal(tv.sent('cards').length, 1);
  await tv.close();
  assert.match((await show()).error, /did not answer/);

  const free = await added(t, 'webos', { pro: false });
  await free.learned();
  await free.tv.close();
  const refused = await free.fake.sceneAction('show_notification', {
    title: 'Water',
    priority: 'critical_on',
  });
  assert.match(refused.error, /needs Herald Pro/);
});

test('one of two TVs that does not come on does not stop the scene', async (t) => {
  const { pair, learned, wake } = await added(t, 'webos');
  await learned();
  const other = await pair((it) => {
    it.pro = true;
  });
  await other.close();
  assert.deepEqual((await run(wake())).outputs, { tv_count: 1, turned_on: 0 });
});

test('only the address of one device is a network address', () => {
  assert.equal(cleanMac('A0-B1-C2-D3-E4-F5'), MAC);
  for (const wrong of [
    undefined,
    '',
    '00:00:00:00:00:00',
    'ff:ff:ff:ff:ff:ff',
    '01:00:5e:00:00:fb',
  ])
    assert.equal(cleanMac(wrong), undefined, wrong);
});
