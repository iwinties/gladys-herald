import assert from 'node:assert/strict';
import { test } from 'node:test';
import { added, run, setup, until } from './helpers/setup.js';

const last = (tv) =>
  tv
    .sent('cards')
    .filter(({ method }) => method === 'POST')
    .at(-1)?.body;

test('shows a notification while the TV says it', async (t) => {
  const { fake, tv } = await added(t, 'android', (it) => {
    it.pro = false;
  });
  const speak = async (fields) =>
    (await run(fake.sceneAction('speak_notification', fields))).outputs;
  const { card_id: id, ...counts } = await speak({
    title: 'Washer',
    message: 'Finished',
    speech: 'The washer is done',
    volume: 40,
    chime: false,
    position: 'top',
    priority: 'high',
  });
  assert.deepEqual(counts, { tv_count: 1, spoken_count: 1 });
  assert.deepEqual(last(tv), {
    id,
    title: 'Washer',
    message: 'Finished',
    priority: 'high',
    announce: { text: 'The washer is done', volume: 40, chime: false },
    style: { placement: 'top' },
  });
  await speak({ title: 'Dinner' });
  assert.deepEqual(last(tv).announce, {}, 'the TV says the title');

  // Shown in silence: the scene can tell, and the log says why when Gladys knows the reason.
  const logs = t.mock.method(console, 'log', () => {});
  for (const silence of [
    { ok: true, skipped: 'quiet' },
    { ok: false, status: 503, error: 'speech engine not ready' },
    { ok: false, status: 400, error: 'bad\nBearer token-1' },
  ]) {
    tv.silence = silence;
    const { tv_count: shown, spoken_count: spoken } = await speak({ title: 'Dinner' });
    assert.deepEqual([shown, spoken], [1, 0]);
  }
  const said = logs.mock.calls.map((call) => call.arguments.at(-1));
  assert.equal(said.length, 3);
  assert.match(said[0], /viewing mode does not allow sound/);
  assert.match(said[1], /no text-to-speech engine/);
  assert.match(said[2], /a reason Gladys does not know/);
  logs.mock.restore();
  tv.screenOn = false;
  const { tv_count: shown, spoken_count: spoken } = await speak({ title: 'Dinner' });
  assert.deepEqual([shown, spoken], [0, 0]);
  const { error } = await fake.sceneAction('speak_notification', { speech: 'Hello' });
  assert.match(error, /Enter a title or a message/);
});

test('forgets a card whose speech was stopped before it showed', async (t) => {
  const { app, fake, tv, stream } = await added(t, 'android');
  const speak = async (title) =>
    (await run(fake.sceneAction('speak_notification', { title, button_1: 'OK' }))).outputs.card_id;
  await speak('Stopped');
  assert.equal(stream(tv).cards.size, 1);
  await run(fake.sceneAction('stop_sound', {}));
  await until(() => stream(tv).cards.size === 0, 'the card to be forgotten');
  assert.equal(fake.sceneEvents.length, 0, 'it never showed: it did not close');

  // The speech is over, the card is still there and can be pressed: also when the TV is too
  // busy to say so.
  for (const refusal of [undefined, [503, 'busy']]) {
    const before = fake.sceneEvents.length;
    const id = await speak('Said');
    tv.refuse[`cards/${id}`] = refusal;
    tv.say();
    tv.hush('played');
    await until(() => tv.sent(`cards/${id}`).length, 'the question about the card');
    tv.press('button_1');
    await until(() => fake.sceneEvents.length === before + 2, 'the triggers');
    assert.equal(stream(tv).cards.size, 0);
  }

  // The end of a speech can overtake the answer that names it.
  const { streams } = app.tvs;
  const answer = Promise.withResolvers();
  await streams.watch(tv.id, 'gladys_early', () => {});
  streams.speaks(tv.id, 'gladys_early', answer.promise);
  const over = stream(tv).silence('job-1');
  answer.resolve({ announce: { job: 'job-1' } });
  await over;
  assert.equal(stream(tv).cards.size, 0);
});

test('forgets a card that its category had the TV say, and that never showed', async (t) => {
  const { fake, tv, stream } = await added(t, 'android', (it) => {
    it.reads = ['reminder'];
  });
  const show = async () => {
    const fields = { title: 'Bins', category: 'reminder', button_1: 'OK' };
    return (await run(fake.sceneAction('show_notification', fields))).outputs.card_id;
  };
  await show();
  await run(fake.sceneAction('stop_sound', {}));
  await until(() => stream(tv).cards.size === 0, 'the card to be forgotten');

  // Nobody will answer a question that never showed.
  const question = { question: 'Lock?', answer_1: 'Yes', category: 'reminder', wait: 3600 };
  const asked = run(fake.sceneAction('ask', question));
  await until(() => tv.unsaid.size, 'the question');
  await run(fake.sceneAction('stop_sound', {}));
  assert.equal((await asked).outputs.answer_number, 0);

  // A TV that is too busy to say whether it has the card is asked again, but not for ever.
  let hud = 0;
  const happens = async () => {
    tv.openHud((hud += 1) % 2 === 1);
    await until(() => stream(tv).cursor === tv.events.length, 'the event');
  };
  for (const answers of [true, false]) {
    const id = await show();
    const looks = () => tv.sent(`cards/${id}`).length;
    tv.refuse[`cards/${id}`] = [503, 'busy'];
    tv.hush();
    await until(looks, 'the first question');
    assert.equal(stream(tv).cards.size, 1);
    if (answers) {
      delete tv.refuse[`cards/${id}`];
      await happens();
      await until(() => stream(tv).cards.size === 0, 'the card to be forgotten');
    } else {
      for (let events = 0; events < 20; events += 1) await happens();
      assert.ok(looks() < 20);
    }
  }
  // This one showed: once the TV said so, it is only waited for.
  const id = await show();
  tv.say();
  tv.hush('played');
  await until(() => stream(tv).cards.get(id).looks === 0, 'the answer of the TV');
  await happens();
  assert.equal(tv.sent(`cards/${id}`).length, 1);
  assert.equal(fake.sceneEvents.length, 0);
});

test('a long title is the same on the TV and in the triggers', async (t) => {
  const { fake, tv } = await added(t, 'android');
  // Gladys drops the whole event for one text of more than 1000 characters.
  const title = `${'a'.repeat(119)}🎵${'b'.repeat(2000)}`;
  await run(fake.sceneAction('show_notification', { title, button_1: 'OK' }));
  tv.press('button_1');
  await run(fake.sceneAction('show_cameras', { title, camera_1: 'rtsp://cam/1' }));
  tv.end();
  await until(() => fake.sceneEvents.length === 3, 'the triggers');
  const titles = [last(tv), tv.sent('monitors')[0].body].concat(
    fake.sceneEvents.map(({ data }) => data),
  );
  assert.deepEqual(
    titles.map((it) => it.title),
    Array(5).fill('a'.repeat(119)),
  );
  const asked = run(fake.sceneAction('ask', { question: title, answer_1: 'OK' }));
  await until(() => tv.cards.size, 'the question');
  assert.equal(last(tv).title, 'a'.repeat(119));
  tv.press('button_1');
  await asked;
});

test('shows a web page', async (t) => {
  const { fake, tv } = await added(t, 'webos');
  const page = (fields) => fake.sceneAction('show_web_page', fields);
  const { outputs } = await run(
    page({ url: 'http://192.0.2.1/map', title: 'Map', height: 500, zoom: 80, duration: 0 }),
  );
  assert.deepEqual(last(tv), {
    id: outputs.card_id,
    title: 'Map',
    web: { url: 'http://192.0.2.1/map', height: 500, zoom: 80 },
    style: { duration: 0, stacking: 'stack' },
  });
  // A page needs no title.
  await run(page({ url: 'https://example.com', position: 'fullscreen', size: 'full' }));
  assert.deepEqual(last(tv).web, { url: 'https://example.com' });
  assert.deepEqual(last(tv).style, {
    placement: 'fullscreen',
    size: 'full',
    stacking: 'stack',
  });
  assert.match((await page({})).error, /Enter the address of a page/);
  // What a TV finds no host in, or refuses, and what it should not hold.
  for (const [url, error] of [
    ['rtsp://cam/1', /must start with http.*doit commencer par http/],
    ['https:example.com', /must start with http/],
    ['https:///map', /must start with http/],
    ['https://user:hunter2@example.com', /without a user name.*sans nom d'utilisateur/],
    ['https://example.com/my map', /%20.*%20/],
    ['https://example.com/a\nb', /%20/],
  ]) {
    const refusal = (await page({ url })).error;
    assert.match(refusal, error, url);
    assert.doesNotMatch(refusal, /hunter2/);
  }
  tv.pro = false;
  assert.match((await page({ url: 'https://example.com' })).error, /needs Herald Pro/);
});

test('a number a TV would refuse names its field, before any TV is asked', async (t) => {
  const { fake, tv } = await added(t, 'android');
  await run(fake.action('save_camera', { name: 'Gate', address: 'rtsp://192.0.2.1/1' }));
  const page = { url: 'https://example.com' };
  // The three actions that ask how long.
  const views = [
    ['show_camera', { camera: 'Gate' }],
    ['show_many_cameras', {}],
    ['show_web_page', page],
  ];
  tv.requests.length = 0;
  for (const [action, fields, label] of [
    ['show_camera', { camera: 'Gate', duration: 5.5 }, /^Duration \(s\) is 5\.5.*Durée \(s\)/],
    ['show_many_cameras', { per_page: 2.5 }, /^Cameras per page is 2\.5.*nombre entier/],
    ['show_many_cameras', { mode: 'rotate', interval: 7.25 }, /^Interval/],
    ['show_web_page', { ...page, height: 300.5 }, /^Height/],
    ['show_web_page', { ...page, zoom: 99.9 }, /^Zoom/],
    ['speak_notification', { title: 'Hi', volume: 33.3 }, /^Volume/],
    ['speak', { text: 'Hi', volume: 33.3 }, /^Volume/],
    ['ask', { question: 'Q', answer_1: 'A', wait: 7.5 }, /^Wait/],
    ...views.flatMap(([action, fields]) =>
      [1, 2].map((duration) => [
        action,
        { ...fields, duration },
        /^Duration \(s\) is [12]\. Enter 0, or.*Durée \(s\) vaut [12]\. Saisissez 0, ou/,
      ]),
    ),
  ]) {
    assert.match((await fake.sceneAction(action, fields)).error, label, action);
  }
  assert.equal(tv.requests.filter(({ route }) => !route.startsWith('events')).length, 0);
  for (const [action, fields] of views) {
    for (const duration of [0, 3]) {
      await run(fake.sceneAction(action, { ...fields, duration }));
      assert.equal([...tv.cards.values()].at(-1).style.duration, duration);
    }
  }
  // Minutes become seconds.
  await run(fake.sceneAction('set_status', { name: 'a', text: 'b', expires: 0.5 }));
  assert.equal([...tv.chips.values()][0].expires, 30);
});

test('leaves out only the TVs that cannot show a web page', async (t) => {
  const { fake, tv, pair } = await added(t, 'tizen', (it) => {
    it.browser = false;
  });
  const page = () => fake.sceneAction('show_web_page', { url: 'https://example.com' });
  assert.match((await page()).error, /cannot show a web page on this TV.*ne peut pas afficher/);
  const other = await pair((it) => {
    it.pro = true;
  });
  assert.equal((await run(page())).outputs.tv_count, 1);
  assert.equal(tv.cards.size, 0);
  assert.equal(other.cards.size, 1);
});

test('asks a question with three answers', async (t) => {
  const { fake, tv } = await setup(t);
  const question = { question: 'Gate?', answer_1: 'Open', answer_2: 'Wait', answer_3: 'Call' };
  const refusedOnFree = await fake.sceneAction('ask', question);
  assert.match(refusedOnFree.error, /shows two answers.*affiche deux réponses/);
  tv.pro = true;
  const asked = run(fake.sceneAction('ask', question));
  await until(() => tv.cards.size, 'the question');
  tv.press('button_3');
  const { answer_number: number, answer } = (await asked).outputs;
  assert.deepEqual([number, answer], [3, 'Call']);
});
