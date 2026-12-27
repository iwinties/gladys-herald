// Gladys shows the language of the user from an `{ en, fr }` object.
//
// The error of a scene or of a device only travels as one string, and nothing says
// the language of the user: it carries both. The error of a button can do better,
// see `answer` below and widget.js.

export class UserError extends Error {
  constructor(en, fr) {
    super(`${en} / ${fr}`);
    this.name = 'UserError';
    this.text = { en, fr };
  }
}

export const notPaired = () =>
  new UserError('This TV is no longer paired.', "Cette TV n'est plus appairée.");

/** The entry of a table under a word a TV sent, or nothing: "constructor" is no entry. */
export const pick = (table, word) => (Object.hasOwn(table, word) ? table[word] : undefined);

/** The start of a text, never ending with half an emoji: a TV cuts its texts the same way. */
export const cut = (value, max) => value.slice(0, max).replace(/[\ud800-\udbff]$/, '');

// Line breaks and other controls, and the marks that change the direction of a text.
const CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** A name or a title a TV sent, as one line for Gladys, a log or a variable of a scene. */
export const clean = (value, max = 200) =>
  typeof value === 'string'
    ? cut(value.toWellFormed().replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim(), max)
    : '';

/** Whether a name can be passed on as it is. One that scenes look for is never rewritten. */
export const isPlain = (value) =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= 200 &&
  value.isWellFormed() &&
  value.search(CONTROLS) === -1;

/** Drop the fields left empty in the scene: the TV then applies its own style. */
export const compact = (object) =>
  Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );

/**
 * Run a button of the Configuration tab. The SDK sends the `message` of an error as it
 * is, and Gladys shows an `{ en, fr }` one in red, in the language of the user.
 */
export async function answer(run) {
  try {
    return await run();
  } catch (error) {
    throw error.text ? Object.assign(new Error(), { message: error.text }) : error;
  }
}
