import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createFakeTv } from './helpers/fake-tv.js';
import { TIMES, added, run, setup, until } from './helpers/setup.js';

const FIRST = ['screen', 'do_not_disturb', 'theme', 'speaker'];
const HERALD = [
  'viewing_mode',
  'hud',
  'clock',
  'clock_visibility',
  'status_visibility',
  'dim',
].concat(['chime', 'announcement_volume', 'video_decoder']);
const PLAYER = ['playback_state', 'previous', 'next', 'title', 'artist'];
const SOUND = ['volume', 'mute'];
const VIDEO = { package: 'com.example.video', label: 'Video' };
const SONG = { state: 'playing', title: 'Song', artist: 'Band' };

test('the user finds every control of the TV as soon as it is paired', async (t) => {
  const { fake, gladys } = await setup(t, 0);
  const tv = await createFakeTv({ make: 'android' });
  t.after(() => tv.close());
  await run(fake.action('start_pairing', { address: tv.address }));
  await run(fake.action('finish_pairing', { code: tv.code }));
  const ids = fake.discoveredDevices[0].features.map(({ external_id: id }) => id);
  assert.ok(ids.includes(gladys.externalIds('tv', tv.id).feature('volume')));
});

test('the device has the controls its TV can offer', async (t) => {
  const old = await added(t);
  assert.deepEqual(old.keys(), FIRST);
  const android = await added(t, 'android');
  assert.deepEqual(
    android.keys().sort(),
    [...FIRST, ...HERALD, 'turn_on', 'app', ...PLAYER, ...SOUND]
      .concat(['album', 'artwork', 'duration', 'position'])
      .sort(),
  );
  const lg = await added(t, 'webos');
  assert.deepEqual(
    lg.keys().sort(),
    [...FIRST, ...HERALD, 'turn_on', 'app', ...PLAYER, ...SOUND].sort(),
  );
  // The Standard edition of Herald may not listen to the player, only send it keys.
  const standard = await added(t, 'android', ({ make }) => {
    make.tv.notification_listener_supported = false;
    make.tv.volume_set_supported = false;
  });
  assert.deepEqual(
    standard.keys().filter((key) => ![...FIRST, ...HERALD].includes(key)),
    ['turn_on', 'app', 'playback_state', 'previous', 'next', 'mute'],
  );
});

test('an update of Herald on the TV brings its controls, and none is ever taken away', async (t) => {
  const { fake, tv, device, keys } = await added(t, 'android', ({ make }) => {
    delete make.tv.volume_set_supported;
  });
  assert.equal(keys().includes('volume'), false);
  tv.make.tv.volume_set_supported = true;
  await fake.poll(device);
  assert.equal(keys().includes('volume'), true);
  // The sound now goes to a soundbar: the scenes that set the volume must still find it.
  tv.make.tv.volume_set_supported = false;
  tv.pro = false;
  await fake.poll(device);
  await fake.scanRequest();
  assert.equal(keys().includes('volume'), true);
});

test('shows what the TV plays, as soon as it changes', async (t) => {
  const { tv, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG, album: 'Record', duration_ms: 200_000, position_ms: 61_000 };
  });
  await shown('playback_state', 1);
  assert.deepEqual(['title', 'artist', 'album', 'duration', 'volume', 'mute'].map(state), [
    'Song',
    'Band',
    'Record',
    200,
    20,
    0,
  ]);
  assert.equal(Math.round(state('position')), 61);

  // The TV says where the song was, and when: it has moved on since.
  tv.play({ ...SONG, title: 'Next', position_ms: 10_000, updated_at_ms: Date.now() - 30_000 });
  await shown('title', 'Next');
  assert.equal(Math.round(state('position')), 40);
  // A film at half or twice its speed.
  for (const [speed, seconds] of [
    [0.5, 25],
    [2, 70],
    [NaN, 40],
  ]) {
    tv.play({
      ...SONG,
      title: `Speed ${speed}`,
      position_ms: 10_000,
      updated_at_ms: Date.now() - 30_000,
      playback_speed: speed,
    });
    await shown('title', `Speed ${speed}`);
    assert.equal(Math.round(state('position')), seconds);
  }
  tv.play({ ...SONG, title: 'Paused', state: 'paused', position_ms: 5000, updated_at_ms: 1 });
  await shown('title', 'Paused');
  assert.deepEqual([state('playback_state'), state('position')], [0, 5]);

  tv.play(null);
  await shown('playback_state', 2);
  assert.deepEqual([state('title'), state('album'), state('duration')], ['', '', 0]);
});

test('nothing plays on a TV that is off or silent', async (t) => {
  const { app, fake, tv, device, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG };
  });
  await shown('playback_state', 1);
  tv.turn(false);
  await shown('playback_state', 2);
  await shown('title', '');
  // An app may go on in the background: the TV is off all the same.
  tv.play({ ...SONG });
  tv.openHud(true);
  await shown('hud', 1);
  assert.deepEqual([state('playback_state'), state('title')], [2, '']);
  await fake.poll(device);
  await app.tvs.updates.lines.get(tv.id);
  assert.deepEqual([state('playback_state'), state('title')], [2, '']);
  tv.turn(true);
  await shown('playback_state', 1);
  await tv.close();
  await fake.poll(device);
  await shown('playback_state', 2);
});

test('a TV that may not see its player says nothing about it', async (t) => {
  const { fake, tv, device, state, set, commands } = await added(t, 'android', ({ make }) => {
    make.tv.notification_listener_connected = false;
  });
  await fake.poll(device);
  assert.equal(state('playback_state'), undefined);
  // Nobody will tell whether the player took the key: Gladys does not make it up.
  tv.media = { ...SONG };
  tv.confirms = false;
  await run(set('playback_state', 0));
  assert.deepEqual(commands(), ['pause']);
  assert.equal(state('playback_state'), undefined);
});

test('a TV that may not see its player any more shows nothing of it', async (t) => {
  const { app, fake, tv, device, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG };
  });
  await shown('title', SONG.title);
  await until(() => app.store.tvs.get(tv.id).sees, 'what the TV may see');
  // No event told it. Herald restarted meanwhile: Gladys still has the title.
  tv.make.tv.notification_listener_connected = false;
  tv.media = null;
  await fake.poll(device);
  assert.deepEqual([state('playback_state'), state('title')], [2, '']);
  assert.equal(app.store.tvs.get(tv.id).sees, false);
});

test('the answer to a command does not cover what the TV told since', async (t) => {
  const { tv, set, state, shown, commands } = await added(t, 'android', (it) => {
    it.media = { ...SONG, state: 'paused' };
  });
  await shown('playback_state', 0);
  /** Do `meanwhile` before the TV answers to a command. */
  const late = async (key, value, meanwhile) => {
    const answered = Promise.withResolvers();
    tv.hold['tv/media'] = answered.promise;
    const { length } = commands();
    const command = set(key, value);
    await until(() => commands().length > length, 'the command');
    await meanwhile();
    answered.resolve();
    await run(command);
  };
  await late('playback_state', 1, async () => {
    tv.play({ ...SONG, title: 'Next', state: 'paused' });
    await shown('title', 'Next');
  });
  assert.equal(state('playback_state'), 0);
  // The screen went off and on again.
  await late('playback_state', 1, async () => {
    tv.turn(false);
    await shown('title', '');
    tv.turn(true);
    await shown('title', 'Next');
  });
  assert.equal(state('playback_state'), 0);
  for (const [key, value, shows] of [
    ['playback_state', 1, 2],
    ['position', 42, 0],
  ]) {
    tv.turn(true);
    await shown('title', 'Next');
    await late(key, value, async () => {
      tv.turn(false);
      await shown('title', '');
    });
    assert.equal(state(key), shows);
    // The screen was off before this one.
    await run(set(key, value));
    assert.equal(state(key), shows);
    // What the TV says in the millisecond of a command counts as said before it.
    const done = Date.now();
    await until(() => Date.now() > done, 'the next millisecond');
  }
});

test('the Music box of Gladys controls the player', async (t) => {
  const { tv, set, commands, heard, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG, duration_ms: 200_000 };
  });
  await shown('playback_state', 1);
  await run(set('playback_state', 0));
  assert.equal(state('playback_state'), 0);
  // Gladys waits for an answer, even for a state it knew.
  const before = heard('playback_state');
  await run(set('playback_state', 0));
  assert.equal(heard('playback_state'), before + 1);
  await run(set('playback_state', 1));
  await run(set('previous', 1));
  await run(set('next', 1));
  await run(set('position', 42.4));
  assert.equal(state('position'), 42);
  assert.deepEqual(commands(), ['pause', 'pause', 'play', 'previous', 'next', 'seek']);
  assert.equal(tv.sent('tv/media').at(-1).body.position_ms, 42_000);
  // Herald takes a day at most.
  await run(set('position', 100_000));
  assert.equal(tv.sent('tv/media').at(-1).body.position_ms, 86_400_000);
  assert.equal(state('position'), 86_400);
});

test('waits for the player when the TV only sent it a key', async (t) => {
  const { fake, device, tv, set, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG };
    it.confirms = false;
  });
  await fake.poll(device);
  await run(set('playback_state', 0));
  assert.equal(state('playback_state'), 1, 'the player did not say that it paused');
  tv.play({ ...SONG, state: 'paused' });
  await shown('playback_state', 0);
});

test('the volume is the one the TV took, and mute never turns the sound back on', async (t) => {
  const { tv, set, state, commands, heard } = await added(t, 'android', (it) => {
    it.volumeStep = 7;
  });
  await run(set('volume', 40.2));
  assert.equal(tv.volume, 42);
  assert.equal(state('volume'), 42);
  await run(set('mute', 1));
  assert.deepEqual([tv.muted, state('mute')], [true, 1]);
  const before = heard('mute');
  await run(set('mute', 1));
  assert.equal(tv.muted, true);
  assert.equal(heard('mute'), before + 1);
  assert.deepEqual(commands(), ['volume_set', 'mute']);
  tv.make.tv.volume_set_supported = false;
  assert.match((await set('volume', 10)).error, /soundbar/);
  // Two scenes at once: the second one sees what the first one did.
  await Promise.all([run(set('mute', 0)), run(set('mute', 0))]);
  assert.deepEqual([tv.muted, state('mute')], [false, 0]);
  await Promise.all([run(set('mute', 1)), run(set('mute', 0))]);
  assert.deepEqual([tv.muted, state('mute')], [false, 0]);
});

test('mute is what the TV says after the change, not what was asked', async (t) => {
  const { tv, set, state, commands } = await added(t, 'tizen');
  tv.mutes = false;
  assert.match((await set('mute', 1)).error, /did not change its sound.*n'a pas changé/);
  assert.equal(state('mute'), 0);
  assert.equal(commands().length, 2);
  // Unknown is not "on": a change could turn the sound off, or back on.
  tv.muted = null;
  assert.match((await set('mute', 0)).error, /does not say whether.*ne dit pas si/);
  assert.equal(commands().length, 2);
});

/** An LG TV that reads its sound that often. Its remote turned the sound off since it did. */
async function silenced(t, memory) {
  const context = await added(
    t,
    'webos',
    (it) => {
      it.soundMemory = memory;
    },
    { ...TIMES, memory },
  );
  await context.shown('mute', 0);
  await context.fake.poll(context.device);
  context.tv.muted = true;
  return context;
}

test('LG: the sound it last read is not the one it has now, whatever is asked', async (t) => {
  const { app, tv, set, heard, commands } = await silenced(t, 60_000);
  const { askedAt } = app.tvs.television;
  const before = heard('mute');
  const refuses = async () => {
    const asked = tv.sent('status').length;
    // It would say that the sound is on: nothing to do for the first, and wrong for the second.
    for (const wanted of [0, 1]) {
      const { error } = await set('mute', wanted);
      assert.match(error, /did not confirm its sound.*n'a pas confirmé son état sonore/);
    }
    assert.equal(tv.sent('status').length, asked);
  };
  await refuses();
  // Every question counts, from when it leaves to when it is over.
  for (const ask of [() => app.tvs.request(tv.id, 'status'), () => app.tvs.power.ask(tv)]) {
    const answered = Promise.withResolvers();
    tv.hold.status = answered.promise;
    askedAt.clear();
    const { length } = tv.sent('status');
    const asked = ask();
    await until(() => tv.sent('status').length > length, 'the question');
    await refuses();
    askedAt.clear();
    answered.resolve();
    await asked;
    await refuses();
  }
  assert.deepEqual([tv.muted, heard('mute'), commands()], [true, before, []]);
});

test('LG: waits a moment for the TV to read its sound again', async (t) => {
  for (const [wanted, sent] of [
    [1, []],
    [0, ['mute']],
  ]) {
    const { tv, set, state, commands } = await silenced(t, 300);
    await run(set('mute', wanted));
    assert.deepEqual([tv.muted, state('mute'), commands()], [Boolean(wanted), wanted, sent]);
  }
});

test('LG: a change the TV does not confirm is not shown', async (t) => {
  const { tv, set, heard, commands, shown } = await added(t, 'webos');
  await shown('mute', 0);
  const before = heard('mute');
  const taken = Promise.withResolvers();
  tv.hold['tv/media'] = taken.promise;
  const muting = set('mute', 1);
  await until(() => commands().length, 'the command');
  tv.refuse.status = [500, 'internal error'];
  taken.resolve();
  assert.equal((await muting).success, false);
  assert.deepEqual([heard('mute'), commands()], [before, ['mute']]);
});

test('without Herald Pro the TV shows its state, and a command says what to do', async (t) => {
  const { tv, set, state, shown } = await added(t, 'android', (it) => {
    it.pro = false;
    it.media = { ...SONG };
    it.app = VIDEO;
  });
  await shown('playback_state', 1);
  await shown('app', VIDEO.package);
  for (const [key, value] of [
    ['playback_state', 0],
    ['volume', 50],
    ['mute', 1],
    ['app', VIDEO.package],
  ]) {
    const before = state(key);
    assert.match((await set(key, value)).error, /needs Herald Pro.*Activate it in/, key);
    assert.equal(state(key), before, key);
  }
  assert.equal(tv.volume, 20);
});

test('shows the open app and opens another', async (t) => {
  const { tv, set, shown, names } = await added(t, 'android', (it) => {
    it.app = VIDEO;
  });
  await shown('app', VIDEO.package);
  assert.deepEqual(names('app'), ['Video', 'Other / Autre']);
  await run(set('app', VIDEO.package));
  assert.deepEqual(tv.sent('tv/launch')[0].body, { package: VIDEO.package });

  tv.show({ package: 'com.example.home', label: 'Home' });
  await shown('app', 'other');
  assert.match((await set('app', 'other')).error, /Choose an app/);

  // The home screen is not in the list: it is not looked for there each time.
  const lists = tv.sent('tv/apps').length;
  tv.show(VIDEO);
  await shown('app', VIDEO.package);
  tv.show({ package: 'com.example.home', label: 'Home' });
  await shown('app', 'other');
  assert.equal(tv.sent('tv/apps').length, lists);

  // An app installed since the list was read.
  tv.apps.push({ package: 'com.example.radio', label: 'Radio' });
  tv.show({ package: 'com.example.radio', label: 'Radio' });
  await shown('app', 'com.example.radio');
  assert.deepEqual(names('app'), ['Video', 'Radio', 'Other / Autre']);
  tv.show(null);
  await shown('app', 'other');
  tv.show(VIDEO);
  await shown('app', VIDEO.package);
});

test('shows what a TV says in the order it said it', async (t) => {
  const { fake, tv, device, set, state, shown } = await added(t, 'android', (it) => {
    it.app = VIDEO;
  });
  await shown('app', VIDEO.package);
  const { promise, resolve } = Promise.withResolvers();
  // The list is read again for an app that is not in it. Meanwhile another one is opened.
  tv.hold['tv/apps'] = promise;
  tv.show({ package: 'com.example.home', label: 'Home' });
  await until(() => tv.sent('tv/apps').length > 1, 'the list');
  tv.show(VIDEO);
  tv.openHud(true);
  // A press of the remote does not wait for any of this.
  const press = async () => {
    const before = fake.sceneEvents.length;
    tv.emit('remote.key', { key: 'red', name: 'Red', gesture: 'single_press', count: 1 });
    await until(() => fake.sceneEvents.slice(before).some((it) => it.key === 'remote_key'), 'it');
  };
  await press();
  assert.equal(state('hud'), 0);
  resolve();
  await shown('hud', 1);
  assert.equal(state('app'), VIDEO.package);

  // The same when a poll looks for the app.
  const list = Promise.withResolvers();
  tv.hold['tv/apps'] = list.promise;
  tv.app = { package: 'com.example.new', label: 'New' };
  const lists = tv.sent('tv/apps').length;
  const looking = fake.poll(device);
  await until(() => tv.sent('tv/apps').length > lists, 'the list');
  tv.show(VIDEO);
  await press();
  list.resolve();
  await run(looking);
  await shown('app', VIDEO.package);

  // A poll that asked before a command, and is answered after it.
  const late = Promise.withResolvers();
  tv.hold.status = late.promise;
  const asked = tv.sent('status').length;
  const poll = fake.poll(device);
  await until(() => tv.sent('status').length > asked, 'the poll');
  await run(set('volume', 40));
  late.resolve();
  await run(poll);
  assert.equal(state('volume'), 40);
  await run(fake.poll(device));
  assert.equal(state('volume'), 40);
});

test('forgets the app of a TV that no longer tells it', async (t) => {
  const { fake, tv, device, shown } = await added(t, 'android', (it) => {
    it.app = VIDEO;
  });
  await shown('app', VIDEO.package);
  // Its owner took the access back while Gladys was not listening.
  tv.app = null;
  await run(fake.poll(device));
  await shown('app', 'other');
});

test('LG: reads the TV once for a burst of events', async (t) => {
  const { fake, tv, device, shown } = await added(t, 'webos', (it) => {
    it.media = { ...SONG };
  });
  await run(fake.poll(device));
  const { promise, resolve } = Promise.withResolvers();
  tv.hold.status = promise;
  const before = tv.sent('status').length;
  tv.turn(true);
  await until(() => tv.sent('status').length > before, 'the first read');
  for (const app of [VIDEO, null, VIDEO, null, VIDEO]) tv.show(app);
  tv.media = { ...SONG, title: 'Last' };
  resolve();
  await shown('title', 'Last');
  await shown('app', VIDEO.package);
  // Twice each, because LG only looks at its player when it is asked.
  assert.equal(tv.sent('status').length, before + 4);
});

test('gives Gladys the artwork of the moment, and never another one', async (t) => {
  const picture = Buffer.from('a picture');
  const hash = createHash('sha256').update(picture).digest('hex').slice(0, 16);
  const { fake, tv, state, shown } = await added(t, 'android', (it) => {
    it.media = { ...SONG, artwork_hash: hash };
    it.artwork = picture;
  });
  await until(() => state('artwork'), 'the artwork');
  const key = state('artwork');
  assert.equal((await run(fake.musicGetArtwork(key))).image, picture.toString('base64'));
  // The next song already started when Gladys asks.
  tv.artwork = Buffer.from('another picture');
  assert.equal((await fake.musicGetArtwork(key)).success, false);
  tv.play({ ...SONG, title: 'No picture' });
  await shown('title', 'No picture');
  assert.equal(state('artwork'), '');
});

test('LG: asks twice, and does not believe what it read before a command', async (t) => {
  const { fake, tv, device, set, state, shown } = await added(t, 'webos', (it) => {
    it.media = { ...SONG };
  });
  await shown('title', 'Song');
  // LG sends no event for its player: a poll tells the next title at once, not a minute later.
  tv.media = { ...SONG, title: 'Next' };
  await fake.poll(device);
  assert.equal(state('title'), 'Next');
  // It reads its player every ten seconds at most.
  tv.playerJustRead = true;
  await run(set('playback_state', 0));
  // The second one surely starts after the command.
  await fake.poll(device);
  await fake.poll(device);
  assert.equal(state('playback_state'), 0, 'LG still says "playing" for a few seconds');
});

test('Samsung never says which app is open: its list only opens them', async (t) => {
  const { fake, tv, device, set, state, names } = await added(t, 'tizen', (it) => {
    it.app = VIDEO;
  });
  await fake.poll(device);
  assert.deepEqual(names('app'), ['Video']);
  assert.equal(state('app'), undefined);
  await run(set('app', VIDEO.package));
  assert.equal(tv.sent('tv/launch').length, 1);
  assert.equal(state('app'), undefined);
});

test('the controls added by an update are filled as soon as the user adds them', async (t) => {
  const { fake, gladys, tv, device, id, state } = await added(t, 'android');
  await fake.deviceCreated({ ...device, features: device.features.slice(0, 4) });
  const published = fake.states.length;
  await gladys.fake.deviceUpdated(device);
  const since = fake.states.slice(published).map((it) => it.device_feature_external_id);
  assert.ok(since.includes(id('volume')), 'the volume');
  assert.equal(state('volume'), tv.volume);
});

test('what a TV sends reaches Gladys as one short line', async (t) => {
  const { fake, tv, state, shown, names } = await added(t, 'android', (it) => {
    it.apps = [{ package: 'com.example.video', label: 'Vi\ndeo \u202e' }];
  });
  await until(() => fake.discoveredDevices[0].features.some(({ name }) => name === 'App'), 'App');
  assert.deepEqual(names('app'), ['Vi deo', 'Other / Autre']);
  tv.play({
    state: 'playing',
    title: `${'a'.repeat(199)}🎵`,
    artist: 'Ba\u2028nd\u0000',
    album: 7,
  });
  await shown('playback_state', 1);
  assert.deepEqual(
    [state('title'), state('artist'), state('album')],
    ['a'.repeat(199), 'Ba nd', ''],
  );
  tv.show({ package: 'com.example.new\n', label: `New\r\n${'x'.repeat(2000)}` });
  tv.emit('remote.key', { key: 'red', name: 'Red', gesture: 'constructor', count: 1 });
  await until(() => fake.sceneEvents.length === 1, 'the trigger');
  const [{ data: app }] = fake.sceneEvents;
  assert.deepEqual([app.app, app.package], [`New ${'x'.repeat(196)}`, 'com.example.new']);
});

test('fires a trigger when another app is on the screen', async (t) => {
  const { fake, tv, device } = await added(t, 'webos');
  await fake.poll(device);
  tv.show({ package: 'com.example.video', label: null });
  tv.show(null);
  tv.show({ package: 'com.example.radio', label: 'Radio' });
  tv.show({ package: 'com.example.game', label: null });
  await until(() => fake.sceneEvents.length === 3, 'the triggers');
  const about = { tv: device.external_id, tv_name: 'TV 1' };
  assert.deepEqual(fake.sceneEvents, [
    // LG leaves out the name of an app: it is in its list.
    { key: 'app_changed', data: { ...about, app: 'Video', package: 'com.example.video' } },
    { key: 'app_changed', data: { ...about, app: 'Radio', package: 'com.example.radio' } },
    {
      key: 'app_changed',
      data: { ...about, app: 'com.example.game', package: 'com.example.game' },
    },
  ]);
});
