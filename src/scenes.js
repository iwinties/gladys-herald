// Scene actions, and the trigger fired by the buttons of a card.

import { randomBytes, randomUUID } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { readImage, readPage, readUrl, text } from './cameras.js';
import { readStatus, readTile } from './statuses.js';
import { explain } from './herald.js';
import { wholeNumbers } from './manifest.js';
import { UserError, clean, compact, cut, pick } from './text.js';

const logger = createLogger({ name: 'scenes' });

// Every card of Gladys starts with this: the others are left alone.
const CARD_PREFIX = 'gladys_';
const MAX_LABEL = 24;
// Where a TV cuts a title: the triggers then tell the title that was on the screen.
const MAX_TITLE = 120;
// How long a TV shows a card at least, in seconds.
const SHORTEST = 3;
// For one view with several cameras.
const MAX_CAMERAS = 16;

// Why a TV did not show a card, when the user can do something about it.
const SKIPS = {
  screen_off: ['its screen is off', 'son écran est éteint'],
  dnd: ['Do Not Disturb is on', 'Ne pas déranger est activé'],
  privacy: ['its guest mode is on', 'son mode invité est activé'],
  night: ['its night rules are active', 'ses règles de nuit sont actives'],
};

// Why a card left the screen, in the words of the trigger.
const REASONS = {
  dismissed: 'dismissed',
  button: 'button',
  expired: 'expired',
  capped: 'expired',
  cleared: 'removed',
  replaced: 'removed',
};

const sum = (counts) => counts.reduce((total, count) => total + count, 0);

const newCardId = () => CARD_PREFIX + randomBytes(8).toString('hex');

const nothing = () => {};

const readTitle = (value) => cut(text(value), MAX_TITLE);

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

/** A person or a variable can bring 2.5: the TV would refuse it without saying which field. */
function checkNumbers(action, fields) {
  for (const { key, label } of wholeNumbers(action)) {
    const value = fields[key];
    if (typeof value === 'number' && !Number.isInteger(value)) {
      throw new UserError(
        `${label.en} is ${value}. Enter a whole number.`,
        `${label.fr} vaut ${value}. Saisissez un nombre entier.`,
      );
    }
    // A form only knows one lowest value, and here that is 0: until someone closes the card.
    if (key === 'duration' && value > 0 && value < SHORTEST) {
      throw new UserError(
        `${label.en} is ${value}. Enter 0, or at least ${SHORTEST}.`,
        `${label.fr} vaut ${value}. Saisissez 0, ou au moins ${SHORTEST}.`,
      );
    }
  }
}

export class Scenes {
  constructor(gladys, tvs, cameras) {
    this.gladys = gladys;
    this.tvs = tvs;
    this.cameras = cameras;
    this.actions = {
      show_notification: (fields) => this.showNotification(fields),
      speak_notification: (fields) => this.speakNotification(fields),
      ask: (fields) => this.ask(fields),
      show_camera: (fields) => this.showCamera(fields),
      show_cameras: (fields) => this.showCameras(fields),
      show_many_cameras: (fields) => this.showManyCameras(fields),
      run_tour: (fields) => this.runTour(fields),
      show_web_page: (fields) => this.showWebPage(fields),
      set_status: (fields) => this.showStatus(fields, readStatus(fields)),
      set_tile: (fields) => this.showStatus(fields, readTile(fields)),
      clear_status: (fields) => this.clearStatus(fields),
      speak: (fields) => this.speak(fields),
      play_sound: (fields) => this.playSound(fields),
      stop_sound: (fields) => this.stopSound(fields),
      open_app: (fields) => this.openApp(fields),
      control_tv: (fields) => this.controlTv(fields),
      dismiss: (fields) => this.dismiss(fields),
    };
  }

  /** Run an action of a scene with the fields someone filled in. */
  async run(action, fields = {}) {
    checkNumbers(action, fields);
    return this.actions[action](fields);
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

  /**
   * Show a card. Resolves with why the TV chose not to show it (`skipped`), if it did, and
   * with whether it says it (`spoken`).
   */
  async post(tv, card, onEnd, route = 'cards') {
    await this.tvs.streams.watch(tv.id, card.id, onEnd);
    try {
      const answer = this.tvs.request(tv.id, route, { body: card });
      // Its category may have the TV say it, also when nobody asked for that here.
      this.tvs.streams.speaks(tv.id, card.id, answer);
      const { state, reason, announce } = await answer;
      if (state === 'skipped' || state === 'ended') {
        this.tvs.streams.forget(tv.id, card.id);
        return { skipped: reason ?? state, spoken: false };
      }
      // A TV that may not speak now still shows the card, and says why it stays silent.
      const silence = announce?.skipped ?? announce?.error;
      if (silence) logger.info(`${tv.name} shows the notification only: ${explain(silence)}`);
      return { spoken: Boolean(announce?.job) };
    } catch (error) {
      this.tvs.streams.forget(tv.id, card.id);
      throw error;
    }
  }

  async showNotification(fields) {
    return this.count(await this.displayNotification(fields));
  }

  /** The same, for a button: the names of the TVs, or an error when none shows it. */
  async notify(fields, options) {
    const card = await this.displayNotification(fields, options);
    this.checkShown(card);
    return card.answers
      .filter(({ skipped }) => !skipped)
      .map(({ tv }) => this.tvs.name(tv))
      .join(', ');
  }

  displayNotification(fields, options) {
    const wake = fields.priority === 'critical_on';
    const content = {
      message: text(fields.message),
      category: fields.category,
      priority: wake ? 'critical' : fields.priority,
      icon: fields.icon,
      image: readImage(fields.image),
      announce: fields.announce,
      // How long it stays is a matter of its category on the TV.
      style: compact({ placement: fields.position }),
    };
    return this.display(fields, content, { ...options, wake });
  }

  /** A notification that the TV also says, with its own voice. */
  async speakNotification(fields) {
    const card = await this.display(fields, {
      message: text(fields.message),
      category: fields.category,
      priority: fields.priority,
      icon: fields.icon,
      // Without a text of its own, the TV says the title and the message.
      announce: compact({
        text: text(fields.speech),
        volume: fields.volume,
        chime: fields.chime,
      }),
      style: compact({ placement: fields.position }),
    });
    const spoken = card.answers.filter((answer) => answer.spoken).length;
    return { ...this.count(card), spoken_count: spoken };
  }

  async showWebPage(fields) {
    const url = readPage(fields.url);
    const content = {
      category: fields.category,
      web: compact({ url, height: fields.height, zoom: fields.zoom }),
      style: compact({
        placement: fields.position,
        size: fields.size,
        duration: fields.duration,
        stacking: 'stack',
      }),
    };
    const needs = [
      'web',
      'Herald cannot show a web page on this TV. Update it, or use another TV.',
      'Herald ne peut pas afficher de page web sur cette TV. Mettez-le à jour, ou utilisez une autre TV.',
    ];
    return this.count(await this.display(fields, content, { needs }));
  }

  async showCamera(fields) {
    const { name, ...media } = this.cameras.read(fields.camera, fields.source || undefined);
    const card = await this.display(
      { ...fields, title: readTitle(fields.title) || name },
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

  /** Up to four cameras side by side. They stay until they are dismissed. */
  async showCameras(fields) {
    const cameras = [1, 2, 3, 4].map((number) => text(fields[`camera_${number}`])).filter(Boolean);
    const { id, answers } = await this.showMonitor(fields, cameras, { mode: 'wall' });
    // Every TV that took the request, as in version 0.2.0: saved scenes count on it.
    return { tv_count: answers.length, card_id: id };
  }

  /** More of them, that take turns or fill a wall with pages. */
  async showManyCameras(fields) {
    const named = text(fields.cameras)
      .split(/[,;\n]/)
      .map(text)
      .filter(Boolean);
    const cameras = named.length ? named : this.cameras.names();
    if (cameras.length === 0) {
      throw new UserError(
        'Save a camera in the configuration of the Herald integration first.',
        "Enregistrez d'abord une caméra dans la configuration de l'intégration Herald.",
      );
    }
    if (cameras.length > MAX_CAMERAS) {
      throw new UserError(
        `A TV takes ${MAX_CAMERAS} cameras at most. Enter the names of those to show.`,
        `Une TV accepte ${MAX_CAMERAS} caméras au maximum. Saisissez les noms de celles à afficher.`,
      );
    }
    const mode = fields.mode || 'wall';
    // The TV refuses what a mode has no use for.
    const options = {
      mode,
      interval: mode === 'single' ? undefined : fields.interval,
      max: mode === 'wall' ? fields.per_page : undefined,
    };
    return this.count(await this.showMonitor(fields, cameras, options));
  }

  async showMonitor(fields, cameras, options) {
    const streams = cameras.map((value) => {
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
      title: readTitle(fields.title),
      category: fields.category,
      icon: 'camera',
      ...options,
      start: fields.fullscreen ? 'expanded' : 'minimized',
      streams,
      style: compact({ placement: fields.position, duration: fields.duration }),
    });
    const answers = await this.each(fields.tvs, (tv) =>
      this.post(tv, body, this.follow(tv, body), 'monitors'),
    );
    return { id: body.id, answers };
  }

  /** A tour of cameras that was made in Herald, on the TV itself. */
  async runTour(fields) {
    const action = fields.command || 'start';
    const done = await this.each(fields.tvs, async (tv) => {
      const id = await this.findTour(tv, text(fields.tour), action);
      if (id) await this.tvs.request(tv.id, 'tours/run', { body: { id, action } });
      return id;
    });
    return { tv_count: done.filter(Boolean).length };
  }

  /** The id of a tour: by its name, or the one that runs, or the only one there is. */
  async findTour(tv, wanted, action) {
    const { items, active, reason } = await this.tvs.request(tv.id, 'tours');
    if (reason === 'privacy') {
      throw new UserError(
        `The guest mode of ${tv.name} is on: its tours are hidden.`,
        `Le mode invité de ${tv.name} est activé : ses rondes sont masquées.`,
      );
    }
    if (!wanted && action !== 'start') {
      // Nothing to stop is what the scene wanted.
      if (active || action === 'stop') return active;
      throw new UserError(
        `No camera tour is running on ${tv.name}.`,
        `Aucune ronde de caméras n'est en cours sur ${tv.name}.`,
      );
    }
    // The same letters in another case will do, when only one tour has them.
    const alike = items.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
    const exact = alike.filter(({ name }) => name === wanted);
    const [tour, another] = exact.length ? exact : alike;
    if (another) {
      throw new UserError(
        `Several camera tours of ${tv.name} have this name. Rename one in Herald on the TV.`,
        `Plusieurs rondes de caméras de ${tv.name} ont ce nom. Renommez-en une dans Herald sur la TV.`,
      );
    }
    if (tour) return tour.id;
    if (!wanted && items.length === 1) return items[0].id;
    const names = items.map(({ name }) => clean(name)).join(', ');
    throw names
      ? new UserError(
          `Enter the name of a tour of ${tv.name}: ${names}.`,
          `Saisissez le nom d'une ronde de ${tv.name} : ${names}.`,
        )
      : new UserError(
          `${tv.name} has no camera tour. Make one in Herald on the TV.`,
          `${tv.name} n'a aucune ronde de caméras. Créez-en une dans Herald sur la TV.`,
        );
  }

  /**
   * `onCard` gets the id of the card before any TV shows it. `needs` is what a TV must be able
   * to do: see Tvs.need(). `wake` turns on the TVs that are off. A `test` from the
   * Configuration tab starts no scene.
   */
  async display(fields, content, { onCard, needs, wake, test } = {}) {
    const title = readTitle(fields.title);
    const buttons = readButtons(fields.button_1, fields.button_2);
    const card = compact({ id: newCardId(), title, ...content });
    if (buttons.length) card.buttons = buttons;
    if (!card.title && !card.message && !card.image && !card.video && !card.web) {
      throw new UserError('Enter a title or a message.', 'Saisissez un titre ou un message.');
    }
    onCard?.(card.id);
    const answers = await this.each(fields.tvs, async (tv) => {
      if (needs) await this.tvs.need(tv, ...needs);
      const asks = wake && (await this.tvs.power.forCard(tv));
      const onEnd = test ? nothing : this.follow(tv, card, buttons);
      const answer = await this.post(tv, asks ? { ...card, wake } : card, onEnd);
      return { tv, ...answer };
    });
    return { id: card.id, answers };
  }

  /** The TVs that took a card, to show it now or when its turn or its speech comes. */
  count({ id, answers }) {
    return { tv_count: answers.filter(({ skipped }) => !skipped).length, card_id: id };
  }

  checkShown({ answers }) {
    if (answers.some(({ skipped }) => !skipped)) return;
    const [{ tv, skipped }] = answers;
    const [en, fr] = pick(SKIPS, skipped) ?? [
      'its Herald settings do not allow it now',
      'ses réglages Herald ne le permettent pas maintenant',
    ];
    const name = this.tvs.name(tv);
    throw new UserError(`${name} did not show it: ${en}.`, `${name} ne l'a pas affiché : ${fr}.`);
  }

  /** Fire the triggers of a card. It may stay for hours: its picture is not kept with it. */
  follow(tv, { id, title }, buttons = []) {
    return (button, reason) => {
      if (button) this.pressed(tv, { id, title }, buttons, button);
      if (button || reason) this.closed(tv, { id, title }, button ? 'button' : reason);
    };
  }

  pressed(tv, card, buttons, buttonId) {
    const button = buttons.find(({ id }) => id === buttonId);
    if (!button) return;
    logger.info(`Button pressed on ${tv.name}`);
    this.fire('button_pressed', tv, card, { button: button.label });
  }

  closed(tv, card, reason) {
    this.fire('card_closed', tv, card, { reason: pick(REASONS, reason) ?? 'other' });
  }

  /** Fire a trigger about a card. */
  fire(trigger, tv, card, data) {
    this.tvs
      .fire(trigger, tv, { ...data, title: card.title ?? '', card_id: card.id })
      .catch((error) => logger.error(`${trigger} not delivered to Gladys: ${error.message}`));
  }

  /** Ask a question and wait for the first answer given on any TV. */
  async ask(fields) {
    const seconds = fields.wait ?? 60;
    const buttons = readButtons(fields.answer_1, fields.answer_2, fields.answer_3);
    if (buttons.length === 0) throw new UserError('Enter an answer.', 'Saisissez une réponse.');
    const card = compact({
      id: newCardId(),
      title: readTitle(fields.question),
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
          const { skipped } = await this.post(tv, card, (button) => {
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

  /** A status, or a tile of the Quick Controls. */
  async showStatus(fields, status) {
    const { chip } = status;
    const shown = await this.each(fields.tvs, async (tv) => {
      // An older Herald would show a status without them, and nobody would know why.
      if (chip.button || chip.sublabel || chip.source) {
        await this.tvs.need(
          tv,
          'tiles',
          'Herald on this TV is too old for this. Update it to have buttons and details on a status, and Quick Controls.',
          'Herald est trop ancien sur cette TV. Mettez-le à jour pour avoir un bouton et un détail sur un statut, et Quick Controls.',
        );
      }
      await this.tvs.statuses.show(tv, status);
    });
    return { tv_count: shown.length };
  }

  async clearStatus(fields) {
    const counts = await this.each(fields.tvs, (tv) => this.tvs.statuses.clear(tv, fields));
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
    const wereOff = await this.each(fields.tvs, (tv) => this.tvs.power.turnOn(tv, { wait: true }));
    return { tv_count: wereOff.length, turned_on: wereOff.filter(Boolean).length };
  }

  async send(fields, route, options) {
    const done = await this.each(fields.tvs, (tv) => this.tvs.request(tv.id, route, options));
    return { tv_count: done.length };
  }

  async dismiss(fields) {
    const wanted = text(fields.card_id);
    const counts = await this.each(fields.tvs, async (tv) => {
      const { cards } = await this.tvs.request(tv.id, 'cards');
      const mine = cards.filter(({ id }) => (wanted ? id === wanted : id.startsWith(CARD_PREFIX)));
      for (const { id } of mine) {
        await this.tvs.request(tv.id, `cards/${encodeURIComponent(id)}`, { method: 'DELETE' });
      }
      return mine.length;
    });
    return { card_count: sum(counts) };
  }
}
