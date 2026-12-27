// Categories: what a card looks like when the scene says nothing more than "Doorbell".
//
// A TV keeps, for each category, an icon, a color, a duration, a position, a size and a sound.
// The button "Edit a category" changes them, on one TV or on all, so that a category means
// the same thing in every room.

import { choices } from './manifest.js';
import { UserError, clean } from './text.js';
import { CATEGORIES } from './themes.js';

const ACTION = 'edit_category';
// The fields of the button, by the name the TV gives each setting.
const SETTINGS = {
  icon: 'icon',
  accent: 'color',
  duration: 'duration',
  placement: 'position',
  size: 'size',
  sound: 'sound',
};

const chosen = (value) => value !== undefined && value !== null && value !== '';

/** What the TV expects for a setting, from the value of the form. */
const toTv = (setting, value) => (setting === 'duration' ? Number(value) : value);

/** A value of the TV in the words of the form, or as the TV says it: Herald on the TV offers more. */
function words(setting, value, language) {
  const option = choices(ACTION, SETTINGS[setting]).find(
    (it) => it.value.toLowerCase() === String(value).toLowerCase(),
  );
  if (option) return option.label[language];
  if (setting === 'duration')
    return language === 'fr' ? `${Number(value)} secondes` : `${Number(value)} seconds`;
  return clean(value, 40).replace(/^(?:emoji|mdi):/, '');
}

function describe(effective, language) {
  const say = (setting) => words(setting, effective[setting], language);
  return language === 'fr'
    ? `icône ${say('icon')}, couleur ${say('accent')}, ${say('duration')}, position ${say('placement')}, taille ${say('size')}, son ${say('sound')}`
    : `icon ${say('icon')}, color ${say('accent')}, ${say('duration')}, position ${say('placement')}, size ${say('size')}, sound ${say('sound')}`;
}

export class Categories {
  constructor(tvs) {
    this.tvs = tvs;
  }

  /**
   * The button "Edit a category". A field left empty keeps what the TV has, and `reset` first
   * gives the category back what Herald ships. Without any change it tells what the TV has.
   */
  async edit({ tv: externalIds, category: id, reset = false, ...fields }) {
    const category = CATEGORIES.find((it) => it.id === id);
    if (!category) throw new UserError('Choose a category.', 'Choisissez une catégorie.');
    const style = {};
    for (const [setting, field] of Object.entries(SETTINGS)) {
      if (chosen(fields[field])) style[setting] = toTv(setting, fields[field]);
      else if (reset) style[setting] = null;
    }
    const changes = Object.keys(style).length > 0;
    const tvs = this.tvs.select(externalIds);
    const results = await Promise.allSettled(tvs.map((tv) => this.one(tv, id, changes && style)));
    if (results.every(({ status }) => status === 'rejected')) throw results[0].reason;
    const broken = results.find(({ reason }) => reason && !(reason instanceof UserError));
    if (broken) throw broken.reason;

    const lines = (language, colon) =>
      results
        .map(({ value, reason }, index) => {
          const name = this.tvs.name(tvs[index]);
          return reason
            ? `${name}${colon} ${reason.text[language]}`
            : `${name}, ${category.label[language]}${colon} ${describe(value, language)}.`;
        })
        .join(' ');
    return {
      en: `${changes ? 'Saved. ' : ''}${lines('en', ':')}`,
      fr: `${changes ? 'Enregistré. ' : ''}${lines('fr', ' :')}`,
    };
  }

  /** What a category gives its cards on one TV, once `style` is saved when there is one. */
  async one(tv, id, style) {
    if (style) {
      await this.tvs.request(tv.id, `categories/${id}`, { method: 'PUT', body: { style } });
    }
    // Asked again: Herald on Android answers a change without the result.
    const { categories } = await this.tvs.request(tv.id, 'categories');
    const row = categories.find((it) => it.id === id);
    if (!row) {
      throw new UserError(
        'Herald on this TV does not have this category. Update it.',
        "Herald sur cette TV n'a pas cette catégorie. Mettez-le à jour.",
      );
    }
    return row.effective;
  }
}
