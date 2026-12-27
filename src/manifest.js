// What the store and Gladys read about the integration. The lists of its forms are written
// there once: the code takes their words from it, so that an answer names a choice as the form does.

import { readFileSync } from 'node:fs';

export const manifest = JSON.parse(
  readFileSync(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);

// Minutes, that the integration turns into seconds: half of one makes sense.
const FRACTIONS = ['countdown', 'expires'];

/** The number fields of a scene action where a TV takes no 2.5: `{ key, label }`. */
export const wholeNumbers = (action) =>
  manifest.scene_actions
    .find(({ key }) => key === action)
    .fields.filter(({ key, type }) => type === 'number' && !FRACTIONS.includes(key));

/** The choices of a list of a button of the Configuration tab: `{ value, label }`. */
export const choices = (action, field) =>
  manifest.actions.find(({ key }) => key === action).fields.find(({ key }) => key === field)
    .options;
