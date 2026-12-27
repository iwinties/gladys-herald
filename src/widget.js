// The dashboard widget: send a message to a TV, turn Do Not Disturb on or off, change the
// theme of its messages, and delete a theme of one's own.

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { text } from './cameras.js';
import { UserError, notPaired } from './text.js';
import { CATEGORIES } from './themes.js';

export const WIDGET = 'message';
const EVERY_TV = 'all';
// Gladys shows ten rows at most, and names of 40 characters.
const MAX_ROWS = 10;
const MAX_NAME = 40;
// The TV next to a theme, when the widget has several.
const MAX_SUFFIX = 16;
// Gladys waits 15 seconds for a widget: that leaves time to look for a TV that moved.
const TIMEOUT = 3000;

const STATES = {
  on: { value: { en: 'On', fr: 'Allumée' }, color: WIDGET_COLORS.SUCCESS },
  quiet: {
    value: { en: 'Do Not Disturb', fr: 'Ne pas déranger' },
    color: WIDGET_COLORS.WARNING,
  },
  off: { value: { en: 'Off', fr: 'Éteinte' }, color: WIDGET_COLORS.NEUTRAL },
  unpaired: { value: { en: 'Pair it again', fr: 'À appairer' }, color: WIDGET_COLORS.DANGER },
};

// Which cards take the theme: all those that name no category, or those of one category.
const CATEGORY_FIELD = {
  key: 'category',
  type: 'select',
  label: { en: 'For', fr: 'Pour' },
  default: CATEGORIES[0].id,
  options: CATEGORIES.map(({ id, label }, index) => ({
    value: id,
    label: index ? label : { en: 'Every message (General)', fr: 'Tous les messages (Général)' },
  })),
};

export class Widget {
  constructor(tvs, scenes, themes) {
    this.tvs = tvs;
    this.scenes = scenes;
    this.themes = themes;
    this.actions = {
      send: (params, values) => this.send(params, values),
      do_not_disturb: (params, values) => this.setDnd(params, values),
      theme: (params, values) => this.setTheme(params, values),
      delete_theme: (params, values) => this.deleteTheme(values),
    };
  }

  label(tv) {
    return this.tvs.name(tv).slice(0, MAX_NAME);
  }

  async state(tv) {
    const ask = (route) => this.tvs.request(tv.id, route, { background: true, timeout: TIMEOUT });
    try {
      const [status, settings] = await Promise.all([ask('status'), ask('settings')]);
      const dnd = Boolean(settings.display?.dnd);
      // An older Herald, or a TV that stopped answering: the widget goes without themes.
      const look = await this.themes
        .list(tv, { status, current: true, background: true })
        .catch((error) => {
          if (!(error instanceof UserError)) throw error;
        });
      if (!status.screen_on) return { tv, dnd, look, ...STATES.off };
      return { tv, dnd, look, ...(dnd ? STATES.quiet : STATES.on) };
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      // Without `dnd`: nobody knows it.
      return { tv, ...(error.unpaired ? STATES.unpaired : STATES.off) };
    }
  }

  async content({ settings, language }) {
    let tvs;
    try {
      tvs = this.tvs.select(settings.tv);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return { components: [{ type: 'text', text: error.text }] };
    }
    const states = await Promise.all(tvs.map((tv) => this.state(tv)));
    const [only] = states.length === 1 ? states : [];
    const params = { language, ...(only && { tv: this.tvs.ids(only.tv).device }) };
    const components = [
      {
        type: 'status',
        items: states.slice(0, MAX_ROWS).map(({ tv, value, color }) => ({
          label: this.label(tv),
          value,
          color,
        })),
      },
      {
        type: 'button',
        label: { en: 'Send a message', fr: 'Envoyer un message' },
        icon: 'message-square',
        style: 'primary',
        action: {
          key: 'send',
          params,
          fields: [
            { key: 'message', type: 'string', label: { en: 'Message', fr: 'Message' } },
            ...(only ? [] : [this.tvField(tvs)]),
            ...(states.some(({ dnd }) => dnd)
              ? [
                  {
                    key: 'anyway',
                    type: 'boolean',
                    label: {
                      en: 'Show it despite Do Not Disturb',
                      fr: 'Afficher malgré Ne pas déranger',
                    },
                  },
                ]
              : []),
          ],
        },
      },
    ];
    if (only && only.dnd !== undefined) {
      components.push({
        type: 'button',
        label: only.dnd
          ? { en: 'Turn off Do Not Disturb', fr: 'Arrêter Ne pas déranger' }
          : { en: 'Turn on Do Not Disturb', fr: 'Activer Ne pas déranger' },
        icon: only.dnd ? 'bell' : 'bell-off',
        action: { key: 'do_not_disturb', params: { ...params, on: !only.dnd } },
      });
    }
    if (!only) {
      components.push({
        type: 'button',
        label: { en: 'Do Not Disturb', fr: 'Ne pas déranger' },
        icon: 'bell-off',
        action: {
          key: 'do_not_disturb',
          params,
          fields: [
            this.tvField(tvs),
            { key: 'on', type: 'boolean', default: true, label: { en: 'On', fr: 'Activé' } },
          ],
        },
      });
    }
    const theme = this.themeField(states);
    if (theme) {
      components.push({
        type: 'button',
        label: { en: 'Change the theme', fr: 'Changer le thème' },
        icon: 'droplet',
        action: {
          key: 'theme',
          params,
          fields: [...(only ? [] : [this.tvField(tvs)]), CATEGORY_FIELD, theme],
        },
      });
    }
    const own = this.ownThemes(states);
    if (own.length > 0) {
      components.push({
        type: 'button',
        label: { en: 'Delete a theme', fr: 'Supprimer un thème' },
        icon: 'trash-2',
        action: {
          key: 'delete_theme',
          params: { language },
          fields: [
            {
              key: 'look',
              type: 'select',
              label: { en: 'Theme', fr: 'Thème' },
              options: own,
            },
          ],
        },
      });
    }
    return { ttl_seconds: 60, components };
  }

  /** The themes that do not come with Herald, each with the TV that has it. */
  ownThemes(states) {
    return states.flatMap(({ tv, look }) =>
      [...(look?.themes ?? []), ...(look?.locked ?? [])]
        .filter(({ own }) => own)
        .map(({ id, name }) => {
          const suffix = states.length > 1 ? ` (${this.label(tv).slice(0, MAX_SUFFIX)})` : '';
          const label = name.slice(0, MAX_NAME - suffix.length) + suffix;
          return { value: `${tv.id}/${id}`, label: { en: label, fr: label } };
        }),
    );
  }

  /** The themes every TV that answered has. With one TV, its own comes first. */
  themeField(states) {
    const lists = states.map(({ look }) => look).filter(Boolean);
    if (lists.length === 0) return undefined;
    const [first, ...others] = lists;
    const options = first.themes
      .filter(({ id }) => others.every(({ themes }) => themes.some((it) => it.id === id)))
      .map(({ id, name }) => ({ value: id, label: { en: name, fr: name } }));
    const current = lists.length === 1 && options.find(({ value }) => value === first.current);
    return {
      key: 'look',
      type: 'select',
      label: { en: 'Theme', fr: 'Thème' },
      ...(current && { default: current.value }),
      options,
    };
  }

  /** The choice of a TV: the first one, unless the user picks another or all of them. */
  tvField(tvs) {
    const options = tvs.map((tv) => ({
      value: this.tvs.ids(tv).device,
      label: { en: this.label(tv), fr: this.label(tv) },
    }));
    return {
      key: 'tv',
      type: 'select',
      label: { en: 'TV', fr: 'TV' },
      default: options[0].value,
      options: [...options, { value: EVERY_TV, label: { en: 'Every TV', fr: 'Toutes les TV' } }],
    };
  }

  /** Run a button. An error is one string: `params` brought the language of the user. */
  async run(key, params, values = {}) {
    try {
      return await this.actions[key](params, values);
    } catch (error) {
      throw error.text ? new Error(error.text[params.language] ?? error.text.en) : error;
    }
  }

  chosen(params, values) {
    const chosen = params.tv ?? values.tv;
    if (!chosen) throw new UserError('Choose a TV.', 'Choisissez une TV.');
    return chosen === EVERY_TV ? undefined : chosen;
  }

  async send(params, values) {
    if (!text(values.message)) {
      throw new UserError('Enter a message.', 'Saisissez un message.');
    }
    const names = await this.scenes.notify({
      tvs: this.chosen(params, values),
      message: values.message,
      priority: values.anyway ? 'critical' : undefined,
      // Never read aloud, whatever the category does with the messages of a scene.
      announce: false,
    });
    return { en: `Sent to ${names}.`, fr: `Envoyé à ${names}.` };
  }

  async setTheme(params, values) {
    if (!values.look) throw new UserError('Choose a theme.', 'Choisissez un thème.');
    let name;
    const names = await this.scenes.each(this.chosen(params, values), async (tv) => {
      name = await this.themes.apply(tv, values.look, values.category);
      return this.tvs.name(tv);
    });
    const list = names.join(', ');
    return {
      en: `${list}: ${name} is the theme now.`,
      fr: `${list} : le thème est maintenant ${name}.`,
    };
  }

  async deleteTheme(values) {
    const [tvId, id] = String(values.look ?? '').split('/');
    if (!id) throw new UserError('Choose a theme.', 'Choisissez un thème.');
    const tv = this.tvs.store.tvs.get(tvId);
    if (!tv) throw notPaired();
    const { name, categories } = await this.themes.remove(tv, id);
    const tvName = this.tvs.name(tv);
    const list = (language) => categories.map(({ label }) => label[language]).join(', ');
    return {
      en:
        `"${name}" is deleted from ${tvName}.` +
        (categories.length ? ` These categories now use Glass: ${list('en')}.` : ''),
      fr:
        `« ${name} » est supprimé de ${tvName}.` +
        (categories.length ? ` Ces catégories utilisent maintenant Glass : ${list('fr')}.` : ''),
    };
  }

  async setDnd(params, values) {
    const on = params.on ?? values.on ?? false;
    const names = await this.scenes.each(this.chosen(params, values), async (tv) => {
      await this.tvs.setDnd(tv, on);
      return this.tvs.name(tv);
    });
    const list = names.join(', ');
    return on
      ? { en: `Do Not Disturb is on: ${list}.`, fr: `Ne pas déranger est activé : ${list}.` }
      : { en: `Do Not Disturb is off: ${list}.`, fr: `Ne pas déranger est arrêté : ${list}.` };
  }
}
