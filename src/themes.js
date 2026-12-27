// Themes: how the cards of a TV look. Herald calls them Looks.
//
// A TV has one theme that every card uses unless a scene names another. A theme drawn in
// Herald Design Studio comes in as the design code Studio copies, or as the short code of
// the gallery. Looking a short code up is the only request the integration ever sends
// outside the home, and it holds nothing but the code.

import { createHash } from 'node:crypto';
import { text } from './cameras.js';
import { UserError, clean } from './text.js';

const GALLERY = 'https://herald.tbrkr.co';
const GALLERY_TIMEOUT = 8000;
const MAX_GALLERY_BYTES = 16 * 1024;
// Design Studio copies a design as text, never longer than this.
const MAX_DESIGN_LENGTH = 8192;
// The category of every card that names none, and the one the gallery of the TV changes.
const GENERAL = 'general';
// What a TV shows in place of a theme it may not show.
const CLASSIC = 'classic';
const TIMEOUT = 3000;
// Herald Free: one design from Design Studio for a whole Gladys, and a day to adjust it.
const FREE_IMPORTS = 1;
const ADJUST_MS = 24 * 60 * 60 * 1000;

/** The themes of Herald Free, in the order of the TV. Every TV has them. */
export const FREE_THEMES = [
  ['classic', 'Classic'],
  ['glass', 'Glass'],
  ['minimal', 'Minimal'],
  ['banner', 'Banner'],
  ['alert', 'Alert'],
  ['pill', 'Pill'],
  ['paper-note', 'Paper Note'],
  ['night-shift', 'Night Shift'],
  ['on-air', 'On Air'],
  ['viewport', 'Cinema PiP'],
].map(([id, name]) => ({ id, name }));

/**
 * The categories every TV has. A card takes the icon, the color, the duration and the theme of
 * its category, unless it brings its own.
 */
export const CATEGORIES = [
  ['general', 'General', 'Général'],
  ['doorbell', 'Doorbell', 'Sonnette'],
  ['camera', 'Camera', 'Caméra'],
  ['alarm', 'Alarm', 'Alarme'],
  ['media', 'Media', 'Média'],
  ['announcement', 'Announcement', 'Annonce'],
  ['reminder', 'Reminder', 'Rappel'],
  ['system', 'System', 'Système'],
].map(([id, en, fr]) => ({ id, label: { en, fr } }));

const FREE_NAMES = new Map(FREE_THEMES.map(({ id, name }) => [id, name]));

/** "HT-N7KA-4QPW" from any way of typing it, or nothing when it is no code. */
export function themeCode(raw) {
  const code = String(raw ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
  return /^HT[A-HJ-NP-Z2-9]{8}$/.test(code) ? `HT-${code.slice(2, 6)}-${code.slice(6)}` : undefined;
}

/** The same text for the same value, whatever the order of its keys. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const digest = (value) => createHash('sha256').update(stable(value)).digest('hex');

/** The id Home Assistant gives the same design: both then keep one theme on the TV. */
const themeId = (name) => `web_${createHash('sha256').update(name).digest('hex').slice(0, 16)}`;

const unknownCode = () =>
  new UserError(
    'No theme has this code. Check it, or copy it again from Design Studio.',
    "Aucun thème n'a ce code. Vérifiez-le, ou copiez-le à nouveau depuis Design Studio.",
  );

const galleryDown = () =>
  new UserError(
    'The theme could not be fetched from herald.tbrkr.co. Check that Gladys reaches the internet, then try again.',
    "Le thème n'a pas pu être récupéré sur herald.tbrkr.co. Vérifiez que Gladys accède à Internet, puis réessayez.",
  );

/** Ask the gallery of Herald for the design behind a code. */
export async function fetchTheme(code) {
  let response;
  let body;
  try {
    response = await fetch(`${GALLERY}/v1/themes/${code}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(GALLERY_TIMEOUT),
      headers: { Accept: 'application/json', 'User-Agent': 'gladys-herald' },
    });
    if (response.status === 404) throw unknownCode();
    if (!response.ok) throw galleryDown();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_GALLERY_BYTES) throw galleryDown();
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw error instanceof UserError ? error : galleryDown();
  }
  if (body?.theme?.code !== code) throw galleryDown();
  return body.theme.design;
}

/** A design of Design Studio, from its text or from what the gallery answered. */
function readDesign(design) {
  const invalid = () =>
    new UserError(
      'This is not a theme of Design Studio. Enter its code, such as HT-N7KA-4QPW.',
      "Ce n'est pas un thème de Design Studio. Saisissez son code, par exemple HT-N7KA-4QPW.",
    );
  if (!design || typeof design !== 'object' || design.v !== 1) throw invalid();
  if (design.kind === 'controls') {
    throw new UserError(
      'This code is a Quick Controls panel. Gladys only uses themes.',
      "Ce code est un panneau Quick Controls. Gladys n'utilise que les thèmes.",
    );
  }
  const { name, style } = design;
  if (
    design.kind !== 'look' ||
    typeof name !== 'string' ||
    name !== name.trim() ||
    name.length === 0 ||
    [...name].length > 40 ||
    !style ||
    typeof style !== 'object' ||
    Array.isArray(style) ||
    Object.keys(style).length === 0
  ) {
    throw invalid();
  }
  return { name, style };
}

export class Themes {
  constructor(tvs, store, lookUp = fetchTheme) {
    this.tvs = tvs;
    this.store = store;
    this.lookUp = lookUp;
    this.importing = Promise.resolve();
  }

  /** The one TV of a button of the Configuration tab. */
  one(externalId) {
    const [tv, another] = this.tvs.select(externalId);
    if (another) throw new UserError('Choose a TV.', 'Choisissez une TV.');
    return tv;
  }

  /**
   * The themes a TV can show now, `{ id, name, own }`, and with `current` the id of the one its
   * cards use. Its owner can delete an `own` one. A theme of Herald Pro is left out of a TV
   * without it: the TV would refuse it. `locked` has those of the owner that the TV keeps, but
   * shows as Classic. `status` is the status of the TV when the caller just read it.
   */
  async list(tv, { status, current = false, ...options } = {}) {
    const ask = (route) => this.tvs.request(tv.id, route, { timeout: TIMEOUT, ...options });
    const [{ looks }, { pro, allowances_v1: allowed }, { categories = [] }] = await Promise.all([
      ask('looks'),
      status ?? ask('status'),
      current ? ask('categories') : {},
    ]);
    const known = looks
      .filter(({ id, builtin }) => !builtin || pro === true || FREE_NAMES.has(id))
      .map(({ id, name, builtin }) => ({
        id,
        name: FREE_NAMES.get(id) ?? (clean(name, 40) || clean(id, 40)),
        own: builtin === false,
      }));
    const own = known.filter((it) => it.own);
    // An older Herald tells no number: it keeps showing all of them.
    const room = pro === true ? undefined : allowed?.custom_looks;
    let locked = [];
    if (own.length > room) {
      // Those saved first stay. This list is in the order of the ids, the settings are not.
      const { looks: saved = [] } = await ask('settings');
      const kept = saved.slice(0, room).map(({ id }) => id);
      locked = own.filter(({ id }) => !kept.includes(id));
    }
    const themes = known.filter((it) => !locked.includes(it));
    const used = categories.find(({ id }) => id === GENERAL)?.look;
    // What a TV without Herald Pro may not show, it shows as Classic.
    const shown = pro === true || themes.some(({ id }) => id === used) ? used : CLASSIC;
    return { themes, locked, room, current: used && shown };
  }

  /** A theme the TV can show, by its id. With `any`, also one it only keeps. */
  async find(tv, id, { any = false } = {}) {
    // Every TV has the themes of Herald Free: no need to ask.
    const free = FREE_THEMES.find((it) => it.id === id);
    if (free) return free;
    const { themes, locked, room } = await this.list(tv);
    const same = (it) => it.id === id;
    const theme = themes.find(same) ?? (any ? locked.find(same) : undefined);
    if (theme) return theme;
    const tvName = this.tvs.name(tv);
    if (locked.some(same)) {
      throw new UserError(
        `Without Herald Pro, ${tvName} only shows the first ${room} of your own themes. Delete one of them, or use Herald Pro.`,
        `Sans Herald Pro, ${tvName} n'affiche que les ${room} premiers de vos propres thèmes. Supprimez-en un, ou utilisez Herald Pro.`,
      );
    }
    throw new UserError(
      `${tvName} no longer has this theme. Choose another.`,
      `${tvName} n'a plus ce thème. Choisissez-en un autre.`,
    );
  }

  /** Give a category of the TV a theme: every card of that category uses it. Resolves with its name. */
  async apply(tv, id, category = GENERAL) {
    if (!CATEGORIES.some((it) => it.id === category)) {
      throw new UserError('Choose a category.', 'Choisissez une catégorie.');
    }
    const theme = await this.find(tv, id);
    await this.tvs.request(tv.id, `categories/${category}`, {
      method: 'PUT',
      body: { look: theme.id },
    });
    return theme.name;
  }

  /**
   * Delete a theme of the owner of the TV. Resolves with its name and the categories that used
   * it: Herald gives them Glass. The free import it came with stays used.
   */
  async remove(tv, id) {
    const theme = await this.find(tv, id, { any: true });
    const { categories = [] } = await this.tvs.request(tv.id, 'categories');
    await this.tvs.request(tv.id, `looks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const used = categories.filter(({ look }) => look === id).map((it) => it.id);
    return { name: theme.name, categories: CATEGORIES.filter((it) => used.includes(it.id)) };
  }

  /** The button "Import a theme": one import at a time, so that the free one is counted once. */
  import(fields) {
    const run = this.importing.then(() => this.importOne(fields));
    this.importing = run.catch(() => {});
    return run;
  }

  async importOne({ tv: externalId, code: raw, use = true }) {
    const tv = this.one(externalId);
    const entered = text(raw);
    const code = themeCode(entered);
    let design;
    if (code) design = await this.lookUp(code);
    else if (entered.length <= MAX_DESIGN_LENGTH) {
      try {
        design = JSON.parse(entered);
      } catch {
        design = undefined;
      }
    }
    const { name, style } = readDesign(design);
    const id = themeId(name);
    const tvName = this.tvs.name(tv);

    const { pro } = await this.tvs.request(tv.id, 'status');
    const target = digest([tv.id, name]);
    const fingerprint = digest({ name, style });
    const receipt = pro === true ? undefined : this.receipt(target, fingerprint);
    try {
      await this.tvs.request(tv.id, `looks/${id}`, { method: 'PUT', body: { name, style } });
    } catch (error) {
      throw this.refused(error, tvName);
    }
    // Only a theme the TV saved counts.
    if (receipt) await this.store.setImports(receipt());

    if (use) await this.apply(tv, id);
    return use
      ? {
          en: `"${name}" is on ${tvName}, and its messages now use it.`,
          fr: `« ${name} » est sur ${tvName}, et ses messages l'utilisent maintenant.`,
        }
      : {
          en: `"${name}" is on ${tvName}. Choose it in the Theme list of the TV, or in the widget.`,
          fr: `« ${name} » est sur ${tvName}. Choisissez-le dans la liste Thème de la TV, ou dans le widget.`,
        };
  }

  /**
   * Whether Herald Free allows this import. Returns what to remember once the TV saved it.
   * The same design on the same TV stays free: for a day whatever changes, then unchanged.
   */
  receipt(target, fingerprint) {
    const rows = this.store.imports;
    const row = rows.findLast((it) => it.target === target);
    const now = Date.now();
    if (row && row.until > now) {
      return () => rows.map((it) => (it === row ? { ...row, last: fingerprint } : it));
    }
    if (row && row.last === fingerprint) return () => rows;
    if (rows.length >= FREE_IMPORTS) {
      throw new UserError(
        'This Gladys already used its free import from Design Studio. Herald Pro on the TV allows more.',
        "Ce Gladys a déjà utilisé son import gratuit depuis Design Studio. Herald Pro sur la TV en permet d'autres.",
      );
    }
    return () => [...rows, { target, last: fingerprint, until: now + ADJUST_MS }];
  }

  refused(error, tvName) {
    if (error.status === 402) {
      return new UserError(
        `${tvName} did not save this theme: it needs Herald Pro, or the TV already holds the themes Herald Free allows.`,
        `${tvName} n'a pas enregistré ce thème : il nécessite Herald Pro, ou la TV contient déjà les thèmes que Herald Free permet.`,
      );
    }
    if (error.code === 'bad settings') {
      return new UserError(
        `Herald on ${tvName} does not know this theme. Update Herald on the TV.`,
        `Herald sur ${tvName} ne connaît pas ce thème. Mettez Herald à jour sur la TV.`,
      );
    }
    if (error.code === 'too many looks') {
      return new UserError(
        `${tvName} has no room for another theme. Delete one in Herald on the TV.`,
        `${tvName} n'a plus de place pour un thème. Supprimez-en un dans Herald sur la TV.`,
      );
    }
    return error;
  }
}
