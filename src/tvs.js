// The TVs: finding, pairing and reaching them, and their Gladys devices.

import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { DEVICE_POLL_FREQUENCIES, createLogger } from '@gladysassistant/integration-sdk';
import { FAILURES } from './camera-test.js';
import { readUrl } from './cameras.js';
import { SETTING_KEYS, abilities, featuresOf, readSettings, writeSetting } from './features.js';
import { CLIENT_NAME, call, formatFingerprint, identify, parseAddress } from './herald.js';
import { Queue } from './queue.js';
import { Streams } from './stream.js';
import { Television } from './television.js';
import { UserError, clean, cut, isPlain, notPaired, pick } from './text.js';
import { WIDGET } from './widget.js';

const logger = createLogger({ name: 'tvs' });

const SCAN_SECONDS = 4;
// A TV that is off is looked for on the network from time to time, not at each try.
const SCAN_AGE_COMMAND = 30_000;
const SCAN_AGE_BACKGROUND = 10 * 60_000;

// Gladys drops the whole event of a trigger for one text that is longer.
const MAX_VARIABLE = 1000;

/** A text as a trigger tells it. */
export const told = (value) => cut(value, MAX_VARIABLE);

const GESTURES = {
  single_press: 'press',
  multi_press: 'double_press',
  long_press_start: 'hold',
  long_press_end: 'release',
};

const OVERLAY_NOT_ALLOWED = {
  en: 'Herald may not display over other apps on this TV.',
  fr: "Herald n'est pas autorisé à s'afficher par-dessus les autres applications sur cette TV.",
};

export class Tvs {
  /** `reading`: LG reads what is playing once it is asked, and tells it this much later. */
  constructor(gladys, store, { reading = 1000, ...times } = {}) {
    this.gladys = gladys;
    this.store = store;
    this.reading = reading;
    this.pairing = null;
    this.transports = new Map();
    this.settings = new Map();
    // The themes of each TV as Gladys last got them, and who reads them (set by the app).
    this.themeLists = new Map();
    this.pro = new Map();
    this.themes = null;
    this.television = new Television(gladys, this, times);
    // Who turns the TVs on (set by the app).
    this.power = null;
    // Who holds the Herald Pro key (set by the app).
    this.license = null;
    // Who shows the statuses and the tiles, and knows what a press of them means (set by the app).
    this.statuses = null;
    // Who waits for the picture of a camera, by card.
    this.media = new Map();
    // What a TV says of its state, shown in the order it was said. An answer to a scene or a
    // trigger never waits here.
    this.updates = new Queue();
    // The TVs that are about to be read again.
    this.rereading = new Set();
    this.streams = new Streams((id, route, options) => this.request(id, route, options), {
      onStatus: (id, status) => {
        this.gladys.requestWidgetRefresh(WIDGET);
        const now = Date.now();
        this.update(id, () => this.show(id, status, now));
      },
      onEvent: (id, event) => this.background(this.receive(id, event)),
    });
    this.scan = { at: -Infinity, result: Promise.resolve([]) };
    this.searching = Promise.resolve();
  }

  ids(tv) {
    return this.gladys.externalIds('tv', tv.id);
  }

  /** The TVs of a scene field: the chosen ones, or every paired TV. */
  select(externalIds) {
    const all = [...this.store.tvs.values()];
    const wanted = [externalIds ?? []].flat().filter(Boolean);
    const tvs = wanted.length ? all.filter((tv) => wanted.includes(this.ids(tv).device)) : all;
    if (tvs.length === 0) {
      throw new UserError(
        'Pair a TV in the configuration of the Herald integration first.',
        "Appairez d'abord une TV dans la configuration de l'intégration Herald.",
      );
    }
    return tvs;
  }

  // --- Requests ---------------------------------------------------------------

  /** Send a request to a paired TV, looking for its new address if it moved. */
  async request(tvId, route, options = {}) {
    const { background = false, ...rest } = options;
    const tv = this.store.tvs.get(tvId);
    if (!tv) throw notPaired();
    if (route === 'status') this.television.asked(tvId);
    try {
      return (await call(tv, route, rest)).result;
    } catch (error) {
      if (!error.offline || rest.signal?.aborted) throw error;
      const found = (await this.find(background ? SCAN_AGE_BACKGROUND : SCAN_AGE_COMMAND)).find(
        ({ id }) => id === tvId,
      );
      if (!found || (found.host === tv.host && found.port === tv.port)) throw error;
      const address = { host: found.host, port: found.port };
      const { result } = await call({ ...tv, ...address }, route, rest);
      // The pinned key answered at the new address: this is the same TV.
      await this.store.update(tvId, address);
      logger.info(`${tv.name} moved to a new address`);
      return result;
    } finally {
      if (route === 'status') this.television.asked(tvId);
    }
  }

  /** Herald TVs announced on the network. Gladys listens, containers cannot. */
  async find(maxAge = 0) {
    if (Date.now() - this.scan.at >= maxAge) {
      this.scan = {
        at: Date.now(),
        result: this.search('mdns', SCAN_SECONDS).then((services) =>
          services.map(readService).filter(Boolean),
        ),
      };
    }
    return this.scan.result;
  }

  /** One search at a time: Gladys refuses a second one. */
  search(type, timeoutSeconds) {
    this.searching = this.searching
      .then(() => this.gladys.scanNetwork(type, { timeoutSeconds }))
      .catch((error) => {
        logger.warn(`Network scan failed: ${error.message}`);
        return [];
      });
    return this.searching;
  }

  // --- Pairing ----------------------------------------------------------------

  async startPairing(address) {
    const target = address?.trim() ? parseAddress(address) : await this.findUnpaired();
    this.pairing = await identify(target);
    const { name, fingerprint } = this.pairing;
    const digits = formatFingerprint(fingerprint);
    try {
      await call(this.pairing, 'pair/start', { body: { client: CLIENT_NAME } });
    } catch (error) {
      // A code opened from Herald on the TV works too: the only way on a Fire TV.
      if (!['pairing in progress', 'overlay not allowed'].includes(error.code)) {
        this.pairing = null;
        throw error;
      }
      return {
        en: `Open the pairing code in Herald on ${name}. Check that it shows ${digits}, then enter the code below.`,
        fr: `Ouvrez le code d'appairage dans Herald sur ${name}. Vérifiez que ${digits} est affiché, puis saisissez le code ci-dessous.`,
      };
    }
    return {
      en: `Look at ${name}. If it shows ${digits}, enter its 6-digit code below within two minutes.`,
      fr: `Regardez ${name}. Si ${digits} est affiché, saisissez son code à 6 chiffres ci-dessous dans les deux minutes.`,
    };
  }

  async findUnpaired() {
    const found = (await this.find()).filter(({ id }) => !this.store.tvs.has(id));
    if (found.length === 1) return found[0];
    if (found.length === 0) {
      throw new UserError(
        'No new TV found. Open Herald on the TV, or enter its address.',
        'Aucune nouvelle TV trouvée. Ouvrez Herald sur la TV, ou saisissez son adresse.',
      );
    }
    const list = found.map(({ name, host }) => `${name} (${host})`).join(', ');
    throw new UserError(
      `Several TVs found. Enter the address of one: ${list}.`,
      `Plusieurs TV trouvées. Saisissez l'adresse de l'une d'elles : ${list}.`,
    );
  }

  async finishPairing(input) {
    const code = String(input ?? '').replace(/\s/g, '');
    if (!this.pairing) {
      throw new UserError('Show a code on the TV first.', "Affichez d'abord un code sur la TV.");
    }
    if (!/^\d{6}$/.test(code)) {
      throw new UserError('The code has 6 digits.', 'Le code comporte 6 chiffres.');
    }
    const { id, name, host, port, pin } = this.pairing;
    const { result } = await call(this.pairing, 'pair/finish', {
      body: { client: CLIENT_NAME, code },
    });
    this.pairing = null;
    const previous = this.store.tvs.get(id);
    await this.store.set({ ...previous, id, name, host, port, pin, token: result.token });
    // Pairing again replaces the access: do not leave the old one on the TV.
    if (previous) await this.revoke({ ...previous, host, port, pin }).catch(() => {});
    // Known before the user adds the TV: its device then comes with every control it can have.
    await Promise.all([this.request(id, 'status'), this.request(id, 'settings')])
      .then(([status, settings]) => this.learn(id, status, settings))
      .catch((error) => logger.warn(error.text?.en ?? error.message));
    await this.publish();
    logger.info(`${name} paired`);
    return {
      en: `${name} is paired. Add it from the Discovery tab.`,
      fr: `${name} est appairée. Ajoutez-la depuis l'onglet Découverte.`,
    };
  }

  /** Forget TVs. A TV that does not answer keeps Gladys in its list. */
  async unpair(externalId) {
    const [tv, another] = this.select(externalId);
    if (another) throw new UserError('Choose a TV.', 'Choisissez une TV.');
    const revoked = await this.revoke(tv).then(
      () => true,
      (error) => error.unpaired === true,
    );
    await this.store.delete(tv.id);
    this.power.cancel(tv.id);
    await this.publish();
    return revoked
      ? { en: `${tv.name} is unpaired.`, fr: `${tv.name} n'est plus appairée.` }
      : {
          en: `${tv.name} is forgotten but did not answer. Remove Gladys in Herald on the TV too.`,
          fr: `${tv.name} est oubliée mais n'a pas répondu. Retirez aussi Gladys dans Herald sur la TV.`,
        };
  }

  revoke(tv) {
    return call(tv, 'clients/self', { method: 'DELETE' });
  }

  // --- Gladys devices ---------------------------------------------------------

  async publish() {
    const tvs = [...this.store.tvs.values()];
    this.streams.follow(tvs.map(({ id }) => id));
    await this.gladys.publishDiscoveredDevices(
      tvs.map((tv) => ({
        name: tv.name,
        external_id: this.ids(tv).device,
        poll_frequency: DEVICE_POLL_FREQUENCIES.EVERY_MINUTES,
        features: featuresOf(tv.can).map(({ key, ...feature }) => {
          const options = this.options(tv.id)[key];
          return {
            external_id: this.ids(tv).feature(key),
            ...feature,
            ...(options && { supported_options: options }),
          };
        }),
      })),
    );
    await this.gladys.setConnectionStatus(
      tvs.length > 0,
      tvs.length > 0 ? undefined : { en: 'No TV is paired yet.', fr: 'Aucune TV appairée.' },
    );
    this.gladys.requestWidgetRefresh(WIDGET);
  }

  /** The live lists of a TV, by feature. Gladys keeps the last one while a list is not known. */
  options(tvId) {
    return { theme: this.themeLists.get(tvId), app: this.television.apps.get(tvId) };
  }

  /** Remember what a TV can do. Resolves with whether it brought something new. */
  async learn(tvId, status, settings) {
    const known = this.store.tvs.get(tvId) ?? {};
    const can = abilities(known.can, status, settings);
    const grown = can.length > (known.can?.length ?? 0);
    const { edition, pro, pro_expires_at } = status ?? known;
    const changed = Object.entries({ edition, pro, pro_expires_at }).some(
      ([key, value]) => known[key] !== value,
    );
    if (grown || changed) {
      await this.store.update(tvId, { can, edition, pro, pro_expires_at });
    }
    return grown;
  }

  /** Whether a TV has an ability of features.js. */
  can(tv, ability) {
    return this.store.tvs.get(tv.id)?.can?.includes(ability) ?? false;
  }

  /** Refuse, with these texts, what only a newer Herald can do. */
  async need(tv, ability, en, fr) {
    if (this.can(tv, ability)) return;
    // It may have been updated a moment ago.
    if (await this.learn(tv.id, await this.request(tv.id, 'status'))) await this.publish();
    if (!this.can(tv, ability)) throw new UserError(en, fr);
  }

  findTv(device) {
    return [...this.store.tvs.values()].find((tv) => this.ids(tv).device === device.external_id);
  }

  /** Read the state of a TV. One that does not answer is shown as off. */
  poll(device) {
    const tv = this.findTv(device);
    return tv
      ? this.updates.run(tv.id, () => this.read(tv, device))
      : this.publishTransport(device, { transport: 'unreachable' });
  }

  async read(tv, device) {
    const asked = Date.now();
    let status;
    try {
      status = await this.readStatus(tv);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      await this.publishTransport(device, {
        transport: 'unreachable',
        ...(error.unpaired && { degraded: true, message: error.text }),
      });
      await this.publishStates(tv, { screen: 0 });
      await this.television.turn(tv, false);
      return;
    }
    await this.show(tv.id, status, asked);
  }

  /** The status of a TV. LG says what it knew, and only then reads its player and its sound. */
  async readStatus(tv) {
    const ask = () => this.request(tv.id, 'status', { background: true });
    const status = await ask();
    if (status.edition !== 'webos' || !this.can(tv, 'playback') || !this.created(tv)) return status;
    await delay(this.reading);
    return ask();
  }

  /** Work on what Gladys shows of a TV, after what the TV said before. */
  update(tvId, work) {
    this.background(this.updates.run(tvId, work));
  }

  /**
   * Read a TV again, when an event says that something changed but not to what. One read tells it
   * all, whatever number of events wait for it.
   */
  refresh(tv) {
    if (this.rereading.has(tv.id)) return;
    this.rereading.add(tv.id);
    this.update(tv.id, async () => {
      this.rereading.delete(tv.id);
      const now = Date.now();
      if (this.created(tv)) await this.show(tv.id, await this.readStatus(tv), now);
    });
  }

  /** Show in Gladys what a TV just said, to a question of that time. */
  async show(tvId, status, asked) {
    if (!this.store.tvs.has(tvId)) return;
    if (await this.learn(tvId, status)) await this.publish();
    const tv = this.store.tvs.get(tvId);
    await this.license.offer(tv, status);
    this.background(this.power.learn(tv, status));
    const device = this.created(tv);
    if (!device) {
      // Its controls are listed before the user adds it.
      if (this.settings.get(tvId) !== status.settings_revision) await this.readSettings(tv, status);
      return;
    }
    await this.publishTransport(device, {
      transport: 'local',
      ...(status.overlay_allowed === false && { degraded: true, message: OVERLAY_NOT_ALLOWED }),
    });
    await this.publishStates(tv, {
      screen: status.screen_on,
      hud: status.hud_open,
      viewing_mode: status.viewing_selection,
    });
    await this.television.show(tv, status, asked);
    // Herald Pro brings more themes, without any change of the settings.
    const proChanged = this.pro.get(tvId) !== status.pro;
    this.pro.set(tvId, status.pro);
    if (this.settings.get(tvId) !== status.settings_revision) await this.readSettings(tv, status);
    else if (proChanged) await this.readThemes(tv);
  }

  async readSettings(tv, status) {
    const settings = await this.request(tv.id, 'settings');
    if (await this.learn(tv.id, status, settings)) await this.publish();
    await this.publishStates(tv, readSettings(settings));
    this.settings.set(tv.id, settings.revision);
    await this.readThemes(tv);
  }

  /** The themes of a TV and the one it uses, for the list of its device. */
  async readThemes(tv) {
    let found;
    try {
      found = await this.themes.list(tv, { current: true, background: true });
    } catch (error) {
      // An older Herald has no themes to list.
      if (!(error instanceof UserError)) throw error;
      return;
    }
    const options = found.themes.map(({ id, name }, index) => ({
      value: id,
      label: name,
      sort_order: index,
    }));
    if (JSON.stringify(options) !== JSON.stringify(this.themeLists.get(tv.id))) {
      this.themeLists.set(tv.id, options);
      await this.publish();
    }
    await this.publishStates(tv, { theme: found.current });
  }

  /** An event that does not concern a card of Gladys. */
  async receive(tvId, event) {
    const tv = this.store.tvs.get(tvId);
    if (!tv) return;
    if (['screen', 'settings.changed', 'license.changed'].includes(event.type)) {
      this.gladys.requestWidgetRefresh(WIDGET);
    }
    if (event.type === 'card.media' && event.kind === 'video') {
      if (event.state === 'failed') {
        const [why] = pick(FAILURES, event.failure) ?? ['the TV does not say why'];
        logger.warn(`${tv.name}: the camera failed, ${why}`);
      }
      this.media.get(event.id)?.(event);
    }
    this.update(tvId, () => this.follow(tvId, event));
    // LG sends no event for what the app on its screen plays.
    if (
      (event.type === 'screen' && event.on) ||
      event.type === 'viewing.changed' ||
      (event.type === 'tv.app' && tv.edition === 'webos')
    ) {
      this.refresh(tv);
    }
    if (event.type === 'tv.app' && event.package) {
      await this.fire('app_changed', tv, {
        app: this.television.appName(tv, event),
        package: clean(event.package),
      });
    }
    if (event.type === 'chip.button') {
      // Herald also tells the presses of what others show, such as Home Assistant.
      const name = await this.statuses.pressed(tv, event);
      if (name === undefined) return;
      await this.fire('status_pressed', tv, { name });
    }
    const gesture = pick(GESTURES, event.gesture);
    if (event.type === 'remote.key' && gesture) {
      // Another name could be the one of another key.
      if (isPlain(event.name)) await this.fire('remote_key', tv, { key: event.name, gesture });
      else logger.warn(`${tv.name}: a remote key did nothing. Give it a plain name in Herald.`);
    }
  }

  /** Show what an event says of the state of a TV. */
  async follow(tvId, event) {
    const tv = this.store.tvs.get(tvId);
    if (!tv) return;
    if (event.type === 'screen') {
      await this.publishStates(tv, { screen: event.on });
      await this.television.turn(tv, event.on);
    }
    if (event.type === 'tv.media') await this.television.showMedia(tv, event);
    if (event.type === 'tv.app' && this.created(tv) && this.can(tv, 'apps')) {
      await this.television.showApp(tv, event.package);
    }
    if (event.type === 'hud') await this.publishStates(tv, { hud: event.open });
    if (event.type === 'settings.changed' && this.created(tv)) await this.readSettings(tv);
    if (event.type === 'license.changed') {
      await this.store.update(tvId, { pro: event.pro, pro_expires_at: event.expires_at });
      if (this.created(tv)) {
        this.pro.set(tvId, event.pro);
        await this.readThemes(tv);
      }
    }
  }

  /** Fire a trigger about a TV, with texts as its variables. */
  fire(trigger, tv, data) {
    const variables = { tv: this.ids(tv).device, tv_name: tv.name, ...data };
    return this.gladys.publishSceneEvent(
      trigger,
      Object.fromEntries(Object.entries(variables).map(([key, value]) => [key, told(value)])),
    );
  }

  // A TV that stops answering in the middle is seen by the next poll.
  background(work) {
    work.catch((error) => logger.warn(error.text?.en ?? error.message));
  }

  /** The device of a TV, once the user added it to Gladys. */
  created(tv) {
    return this.gladys.devices.find(({ external_id: id }) => id === this.ids(tv).device);
  }

  /** The name the user gave the TV in Gladys, or the one it announces. */
  name(tv) {
    return this.created(tv)?.name ?? tv.name;
  }

  /** Publish what changed since the last time. Resolves with how many states that was. */
  async publishStates(tv, states) {
    if (!this.created(tv)) return 0;
    const { count } = await this.gladys.publishChangedStates(this.entries(tv, states));
    return count;
  }

  /** The TV took a command: Gladys waits for the value it kept, also when it is the old one. */
  async confirm(tv, states) {
    if (!this.created(tv) || (await this.publishStates(tv, states)) > 0) return;
    const entries = this.entries(tv, states);
    if (entries.length > 0) await this.gladys.publishStates(entries);
  }

  entries(tv, states) {
    return Object.entries(states)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ({
        device_feature_external_id: this.ids(tv).feature(key),
        ...(typeof value === 'string' ? { text: value } : { state: Number(value) }),
      }));
  }

  /** The user, or a scene, used a feature of a TV. */
  async setValue(device, feature, value) {
    const tv = this.findTv(device);
    if (!tv) throw notPaired();
    const key = Object.keys(this.setters).find(
      (it) => feature.external_id === this.ids(tv).feature(it),
    );
    await this.setters[key]?.(tv, value);
  }

  /** What each control of the device does. */
  setters = {
    ...Object.fromEntries(
      SETTING_KEYS.map((key) => [key, (tv, value) => this.setSetting(tv, key, value)]),
    ),
    hud: async (tv, value) => {
      const { open } = await this.request(tv.id, 'hud', {
        method: 'PUT',
        body: { open: Boolean(value) },
      });
      await this.confirm(tv, { hud: open });
    },
    viewing_mode: async (tv, value) => {
      const { revision } = await this.request(tv.id, 'viewing');
      const body = { revision, selection: value };
      const { selection } = await this.request(tv.id, 'viewing', { method: 'PUT', body });
      await this.confirm(tv, { viewing_mode: selection });
    },
    theme: async (tv, value) => {
      await this.themes.apply(tv, value);
      await this.confirm(tv, { theme: value });
    },
    // "Play a spoken message": Gladys made the voice, and gives its address.
    speaker: (tv, value) =>
      this.request(tv.id, 'announce', { body: { url: readUrl(value), request_id: randomUUID() } }),
    // Gladys waits a few seconds for an answer, a TV takes longer to come on.
    turn_on: (tv) => this.power.turnOn(tv),
    app: (tv, value) => this.television.openApp(tv, value),
    playback_state: (tv, value) => this.television.play(tv, value),
    previous: (tv) => this.television.command(tv, 'previous'),
    next: (tv) => this.television.command(tv, 'next'),
    volume: (tv, value) => this.television.setVolume(tv, value),
    mute: (tv, value) => this.television.setMute(tv, Boolean(value)),
    position: (tv, value) => this.television.seek(tv, value),
  };

  setDnd(tv, dnd) {
    return this.setSetting(tv, 'do_not_disturb', dnd);
  }

  async setSetting(tv, key, value) {
    const body = writeSetting(key, value);
    const settings = await this.request(tv.id, 'settings', { method: 'PUT', body });
    this.settings.set(tv.id, settings.revision);
    await this.confirm(tv, { [key]: readSettings(settings)[key] });
  }

  // Gladys stores the badge with the device: only send it when it changes.
  async publishTransport(device, entry) {
    const value = JSON.stringify(entry);
    if (this.transports.get(device.external_id) === value) return;
    await this.gladys.publishTransports([{ external_id: device.external_id, ...entry }]);
    this.transports.set(device.external_id, value);
  }

  /** The user just added a TV to Gladys, or its new controls: show them without waiting for a poll. */
  async added(device) {
    const tvId = this.findTv(device)?.id;
    this.transports.delete(device.external_id);
    this.settings.delete(tvId);
    this.television.forget(tvId);
    await this.poll(device);
  }
}

function readService({ name, addresses = [], port, txt = [] }) {
  const id = txt.find((entry) => entry.startsWith('id='))?.slice(3);
  const host = addresses.find(isIPv4);
  return id && host && port ? { id, name: clean(name, 60), host, port } : null;
}
