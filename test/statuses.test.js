import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { added, run, setup, until } from './helpers/setup.js';

const chips = (tv) => [...tv.chips.values()];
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
  assert.deepEqual(chips(tv), [
    {
      text: 'Finished',
      sublabel: 'Since 10:42',
      variant: 'tile',
      expires: 0,
      button: { id: 'press', label: 'Unloaded' },
    },
  ]);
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
    return chips(tv)[0];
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

test('still knows the name of a tile after a restart, but not of every tile ever', async (t) => {
  const { fake, app, dataDirectory } = await added(t, 'webos');
  const { tile } = scenes(fake);
  await run(tile({ name: 'Lamp' }));
  const restarted = new Store(dataDirectory);
  await restarted.load();
  assert.deepEqual([...restarted.statusNames.values()], ['Lamp']);

  const { store } = app;
  await Promise.all(Array.from({ length: 199 }, (_, index) => store.nameStatus(`${index}`, 'x')));
  await run(tile({ name: 'Lamp' }));
  await store.nameStatus('one more', 'x');
  assert.equal(store.statusNames.size, 200);
  assert.ok([...store.statusNames.values()].includes('Lamp'));
  assert.equal(store.statusNames.has('0'), false);
});
