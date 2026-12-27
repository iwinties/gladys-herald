import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refused, run, setup, until } from './helpers/setup.js';

const ADDRESS = 'rtsp://user:hunter2@cam/1';

async function started(t) {
  const context = await setup(t);
  const { fake, app, tv } = context;
  app.cameraTest.hold = 20;
  tv.diagnostics = {
    platform: { os: 'webos', os_version: '9.2' },
    media_attempts: [
      { codec: 'jpeg', outcome: 'playing' },
      { codec: 'h264', width: 1920, height: 1080, fps: 25, engine: 'hls_js', outcome: 'stall' },
    ],
  };
  await run(fake.action('save_camera', { name: 'Gate', address: ADDRESS }));
  const begin = async () => {
    const result = fake.action('test_camera', {});
    const [id] = await until(() => tv.cards.size && [...tv.cards.keys()], 'the camera');
    const media = (event) => tv.emit('card.media', { id, kind: 'video', ...event });
    return { result, id, media };
  };
  return { ...context, begin };
}

test('says that a camera plays, with the facts about its video', async (t) => {
  const { tv, begin } = await started(t);
  const { result, id, media } = await begin();
  assert.deepEqual(tv.cards.get(id).video, { url: ADDRESS });
  media({ state: 'playing' });
  const { message } = await run(result);
  assert.equal(
    message.fr,
    "La caméra s'affiche sur TV 1. (LG webOS 9.2, Herald 0.4.0, H264, 1920×1080, 25 fps, hls_js, stall)",
  );
  assert.equal(tv.cards.size, 0, 'the camera leaves the screen');
});

test('says why a camera does not play, or stops after its first picture', async (t) => {
  const { begin } = await started(t);
  const first = await begin();
  first.media({ state: 'failed', failure: 'login' });
  const login = await refused(first.result);
  assert.match(login.en, /does not play on TV 1: wrong user name or password\. \(LG webOS 9\.2/);

  const second = await begin();
  second.media({ state: 'playing' });
  second.media({ state: 'failed', failure: 'timeout', after_first_frame: true });
  const stopped = await refused(second.result);
  assert.match(stopped.fr, /s'est arrêtée sur TV 1 : aucune image n'est arrivée à temps/);
  assert.doesNotMatch(JSON.stringify([login, stopped]), /hunter2|cam\/1/);
});

test('leaves nothing behind, and starts no scene', async (t) => {
  const { app, fake, tv, begin } = await started(t);
  tv.refuse.cards = [409, 'overlay not allowed'];
  await refused(fake.action('test_camera', {}));
  assert.equal(app.tvs.media.size, 0);
  delete tv.refuse.cards;
  const { result, media } = await begin();
  media({ state: 'playing' });
  await run(result);
  assert.equal(app.tvs.media.size, 0);
  // After the end of the test card in the events of the TV.
  const { outputs } = await run(fake.sceneAction('show_notification', { title: 'Gate' }));
  tv.end();
  await until(() => fake.sceneEvents.length, 'the trigger');
  assert.equal(fake.sceneEvents[0].data.card_id, outputs.card_id);
});

test('an answer only repeats words Gladys knows', async (t) => {
  const { tv, begin } = await started(t);
  const errors = t.mock.method(console, 'error', () => {});
  const secret = 'hunter2';
  tv.diagnostics = {
    platform: { os: secret, os_version: secret },
    media_attempts: [
      { codec: secret, width: secret, height: 1080, fps: secret, engine: secret, outcome: secret },
    ],
  };
  const { result, media } = await begin();
  media({ state: 'failed', failure: `${secret}\nrtsp://user:hunter2@cam/1` });
  const answer = await refused(result);
  assert.match(answer.en, /TV 1: the TV does not say why\. \(Herald 0\.4\.0\)$/);
  const logged = errors.mock.calls.map((call) => call.arguments.join(' ')).join('\n');
  assert.match(logged, /TV 1: the camera failed/);
  assert.doesNotMatch(JSON.stringify([answer, logged]), /hunter2/);
});

test('leaves out the facts the TV does not know', async (t) => {
  const { app, tv, begin } = await started(t);
  tv.diagnostics = { platform: { os: 'host', os_version: 'unknown' } };
  app.cameraTest.start = 100;
  const { result } = await begin();
  assert.match((await refused(result)).en, /the TV reported nothing\. \(Herald 0\.4\.0\)/);
});
