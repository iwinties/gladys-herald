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
    known: () => app.tvs.power.addressOf(tv.id),
    learned: () => until(() => app.tvs.power.addressOf(tv.id), 'the network address of the TV'),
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
    // It did not answer: that is no proof that it was off.
    assert.deepEqual((await run(waking)).outputs, { tv_count: 1, turned_on: 0 });
    assert.equal(tv.sent('tv/media').length, 0);
  }
});

test('a TV that answers with its screen off is woken too, and counted', async (t) => {
  const { app, tv, learned, push, wake, packets } = await added(t, 'webos');
  await learned();
  tv.turn(false);
  await run(push());
  assert.equal(packets()[0], MAC);
  app.tvs.power.cancel(tv.id);
  const before = packets().length;
  const waking = wake();
  await until(() => packets().length > before, 'the packets');
  // Herald answers before the screen is on: the scene goes on asking.
  const asked = tv.sent('status').length;
  await until(() => tv.sent('status').length > asked + 2, 'the scene to ask again');
  tv.turn(true);
  assert.deepEqual((await run(waking)).outputs, { tv_count: 1, turned_on: 1 });
});

test('a TV never gets the address of another device', async (t) => {
  const { app, fake, tv, pair, known, learned, device } = await added(t, 'webos');
  const { power } = app.tvs;
  await learned();
  // This one sleeps, and the network gave its old address to a printer.
  const asleep = await pair();
  await until(() => power.addressOf(asleep.id), 'the address of the other TV');
  await app.store.update(asleep.id, { host: '192.0.2.9' });
  power.searches.clear();
  await app.store.update(tv.id, { wake_address: undefined });
  await fake.poll(device);
  await learned();
  assert.equal(power.addressOf(asleep.id), MAC);

  // This one goes off during the search: who has its address now is not known.
  const searched = Promise.withResolvers();
  app.tvs.search = () => searched.promise;
  await app.store.update(tv.id, { wake_address: undefined });
  const learning = power.learn(tv, { edition: 'webos' });
  assert.equal(known(), undefined);
  power.searches.clear();
  const again = power.learn(tv, { edition: 'webos' });
  await tv.close();
  searched.resolve(fake.scanResults.ssdp);
  await Promise.all([learning, again]);
  assert.equal(known(), undefined);
});

test('an address kept by a test version, or for another key, is found again before it is used', async (t) => {
  const { app, fake, tv, device, known, learned, push, wake, packets } = await added(t, 'webos');
  await learned();
  // What a test version wrote: the address of a printer, and nothing on how it was found.
  await app.store.update(tv.id, { mac: '64:00:00:00:00:01', wake_address: undefined });
  await app.store.load();
  assert.equal(app.store.tvs.get(tv.id).mac, '64:00:00:00:00:01');
  tv.turn(false);
  for (const turnOn of [push, wake]) {
    assert.match((await turnOn()).error, /does not know yet how to wake TV 1/);
  }
  assert.deepEqual(packets(), []);
  app.tvs.power.searches.clear();
  await fake.poll(device);
  assert.equal(await learned(), MAC);
  await run(push());
  assert.deepEqual(packets(), [MAC]);

  // Herald was installed again: this may be another TV.
  app.tvs.power.cancel(tv.id);
  await app.store.update(tv.id, { pin: 'another' });
  assert.equal(known(), undefined);
});

test('a TV paired by its name on the network is told to be paired by its address', async (t) => {
  const { app, fake, tv, wake, known } = await added(t, 'webos', { source: '192.0.2.8' });
  await run(fake.action('start_pairing', { address: `localhost:${tv.port}` }));
  await run(fake.action('finish_pairing', { code: tv.code }));
  app.tvs.power.searches.clear();
  tv.turn(false);
  assert.match((await wake()).error, /IPv4 address.*Pair TV 1 again.*Appairez à nouveau TV 1/);
  await fake.poll(fake.discoveredDevices[0]);
  assert.equal(app.tvs.power.searches.size, 0);
  assert.equal(known(), undefined);
});

/** Two LG TVs that sleep, with addresses of their own. */
async function asleep(t, times) {
  const context = await added(t, 'webos', { times: { ...TIMES, ...times } });
  const { app, fake, gladys, tv, pair, learned } = context;
  await learned();
  const other = await pair((it) => {
    it.pro = true;
  });
  await until(() => app.tvs.power.addressOf(other.id), 'the address of the other TV');
  const second = '64:00:00:00:00:02';
  const { pin } = app.store.tvs.get(other.id);
  await app.store.update(other.id, { wake_address: { mac: second, pin } });
  const device = fake.discoveredDevices.at(-1);
  await fake.deviceCreated(device);
  const id = gladys.externalIds('tv', other.id).feature('turn_on');
  await Promise.all([tv.close(), other.close()]);
  return {
    ...context,
    other,
    second,
    wakes: app.tvs.power.wakes,
    pushOther: () => fake.setValue(device, { external_id: id }, 1),
  };
}

test('the first packet of each TV goes before the second of another', async (t) => {
  const { tv, other, second, wake, packets, wakes } = await asleep(t, { pace: 20 });
  // Two scenes at the same time: they share the packets.
  const waking = [wake(), wake()];
  await until(() => packets().length === 6, 'the packets');
  assert.deepEqual(new Set(packets().slice(0, 2)), new Set([MAC, second]));
  assert.equal(packets().filter((mac) => mac === MAC).length, 3);
  assert.equal(wakes.size, 0);
  await Promise.all([tv, other].map((it) => it.listen(it.port)));
  for (const it of waking) assert.equal((await run(it)).outputs.tv_count, 2);
});

test('a button answers in time while its packet waits for the one of another TV', async (t) => {
  const context = await asleep(t, { pace: 60_000, answer: 20 });
  const { fake, other, deviceId, push, pushOther, packets, wakes } = context;
  await run(push());
  await run(pushOther());
  assert.deepEqual(packets(), [MAC]);
  assert.equal(wakes.size, 2);
  // Nobody waits for that one: only its unpairing stops it.
  await run(fake.action('unpair_tv', { tv: deviceId(other) }));
  assert.equal(wakes.size, 1);
});

test('sends nothing more once the TV is on, unpaired or out of time', async (t) => {
  const { app, fake, tv, other, wake, packets, wakes, deviceId } = await asleep(t, {
    pace: 60_000,
  });
  const waking = wake({ tvs: [deviceId(tv)] });
  await until(() => packets().length === 1, 'the first packet');
  await tv.listen(tv.port);
  await run(waking);
  assert.equal(wakes.size, 0);

  const lost = wake({ tvs: [deviceId(other)] });
  await until(() => wakes.size, 'the other TV');
  await run(fake.action('unpair_tv', { tv: deviceId(other) }));
  assert.match((await lost).error, /no longer paired/);
  assert.equal(wakes.size, 0);

  // Gladys was removed on the TV: it answers, and refuses.
  tv.turn(false);
  const refused = wake();
  await until(() => wakes.size, 'the TV');
  const tokens = [...tv.tokens];
  tv.tokens.clear();
  assert.match((await refused).error, /no longer accepts Gladys/);
  assert.equal(wakes.size, 0);
  for (const token of tokens) tv.tokens.add(token);

  const stopped = wake();
  await until(() => wakes.size, 'the TV');
  // This one has no answer of the TV yet when everything stops.
  const answered = Promise.withResolvers();
  tv.hold.status = answered.promise;
  const asked = tv.sent('status').length;
  const late = wake();
  await until(() => tv.sent('status').length > asked, 'the question');
  app.tvs.power.stop();
  assert.equal(wakes.size, 0);
  const before = packets().length;
  answered.resolve();
  assert.match((await late).error, /Herald is stopping.*Herald s'arrête/);
  assert.equal(wakes.size, 0);
  assert.equal(packets().length, before);
  tv.turn(true);
  await run(stopped);
});

test('a TV that says it has no Pro any more gets no more packets, except for a card', async (t) => {
  for (const [card, expected] of [
    [false, 1],
    [true, 3],
  ]) {
    const context = await added(t, 'webos', { times: { ...TIMES, answer: 1 } });
    const { app, fake, gladys, tv, learned, wake } = context;
    await learned();
    const { port } = tv;
    await tv.close();
    const sent = Promise.withResolvers();
    let packets = 0;
    gladys.wakeOnLan = () => {
      packets += 1;
      return sent.promise;
    };
    const waking = [wake()];
    await until(() => packets === 1, 'the first packet');
    const alarm = { title: 'Water', priority: 'critical_on' };
    if (card) waking.push(fake.sceneAction('show_notification', alarm));
    tv.pro = false;
    tv.screenOn = false;
    await tv.listen(port);
    await until(() => app.store.tvs.get(tv.id).pro === false, 'what the TV says');
    if (card) await until(() => app.tvs.power.wakes.get(tv.id)?.card, 'the card');
    sent.resolve();
    await until(() => app.tvs.power.wakes.size === 0, 'the last packet');
    assert.equal(packets, expected);
    tv.turn(true);
    await Promise.all(waking.map(run));
  }
});

test('gives up at the first packet Gladys refuses, and when the TV had its time', async (t) => {
  const { gladys, tv, wake, wakes, deviceId } = await asleep(t, { packets: Infinity, limit: 50 });
  const send = gladys.wakeOnLan.bind(gladys);
  const only = { tvs: [deviceId(tv)] };
  assert.match((await wake(only)).error, /did not come on/);
  await until(() => wakes.size === 0, 'the last packet');
  let tries = 0;
  gladys.wakeOnLan = async () => {
    tries += 1;
    throw new Error('refused');
  };
  assert.match((await wake(only)).error, /refused/);
  assert.equal(wakes.size, 0);
  assert.equal(tries, 1);
  gladys.wakeOnLan = send;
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

test('Herald Pro counts as long as it lasts, and as the TV last said', async (t) => {
  const times = { ...TIMES, pace: 60_000 };
  const { app, tv, fake, device, learned, push, packets } = await added(t, 'tizen', { times });
  await learned();
  tv.turn(false);
  // Its owner turned Herald Pro off a moment ago.
  tv.pro = false;
  assert.match((await push()).error, /needs Herald Pro/);
  // It says nothing any more: what it said last still counts.
  await tv.close();
  assert.match((await push()).error, /needs Herald Pro/);
  assert.deepEqual(packets(), []);
  tv.pro = true;
  const asleepWith = async (seconds) => {
    await tv.listen(tv.port);
    tv.proExpiresAt = Date.now() / 1000 + seconds;
    await fake.poll(device);
    await tv.close();
  };
  await asleepWith(3600);
  await run(push());
  assert.equal(packets()[0], MAC);
  app.tvs.power.cancel(tv.id);
  // The subscription ends while the TV is off.
  await asleepWith(-1);
  assert.match((await push()).error, /needs Herald Pro/);
  // Also while a card, which needs none, turns it on.
  const card = fake.sceneAction('show_notification', { title: 'Water', priority: 'critical_on' });
  await until(() => app.tvs.power.wakes.has(tv.id), 'the card');
  assert.match((await push()).error, /needs Herald Pro/);
  await tv.listen(tv.port);
  tv.turn(true);
  await run(card);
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

test('a notification waits until LG and Samsung are on, without Pro too', async (t) => {
  for (const make of ['webos', 'tizen']) {
    const { fake, tv, learned, packets } = await added(t, make, { pro: false });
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
});

test('one of two TVs that does not come on does not stop the scene', async (t) => {
  const { pair, learned, wake } = await added(t, 'webos', { times: { ...TIMES, limit: 50 } });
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
