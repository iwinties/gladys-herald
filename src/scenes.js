// Scene actions, and the trigger fired by the buttons of a card.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { readImage, readUrl, text } from './cameras.js';
import { UserError } from './text.js';

const logger = createLogger({ name: 'scenes' });

// Every card and status of Gladys starts with this: the others are left alone.
const CARD_PREFIX = 'gladys_';
const MAX_LABEL = 24;
const MAX_STATUS = 40;

// Why a TV did not show a card, when the user can do something about it.
const SKIPS = {
  screen_off: ['its screen is off', 'son écran est éteint'],
  dnd: ['Do Not Disturb is on', 'Ne pas déranger est activé'],
  privacy: ['its guest mode is on', 'son mode invité est activé'],
  night: ['its night rules are active', 'ses règles de nuit sont actives'],
};

/** Drop the fields left empty in the scene: the TV then applies its own style. */
const compact = (object) =>
  Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );

const sum = (counts) => counts.reduce((total, count) => total + count, 0);

const newCardId = () => CARD_PREFIX + randomBytes(8).toString('hex');

function readButtons(...labels) {
  return labels
    .map((label, index) => ({ id: `button_${index + 1}`, label: text(label) }))
    .filter(({ label }) => label)
    .map((button) => {
      if (button.label.length > MAX_LABEL) {
        throw new UserError(
          `"${button.label}" is too long for a button (${MAX_LABEL} characters).`,
          `« ${button.label} » est trop long pour un bouton (${MAX_LABEL} caractères).`,
        );
      }
      return button;
    });
}

/** One status per name: showing it again replaces it. */
const statusId = (name) =>
  CARD_PREFIX + createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 16);

export class Scenes {
  constructor(gladys, tvs, cameras) {
    this.gladys = gladys;
    this.tvs = tvs;
    this.cameras = cameras;
    this.actions = {
      show_notification: (fields) => this.showNotification(fields),
      ask: (fields) => this.ask(fields),
      show_camera: (fields) => this.showCamera(fields),
      show_cameras: (fields) => this.showCameras(fields),
      set_status: (fields) => this.setStatus(fields),
      clear_status: (fields) => this.clearStatus(fields),
      speak: (fields) => this.speak(fields),
      play_sound: (fields) => this.playSound(fields),
      stop_sound: (fields) => this.stopSound(fields),
      open_app: (fields) => this.openApp(fields),
      control_tv: (fields) => this.controlTv(fields),
      dismiss: (fields) => this.dismiss(fields),
    };
  }

  /** Run on each chosen TV. One TV that is off must not fail the others. */
  async each(externalIds, run) {
    const tvs = this.tvs.select(externalIds);
    const results = await Promise.allSettled(tvs.map(run));
    const failures = results.filter(({ status }) => status === 'rejected');
    results.forEach(({ reason }, index) => {
      if (reason) logger.warn(`${tvs[index].name}: ${reason.text?.en ?? reason.message}`);
    });
    if (failures.length === tvs.length) throw failures[0].reason;
    return results.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
  }

  /** Show a card. Resolves with the reason when the TV chose not to show it. */
  async post(tv, card, onEnd) {
    if (onEnd) await this.tvs.streams.watch(tv.id, card.id, onEnd);
    try {
      const { state, reason } = await this.tvs.request(tv.id, 'cards', { body: card });
      if (state !== 'skipped' && state !== 'ended') return undefined;
      this.tvs.streams.forget(tv.id, card.id);
      return reason ?? state;
    } catch (error) {
      this.tvs.streams.forget(tv.id, card.id);
      throw error;
    }
  }

  async showNotification(fields) {
    return this.count(await this.displayNotification(fields));
  }

  /** The same, for a button: the names of the TVs, or an error when none shows it. */
  async notify(fields) {
    const card = await this.displayNotification(fields);
    this.checkShown(card);
    return card.answers
      .filter(({ skipped }) => !skipped)
      .map(({ tv }) => this.tvs.name(tv))
      .join(', ');
  }

  displayNotification(fields) {
    return this.display(fields, {
      message: text(fields.message),
      category: fields.category,
      priority: fields.priority,
      icon: fields.icon,
      image: readImage(fields.image),
      // How long it stays is a matter of its category on the TV.
      style: compact({ placement: fields.position }),
    });
  }

  async showCamera(fields) {
    const { name, ...media } = this.cameras.read(fields.camera, fields.source || undefined);
    const card = await this.display(
      { ...fields, title: text(fields.title) || name },
      {
        category: fields.category,
        icon: 'camera',
        ...media,
        style: compact({
          placement: fields.position,
          size: fields.size,
          duration: fields.duration,
          stacking: 'stack',
        }),
      },
    );
    return this.count(card);
  }

  /** Several cameras side by side. They stay until they are dismissed. */
  async showCameras(fields) {
    const streams = [1, 2, 3, 4]
      .map((number) => text(fields[`camera_${number}`]))
      .filter(Boolean)
      .map((value) => {
        const { video, name } = this.cameras.read(value);
        if (!video) {
          throw new UserError(
            'A picture cannot be shown among several cameras.',
            'Une image ne peut pas être affichée parmi plusieurs caméras.',
          );
        }
        return compact({ name, ...video });
      });
    const body = compact({
      id: newCardId(),
      title: text(fields.title),
      category: fields.category,
      icon: 'camera',
      mode: 'wall',
      start: fields.fullscreen ? 'expanded' : 'minimized',
      streams,
      style: compact({ placement: fields.position }),
    });
    const shown = await this.each(fields.tvs, (tv) =>
      this.tvs.request(tv.id, 'monitors', { body }),
    );
    return { tv_count: shown.length, card_id: body.id };
  }

  /** `onCard` gets the id of the card before any TV shows it. */
  async display(fields, content, onCard) {
    const title = text(fields.title);
    const buttons = readButtons(fields.button_1, fields.button_2);
    const card = compact({ id: newCardId(), title, ...content });
    if (buttons.length) card.buttons = buttons;
    if (!card.title && !card.message && !card.image && !card.video) {
      throw new UserError('Enter a title or a message.', 'Saisissez un titre ou un message.');
    }
    onCard?.(card.id);
    const answers = await this.each(fields.tvs, async (tv) => ({
      tv,
      skipped: await this.post(
        tv,
        card,
        buttons.length ? (button) => this.pressed(tv, card, buttons, button) : undefined,
      ),
    }));
    return { id: card.id, answers };
  }

  count({ id, answers }) {
    return { tv_count: answers.filter(({ skipped }) => !skipped).length, card_id: id };
  }

  checkShown({ answers }) {
    if (answers.some(({ skipped }) => !skipped)) return;
    const [{ tv, skipped }] = answers;
    const [en, fr] = SKIPS[skipped] ?? [
      'its Herald settings do not allow it now',
      'ses réglages Herald ne le permettent pas maintenant',
    ];
    const name = this.tvs.name(tv);
    throw new UserError(`${name} did not show it: ${en}.`, `${name} ne l'a pas affiché : ${fr}.`);
  }

  pressed(tv, card, buttons, buttonId) {
    const button = buttons.find(({ id }) => id === buttonId);
    if (!button) return;
    logger.info(`Button pressed on ${tv.name}`);
    this.gladys
      .publishSceneEvent('button_pressed', {
        tv: this.tvs.ids(tv).device,
        tv_name: tv.name,
        button: button.label,
        title: card.title ?? '',
        card_id: card.id,
      })
      .catch((error) => logger.error(`Button press not delivered to Gladys: ${error.message}`));
  }

  /** Ask a question and wait for the first answer given on any TV. */
  async ask(fields) {
    const seconds = fields.wait ?? 60;
    const buttons = readButtons(fields.answer_1, fields.answer_2);
    if (buttons.length === 0) throw new UserError('Enter an answer.', 'Saisissez une réponse.');
    const card = compact({
      id: newCardId(),
      title: text(fields.question),
      message: text(fields.message),
      category: fields.category,
      icon: fields.icon,
      priority: 'high',
      buttons,
      style: compact({ placement: fields.position, duration: seconds, stacking: 'stack' }),
    });
    if (!card.title) throw new UserError('Enter a question.', 'Saisissez une question.');

    const answer = Promise.withResolvers();
    const open = new Set();
    let posted = false;
    let over = false;
    const remove = (tv) => {
      this.tvs.streams.forget(tv.id, card.id);
      this.tvs.request(tv.id, `cards/${card.id}`, { method: 'DELETE' }).catch(() => {});
    };
    // Once every TV closed its card, nobody will answer any more.
    const close = (tv) => {
      open.delete(tv);
      if (posted && open.size === 0) answer.resolve(null);
    };
    const timer = setTimeout(() => answer.resolve(null), seconds * 1000);
    try {
      // Not awaited: a TV that is off must not hold back an answer given on another.
      this.each(fields.tvs, async (tv) => {
        open.add(tv);
        try {
          const skipped = await this.post(tv, card, (button) => {
            if (button) answer.resolve({ tv, button });
            close(tv);
          });
          if (skipped) close(tv);
          else if (over) remove(tv);
        } catch (error) {
          close(tv);
          throw error;
        }
      }).then(() => {
        posted = true;
        if (open.size === 0) answer.resolve(null);
      }, answer.reject);
      const given = await answer.promise;
      const index = buttons.findIndex(({ id }) => id === given?.button);
      return {
        answer_number: index >= 0 ? Number(buttons[index].id.slice(-1)) : 0,
        answer: buttons[index]?.label ?? '',
        tv_name: index >= 0 ? given.tv.name : '',
      };
    } finally {
      clearTimeout(timer);
      over = true;
      // Answered elsewhere or too late: the question leaves the other screens.
      for (const tv of open) remove(tv);
    }
  }

  /** A small line that stays in a corner of the screen, whatever is playing. */
  async setStatus(fields) {
    const name = text(fields.name);
    const minutes = fields.countdown;
    const chip = compact({
      text: text(fields.text),
      icon: fields.icon,
      color: fields.color,
      position: fields.position,
      expires: Math.round((fields.expires ?? minutes ?? 0) * 60),
      countdown_until: minutes ? Math.round(Date.now() / 1000 + minutes * 60) : undefined,
    });
    if (!name) throw new UserError('Enter a name.', 'Saisissez un nom.');
    if (!chip.text && !chip.icon && !chip.countdown_until) {
      throw new UserError('Enter a text.', 'Saisissez un texte.');
    }
    if (chip.text?.length > MAX_STATUS) {
      throw new UserError(
        `The text is too long (${MAX_STATUS} characters).`,
        `Le texte est trop long (${MAX_STATUS} caractères).`,
      );
    }
    return this.send(fields, `chips/${statusId(name)}`, { method: 'PUT', body: chip });
  }

  async clearStatus(fields) {
    const name = text(fields.name);
    const counts = await this.each(fields.tvs, async (tv) => {
      const { chips } = await this.tvs.request(tv.id, 'chips');
      return this.remove(tv, 'chips', chips, name && statusId(name));
    });
    return { status_count: sum(counts) };
  }

  async speak(fields) {
    const said = text(fields.text);
    if (!said) throw new UserError('Enter a text to say.', 'Saisissez un texte à dire.');
    return this.announce(fields, { text: said, chime: fields.chime });
  }

  async playSound(fields) {
    const url = readUrl(fields.url);
    if (!url) {
      throw new UserError('Enter a sound address.', "Saisissez l'adresse d'un son.");
    }
    return this.announce(fields, { url, chime: false });
  }

  announce(fields, source) {
    const body = compact({ ...source, volume: fields.volume, request_id: randomUUID() });
    return this.send(fields, 'announce', { body });
  }

  stopSound(fields) {
    return this.send(fields, 'stop', { method: 'POST' });
  }

  /** Open an app by the name shown on the TV, its package, or a link. */
  async openApp(fields) {
    const wanted = text(fields.app);
    if (!wanted) throw new UserError('Enter an app.', 'Saisissez une application.');
    const opened = await this.each(fields.tvs, async (tv) => {
      const body = wanted.includes('://') ? { uri: wanted } : await this.findApp(tv, wanted);
      await this.tvs.request(tv.id, 'tv/launch', { body });
    });
    return { tv_count: opened.length };
  }

  async findApp(tv, wanted) {
    const { apps } = await this.tvs.request(tv.id, 'tv/apps');
    const app =
      apps.find((item) => item.package === wanted) ??
      apps.find(({ label }) => label.toLowerCase() === wanted.toLowerCase());
    if (!app) {
      throw new UserError(
        `"${wanted}" is not installed on ${tv.name}.`,
        `« ${wanted} » n'est pas installée sur ${tv.name}.`,
      );
    }
    return { package: app.package };
  }

  async controlTv(fields) {
    if (fields.command !== 'wake') {
      const sent = await this.send(fields, 'tv/media', { body: { command: fields.command } });
      return { ...sent, turned_on: 0 };
    }
    // Finished once the TVs show something, so that the next action of the scene is seen.
    const wereOn = await this.each(fields.tvs, (tv) => this.tvs.power.turnOn(tv, { wait: true }));
    return { tv_count: wereOn.length, turned_on: wereOn.filter((wasOn) => !wasOn).length };
  }

  async send(fields, route, options) {
    const done = await this.each(fields.tvs, (tv) => this.tvs.request(tv.id, route, options));
    return { tv_count: done.length };
  }

  async dismiss(fields) {
    const counts = await this.each(fields.tvs, async (tv) => {
      const { cards } = await this.tvs.request(tv.id, 'cards');
      return this.remove(tv, 'cards', cards, text(fields.card_id));
    });
    return { card_count: sum(counts) };
  }

  /** Remove one thing Gladys shows, or all of them. */
  async remove(tv, kind, shown, only) {
    const mine = shown.filter(({ id }) => (only ? id === only : id.startsWith(CARD_PREFIX)));
    for (const { id } of mine) {
      await this.tvs.request(tv.id, `${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }
    return mine.length;
  }
}
