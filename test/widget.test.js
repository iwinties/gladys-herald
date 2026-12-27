import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { run, setup, until } from './helpers/setup.js';

/** The widget as a dashboard shows it, and its buttons by key. */
async function open(fake, settings = {}, language = 'fr') {
  const { content } = await run(fake.widgetGet('message', { settings, language }));
  assert.deepEqual(validateWidgetContent(content), [], 'Gladys must not cut anything');
  const buttons = Object.fromEntries(
    content.components.filter(({ type }) => type === 'button').map((it) => [it.action.key, it]),
  );
  const press = (key, values) =>
    fake.widgetAction('message', key, buttons[key].action.params, {
      settings,
      ...(buttons[key].action.fields && { values: values ?? {} }),
    });
  const states = content.components.find(({ type }) => type === 'status')?.items;
  const fields = buttons.send?.action.fields.map(({ key }) => key);
  return { content, buttons, press, states, fields };
}

const messages = (tv) => tv.sent('cards').map(({ body }) => body?.message);

test('sends a message to the only TV without asking which one', async (t) => {
  const { fake, tv } = await setup(t);
  const widget = await open(fake);
  assert.deepEqual(widget.fields, ['message']);
  assert.deepEqual(widget.states[0].label, 'TV 1');
  assert.equal(widget.states[0].value.fr, 'Allumée');
  const { message } = await run(widget.press('send', { message: 'À table !' }));
  assert.equal(message.fr, 'Envoyé à TV 1.');
  assert.deepEqual(messages(tv), ['À table !']);
});

test('a message is never read aloud, whatever its category does', async (t) => {
  const { fake, tv } = await setup(t);
  tv.reads = ['general'];
  const widget = await open(fake);
  for (const anyway of [false, true]) {
    await run(widget.press('send', { message: 'Your present is here', anyway }));
  }
  assert.deepEqual([tv.cards.size, tv.unsaid.size], [2, 0]);
});

test('lets the user choose a TV, or all of them', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 2);
  const widget = await open(fake);
  const choice = widget.buttons.send.action.fields.find(({ key }) => key === 'tv');
  assert.deepEqual(
    choice.options.map(({ label }) => label.fr),
    ['TV 1', 'TV 2', 'Toutes les TV'],
  );
  await run(widget.press('send', { message: 'one', tv: deviceId(tvs[1]) }));
  await run(widget.press('send', { message: 'both', tv: 'all' }));
  assert.deepEqual(tvs.map(messages), [['both'], ['one', 'both']]);

  const bound = await open(fake, { tv: deviceId(tvs[1]) });
  assert.deepEqual(bound.fields, ['message']);
  await run(bound.press('send', { message: 'mine' }));
  assert.deepEqual(messages(tvs[1]).at(-1), 'mine');
  assert.equal(messages(tvs[0]).length, 1);
});

test('names a TV as the user named it in Gladys', async (t) => {
  const { fake } = await setup(t);
  await fake.deviceCreated({ ...fake.discoveredDevices[0], name: 'Salon' });
  const widget = await open(fake);
  assert.equal(widget.states[0].label, 'Salon');
  const { message } = await run(widget.press('send', { message: 'a' }));
  assert.equal(message.fr, 'Envoyé à Salon.');
});

test('turns Do Not Disturb on and off, and follows it', async (t) => {
  const { fake, tv } = await setup(t);
  let widget = await open(fake);
  assert.equal(widget.buttons.do_not_disturb.label.fr, 'Activer Ne pas déranger');
  const refreshes = fake.widgetRefreshes.length;
  await run(widget.press('do_not_disturb'));
  assert.equal(tv.dnd, true);
  await until(() => fake.widgetRefreshes.length > refreshes, 'the widget to be refreshed');

  widget = await open(fake);
  assert.equal(widget.states[0].value.fr, 'Ne pas déranger');
  assert.equal(widget.buttons.do_not_disturb.label.fr, 'Arrêter Ne pas déranger');
  await run(widget.press('do_not_disturb'));
  assert.equal(tv.dnd, false);
});

test('chooses the TV of Do Not Disturb when there are several', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 2);
  const widget = await open(fake);
  await run(widget.press('do_not_disturb', { tv: deviceId(tvs[1]), on: true }));
  assert.deepEqual([tvs[0].dnd, tvs[1].dnd], [false, true]);
  await run(widget.press('do_not_disturb', { tv: 'all', on: false }));
  assert.deepEqual([tvs[0].dnd, tvs[1].dnd], [false, false]);
});

test('says why a message is not shown, in one language, and can show it anyway', async (t) => {
  const { fake, tv } = await setup(t);
  tv.setDnd(true);
  const widget = await open(fake);
  assert.deepEqual(widget.fields, ['message', 'anyway']);
  assert.equal(
    (await widget.press('send', { message: 'a' })).error,
    "TV 1 ne l'a pas affiché : Ne pas déranger est activé.",
  );
  await run(widget.press('send', { message: 'a', anyway: true }));
  assert.equal(tv.cards.size, 1);
  assert.equal((await widget.press('send', {})).error, 'Saisissez un message.');
  // A language Herald does not speak.
  const german = await open(fake, {}, 'de');
  assert.equal((await german.press('send', {})).error, 'Enter a message.');
});

test('stays useful when a TV is off, and when none is paired', async (t) => {
  const { fake, tv } = await setup(t);
  await tv.close();
  const off = await open(fake);
  assert.equal(off.states[0].value.fr, 'Éteinte');
  assert.equal(off.buttons.do_not_disturb, undefined);
  assert.match((await off.press('send', { message: 'a' })).error, /^La TV n'a pas répondu/);

  const empty = await setup(t, 0);
  const { content } = await open(empty.fake);
  assert.match(content.components[0].text.fr, /Appairez d'abord une TV/);
});

test('changes the theme of the only TV, starting from the one it has', async (t) => {
  const { fake, tv } = await setup(t);
  tv.theme = 'banner';
  const widget = await open(fake);
  const [category, choice, ...others] = widget.buttons.theme.action.fields;
  assert.deepEqual(others, []);
  assert.equal(category.default, 'general');
  assert.equal(category.options.length, 8);
  assert.equal(choice.default, 'banner');
  const names = choice.options.map(({ label }) => label.fr);
  assert.deepEqual(names.slice(0, 2).concat(names.at(-1)), ['Classic', 'Glass', 'Cinema PiP']);

  const { message } = await run(widget.press('theme', { look: 'paper-note' }));
  assert.equal(message.fr, 'TV 1 : le thème est maintenant Paper Note.');
  assert.equal(tv.theme, 'paper-note');

  // With Herald Pro the TV has more of them.
  tv.pro = true;
  const pro = await open(fake);
  assert.equal(pro.buttons.theme.action.fields[1].options.at(-1).value, 'terminal');
});

test('gives one category its own theme, and leaves the others', async (t) => {
  const { fake, tv } = await setup(t);
  const widget = await open(fake);
  await run(widget.press('theme', { category: 'doorbell', look: 'alert' }));
  assert.deepEqual(tv.categoryThemes, { general: 'glass', doorbell: 'alert' });
  const { error } = await widget.press('theme', { category: 'attic', look: 'alert' });
  assert.ok(error);
  assert.equal(tv.categoryThemes.attic, undefined);
});

test('with several TVs, offers the themes they all have', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  tvs[0].saveLook('web_1', { name: 'Dusk', style: { corner: 'large' } });
  const widget = await open(fake);
  const [tv, category, choice] = widget.buttons.theme.action.fields;
  assert.deepEqual([tv.key, category.key], ['tv', 'category']);
  assert.equal(choice.default, undefined);
  assert.equal(
    choice.options.some(({ value }) => value === 'web_1'),
    false,
  );
  await run(widget.press('theme', { tv: 'all', look: 'alert' }));
  assert.deepEqual(
    tvs.map((it) => it.theme),
    ['alert', 'alert'],
  );
});

test('deletes a theme of the user, and says who used it', async (t) => {
  const { fake, tv, app } = await setup(t);
  const own = async () => (await open(fake)).buttons.delete_theme?.action.fields[0].options;
  assert.equal(await own(), undefined, 'the themes of Herald cannot be deleted');
  tv.saveLook('web_1', { name: 'Dusk', style: { corner: 'large' } });
  tv.saveLook('web_2', { name: 'Dawn', style: { corner: 'large' } });
  tv.categoryThemes.doorbell = 'web_1';
  assert.deepEqual(
    (await own()).map(({ label }) => label.fr),
    ['Dusk', 'Dawn'],
  );

  const imports = structuredClone(app.store.imports);
  const widget = await open(fake);
  const [dusk, dawn] = await own();
  const { message } = await run(widget.press('delete_theme', { look: dusk.value }));
  assert.equal(
    message.fr,
    '« Dusk » est supprimé de TV 1. Ces catégories utilisent maintenant Glass : Sonnette.',
  );
  assert.deepEqual(tv.categoryThemes, { general: 'glass', doorbell: 'glass' });
  assert.deepEqual(
    tv.looks.filter(({ builtin }) => !builtin).map(({ name }) => name),
    ['Dawn'],
  );
  assert.deepEqual(app.store.imports, imports, 'a deleted theme does not give an import back');
  assert.equal(
    (await run(widget.press('delete_theme', { look: dawn.value }))).message.en,
    '"Dawn" is deleted from TV 1.',
  );

  // Someone else deleted it meanwhile, or nothing was chosen.
  const { error } = await widget.press('delete_theme', { look: dusk.value });
  assert.match(error, /n'a plus ce thème/);
  assert.match((await widget.press('delete_theme', {})).error, /Choisissez un thème/);
});

test('with several TVs, a theme is deleted from the TV written next to it', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  // The longest name Herald takes.
  const name = 'A theme'.padEnd(40, 'x');
  for (const tv of tvs) tv.saveLook('web_1', { name, style: { corner: 'large' } });
  const widget = await open(fake);
  const { options } = widget.buttons.delete_theme.action.fields[0];
  assert.deepEqual(
    options.map(({ label }) => label.en.slice(-7)),
    [' (TV 1)', ' (TV 2)'],
  );
  assert.ok(options.every(({ label }) => label.en.length <= 40));
  await run(widget.press('delete_theme', { look: options[1].value }));
  assert.deepEqual(
    tvs.map((tv) => tv.looks.some(({ id }) => id === 'web_1')),
    [true, false],
  );
});

test('a Herald that knows no themes keeps its messages', async (t) => {
  const { fake, tv } = await setup(t);
  tv.refuse.looks = [404, 'unknown path'];
  const widget = await open(fake);
  assert.equal(widget.buttons.theme, undefined);
  assert.equal(widget.states[0].value.fr, 'Allumée');
  await run(widget.press('send', { message: 'Still here' }));
  assert.deepEqual(messages(tv), ['Still here']);
});
