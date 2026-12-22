// Gladys translates `{ en, fr }` objects, but an error only travels as one
// string: a message meant for the user carries both languages.

export class UserError extends Error {
  constructor(en, fr) {
    super(`${en} / ${fr}`);
    this.name = 'UserError';
    this.text = { en, fr };
  }
}
