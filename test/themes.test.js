import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../src/app.js';
import { fetchTheme, themeCode } from '../src/themes.js';
import { added as addedTv, refused, run, setup, until } from './helpers/setup.js';

const DUSK = {
  v: 1,
  kind: 'look',
  name: 'Dusk',
  style: { corner: 'large', background: '#23364A' },
};
// What Home Assistant calls the same design: both keep one theme on the TV.
const DUSK_ID = 'web_abd7160c1f46a064';
const CODE = 'HT-N7KA-4QPW';

/** A gallery that knows the designs given by code, and remembers what it was asked. */
function gallery(designs = { [CODE]: DUSK }) {
  const asked = [];
  const lookUpTheme = async (code) => {
    asked.push(code);
    if (!designs[code])
      throw Object.assign(new Error('unknown'), { text: { en: 'no', fr: 'non' } });
    return designs[code];
  };
  return { asked, lookUpTheme };
}

const lastCard = (tv) =>
  tv
    .sent('cards')
    .filter(({ method }) => method === 'POST')
    .at(-1)?.body;
const custom = (tv) => tv.looks.filter(({ builtin }) => !builtin);

test('a card goes in the category the scene chose, and in General without one', async (t) => {
  const { fake, tv } = await setup(t);
  await run(fake.action('save_camera', { name: 'Gate', address: 'rtsp://192.0.2.1/live' }));
  await run(fake.sceneAction('show_camera', { camera: 'Gate', category: 'doorbell' }));
  assert.equal(lastCard(tv).category, 'doorbell');
  await run(fake.sceneAction('show_cameras', { camera_1: 'Gate', category: 'camera' }));
  assert.equal(tv.sent('monitors').at(-1).body.category, 'camera');
  fake.sceneAction('ask', { question: 'Open?', answer_1: 'Yes', wait: 1, category: 'alarm' });
  await until(() => lastCard(tv).category === 'alarm', 'the question');

  await run(fake.sceneAction('show_notification', { title: 'Post', category: 'reminder' }));
  assert.equal(lastCard(tv).category, 'reminder');
  // A scene saved with a duration, before the category took its place: Gladys drops it.
  assert.equal('duration' in lastCard(tv).style, false);

  await run(fake.sceneAction('show_camera', { camera: 'Gate', category: '' }));
  await run(fake.sceneAction('show_notification', { title: 'Plain' }));
  const plain = tv.sent('cards').slice(-2);
  assert.deepEqual(
    plain.map(({ body }) => 'category' in body),
    [false, false],
  );
});

/** A TV added to Gladys, with the Theme list of its device. */
async function added(t, options) {
  const context = await setup(t, 1, options);
  const { fake, gladys, tv } = context;
  const id = gladys.externalIds('tv', tv.id).feature('theme');
  await fake.deviceCreated(fake.discoveredDevices[0]);
  const feature = () =>
    fake.discoveredDevices[0].features.find(({ external_id: item }) => item === id);
  const names = () => feature().supported_options?.map(({ label }) => label);
  await until(names, 'the themes of the TV');
  return { ...context, id, feature, names, state: () => fake.lastState(id) };
}

test('the device of a TV lists its themes, and follows what the TV gets', async (t) => {
  const { fake, tv, names, state, feature } = await added(t);
  assert.deepEqual(names().slice(0, 2).concat(names().at(-1)), ['Classic', 'Glass', 'Cinema PiP']);
  assert.equal(names().length, 10);
  assert.equal(feature().supported_options[1].value, 'glass');
  await until(() => state() === 'glass', 'the theme of the TV');

  // A theme made on the TV, or imported, joins the list. Herald Pro brings its own.
  tv.saveLook('web_1', { name: 'Dusk', style: { corner: 'large' } });
  await until(() => names().at(-1) === 'Dusk', 'the new theme');
  tv.pro = true;
  tv.emit('license.changed', { pro: true });
  await until(() => names().includes('terminal'), 'the themes of Herald Pro');
  // A TV that did not say so is caught by the next poll.
  tv.pro = false;
  await fake.poll(fake.discoveredDevices[0]);
  await until(() => !names().includes('terminal'), 'the end of Herald Pro');

  // Chosen on the TV itself: Gladys shows it.
  tv.putCategory('general', { look: 'banner' });
  await until(() => state() === 'banner', 'the change made on the TV');
});

test('choosing in the list of the device changes the theme of the TV', async (t) => {
  const { fake, tv, feature, state } = await added(t);
  const [device] = fake.discoveredDevices;
  await run(fake.setValue(device, feature(), 'paper-note'));
  assert.equal(tv.theme, 'paper-note');
  assert.equal(state(), 'paper-note');

  const { error } = await fake.setValue(device, feature(), 'gone');
  assert.match(error, /no longer has this theme.*n'a plus ce thème/);
  assert.equal(tv.theme, 'paper-note');
});

test('after Herald Pro, offers the themes the TV still shows', async (t) => {
  const { fake, tv, device, names, state, set, shown } = await addedTv(t, 'android', (it) => {
    for (const id of ['web_4', 'web_3', 'web_2', 'web_1']) {
      it.saveLook(id, { name: `Mine ${id.at(-1)}`, style: { corner: 'large' } });
    }
    it.theme = 'web_1';
  });
  const mine = () => names('theme').filter((name) => name.startsWith('Mine'));
  const end = async () => {
    tv.pro = false;
    await run(fake.poll(device));
  };
  await shown('theme', 'web_1');
  assert.equal(mine().length, 4);
  // The one saved last, which comes first in the list of the TV.
  await end();
  assert.deepEqual(mine(), ['Mine 2', 'Mine 3', 'Mine 4']);
  assert.equal(state('theme'), 'classic', 'what the TV shows in its place');
  const { error } = await set('theme', 'web_1');
  assert.match(error, /only shows the first 3 of your own.*que les 3 premiers de vos propres/);

  const { content } = await run(fake.widgetGet('message', { settings: {}, language: 'en' }));
  const [choice, own] = ['theme', 'delete_theme'].map((key) =>
    content.components
      .find(({ action }) => action?.key === key)
      .action.fields.at(-1)
      .options.map(({ label }) => label.en)
      .filter((name) => name.startsWith('Mine')),
  );
  assert.deepEqual(choice, mine());
  assert.deepEqual(own.sort(), ['Mine 1', ...mine()], 'any of them can be deleted');
  const press = (value) =>
    fake.widgetAction(
      'message',
      'delete_theme',
      { language: 'en' },
      {
        settings: {},
        values: { look: value },
      },
    );
  await run(press(`${tv.id}/web_1`));
  assert.equal(tv.looks.filter(({ builtin }) => !builtin).length, 3);

  // A TV that had Herald before Herald Free had limits shows more, an old Herald shows them all.
  tv.pro = true;
  tv.saveLook('web_1', { name: 'Mine 1', style: { corner: 'large' } });
  tv.freeLooks = 32;
  await end();
  assert.equal(mine().length, 4);
  tv.pro = true;
  await run(fake.poll(device));
  tv.freeLooks = undefined;
  await end();
  assert.equal(mine().length, 4);
});

test('a code of Design Studio puts its theme on the TV, and the messages use it', async (t) => {
  const { asked, lookUpTheme } = gallery();
  const { fake, tv } = await setup(t, 1, { lookUpTheme });
  const { message } = await run(fake.action('import_theme', { code: ' ht n7ka-4qpw ' }));
  assert.deepEqual(asked, [CODE]);
  assert.deepEqual(custom(tv), [{ id: DUSK_ID, name: 'Dusk', builtin: false, style: DUSK.style }]);
  assert.equal(tv.theme, DUSK_ID);
  assert.match(message.fr, /« Dusk » est sur TV 1, et ses messages l'utilisent/);

  // Without the box the theme waits to be chosen.
  tv.theme = 'glass';
  const kept = await run(fake.action('import_theme', { code: CODE, use: false }));
  assert.equal(tv.theme, 'glass');
  assert.match(kept.message.en, /Choose it in the Theme list of the TV, or in the widget/);
});

test('a design pasted as text never leaves the home', async (t) => {
  const { asked, lookUpTheme } = gallery();
  const { fake, tv } = await setup(t, 1, { lookUpTheme });
  await run(fake.action('import_theme', { code: JSON.stringify(DUSK) }));
  assert.deepEqual(asked, []);
  assert.equal(custom(tv)[0].name, 'Dusk');
});

test('Herald Free lets one design in for a whole Gladys, and keeps it adjustable', async (t) => {
  const other = { ...DUSK, name: 'Dawn' };
  const { lookUpTheme } = gallery({ [CODE]: DUSK, 'HT-AAAA-BBBB': other });
  const { fake, tvs, deviceId, dataDirectory } = await setup(t, 2, { lookUpTheme });
  const tv = deviceId(tvs[0]);
  await run(fake.action('import_theme', { tv, code: CODE }));

  const limit = await refused(fake.action('import_theme', { tv, code: 'HT-AAAA-BBBB' }));
  assert.match(limit.en, /already used its free import/);
  assert.match(limit.fr, /import gratuit/);
  const elsewhere = await refused(
    fake.action('import_theme', { tv: deviceId(tvs[1]), code: CODE }),
  );
  assert.match(elsewhere.en, /already used its free import/);
  assert.deepEqual(
    tvs.map((it) => custom(it).length),
    [1, 0],
  );

  // The same name on the same TV: changed within the day, it is saved again.
  const changed = { ...DUSK, style: { corner: 'small' } };
  await run(fake.action('import_theme', { tv, code: JSON.stringify(changed) }));
  assert.deepEqual(custom(tvs[0])[0].style, { corner: 'small' });

  // A restart forgets nothing.
  const { imports } = JSON.parse(await readFile(join(dataDirectory, 'herald.json'), 'utf8'));
  assert.equal(imports.length, 1);
  const again = createApp(createFakeGladys(), { dataDirectory, lookUpTheme });
  t.after(() => again.tvs.streams.close());
  await again.start();
  await assert.rejects(again.themes.import({ tv, code: 'HT-AAAA-BBBB' }), /free import/);

  // After the day, only the design as it was last saved.
  again.store.imports[0].until = Date.now() - 1;
  await again.themes.import({ tv, code: JSON.stringify(changed) });
  await assert.rejects(again.themes.import({ tv, code: CODE }), /free import/);
});

test('Herald Pro on the TV lets every design in', async (t) => {
  const other = { ...DUSK, name: 'Dawn' };
  const { lookUpTheme } = gallery({ [CODE]: DUSK, 'HT-AAAA-BBBB': other });
  const { fake, tv, app } = await setup(t, 1, { lookUpTheme });
  tv.pro = true;
  await run(fake.action('import_theme', { code: CODE }));
  await run(fake.action('import_theme', { code: 'HT-AAAA-BBBB' }));
  assert.deepEqual(
    custom(tv).map(({ name }) => name),
    ['Dusk', 'Dawn'],
  );
  assert.deepEqual(app.store.imports, []);
});

test('a design the TV refuses does not use the free import', async (t) => {
  const moving = { ...DUSK, name: 'Aurora', style: { background_effect: 'bloom' } };
  const newer = { ...DUSK, name: 'Newer', style: { unknown: 1 } };
  const { lookUpTheme } = gallery();
  const { fake, tv } = await setup(t, 1, { lookUpTheme });
  const pro = await refused(fake.action('import_theme', { code: JSON.stringify(moving) }));
  assert.match(pro.en, /TV 1 did not save this theme: it needs Herald Pro/);
  const old = await refused(fake.action('import_theme', { code: JSON.stringify(newer) }));
  assert.match(old.fr, /Mettez Herald à jour sur la TV/);
  assert.equal(tv.theme, 'glass');

  await run(fake.action('import_theme', { code: CODE }));
  assert.equal(custom(tv).length, 1);
});

test('says what is wrong with a code, in the language of the user', async (t) => {
  const panel = { v: 1, kind: 'controls', name: 'Panel', style: {}, labels: ['A'], panel: {} };
  const { lookUpTheme } = gallery({ 'HT-CCCC-DDDD': panel });
  const { fake, tv } = await setup(t, 1, { lookUpTheme });
  const bad = (code) => refused(fake.action('import_theme', { code }));
  assert.match((await bad('HT-CCCC-DDDD')).fr, /panneau Quick Controls/);
  assert.match((await bad('dusk')).en, /Enter its code, such as HT-N7KA-4QPW/);
  assert.match((await bad('')).en, /Enter its code/);
  assert.match((await bad('{"v":1,"kind":"look","name":"Empty","style":{}}')).en, /Enter its code/);
  assert.equal(tv.sent(`looks/${DUSK_ID}`).length, 0);
});

test('reads a theme code however it was typed, and nothing else', () => {
  assert.equal(themeCode('ht-n7ka-4qpw'), CODE);
  assert.equal(themeCode(' HT N7KA 4QPW '), CODE);
  // No I, O, 0 or 1 in a code.
  assert.equal(themeCode('HT-N7KA-4QP0'), undefined);
  assert.equal(themeCode('{"v":1}'), undefined);
  assert.equal(themeCode(undefined), undefined);
});

test('asks the gallery for the code alone, and trusts only an answer for that code', async (t) => {
  const answers = [];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return answers.shift();
  });
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

  answers.push(reply({ theme: { code: CODE, design: DUSK } }));
  assert.deepEqual(await fetchTheme(CODE), DUSK);
  assert.equal(calls[0].url, `https://herald.tbrkr.co/v1/themes/${CODE}`);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.body, undefined);

  answers.push(reply({ error: 'Theme not found.' }, 404));
  await assert.rejects(fetchTheme(CODE), /No theme has this code/);
  answers.push(reply({ theme: { code: 'HT-AAAA-BBBB', design: DUSK } }));
  await assert.rejects(fetchTheme(CODE), /could not be fetched/);
  answers.push(reply({ theme: { code: CODE, design: { ...DUSK, pad: 'x'.repeat(20000) } } }));
  await assert.rejects(fetchTheme(CODE), /could not be fetched/);
  answers.push(reply({}, 429));
  await assert.rejects(fetchTheme(CODE), /could not be fetched/);
});
