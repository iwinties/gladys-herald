import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { refused, run, setup, until } from './helpers/setup.js';

const lastCard = (tv) =>
  tv
    .sent('cards')
    .filter(({ method }) => method === 'POST')
    .at(-1)?.body;

const presses = (fake) => fake.sceneEvents.filter(({ key }) => key === 'button_pressed');

test('shows a notification with only what the scene filled in', async (t) => {
  const { fake, tv } = await setup(t);
  const { outputs } = await run(
    fake.sceneAction('show_notification', {
      title: 'Washer',
      message: 'Done',
      icon: 'check',
      image: 'https://example.com/a.png',
      position: 'top',
      category: 'alarm',
      priority: 'high',
      button_1: '',
    }),
  );
  assert.deepEqual(lastCard(tv), {
    id: outputs.card_id,
    title: 'Washer',
    message: 'Done',
    icon: 'check',
    image: { url: 'https://example.com/a.png' },
    category: 'alarm',
    priority: 'high',
    style: { placement: 'top' },
  });
  assert.equal(outputs.tv_count, 1);
});

test('sends to the chosen TVs, or to all of them, whatever one does', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 2);
  await run(fake.sceneAction('show_notification', { tvs: [deviceId(tvs[1])], title: 'One' }));
  assert.deepEqual([tvs[0].cards.size, tvs[1].cards.size], [0, 1]);
  await tvs[0].close();
  const { outputs } = await run(fake.sceneAction('show_notification', { title: 'All' }));
  assert.equal(outputs.tv_count, 1);
  await tvs[1].close();
  const { error } = await fake.sceneAction('show_notification', { title: 'None' });
  assert.match(error, /did not answer.*n'a pas répondu/);
});

test('does not count a TV that skipped the notification', async (t) => {
  const { fake, tv, stream } = await setup(t);
  tv.screenOn = false;
  const { outputs } = await run(
    fake.sceneAction('show_notification', { title: 'Hi', button_1: 'OK' }),
  );
  assert.equal(outputs.tv_count, 0);
  assert.equal(stream(tv).cards.size, 0);
});

test('explains what is missing or wrong, without repeating a camera address', async (t) => {
  const { fake } = await setup(t);
  const error = async (...call) => (await fake.sceneAction(...call)).error;
  assert.match(await error('show_notification', {}), /title or a message/);
  assert.match(
    await error('show_notification', { title: 'a', button_1: 'x'.repeat(25) }),
    /too long/,
  );
  assert.match(await error('speak', { text: ' ' }), /text to say/);
  const camera = await error('show_camera', { camera: 'rtmp://user:hunter2@cam/1' });
  assert.match(camera, /not valid/);
  assert.doesNotMatch(camera, /hunter2/);
  assert.match(
    await error('show_camera', { camera: 'rtsp://cam/1', source: 'mjpeg' }),
    /not valid/,
  );
  const empty = await setup(t, 0);
  const none = await empty.fake.sceneAction('show_notification', { title: 'a' });
  assert.match(none.error, /Pair a TV/);
});

test('fires the trigger once when a button is pressed', async (t) => {
  const { fake, tv, stream, deviceId } = await setup(t);
  const { outputs } = await run(
    fake.sceneAction('show_camera', {
      camera: 'rtsp://cam/1',
      source: 'url',
      title: 'Gate',
      size: 'large',
      button_1: 'Open',
      button_2: 'Ignore',
    }),
  );
  assert.deepEqual(lastCard(tv).video, { url: 'rtsp://cam/1' });
  assert.equal(lastCard(tv).icon, 'camera');
  assert.deepEqual(lastCard(tv).style, { size: 'large', stacking: 'stack' });
  tv.emit('card.button', { id: 'someone_else', button: 'button_1' });
  tv.press('button_1');
  await until(() => presses(fake).length > 0, 'the trigger');
  assert.deepEqual(presses(fake), [
    {
      key: 'button_pressed',
      data: {
        tv: deviceId(tv),
        tv_name: 'TV 1',
        button: 'Open',
        title: 'Gate',
        card_id: outputs.card_id,
      },
    },
  ]);
  assert.equal(stream(tv).cards.size, 0);
});

test('keeps listening while another card has buttons', async (t) => {
  const { fake, tv } = await setup(t);
  const show = (title) => run(fake.sceneAction('show_notification', { title, button_1: 'OK' }));
  const first = await show('First');
  const second = await show('Second');
  tv.end(first.outputs.card_id);
  tv.press('button_1', second.outputs.card_id);
  await until(() => presses(fake).length > 0, 'the trigger');
  assert.deepEqual(
    presses(fake).map(({ data }) => data.title),
    ['Second'],
  );
});

test('drops a press that could be old', async (t) => {
  const { fake, tv, stream } = await setup(t);
  const show = () =>
    run(fake.sceneAction('show_notification', { title: 'Gate', button_1: 'Open' }));
  const listening = () => until(() => tv.waiting.size, 'the long poll');
  const forgotten = () => until(() => stream(tv).cards.size === 0, 'the card to be forgotten');

  await show();
  await listening();
  stream(tv).heardAt -= 61_000;
  tv.press('button_1');
  await forgotten();

  await listening();
  await show();
  tv.reboot();
  await forgotten();
  assert.equal(fake.sceneEvents.length, 0);

  // Listening goes on: the next card works.
  await listening();
  await show();
  tv.press('button_1');
  await until(() => presses(fake).length === 1, 'the trigger');
});

test('gets a press after a short outage, not after a long one', async (t) => {
  const { fake, tv, stream } = await setup(t);
  const show = () =>
    run(fake.sceneAction('show_notification', { title: 'Gate', button_1: 'Open' }));
  const outage = async () => {
    await tv.close();
    await until(() => stream(tv).down, 'the outage');
    tv.press('button_1');
  };

  await show();
  await outage();
  await tv.listen(tv.port);
  await until(() => presses(fake).length === 1, 'the trigger');

  await show();
  await outage();
  stream(tv).heardAt -= 61_000;
  await tv.listen(tv.port);
  await until(() => stream(tv).cards.size === 0, 'the card to be forgotten');
  await until(() => tv.waiting.size, 'the long poll');
  assert.equal(presses(fake).length, 1);
  assert.equal(fake.sceneEvents.length, 2, 'the lost card did not close');
});

test('tells when a card is closed, and why', async (t) => {
  const { fake, tv, stream, deviceId } = await setup(t);
  const show = async (title, fields) =>
    (await run(fake.sceneAction('show_notification', { title, ...fields }))).outputs.card_id;
  const closed = () => fake.sceneEvents.filter(({ key }) => key === 'card_closed');
  const reasons = {
    dismissed: 'dismissed',
    expired: 'expired',
    capped: 'expired',
    cleared: 'removed',
    replaced: 'removed',
    screen_off: 'other',
    failed: 'other',
  };
  // One that waited its turn, and that the TV then left out, was never on the screen.
  tv.emit('card.skipped', { id: await show('Late'), reason: 'dnd' });
  for (const reason of Object.keys(reasons)) tv.end(await show(reason), reason);
  const id = await show('button', { button_1: 'OK' });
  tv.press('button_1');
  tv.emit('card.ended', { id: 'ha_card', reason: 'dismissed' });
  const wall = await run(fake.sceneAction('show_cameras', { camera_1: 'rtsp://cam/1' }));
  tv.end(wall.outputs.card_id);
  await until(() => closed().length === 9, 'the triggers');
  assert.deepEqual(
    closed().map(({ data }) => [data.title, data.reason]),
    [...Object.entries(reasons), ['button', 'button'], ['', 'dismissed']],
  );
  const data = { tv: deviceId(tv), tv_name: 'TV 1', title: 'button', card_id: id };
  assert.deepEqual(closed()[7].data, { ...data, reason: 'button' });
  // A card the TV did not show has nothing to close.
  tv.screenOn = false;
  await show('Hidden');
  assert.equal(stream(tv).cards.size, 0);
  assert.equal(closed().length, 9);
});

test('asks a question and returns the answer', async (t) => {
  const { fake, tv } = await setup(t);
  const asked = run(
    fake.sceneAction('ask', {
      question: 'Open the gate?',
      answer_1: 'Yes',
      answer_2: 'No',
      wait: 30,
    }),
  );
  await until(() => tv.cards.size, 'the question');
  assert.equal(lastCard(tv).style.duration, 30);
  tv.press('button_2');
  assert.deepEqual((await asked).outputs, { answer_number: 2, answer: 'No', tv_name: 'TV 1' });
  assert.equal(fake.sceneEvents.length, 0, 'an answer is not a trigger');
});

test('the first answer closes the question on the other TVs', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  const asked = run(fake.sceneAction('ask', { question: 'Q', answer_1: 'Yes' }));
  await until(() => tvs.every((tv) => tv.cards.size), 'the question');
  tvs[1].press('button_1');
  assert.equal((await asked).outputs.tv_name, 'TV 2');
  await until(() => tvs[0].cards.size === 0, 'the other card to close');
});

test('stops waiting when nobody can answer any more', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  const none = { answer_number: 0, answer: '', tv_name: '' };
  const asked = run(fake.sceneAction('ask', { question: 'Q', answer_1: 'Yes' }));
  await until(() => tvs.every((tv) => tv.cards.size), 'the question');
  tvs[0].end();
  tvs[1].end();
  assert.deepEqual((await asked).outputs, none);

  for (const tv of tvs) tv.screenOn = false;
  const skipped = await run(fake.sceneAction('ask', { question: 'Q', answer_1: 'Yes' }));
  assert.deepEqual(skipped.outputs, none);

  await Promise.all(tvs.map((tv) => tv.close()));
  const { error } = await fake.sceneAction('ask', { question: 'Q', answer_1: 'Yes' });
  assert.match(error, /did not answer/);
});

test('gives up at the end of the wait and removes the question', async (t) => {
  const { fake, tv, stream } = await setup(t);
  // No TV shows a card for a shorter time.
  const { outputs } = await run(
    fake.sceneAction('ask', { question: 'Q', answer_1: 'Yes', wait: 3 }),
  );
  assert.equal(outputs.answer_number, 0);
  await until(() => tv.cards.size === 0, 'the question to close');
  assert.equal(stream(tv).cards.size, 0);
});

test('speaks', async (t) => {
  const { fake, tv } = await setup(t);
  const { outputs } = await run(
    fake.sceneAction('speak', { text: 'Dinner', volume: 0, chime: false }),
  );
  const { request_id: requestId, ...body } = tv.sent('announce')[0].body;
  assert.deepEqual(body, { text: 'Dinner', volume: 0, chime: false });
  assert.ok(requestId);
  assert.equal(outputs.tv_count, 1);
});

test('dismisses only the cards of Gladys', async (t) => {
  const { fake, tv } = await setup(t);
  tv.cards.set('doorbell', { id: 'doorbell' });
  const show = () => run(fake.sceneAction('show_notification', { title: 'Hi' }));
  const { outputs } = await show();
  await show();
  await show();
  const one = await run(fake.sceneAction('dismiss', { card_id: outputs.card_id }));
  assert.equal(one.outputs.card_count, 1);
  const all = await run(fake.sceneAction('dismiss', {}));
  assert.equal(all.outputs.card_count, 2);
  assert.deepEqual([...tv.cards.keys()], ['doorbell']);
});

test('sends a test notification', async (t) => {
  const { fake, tv, deviceId } = await setup(t);
  await run(fake.action('test_notification', { tv: deviceId(tv) }));
  assert.equal(lastCard(tv).title, 'Gladys');
  tv.screenOn = false;
  assert.match(
    (await refused(fake.action('test_notification', {}))).en,
    /TV 1 did not show it: its screen is off/,
  );
  tv.screenOn = true;
  tv.setDnd(true);
  const { fr } = await refused(fake.action('test_notification', {}));
  assert.match(fr, /TV 1 ne l'a pas affiché : Ne pas déranger est activé/);
});

test('a test notification starts no scene, even with the title of another', async (t) => {
  const { fake, tv } = await setup(t);
  await run(fake.action('test_notification', {}));
  tv.end();
  await run(fake.sceneAction('show_notification', { title: 'Gladys' }));
  tv.end();
  await until(() => fake.sceneEvents.length, 'the trigger');
  assert.equal(fake.sceneEvents.length, 1);
  assert.equal(fake.sceneEvents[0].data.card_id, lastCard(tv).id);
});

const JPEG = '/9j/4AAQSkZJRg==';

test('shows the picture of a Gladys camera', async (t) => {
  const { fake, tv } = await setup(t);
  const show = (action, field, value) =>
    fake.sceneAction(action, { title: 'Gate', [field]: value });
  for (const start of ['image/jpg;base64,', 'data:image/jpeg;base64,']) {
    await run(show('show_notification', 'image', start + JPEG));
    assert.deepEqual(lastCard(tv).image, { data: JPEG });
  }
  await run(show('show_camera', 'camera', `image/jpg;base64,${JPEG}`));
  assert.deepEqual(lastCard(tv).image, { data: JPEG });
  assert.equal(lastCard(tv).video, undefined);

  const large = `image/jpg;base64,${'A'.repeat(1_500_000)}`;
  assert.match((await show('show_notification', 'image', large)).error, /larger than 1 MB/);
  assert.match((await show('show_camera', 'camera', '')).error, /last_value_string/);
});

test('shows a saved camera by its name, and keeps its address private', async (t) => {
  const { fake, tv, dataDirectory } = await setup(t);
  const address = 'rtsp://user:hunter2@cam/1';
  const save = (fields) => fake.action('save_camera', fields);
  await run(save({ name: 'Gate', address: 'http://old/1', source: 'mjpeg' }));
  const { message } = await run(save({ name: ' gate ', address }));
  assert.match(message.en, /Saved cameras: gate\.$/);
  await run(save({ name: 'Garden', address: 'http://cam/2', source: 'snapshot' }));

  await run(fake.sceneAction('show_camera', { camera: 'GATE', source: 'whep' }));
  assert.deepEqual(lastCard(tv).video, { url: address });
  assert.equal(lastCard(tv).title, 'gate');

  const { outputs } = await run(
    fake.sceneAction('show_cameras', {
      camera_1: 'gate',
      camera_3: 'Garden',
      camera_4: 'rtsp://c/3',
    }),
  );
  const { body } = tv.sent('monitors')[0];
  assert.equal(body.id, outputs.card_id);
  assert.deepEqual([body.mode, body.start], ['wall', 'minimized']);
  assert.deepEqual(body.streams, [
    { name: 'gate', url: address },
    { name: 'Garden', snapshot: 'http://cam/2' },
    { url: 'rtsp://c/3' },
  ]);

  const unknown = await fake.sceneAction('show_camera', { camera: 'Gat' });
  assert.match(unknown.error, /Saved cameras: gate, Garden/);
  const wrong = async (fields) => (await refused(save(fields))).en;
  assert.match(await wrong({ name: 'x', address: 'ftp://user:hunter2@cam' }), /not valid/);
  assert.match(await wrong({ name: 'rtsp://cam', address }), /Enter a name/);
  assert.match(await wrong({}), /Enter a name/);
  assert.match(await wrong({ name: 'x' }), /Enter a camera address/);
  assert.doesNotMatch(JSON.stringify([fake.requests, fake.wsMessages, unknown]), /hunter2/);

  const restarted = new Store(dataDirectory);
  await restarted.load();
  assert.equal(restarted.cameras.length, 2);

  await run(fake.action('remove_camera', { name: 'Gate' }));
  assert.match(
    (await refused(fake.action('remove_camera', { name: 'Gate' }))).en,
    /cameras: Garden/,
  );
});

test('shows statuses, replaces one by its name and removes them', async (t) => {
  const { fake, tv } = await setup(t);
  tv.chips.set('ha_chip', {});
  const set = (fields) => run(fake.sceneAction('set_status', fields));
  await set({ name: 'Washer', text: 'Running', color: '#4CAF50', position: 'top_right' });
  const before = Date.now() / 1000;
  await set({ name: 'washer ', text: 'Rinse', icon: 'timer', countdown: 10 });
  assert.equal(tv.chips.size, 2);
  const { countdown_until: until_, ...chip } = [...tv.chips.values()].at(-1);
  assert.deepEqual(chip, { text: 'Rinse', icon: 'timer', expires: 600 });
  assert.ok(until_ >= Math.floor(before + 600) && until_ <= before + 605);
  await set({ name: 'Door', text: 'Open' });
  assert.deepEqual([...tv.chips.values()].at(-1), { text: 'Open', expires: 0 });

  const clear = async (fields) =>
    (await run(fake.sceneAction('clear_status', fields))).outputs.status_count;
  assert.equal(await clear({ name: 'WASHER' }), 1);
  assert.equal(await clear({ name: 'WASHER' }), 0);
  assert.equal(await clear({}), 1);
  assert.deepEqual([...tv.chips.keys()], ['ha_chip']);

  const error = async (fields) => (await fake.sceneAction('set_status', fields)).error;
  assert.match(await error({ name: 'a' }), /Enter a text/);
  assert.match(await error({ text: 'a' }), /Enter a name/);
  assert.match(await error({ name: 'a', text: 'x'.repeat(41) }), /too long/);
});

test('plays a sound, and stops it', async (t) => {
  const { fake, tv } = await setup(t);
  await run(fake.sceneAction('play_sound', { url: 'https://example.com/bell.mp3', volume: 30 }));
  const { request_id: requestId, ...body } = tv.sent('announce')[0].body;
  assert.deepEqual(body, { url: 'https://example.com/bell.mp3', chime: false, volume: 30 });
  assert.ok(requestId);
  await run(fake.sceneAction('stop_sound', {}));
  assert.equal(tv.sent('stop').length, 1);
  assert.match((await fake.sceneAction('play_sound', { url: 'bell' })).error, /not valid/);
});

test('opens an app by its name or a link, and controls playback', async (t) => {
  const { fake, tv } = await setup(t);
  tv.pro = true;
  tv.media = { state: 'playing' };
  const open = (app) => fake.sceneAction('open_app', { app });
  const last = () => tv.sent('tv/launch').at(-1).body;
  await run(open('video'));
  assert.deepEqual(last(), { package: 'com.example.video' });
  await run(open('com.example.video'));
  assert.deepEqual(last(), { package: 'com.example.video' });
  await run(open('https://example.com/watch'));
  assert.deepEqual(last(), { uri: 'https://example.com/watch' });
  assert.match((await open('Radio')).error, /not installed on TV 1/);

  await run(fake.sceneAction('control_tv', { command: 'pause' }));
  assert.deepEqual(tv.sent('tv/media')[0].body, { command: 'pause' });
  tv.refuse['tv/media'] = [402, 'Herald Pro required'];
  const { error } = await fake.sceneAction('control_tv', { command: 'pause' });
  assert.match(error, /needs Herald Pro.*nécessite Herald Pro/);
  tv.refuse['tv/media'] = [404, 'unknown path'];
  const old = await fake.sceneAction('control_tv', { command: 'pause' });
  assert.match(old.error, /cannot do this.*ne peut pas faire cela/);
});
