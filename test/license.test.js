import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeTv } from './helpers/fake-tv.js';
import { refused, run, setup, until } from './helpers/setup.js';

/** The answer of a button of the Configuration tab. */
const press = async (command) => (await run(command)).message;
const KEY = 'HRLD1.household.signature';
const sentKeys = (tv) => tv.sent('license').map(({ body }) => body.token);
const kept = async (dataDirectory) =>
  JSON.parse(await readFile(join(dataDirectory, 'herald.json'), 'utf8')).license;

test('a key turns Herald Pro on for every TV, and a TV paired later gets it', async (t) => {
  const { fake, tvs, dataDirectory } = await setup(t, 2);
  // Copied with the spaces and the line break of an e-mail.
  const answer = await press(fake.action('activate_pro', { key: ` HRLD1.household.\nsignature ` }));
  assert.deepEqual(
    tvs.map((tv) => [tv.pro, sentKeys(tv)]),
    [
      [true, [KEY]],
      [true, [KEY]],
    ],
  );
  assert.equal(
    answer.en,
    'Herald Pro is active on TV 1, TV 2. Gladys keeps the key and gives it to every paired TV without Herald Pro, unless you turned it off on that TV.',
  );
  assert.match(answer.fr, /^Herald Pro est actif sur TV 1, TV 2\./);
  assert.doesNotMatch(JSON.stringify(answer), /HRLD1/);
  assert.equal(await kept(dataDirectory), KEY);

  const later = await createFakeTv({ name: 'TV 3' });
  t.after(() => later.close());
  await run(fake.action('start_pairing', { address: later.address }));
  await run(fake.action('finish_pairing', { code: later.code }));
  await until(() => later.pro, 'Herald Pro on the TV paired later');
  assert.deepEqual(sentKeys(later), [KEY]);
});

test('a TV where its owner turned Herald Pro off is left alone until the button is asked', async (t) => {
  const { fake, tv, deviceId } = await setup(t);
  await run(fake.action('activate_pro', { key: KEY }));
  tv.pro = false;
  tv.proDeactivated = true;
  await run(fake.poll(fake.discoveredDevices[0]));
  assert.deepEqual(sentKeys(tv), [KEY]);

  // An empty form, or only a TV, is a question.
  for (const fields of [{}, { tv: deviceId(tv) }]) {
    const answer = await press(fake.action('activate_pro', fields));
    assert.equal(answer.en, 'TV 1: Herald Free. To activate it, check "Send the kept key again".');
  }
  assert.deepEqual(sentKeys(tv), [KEY]);
  await run(fake.action('activate_pro', { resend: true }));
  assert.deepEqual(sentKeys(tv), [KEY, KEY]);
  assert.equal(tv.pro, true);

  // Herald Pro ended without anyone turning it off: the TV gets the key at its next news.
  tv.pro = false;
  await run(fake.poll(fake.discoveredDevices[0]));
  assert.equal(tv.pro, true);

  // An older Herald does not tell whether anyone turned it off.
  tv.pro = false;
  tv.proDeactivated = undefined;
  await run(fake.poll(fake.discoveredDevices[0]));
  assert.equal(tv.pro, false);
});

test('a key given to one TV reaches the others that have no Herald Pro', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 3);
  tvs[2].proDeactivated = true;
  await run(fake.action('activate_pro', { tv: deviceId(tvs[0]), key: KEY }));
  assert.deepEqual(sentKeys(tvs[1]), []);
  for (const device of fake.discoveredDevices) await run(fake.poll(device));
  assert.deepEqual(
    tvs.map(({ pro }) => pro),
    [true, true, false],
  );
});

test('a key the TV refuses is not kept, and what is no key never leaves', async (t) => {
  const { fake, tv, dataDirectory } = await setup(t);
  const wrong = await refused(fake.action('activate_pro', { key: 'HRLD1.another.home' }));
  assert.match(wrong.en, /^The TV does not accept this key\./);
  assert.equal(await kept(dataDirectory), undefined);

  const before = tv.requests.length;
  const text = await refused(fake.action('activate_pro', { key: 'my key' }));
  assert.equal(text.en, 'This is not a Herald Pro key. It starts with HRLD1.');
  assert.equal(tv.requests.length, before);
});

test('a TV that refused the kept key is not offered it again at each poll', async (t) => {
  const { fake, app, tv } = await setup(t);
  await app.store.setLicense('HRLD1.expired.signature');
  await run(fake.poll(fake.discoveredDevices[0]));
  await run(fake.poll(fake.discoveredDevices[0]));
  assert.deepEqual(sentKeys(tv), ['HRLD1.expired.signature']);
});

test('without a key the button tells which TVs have Herald Pro', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  tvs[1].pro = true;
  const answer = await press(fake.action('activate_pro', {}));
  assert.equal(
    answer.en,
    'TV 1: Herald Free. TV 2: Herald Pro is active. Paste a key to activate Herald Pro.',
  );
  assert.equal(
    answer.fr,
    'TV 1 : Herald Free. TV 2 : Herald Pro est actif. Collez une clé pour activer Herald Pro.',
  );
  assert.deepEqual(tvs.flatMap(sentKeys), []);
});

test('forgetting the key removes it from the integration, and the TVs keep Herald Pro', async (t) => {
  const { fake, tv, dataDirectory } = await setup(t);
  await run(fake.action('activate_pro', { key: KEY }));
  const answer = await press(fake.action('activate_pro', { forget: true }));
  assert.match(answer.en, /^Gladys no longer keeps the key\./);
  assert.equal(await kept(dataDirectory), undefined);
  assert.equal(tv.pro, true);
  const none = await refused(fake.action('activate_pro', { resend: true }));
  assert.equal(none.en, 'Gladys keeps no key. Paste it in Household key.');

  // Nothing is left to give a TV that loses Herald Pro.
  tv.pro = false;
  await run(fake.poll(fake.discoveredDevices[0]));
  assert.deepEqual(sentKeys(tv), [KEY]);
});

test('a late answer of a TV does not bring back a key that was forgotten or replaced', async (t) => {
  const { fake, app, tvs, deviceId, dataDirectory } = await setup(t, 3);
  const [first, second, third] = tvs;
  const NEWER = 'HRLD1.newer.signature';
  second.validKey = NEWER;
  /** Send these fields to a TV that does not answer yet. Resolves with how to let it answer. */
  const late = async (tv, fields) => {
    const { promise, resolve } = Promise.withResolvers();
    tv.hold.license = promise;
    const before = sentKeys(tv).length;
    const answer = press(fake.action('activate_pro', { tv: deviceId(tv), ...fields }));
    await until(() => sentKeys(tv).length > before, 'the key to be sent');
    return () => {
      resolve();
      return answer;
    };
  };
  const forget = () => run(fake.action('activate_pro', { forget: true }));
  /** The key a TV without Herald Pro gets by itself. */
  const offered = async () => {
    third.pro = false;
    const before = sentKeys(third).length;
    await run(fake.poll(fake.discoveredDevices[2]));
    return sentKeys(third).slice(before);
  };

  // Sent again, then forgotten.
  await app.store.setLicense(KEY);
  let release = await late(first, { resend: true });
  await forget();
  assert.match((await release()).en, /does not keep this key: it was forgotten or replaced/);
  assert.equal(await kept(dataDirectory), undefined);
  assert.deepEqual(await offered(), []);

  // Pasted, then forgotten.
  release = await late(first, { key: KEY });
  await forget();
  assert.match((await release()).fr, /ne conserve pas cette clé/);
  assert.deepEqual([await kept(dataDirectory), await offered()], [undefined, []]);

  // Forgotten, then pasted.
  await forget();
  release = await late(first, { key: KEY });
  assert.match((await release()).en, /Gladys keeps the key/);
  assert.deepEqual([await kept(dataDirectory), await offered()], [KEY, [KEY]]);

  // A newer key, whichever TV answers first.
  third.validKey = NEWER;
  release = await late(first, { key: KEY });
  await run(fake.action('activate_pro', { tv: deviceId(second), key: NEWER }));
  await release();
  assert.deepEqual([await kept(dataDirectory), await offered()], [NEWER, [NEWER]]);
  release = await late(second, { key: NEWER });
  await run(fake.action('activate_pro', { tv: deviceId(first), key: KEY }));
  assert.equal(await kept(dataDirectory), KEY);
  await release();
  assert.equal(await kept(dataDirectory), KEY);

  // Sending the kept key again meanwhile decides nothing.
  release = await late(second, { key: NEWER });
  await run(fake.action('activate_pro', { tv: deviceId(first), resend: true }));
  await release();
  assert.equal(await kept(dataDirectory), NEWER);

  // Nor does a newer key that no TV accepts.
  await app.store.setLicense(KEY);
  release = await late(second, { key: NEWER });
  await refused(fake.action('activate_pro', { tv: deviceId(third), key: 'HRLD1.another.home' }));
  await release();
  assert.equal(await kept(dataDirectory), NEWER);
});

test('a refusal for Herald Pro says where to activate it', async (t) => {
  const { fake, tv } = await setup(t);
  tv.refuse['categories/doorbell'] = [402, 'pro required'];
  const error = await refused(
    fake.action('edit_category', { category: 'doorbell', size: 'small' }),
  );
  assert.match(
    error.en,
    /Activate it in the configuration of the Herald integration, or in Herald on the TV\./,
  );
});
