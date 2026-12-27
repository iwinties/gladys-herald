import assert from 'node:assert/strict';
import { test } from 'node:test';
import { added, run, until } from './helpers/setup.js';

const save = async (fake, ...names) => {
  for (const name of names) {
    await run(fake.action('save_camera', { name, address: `rtsp://192.0.2.1/${name}` }));
  }
};
const last = (tv) => tv.sent('monitors').at(-1).body;

test('shows many cameras in turn, on a wall or with the remote', async (t) => {
  const { fake, tv } = await added(t, 'android');
  await save(fake, 'Gate', 'Garden', 'Garage');
  const show = async (fields) => {
    const { outputs } = await run(fake.sceneAction('show_many_cameras', fields));
    assert.equal(outputs.tv_count, 1);
    const { id, icon, category: _category, ...body } = last(tv);
    assert.deepEqual([id, icon], [outputs.card_id, 'camera']);
    return { ...body, streams: body.streams.map(({ name }) => name) };
  };
  const all = ['Gate', 'Garden', 'Garage'];
  assert.deepEqual(await show({}), {
    mode: 'wall',
    start: 'minimized',
    streams: all,
    style: {},
  });
  // Each mode only gets what it knows: the TV refuses the rest.
  const fields = { interval: 20, per_page: 9, title: 'Outside', duration: 60, position: 'top' };
  const card = { title: 'Outside', start: 'minimized', style: { placement: 'top', duration: 60 } };
  assert.deepEqual(await show({ ...fields, mode: 'wall' }), {
    ...card,
    mode: 'wall',
    interval: 20,
    max: 9,
    streams: all,
  });
  assert.deepEqual(await show({ ...fields, mode: 'rotate', cameras: 'garage; Gate\n' }), {
    ...card,
    mode: 'rotate',
    interval: 20,
    streams: ['Garage', 'Gate'],
  });
  const single = await show({ ...fields, mode: 'single', fullscreen: true });
  assert.deepEqual(single, { ...card, mode: 'single', start: 'expanded', streams: all });
});

test('explains why many cameras are not shown', async (t) => {
  const { fake, tv } = await added(t, 'webos', (it) => {
    it.pro = false;
  });
  const error = async (fields) => (await fake.sceneAction('show_many_cameras', fields)).error;
  assert.match(await error({}), /Save a camera.*Enregistrez d'abord/);
  await save(fake, 'A', 'B', 'C', 'D', 'E');
  assert.match(await error({ cameras: 'A, Z' }), /No saved camera has this name.*A, B, C, D, E/);
  assert.match(await error({ cameras: 'A,'.repeat(17) }), /takes 16 cameras/);
  assert.match(await error({ mode: 'rotate' }), /does not change the camera by itself/);
  assert.match(await error({ interval: 10 }), /pages of a wall with the remote/);
  assert.match(await error({ per_page: 5 }), /shows 4 cameras at once/);
  assert.equal(tv.cards.size, 0);
  // Five cameras are two pages of a wall, also in Herald Free.
  await run(fake.sceneAction('show_many_cameras', {}));
  assert.equal(last(tv).streams.length, 5);
});

test('counts the TVs that accepted several cameras', async (t) => {
  const { fake, tv, pair, stream } = await added(t, 'webos');
  await save(fake, 'Gate');
  const other = await pair();
  // As since version 0.2.0: every TV that took the request, whatever it does with it.
  const old = (fields) => fake.sceneAction('show_cameras', { camera_1: 'Gate', ...fields });
  const many = (fields) => fake.sceneAction('show_many_cameras', fields);
  const count = async (command) => (await run(command)).outputs.tv_count;
  assert.deepEqual([await count(old()), await count(many())], [2, 2]);
  tv.setDnd(true);
  assert.deepEqual([await count(old()), await count(many())], [2, 1], 'one leaves them out');
  other.screenOn = false;
  assert.deepEqual([await count(old()), await count(many())], [2, 1], 'one waits for its screen');
  assert.equal(await count(many({ duration: 60 })), 0, 'too late once the screen is on');

  // Those that wait can still be left out: they never showed, so they do not close.
  const waiting = [...other.cards.keys()];
  const kept = stream(other).cards.size;
  for (const id of waiting) other.emit('card.skipped', { id, reason: 'dnd' });
  await until(() => stream(other).cards.size === 0, 'the cards to be forgotten');
  assert.ok(kept >= 2);
  assert.equal(fake.sceneEvents.length, 0);
  await other.close();
  assert.deepEqual([await count(old()), await count(many())], [1, 0]);
});

test('runs a camera tour saved on the TV', async (t) => {
  const { fake, tv } = await added(t, 'tizen');
  const tour = (fields) => fake.sceneAction('run_tour', fields);
  const count = async (fields) => (await run(tour(fields))).outputs.tv_count;
  const sent = () => tv.sent('tours/run').at(-1)?.body;
  assert.match((await tour({})).error, /TV 1 has no camera tour. Make one/);

  tv.tours = [{ id: 'outside', name: 'Outside' }];
  assert.equal(await count({}), 1);
  assert.deepEqual(sent(), { id: 'outside', action: 'start' });
  tv.tours.push({ id: 'inside', name: 'Inside' });
  assert.match((await tour({})).error, /name of a tour of TV 1: Outside, Inside/);
  assert.match((await tour({ tour: 'Garden' })).error, /Outside, Inside/);
  assert.equal(await count({ tour: 'INSIDE' }), 1);
  // Without a name, the one that is running.
  assert.equal(await count({ command: 'next' }), 1);
  assert.deepEqual(sent(), { id: 'inside', action: 'next' });
  assert.match((await tour({ tour: 'outside', command: 'pause' })).error, /tour is not running/);
  assert.equal(await count({ command: 'stop' }), 1);
  assert.equal(await count({ command: 'stop' }), 0);
  assert.match((await tour({ command: 'next' })).error, /No camera tour is running on TV 1/);

  // Other names: a tour is found by its own, letter by letter, and only shown on one line.
  tv.tours = ['Front  door', 'Front door', 'FRONT DOOR', 'Twin', 'Twin', 'Gar\u202eden'].map(
    (name, index) => ({ id: `tour-${index}`, name }),
  );
  for (const [name, id] of [
    ['Front door', 'tour-1'],
    ['Front  door', 'tour-0'],
    ['front  door', 'tour-0'],
  ]) {
    assert.equal(await count({ tour: name }), 1);
    assert.equal(sent().id, id);
  }
  const before = tv.sent('tours/run').length;
  for (const name of ['front door', 'Twin']) {
    assert.match((await tour({ tour: name })).error, /Several camera tours.*Plusieurs rondes/);
  }
  assert.match((await tour({ tour: 'Gar den' })).error, /TV 1: Front door, .*, Gar den\. \//);
  assert.equal(tv.sent('tours/run').length, before);

  tv.tours = [{ id: 'outside', name: 'Outside' }];
  tv.viewing.selection = 'guest';
  assert.match((await tour({ tour: 'outside' })).error, /guest mode of TV 1.*mode invité/);
  tv.viewing.selection = 'normal';
  tv.pro = false;
  assert.match((await tour({ tour: 'outside' })).error, /tours saved on the TV need Herald Pro/);
});
