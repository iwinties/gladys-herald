import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../../src/app.js';
import { createFakeTv } from './fake-tv.js';

// The pauses of the app, made short.
export const TIMES = { reading: 1, memory: 0, pace: 1, look: 5, limit: 5000 };

/**
 * A started integration, with `count` TVs already paired, of one `make` when given.
 * The other options go to the app.
 */
export async function setup(t, count = 1, { make, ...options } = {}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'gladys-herald-'));
  const gladys = createFakeGladys({ scanResults: { mdns: [], ssdp: [] } });
  const app = createApp(gladys, { dataDirectory, times: TIMES, ...options });
  const tvs = [];
  /** Pair one more TV. `prepare` changes it before Gladys meets it. */
  const pair = async (prepare = () => {}) => {
    const tv = await createFakeTv({ name: `TV ${tvs.length + 1}`, make });
    tvs.push(tv);
    prepare(tv);
    await run(gladys.fake.action('start_pairing', { address: tv.address }));
    await run(gladys.fake.action('finish_pairing', { code: tv.code }));
    // The TV is being listened to before a test starts.
    await until(() => tv.waiting.size, 'the event stream');
    tv.requests.length = 0;
    return tv;
  };
  t.after(async () => {
    app.tvs.streams.close();
    await Promise.all(tvs.map((tv) => tv.close()));
    await gladys.disconnect();
    // The answer of a TV may still be being saved.
    await app.store.saving;
    await rm(dataDirectory, { recursive: true, maxRetries: 5 });
  });
  await app.start();
  await gladys.connect();
  for (let index = 0; index < count; index += 1) await pair();
  const deviceId = (tv) => gladys.externalIds('tv', tv.id).device;
  const stream = (tv) => app.tvs.streams.streams.get(tv.id);
  const [tv] = tvs;
  return { gladys, fake: gladys.fake, app, tvs, tv, pair, dataDirectory, deviceId, stream };
}

/** A TV of a make, added to Gladys, with Herald Pro unless said otherwise. */
export async function added(t, make, prepare = () => {}, times = TIMES) {
  const context = await setup(t, 0, { make, times });
  const { fake, gladys, pair } = context;
  const tv = await pair((it) => {
    it.pro = true;
    prepare(it);
  });
  const id = (key) => gladys.externalIds('tv', tv.id).feature(key);
  const feature = (key) =>
    fake.discoveredDevices[0].features.find(({ external_id: item }) => item === id(key));
  const [device] = fake.discoveredDevices;
  await fake.deviceCreated(device);
  return {
    ...context,
    tv,
    device,
    id,
    feature,
    keys: () =>
      fake.discoveredDevices[0].features.map((item) => item.external_id.split(':').at(-1)),
    names: (key) => feature(key).supported_options.map(({ label }) => label),
    state: (key) => fake.lastState(id(key)),
    set: (key, value) => fake.setValue(device, feature(key), value),
    // How often Gladys heard about a feature.
    heard: (key) => fake.states.filter((it) => it.device_feature_external_id === id(key)).length,
    commands: () => tv.sent('tv/media').map(({ body }) => body.command),
    shown: (key, value) => until(() => fake.lastState(id(key)) === value, `${key} ${value}`),
  };
}

/** Fail the test when a command failed. */
export async function run(command) {
  const ack = await command;
  if (!ack.success) throw new Error(ack.error.en ?? ack.error);
  return ack.data;
}

/** The error of a button of the Configuration tab: one text per language. */
export async function refused(command) {
  const { success, error } = await command;
  assert.equal(success, false);
  assert.ok(error.en && error.fr && error.en !== error.fr, JSON.stringify(error));
  assert.doesNotMatch(error.en, / \/ /);
  return error;
}

export async function until(check, message = 'condition') {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${message}`);
}
