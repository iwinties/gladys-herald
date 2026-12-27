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

/** An LG TV that Gladys just turned `muted`, on a clock that only `pass` moves. */
async function changed(t, muted) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const pass = (seconds) => t.mock.timers.tick(seconds * 1000);
  const memory = 10_000;
  const context = await added(
    t,
    'webos',
    (it) => {
      it.soundMemory = memory;
      it.muted = !muted;
    },
    { ...TIMES, memory },
  );
  await context.shown('mute', Number(!muted));
  pass(11);
  await run(context.set('mute', Number(muted)));
  assert.deepEqual([context.tv.muted, context.commands()], [muted, ['mute']]);
  return { ...context, pass };
}

const UNCONFIRMED = /did not confirm its sound/;

test('LG: a second press soon after the first one works', async (t) => {
  for (const muted of [true, false]) {
    const { fake, tv, device, set, state, commands, pass } = await changed(t, muted);
    // What Gladys asks meanwhile does not count against it.
    pass(1);
    await fake.poll(device);
    assert.equal(state('mute'), Number(muted));
    // The same again changes nothing.
    await run(set('mute', Number(muted)));
    assert.deepEqual(commands(), ['mute']);
    pass(1);
    await run(set('mute', Number(!muted)));
    assert.deepEqual([tv.muted, state('mute')], [!muted, Number(!muted)]);
    // The ten seconds count from this one now.
    pass(9);
    await run(set('mute', Number(muted)));
    assert.deepEqual([tv.muted, state('mute')], [muted, Number(muted)]);
    assert.deepEqual(commands(), ['mute', 'mute', 'mute']);
  }
});

test('LG: ten seconds after a change, only a new reading counts again', async (t) => {
  // The remote turned the sound on, and nobody asked the TV since: it can read its sound again.
  const first = await changed(t, true);
  first.tv.muted = false;
  first.pass(11);
  await run(first.set('mute', 1));
  assert.deepEqual([first.tv.muted, first.state('mute')], [true, 1]);
  assert.deepEqual(first.commands(), ['mute', 'mute']);

  // Gladys asked it a moment ago: it cannot.
  const { app, tv, set, state, commands, pass } = await changed(t, true);
  pass(5);
  await app.tvs.request(tv.id, 'status');
  pass(5);
  assert.match((await set('mute', 0)).error, UNCONFIRMED);
  assert.deepEqual([tv.muted, state('mute'), commands()], [true, 1, ['mute']]);
});

test('LG: what the TV read after our change counts more than the change', async (t) => {
  for (const muted of [true, false]) {
    const { fake, tv, device, set, state, commands, shown, pass } = await changed(t, muted);
    pass(2);
    tv.muted = !muted;
    tv.readSound();
    await fake.poll(device);
    await shown('mute', Number(!muted));
    pass(2);
    await run(set('mute', Number(muted)));
    assert.deepEqual([tv.muted, state('mute')], [muted, Number(muted)]);
    assert.deepEqual(commands(), ['mute', 'mute']);
  }
});

test('LG: a change that failed is not relied on, nor the one before it', async (t) => {
  const failures = {
    refused: ({ tv }) => {
      tv.refuse['tv/media'] = [409, 'media command failed'];
    },
    'without effect': ({ tv }) => {
      tv.mutes = false;
    },
    'not confirmed': ({ tv, meanwhile }) => {
      meanwhile(() => {
        tv.refuse.status = [500, 'internal error'];
      });
    },
    'without an answer': ({ tv, meanwhile }) => {
      meanwhile(() => tv.close());
    },
  };
  for (const [name, fail] of Object.entries(failures)) {
    const context = await changed(t, true);
    const { tv, set, state, commands, pass } = context;
    const { port } = tv;
    /** Do `work` once the TV has the command, before it answers. */
    const meanwhile = async (work) => {
      const answered = Promise.withResolvers();
      tv.hold['tv/media'] = answered.promise;
      await until(() => commands().length === 2, 'the command');
      await work();
      answered.resolve();
    };
    pass(2);
    fail({ tv, meanwhile });
    assert.equal((await set('mute', 0)).success, false, name);
    // The TV works again, but what became of its sound is not known.
    tv.refuse = {};
    tv.mutes = true;
    await tv.listen(port).catch(() => {});
    pass(2);
    const { length } = commands();
    for (const wanted of [0, 1]) {
      assert.match((await set('mute', wanted)).error, UNCONFIRMED, name);
    }
    assert.deepEqual([state('mute'), commands().length], [1, length], name);
  }
});

test('LG: only a change of ours is relied on, on the TV that made it, as it was paired', async (t) => {
  const context = await changed(t, true);
  const { app, fake, tv, pair, gladys, state, commands, pass } = context;
  // Another TV, that turned its sound off by itself: nothing was changed for Gladys.
  const other = await pair((it) => {
    it.pro = true;
    it.soundMemory = 10_000;
  });
  const device = fake.discoveredDevices.at(-1);
  await fake.deviceCreated(device);
  await app.tvs.updates.lines.get(other.id);
  const mute = (it, on, value) =>
    fake.setValue(on, { external_id: gladys.externalIds('tv', it.id).feature('mute') }, value);
  assert.match((await mute(other, device, 1)).error, UNCONFIRMED);
  pass(11);
  other.muted = true;
  await run(mute(other, device, 1));
  assert.match((await mute(other, device, 0)).error, UNCONFIRMED);
  assert.equal(other.sent('tv/media').length, 0);

  // The first one is paired again, without or with a removal before.
  const set = (value) => mute(tv, context.device, value);
  for (const remove of [false, true]) {
    await run(set(0));
    await run(set(1));
    const { length } = commands();
    if (remove) await run(fake.action('unpair_tv', { tv: context.deviceId(tv) }));
    await run(fake.action('start_pairing', { address: tv.address }));
    await run(fake.action('finish_pairing', { code: tv.code }));
    pass(2);
    assert.match((await set(0)).error, UNCONFIRMED);
    assert.deepEqual([tv.muted, state('mute'), commands().length], [true, 1, length]);
    pass(11);
  }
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
