// The controls of the TV device that change the settings of Herald.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { added, run, setup, until } from './helpers/setup.js';

test('each control changes one setting of the TV, and shows what the TV kept', async (t) => {
  const { tv, set, state } = await added(t, 'tizen');
  const cases = [
    ['clock', 1, 'display', 'clock_enabled', true],
    ['chime', 0, 'audio', 'chime', false],
    ['announcement_volume', 45, 'audio', 'volume_tv', 45],
    ['clock_visibility', 'with_cards', 'display', 'clock_visibility', 'with_cards'],
    ['status_visibility', 'on_demand', 'display', 'chip_visibility', 'on_demand'],
    ['video_decoder', 'software', 'display', 'video_decoder', 'software'],
  ];
  for (const [key, value, group, name, expected] of cases) {
    const others = structuredClone(tv.settings);
    others[group][name] = expected;
    await run(set(key, value));
    assert.deepEqual(tv.settings, others, key);
    assert.equal(state(key), value, key);
  }
});

test('a slider only sends what Herald takes', async (t) => {
  const { tv, set, state, heard, feature } = await added(t, 'webos');
  // A scene can compute any number, Herald dims by steps of 5 and up to 60.
  for (const [asked, taken] of [
    [33, 35],
    [31.9, 30],
    [100, 60],
    [-4, 0],
  ]) {
    await run(set('dim', asked));
    assert.equal(tv.settings.display.tint_opacity, taken);
    assert.equal(state('dim'), taken);
  }
  // Gladys keeps the value it asked for, unless it is told that the TV answers with its own: also
  // when that is the value it already had.
  assert.equal(feature('dim').has_feedback, true);
  const before = heard('dim');
  await run(set('dim', 1));
  assert.deepEqual([state('dim'), heard('dim')], [0, before + 1]);
  await run(set('announcement_volume', 45.5));
  assert.equal(tv.settings.audio.volume_tv, 46);
});

test('follows the settings changed on the TV itself', async (t) => {
  const { tv, shown } = await added(t, 'android');
  await shown('dim', 0);
  tv.settings.display.tint_opacity = 25;
  tv.settings.display.clock_visibility = 'on_demand';
  tv.settings.audio.chime = false;
  tv.changed();
  await shown('dim', 25);
  await shown('clock_visibility', 'on_demand');
  await shown('chime', 0);
});

test('opens and closes the HUD, and follows it', async (t) => {
  const { tv, set, state, shown } = await added(t, 'android');
  await shown('hud', 0);
  await run(set('hud', 1));
  assert.deepEqual([tv.hud, state('hud')], [true, 1]);
  tv.openHud(false);
  await shown('hud', 0);
  tv.hudRefusal = 'HUD is empty';
  assert.match((await set('hud', 1)).error, /nothing to show.*rien à afficher/);
  assert.equal(state('hud'), 0);
});

test('changes the viewing mode, and follows it', async (t) => {
  const { tv, set, state, shown, names } = await added(t, 'android');
  await shown('viewing_mode', 'normal');
  assert.equal(names('viewing_mode').length, 6);
  await run(set('viewing_mode', 'cinema'));
  assert.deepEqual([tv.viewing.selection, state('viewing_mode')], ['cinema', 'cinema']);
  tv.select('night');
  await shown('viewing_mode', 'night');
  tv.pro = false;
  assert.match((await set('viewing_mode', 'gaming')).error, /needs Herald Pro/);
  // Herald Free keeps the way back.
  await run(set('viewing_mode', 'normal'));
  assert.equal(tv.viewing.selection, 'normal');
});

test('every control waits for the answer of the TV, and gets one', async (t) => {
  const { fake, tv, set, heard } = await added(t, 'android', (it) => {
    it.media = { state: 'playing' };
  });
  // The TV is told with what it already has: Gladys waits all the same.
  for (const [key, value] of [
    ['do_not_disturb', 0],
    ['clock', 0],
    ['dim', 0],
    ['status_visibility', 'always'],
    ['theme', 'glass'],
    ['hud', 0],
    ['viewing_mode', 'normal'],
    ['volume', 20],
    ['mute', 0],
  ]) {
    await run(set(key, value));
    const before = heard(key);
    await run(set(key, value));
    assert.equal(heard(key), before + 1, key);
  }
  const { features } = fake.discoveredDevices[0];
  // Those have nothing to answer with: a push button, and a sound to play.
  assert.deepEqual(
    features
      .filter((it) => !it.read_only && !it.has_feedback)
      .map(({ external_id: id }) => id.split(':').at(-1)),
    ['speaker', 'turn_on'],
  );
  assert.equal(tv.dnd, false);
});

test('the speaker of the box shows on the few that have one', async (t) => {
  const without = await added(t, 'android');
  assert.equal(without.feature('speaker_volume'), undefined);
  const { tv, set } = await added(t, 'android', (it) => {
    it.outputs = ['tv', 'speaker'];
  });
  await run(set('speaker_volume', 20));
  await run(set('speaker_at_night', 'never'));
  assert.equal(tv.settings.audio.volume_speaker, 20);
  assert.equal(tv.settings.audio.speaker_at_night, 'never');
});

test('a TV paired before this version gets its controls in the Discovery tab', async (t) => {
  const { app, fake, gladys, tv } = await setup(t, 1, { make: 'webos' });
  const id = gladys.externalIds('tv', tv.id).feature('dim');
  const listed = () => fake.discoveredDevices[0].features.some((it) => it.external_id === id);
  // What an older version of the integration kept of a TV.
  const { can: _can, edition: _edition, pro: _pro, ...before } = app.store.tvs.get(tv.id);
  await app.store.set(before);
  await fake.scanRequest();
  assert.equal(listed(), false);
  // The integration starts again: it asks each TV who it is.
  app.tvs.settings.clear();
  app.tvs.streams.follow([]);
  await fake.scanRequest();
  await until(listed, 'the controls of a TV the user has not added yet');
});
