// What the store and Gladys read about the integration. The lists of its forms are written
// there once: the code takes their words from it, so that an answer names a choice as the form does.

import { readFileSync } from 'node:fs';

export const manifest = JSON.parse(
  readFileSync(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);

/** The choices of a list of a button of the Configuration tab: `{ value, label }`. */
export const choices = (action, field) =>
  manifest.actions.find(({ key }) => key === action).fields.find(({ key }) => key === field)
    .options;
