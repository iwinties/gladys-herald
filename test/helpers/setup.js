import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../../src/app.js';
import { createFakeTv } from './fake-tv.js';

/** A started integration, with `count` TVs already paired. `options` go to the app. */
export async function setup(t, count = 1, options = {}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'gladys-herald-'));
  const gladys = createFakeGladys({ scanResults: { mdns: [] } });
  const app = createApp(gladys, { dataDirectory, ...options });
  const tvs = [];
  for (let index = 0; index < count; index += 1) {
    tvs.push(await createFakeTv({ name: `TV ${index + 1}` }));
  }
  t.after(async () => {
    app.tvs.streams.close();
    await Promise.all(tvs.map((tv) => tv.close()));
    await gladys.disconnect();
    await rm(dataDirectory, { recursive: true });
  });
  await app.start();
  await gladys.connect();
  for (const tv of tvs) {
    await run(gladys.fake.action('start_pairing', { address: tv.address }));
    await run(gladys.fake.action('finish_pairing', { code: tv.code }));
  }
  // Each TV is being listened to before a test starts.
  await until(() => tvs.every((tv) => tv.waiting.size), 'the event streams');
  for (const tv of tvs) tv.requests.length = 0;
  const deviceId = (tv) => gladys.externalIds('tv', tv.id).device;
  const stream = (tv) => app.tvs.streams.streams.get(tv.id);
  return { gladys, fake: gladys.fake, app, tvs, tv: tvs[0], dataDirectory, deviceId, stream };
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
