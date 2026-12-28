// The store checks the manifest alone: this keeps it in step with the code.

import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../src/app.js';
import { WIDGET } from '../src/widget.js';

const read = async (file) =>
  JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), 'utf8'));
const manifest = await read('gladys-assistant-integration.json');
const app = createApp(createFakeGladys(), {});
const keys = (list) => list.map(({ key }) => key).sort();

test('every declared action has a handler, and the reverse', () => {
  assert.deepEqual(keys(manifest.actions), Object.keys(app.actions).sort());
  assert.deepEqual(keys(manifest.scene_actions), Object.keys(app.scenes.actions).sort());
});

test('the version, the package and the image go together', async () => {
  const { version } = await read('package.json');
  assert.equal(manifest.version, version);
  assert.equal(manifest.docker_image, `ghcr.io/iwinties/gladys-herald:${version}`);
});

test('the store accepts the size of the manifest', async () => {
  // Its validator does not look at the size: 0.3.0 passed it, and the store then refused the file.
  // Prettier keeps an object open when its first key is on a new line: write short ones on one line.
  const { size } = await stat(new URL('../gladys-assistant-integration.json', import.meta.url));
  assert.ok(size <= 100 * 1024, `${size} bytes, over the 102400 the store reads`);
});

test('Gladys never answers "fields.name: required" in place of our words', () => {
  const fields = manifest.actions.flatMap((action) => action.fields);
  assert.deepEqual(
    fields.filter(({ required }) => required),
    [],
  );
});

test('the widget has a handler', () => {
  assert.deepEqual(keys(manifest.widgets), [WIDGET]);
});

test('Gladys asks for the artwork of what plays, and may wake a TV', () => {
  // Without these, a real Gladys answers 404 for each picture and refuses each packet. The fake
  // one does not look at them.
  assert.equal(typeof manifest.music, 'object');
  assert.equal(manifest.network_wake, true);
});

test('every text is in English and French', () => {
  const visit = (value, path) => {
    if (!value || typeof value !== 'object') return;
    if ('en' in value || 'fr' in value) {
      assert.ok(value.en && value.fr, `${path} needs both languages`);
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
  };
  visit(manifest, 'manifest');
});
