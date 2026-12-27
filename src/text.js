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
