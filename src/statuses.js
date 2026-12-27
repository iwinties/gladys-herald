// What stays on a TV until it is replaced or removed: the statuses in a corner of the
// screen, and the tiles of its Quick Controls, that a remote can press.

import { createHash } from 'node:crypto';
import { text } from './cameras.js';
import { UserError, compact } from './text.js';

// Every status and tile of Gladys starts with this: the others are left alone.
const STATUS_PREFIX = 'gladys_';
const TILE_PREFIX = 'gladys_tile_';
const MAX_LENGTH = 40;

const TILE_COLOR = '#FFB300';
const OFF_COLOR = '#94A3B8';

// The value of a device is a number. A person writes a word.
const ON = ['on', 'true', 'yes', 'open', 'oui', 'allumé', 'allumée', 'ouvert', 'ouverte'];
const OFF = ['off', 'false', 'no', 'closed', 'non', 'éteint', 'éteinte', 'fermé', 'fermée'];

/** One line of a status. A variable of Gladys can bring line breaks, that Herald refuses. */
function line(value) {
  const read = text(value).replace(/\s+/g, ' ');
  if (read.length > MAX_LENGTH) {
    throw new UserError(
      `"${read}" is too long (${MAX_LENGTH} characters).`,
      `« ${read} » est trop long (${MAX_LENGTH} caractères).`,
    );
  }
  return read;
}

/** The same name is the same status, and replaces it. */
function idOf(prefix, name) {
  if (!name) throw new UserError('Enter a name.', 'Saisissez un nom.');
  return prefix + createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 16);
}

const number = (value) => (value === '' ? NaN : Number(value.replace(',', '.')));

function readState(value) {
  const state = text(value).toLowerCase();
  if (!state) return undefined;
  if (ON.includes(state) || number(state) > 0) return 'on';
  if (OFF.includes(state) || number(state) <= 0) return 'off';
  throw new UserError(
    `"${text(value)}" is not a state. Enter on or off, or a variable that is 1 or 0.`,
    `« ${text(value)} » n'est pas un état. Saisissez on ou off, ou une variable qui vaut 1 ou 0.`,
  );
}

function readLevel(value) {
  const level = text(value);
  if (!level) return undefined;
  const read = number(level.replace(/\s*%$/, ''));
  if (read >= 0 && read <= 100) return Math.round(read);
  throw new UserError(
    `"${level}" is not a level. Enter a number from 0 to 100.`,
    `« ${level} » n'est pas un niveau. Saisissez un nombre de 0 à 100.`,
  );
}

/** A line in a corner of the screen, whatever is playing: `{ id, name, chip }`. */
export function readStatus(fields) {
  const name = text(fields.name);
  const id = idOf(STATUS_PREFIX, name);
  const minutes = fields.countdown;
  const detail = line(fields.detail);
  const button = line(fields.button);
  const chip = compact({
    text: line(fields.text),
    sublabel: detail,
    // The only shape of a status with a second line.
    variant: detail && 'tile',
    icon: fields.icon,
    color: fields.color,
    position: fields.position,
    expires: Math.round((fields.expires ?? minutes ?? 0) * 60),
    countdown_until: minutes ? Math.round(Date.now() / 1000 + minutes * 60) : undefined,
    button: button && { id: 'press', label: button },
  });
  if (!chip.text && !chip.countdown_until && (!chip.icon || chip.icon === 'none')) {
    throw new UserError('Enter a text.', 'Saisissez un texte.');
  }
  return { id, name, chip };
}

/** A tile of the Quick Controls, with the state Gladys gives it: `{ id, name, chip }`. */
export function readTile(fields) {
  const name = line(fields.name);
  const id = idOf(TILE_PREFIX, name);
  const level = readLevel(fields.level);
  const state = readState(fields.state) ?? (level === undefined ? undefined : readState(level));
  const pressed = fields.press !== 'no';
  let indicator = pressed ? 'action' : 'none';
  if (state) indicator = 'toggle';
  if (level !== undefined) indicator = 'level';
  const chip = compact({
    source: 'quick_controls',
    visibility: 'on_demand',
    kind: pressed ? 'control' : 'status',
    text: name,
    sublabel: line(fields.value),
    icon: fields.icon,
    color: state === 'off' ? OFF_COLOR : fields.color || TILE_COLOR,
    state,
    indicator,
    meter: level === undefined ? undefined : { value: level, min: 0, max: 100, unit: '%' },
    variant: fields.look || 'square',
    position: fields.position || 'bottom_right',
    button: pressed
      ? { id: 'press', label: name, keep: true, confirm: fields.press === 'confirm' }
      : undefined,
  });
  return { id, name, chip };
}

/** Which of these are to be removed: one by its name, or all those of Gladys of this kind. */
export function toRemove(chips, { name, kind }) {
  const tiles = kind === 'tile';
  const wanted = text(name) && idOf(tiles ? TILE_PREFIX : STATUS_PREFIX, text(name));
  return chips.filter(({ id }) =>
    wanted ? id === wanted : id.startsWith(STATUS_PREFIX) && id.startsWith(TILE_PREFIX) === tiles,
  );
}
