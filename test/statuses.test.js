import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTile } from '../src/statuses.js';
import { Store } from '../src/store.js';
import { added, run, setup, until } from './helpers/setup.js';

const chips = (tv) => [...tv.chips.values()];
/** What Gladys heard of the presses of statuses and tiles. */
const heard = (fake) =>
  fake.sceneEvents.filter(({ key }) => key === 'status_pressed').map(({ data }) => data);
const pressed = (fake) => heard(fake).map(({ name }) => name);
/** Resolves once what the TV told before has been read. */
const read = async (fake, tv) => {
  const before = fake.sceneEvents.length;
  tv.emit('remote.key', { key: 'red', name: 'Red', gesture: 'single_press', count: 1 });
  await until(() => fake.sceneEvents.length > before, 'the events');
};
const scenes = (fake) => ({
  status: (fields) => fake.sceneAction('set_status', fields),
  tile: (fields) => fake.sceneAction('set_tile', fields),
  clear: async (fields) =>
    (await run(fake.sceneAction('clear_status', fields))).outputs.status_count,
});

test('a status with a button leaves the TV and starts a scene when it is pressed', async (t) => {
  const { fake, tv, device } = await added(t, 'webos');
  const { status } = scenes(fake);
  await run(
    status({ name: 'Washer', text: 'Finished', detail: 'Since\n10:42', button: 'Unloaded' }),
  );
  const [{ occurrence, ...shown }] = chips(tv);
  assert.ok(occurrence);
  assert.deepEqual(shown, {
    text: 'Finished',
    sublabel: 'Since 10:42',
    variant: 'tile',
    expires: 0,
    button: { id: 'press', label: 'Unloaded' },
  });
  assert.equal(tv.chips.size, 1);
  tv.pressChip('Unloaded');
  await until(() => fake.sceneEvents.length, 'the trigger');
  assert.equal(tv.chips.size, 0);
  // The button of Home Assistant is not one of Gladys.
  tv.chips.set('ha_chip', { text: 'Gate', button: { id: 'open', label: 'Open' } });
  tv.pressChip('Open');
  await run(status({ name: 'washer', text: 'Again', button: 'Done' }));
  tv.pressChip('Done');
  await until(() => fake.sceneEvents.length === 2, 'the second trigger');
  const data = { tv: device.external_id, tv_name: 'TV 1' };
  assert.deepEqual(fake.sceneEvents, [
    { key: 'status_pressed', data: { ...data, name: 'Washer' } },
    { key: 'status_pressed', data: { ...data, name: 'washer' } },
  ]);
});

test('a tile shows what Gladys knows and stays when it is pressed', async (t) => {
  const { fake, tv } = await added(t, 'android');
  const { tile } = scenes(fake);
  const show = async (fields) => {
    await run(tile({ name: 'Lamp', ...fields }));
    assert.equal(tv.chips.size, 1);
    const { occurrence, ...chip } = chips(tv)[0];
    assert.equal(Boolean(occurrence), Boolean(chip.button));
    return chip;
  };
  assert.deepEqual(await show({ state: '1', value: '21.5 °C', icon: 'mdi:lightbulb' }), {
    source: 'quick_controls',
    visibility: 'on_demand',
    kind: 'control',
    text: 'Lamp',
    sublabel: '21.5 °C',
    icon: 'mdi:lightbulb',
    color: '#FFB300',
    state: 'on',
    indicator: 'toggle',
    variant: 'square',
    position: 'bottom_right',
    button: { id: 'press', label: 'Lamp', keep: true, confirm: false },
  });
  tv.pressChip('Lamp');
  await until(() => fake.sceneEvents.length, 'the trigger');
  assert.equal(fake.sceneEvents[0].data.name, 'Lamp');
  assert.equal(tv.chips.size, 1);

  const off = await show({ state: '0', color: '#42A5F5', look: 'tile', position: 'top' });
  assert.deepEqual(
    [off.state, off.color, off.variant, off.position],
    ['off', '#94A3B8', 'tile', 'top'],
  );
  assert.equal((await show({ state: 'on', color: '#42A5F5' })).color, '#42A5F5');
  assert.equal((await show({ press: 'confirm' })).button.confirm, true);
  const plain = await show({});
  assert.deepEqual([plain.state, plain.indicator], [undefined, 'action']);
  const shown = await show({ press: 'no' });
  assert.deepEqual([shown.kind, shown.indicator, shown.button], ['status', 'none', undefined]);
});

test('reads the state and the level of a tile from the value of a device', async (t) => {
  const { fake, tv } = await added(t, 'android');
  const { tile } = scenes(fake);
  const show = async (fields) => {
    await run(tile({ name: 'Lamp', ...fields }));
    return chips(tv)[0];
  };
  const states = { on: ['1', 'ON', 'Ouvert', '45', 'true'], off: ['0', 'off', 'éteint', '-1'] };
  for (const [state, values] of Object.entries(states)) {
    for (const value of values) assert.equal((await show({ state: value })).state, state, value);
  }
  const dimmed = await show({ level: '45,4 %' });
  assert.deepEqual(dimmed.meter, { value: 45, min: 0, max: 100, unit: '%' });
  assert.deepEqual([dimmed.state, dimmed.indicator], ['on', 'level']);
  assert.equal((await show({ level: '0' })).state, 'off');
  assert.equal((await show({ level: '80', state: '0' })).state, 'off');

  const error = async (fields) => (await tile({ name: 'Lamp', ...fields })).error;
  assert.match(await error({ state: 'maybe' }), /"maybe" is not a state.*n'est pas un état/);
  assert.match(await error({ level: '254' }), /number from 0 to 100/);
  assert.match(await error({ level: 'high' }), /number from 0 to 100/);
  assert.match(await error({ name: '' }), /Enter a name/);
  assert.match(await error({ value: 'x'.repeat(41) }), /too long/);
});

test('removes the statuses and the tiles separately', async (t) => {
  const { fake, tv } = await added(t, 'tizen');
  const { status, tile, clear } = scenes(fake);
  tv.chips.set('ha_chip', {});
  await run(status({ name: 'Lamp', text: 'On' }));
  await run(status({ name: 'Door', text: 'Open' }));
  await run(tile({ name: 'Lamp' }));
  await run(tile({ name: 'Fan' }));
  assert.equal(await clear({ name: 'lamp', kind: 'tile' }), 1);
  assert.deepEqual(
    chips(tv).map(({ text }) => text),
    [undefined, 'On', 'Open', 'Fan'],
  );
  // Scenes saved before there were tiles only name the status.
  assert.equal(await clear({}), 2);
  assert.equal(await clear({ kind: 'tile' }), 1);
  assert.deepEqual([...tv.chips.keys()], ['ha_chip']);

  // The name of a tile is on the screen, on one line. The name of a status never was, and is
  // taken as it is since version 0.2.0.
  await run(tile({ name: 'Living  room\nlamp' }));
  assert.equal(await clear({ name: 'Living  room\nlamp', kind: 'tile' }), 1);
  await run(status({ name: 'Living  room', text: 'On' }));
  assert.equal(await clear({ name: 'Living room' }), 0);
  assert.equal(await clear({ name: 'Living  room' }), 1);
});

test('says what Herald Free and an older Herald do not show', async (t) => {
  const { fake, tv } = await added(t, 'android', (it) => {
    it.pro = false;
  });
  const { status, tile } = scenes(fake);
  await run(tile({ name: 'Lamp' }));
  await run(tile({ name: 'Fan' }));
  assert.match(
    (await tile({ name: 'Gate' })).error,
    /shows 2 Quick Controls.*Remove one.*affiche 2 tuiles.*Retirez-en une/,
  );
  // One that is there still changes.
  await run(tile({ name: 'Fan', state: 'on' }));
  assert.match((await tile({ name: 'Fan', look: 'quick_control' })).error, /filled look needs/);
  for (const name of ['a', 'b', 'c']) await run(status({ name, text: name }));
  assert.match((await status({ name: 'd', text: 'd' })).error, /shows 3 statuses/);

  tv.pro = true;
  for (let index = 0; index < 8; index += 1) await run(tile({ name: `Tile ${index}` }));
  assert.match((await tile({ name: 'Gate' })).error, /no room for one more/);
});

test('does not send an older Herald what it would leave out', async (t) => {
  const { fake, tv } = await setup(t);
  const { status, tile } = scenes(fake);
  const old = /too old for this. Update it.*Mettez-le à jour/;
  assert.match((await tile({ name: 'Lamp' })).error, old);
  assert.match((await status({ name: 'a', text: 'a', button: 'OK' })).error, old);
  assert.match((await status({ name: 'a', text: 'a', detail: 'b' })).error, old);
  assert.equal(tv.chips.size, 0);
  await run(status({ name: 'a', text: 'a' }));
  assert.equal(tv.chips.size, 1);
  // Herald was updated since Gladys last read what this TV can do.
  const { about } = tv;
  tv.about = () => ({ ...about(), chip_actions_v1: true });
  await run(tile({ name: 'Lamp' }));
  assert.equal(tv.chips.size, 2);
});

test('a press only starts the scene of what its TV shows', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 2, { make: 'android' });
  const { tile, status } = scenes(fake);
  for (const tv of tvs) tv.pro = true;
  const [first, second] = tvs;
  // Each TV keeps the name it was given, and only for what it shows.
  await run(tile({ tvs: [deviceId(first)], name: 'Gate' }));
  await run(tile({ tvs: [deviceId(second)], name: 'GATE' }));
  await run(status({ tvs: [deviceId(first)], name: 'Washer', text: 'Done', button: 'OK' }));
  first.pressChip('Gate');
  await until(() => heard(fake).length === 1, 'the first trigger');
  second.pressChip('GATE');
  await until(() => heard(fake).length === 2, 'the second trigger');
  assert.deepEqual(
    heard(fake).map(({ tv, name }) => [tv, name]),
    [
      [deviceId(first), 'Gate'],
      [deviceId(second), 'GATE'],
    ],
  );

  const idOf = (tv, text) => [...tv.chips].find(([, chip]) => chip.text === text)[0];
  const washer = idOf(first, 'Done');
  const { occurrence } = first.chips.get(washer);
  second.emit('chip.button', { id: washer, button: 'press', occurrence });
  await read(fake, second);
  first.emit('chip.button', { id: washer, button: 'other', occurrence });
  first.emit('chip.button', { id: washer, button: 'press', occurrence: 'earlier' });
  first.emit('chip.button', { id: washer, button: 'press' });
  await read(fake, first);
  assert.equal(heard(fake).length, 2);
  first.pressChip('OK');
  await until(() => heard(fake).length === 3, 'the third trigger');
  // It left the TV: the same press cannot come twice.
  first.emit('chip.button', { id: washer, button: 'press', occurrence });
  await read(fake, first);
  assert.deepEqual(pressed(fake), ['Gate', 'GATE', 'Washer']);
});

test('two things to press on one TV never have the same name in scenes', async (t) => {
  const { fake, app, tvs, deviceId } = await setup(t, 2, { make: 'android' });
  const { tile, status, clear } = scenes(fake);
  for (const tv of tvs) tv.pro = true;
  const [tv, other] = tvs;
  const on = (it, fields) => ({ tvs: [deviceId(it)], ...fields });
  const lock = { text: 'Locked', button: 'Open' };
  const shown = () => chips(tv).map(({ text }) => text);

  await run(status(on(tv, { name: 'Side gate', ...lock })));
  // A tile has its name on one line: the trigger would tell the name of the status.
  for (const name of ['Side gate', 'Side  gate', 'Side\ngate']) {
    assert.match(
      (await tile(on(tv, { name }))).error,
      /On TV 1.* status "Side gate" already.*Sur TV 1.* le statut « Side gate » porte déjà/,
    );
  }
  assert.deepEqual(shown(), ['Locked']);
  // Nothing to press, another TV, or another name.
  await run(tile(on(tv, { name: 'Side gate', press: 'no' })));
  await run(tile(on(other, { name: 'Side gate' })));
  await run(tile(on(tv, { name: 'Side door' })));
  assert.match(
    (await status(on(tv, { name: 'Side door', ...lock }))).error,
    /the Quick Control "Side door" already.*la tuile « Side door » porte déjà/,
  );
  // The name of a status keeps its two spaces, in the trigger too.
  await run(status(on(tv, { name: 'Side  door', ...lock })));
  await run(status(on(tv, { name: 'Side gate', ...lock, text: 'Open' })));

  // Free again once the other is removed, pressed, or gone from the TV by itself.
  assert.equal(await clear({ name: 'Side gate' }), 1);
  await run(tile(on(tv, { name: 'Side gate' })));
  tv.pressChip('Side gate');
  await until(() => heard(fake).length === 1, 'the trigger');
  assert.deepEqual(pressed(fake), ['Side gate']);
  await clear({ kind: 'tile' });
  await run(status(on(tv, { name: 'Washer', text: 'Done', button: 'OK', expires: 60 })));
  assert.match((await tile(on(tv, { name: 'Washer' }))).error, /already has this name/);
  const [[id]] = [...tv.chips].filter(([, { text }]) => text === 'Done');
  tv.chips.delete(id);
  await run(tile(on(tv, { name: 'Washer' })));
  assert.equal(app.store.tvs.get(tv.id).chips[id], undefined);
});

test('what a TV refuses changes nothing of what a press there means', async (t) => {
  const { fake, app, tv } = await added(t, 'android');
  const { tile, clear } = scenes(fake);
  const bound = () => Object.values(app.store.tvs.get(tv.id)?.chips ?? {}).map((it) => it.name);
  tv.refuse[`chips/${readTile({ name: 'Lamp' }).id}`] = [409, 'too many chips'];
  assert.match((await tile({ name: 'Lamp' })).error, /no room for one more/);
  assert.deepEqual(bound(), []);
  tv.refuse = {};
  await run(tile({ name: 'Lamp' }));
  await run(tile({ name: 'Fan' }));
  const order = () => chips(tv).map(({ text }) => text);
  const [{ occurrence }] = chips(tv);
  // The same tile keeps its place, and a press on its way to Gladys still counts.
  await run(tile({ name: 'Lamp', state: 'on' }));
  assert.deepEqual(order(), ['Lamp', 'Fan']);
  assert.equal(chips(tv)[0].occurrence, occurrence);

  tv.refuse[`chips/${readTile({ name: 'Lamp' }).id}`] = [409, 'too many chips'];
  assert.match((await tile({ name: 'LAMP' })).error, /no room for one more/);
  tv.pressChip('Lamp');
  await until(() => heard(fake).length, 'the trigger');
  assert.deepEqual(pressed(fake), ['Lamp']);

  tv.refuse = {};
  await run(tile({ name: 'LAMP' }));
  tv.pressChip('LAMP');
  await until(() => heard(fake).length === 2, 'the trigger of the new name');
  assert.deepEqual(pressed(fake), ['Lamp', 'LAMP']);
  await run(tile({ name: 'Lamp', press: 'no' }));
  assert.deepEqual(bound(), ['Fan']);
  assert.equal(await clear({ kind: 'tile' }), 2);
  assert.deepEqual(bound(), []);
  await run(tile({ name: 'Fan' }));
  await run(fake.action('unpair_tv', {}));
  assert.deepEqual(bound(), []);
});

test('still knows the name of a tile after a restart, but not of every tile ever', async (t) => {
  const { fake, app, tv, dataDirectory } = await added(t, 'webos');
  const { tile } = scenes(fake);
  await run(tile({ name: 'Lamp' }));
  const names = (store) => Object.values(store.tvs.get(tv.id).chips).map(({ name }) => name);
  const restarted = new Store(dataDirectory);
  await restarted.load();
  assert.deepEqual(names(restarted), ['Lamp']);

  const { store, tvs } = app;
  const bind = (id) => tvs.statuses.bind(tv.id, `gladys_${id}`, { name: id });
  await Promise.all(Array.from({ length: 199 }, (_, index) => bind(`${index}`)));
  await run(tile({ name: 'Lamp' }));
  await bind('one more');
  assert.equal(names(store).length, 200);
  assert.ok(names(store).includes('Lamp'));
  assert.equal(names(store).includes('0'), false);
});
