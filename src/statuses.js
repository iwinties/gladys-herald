// What stays on a TV until it is replaced or removed: the statuses in a corner of the
// screen, and the tiles of its Quick Controls, that a remote can press.
//
// A press can open a gate. The TV only tells the id of what was pressed, and the same name has
// the same id on every TV: each press is matched with what Gladys last showed on that TV, and
// what that TV accepted.

import { createHash, randomBytes } from 'node:crypto';
import { text } from './cameras.js';
import { Queue } from './queue.js';
import { UserError, compact } from './text.js';
import { told } from './tvs.js';

// Every status and tile of Gladys starts with this: the others are left alone.
const STATUS_PREFIX = 'gladys_';
const TILE_PREFIX = 'gladys_tile_';
const MAX_LENGTH = 40;
// For one TV. A scene can make names out of variables: the oldest are forgotten.
const MAX_BINDINGS = 200;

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
  // As they were named: only the name of a tile is on the screen, on one line.
  const wanted =
    text(name) && (tiles ? idOf(TILE_PREFIX, line(name)) : idOf(STATUS_PREFIX, text(name)));
  return chips.filter(({ id }) =>
    wanted ? id === wanted : id.startsWith(STATUS_PREFIX) && id.startsWith(TILE_PREFIX) === tiles,
  );
}

export class Statuses {
  constructor(tvs, store) {
    this.tvs = tvs;
    this.store = store;
    // What changes on a TV and what is pressed there, in the order it happened.
    this.queue = new Queue();
  }

  /** What a press of this status or tile means, kept with the TV: `{ name, button, … }`. */
  binding(tvId, id) {
    return this.store.tvs.get(tvId)?.chips?.[id];
  }

  async bind(tvId, id, binding) {
    const tv = this.store.tvs.get(tvId);
    if (!tv) return;
    const { [id]: known, ...others } = tv.chips ?? {};
    if (!known && !binding) return;
    // Last in the list: this one is used.
    const all = Object.entries({ ...others, ...(binding && { [id]: binding }) });
    const chips = Object.fromEntries(all.slice(-MAX_BINDINGS));
    this.store.tvs.set(tvId, { ...tv, chips });
    if (JSON.stringify(known) !== JSON.stringify(binding)) await this.store.save();
  }

  /**
   * The trigger only tells a name: a status with a button and a tile of one TV need two. One that
   * left the TV by itself, such as at the end of its time, no longer counts.
   */
  async checkName(tv, { id, name }) {
    const chips = Object.entries(this.store.tvs.get(tv.id)?.chips ?? {});
    for (const [other, { name: used }] of chips) {
      if (other === id || told(used) !== told(name)) continue;
      const { chips: shown } = await this.tvs.request(tv.id, 'chips');
      if (shown.some((chip) => chip.id === other)) {
        const [en, fr] = other.startsWith(TILE_PREFIX)
          ? ['Quick Control', 'la tuile']
          : ['status', 'le statut'];
        throw new UserError(
          `On ${tv.name}, a press of the ${en} "${used}" already has this name in scenes. Choose another name, or remove that one first.`,
          `Sur ${tv.name}, un appui sur ${fr} « ${used} » porte déjà ce nom dans les scènes. Choisissez un autre nom, ou retirez d'abord l'autre.`,
        );
      }
      await this.bind(tv.id, other);
    }
  }

  /** Show a status or a tile. Its press counts once the TV accepted it. */
  show(tv, { id, name, chip }) {
    return this.queue.run(tv.id, async () => {
      const { button } = chip;
      if (button) await this.checkName(tv, { id, name });
      const known = this.binding(tv.id, id);
      // The TV gives a tile another place when its occurrence changes.
      const same = known && button?.keep && known.keep && known.name === name;
      const binding = button && {
        name,
        button: button.id,
        keep: button.keep === true,
        occurrence: same ? known.occurrence : randomBytes(8).toString('hex'),
      };
      await this.tvs.request(tv.id, `chips/${id}`, {
        method: 'PUT',
        body: { ...chip, ...(binding && { occurrence: binding.occurrence }) },
      });
      await this.bind(tv.id, id, binding);
    });
  }

  /** Remove some statuses or tiles of Gladys. Resolves with how many they were. */
  clear(tv, fields) {
    return this.queue.run(tv.id, async () => {
      const { chips } = await this.tvs.request(tv.id, 'chips');
      const removed = toRemove(chips, fields);
      for (const { id } of removed) {
        await this.tvs.request(tv.id, `chips/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await this.bind(tv.id, id);
      }
      return removed.length;
    });
  }

  /** The name of what was pressed on a TV, unless it is not what Gladys shows there. */
  pressed(tv, { id, button, occurrence }) {
    return this.queue.run(tv.id, async () => {
      const known = this.binding(tv.id, id);
      if (!known || known.button !== button || known.occurrence !== occurrence) return undefined;
      // The press removed it from the TV.
      if (!known.keep) await this.bind(tv.id, id);
      return known.name;
    });
  }
}
