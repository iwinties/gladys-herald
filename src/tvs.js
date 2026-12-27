// The TVs: finding, pairing and reaching them, and their Gladys devices.

import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_POLL_FREQUENCIES,
  createLogger,
} from '@gladysassistant/integration-sdk';
import { readUrl } from './cameras.js';
import { CLIENT_NAME, call, formatFingerprint, identify, parseAddress } from './herald.js';
import { Streams } from './stream.js';
import { UserError } from './text.js';
import { WIDGET } from './widget.js';

const logger = createLogger({ name: 'tvs' });

const SCAN_SECONDS = 4;
// A TV that is off is looked for on the network from time to time, not at each try.
const SCAN_AGE_COMMAND = 30_000;
const SCAN_AGE_BACKGROUND = 10 * 60_000;

const { TELEVISION, SWITCH, MUSIC, TEXT } = DEVICE_FEATURE_CATEGORIES;
const FEATURES = [
  {
    key: 'screen',
    name: 'Screen',
    category: TELEVISION,
    type: DEVICE_FEATURE_TYPES.TELEVISION.BINARY,
    read_only: true,
  },
  {
    key: 'do_not_disturb',
    name: 'Do Not Disturb',
    category: SWITCH,
    type: DEVICE_FEATURE_TYPES.SWITCH.BINARY,
    read_only: false,
  },
  // A list of the themes this TV has: Gladys learns them with each publication.
  {
    key: 'theme',
    name: 'Theme',
    category: TEXT,
    type: DEVICE_FEATURE_TYPES.TEXT.SELECT,
    read_only: false,
    max: 0,
  },
  {
    key: 'speaker',
    name: 'Speaker',
    category: MUSIC,
    type: DEVICE_FEATURE_TYPES.MUSIC.PLAY_NOTIFICATION,
    read_only: false,
  },
];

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
  constructor(gladys, store) {
    this.gladys = gladys;
    this.store = store;
    this.pairing = null;
    this.transports = new Map();
    this.settings = new Map();
    // The themes of each TV as Gladys last got them, and who reads them (set by the app).
    this.themeLists = new Map();
    this.pro = new Map();
    this.themes = null;
    // Who holds the Herald Pro key (set by the app).
    this.license = null;
    // Who waits for the picture of a camera, by card.
    this.media = new Map();
    this.streams = new Streams((id, route, options) => this.request(id, route, options), {
      onStatus: (id, status) => {
        this.gladys.requestWidgetRefresh(WIDGET);
        this.background(this.show(id, status));
      },
      onEvent: (id, event) => this.background(this.receive(id, event)),
    });
    this.scan = { at: -Infinity, result: Promise.resolve([]) };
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
    if (!tv) {
      throw new UserError('This TV is no longer paired.', "Cette TV n'est plus appairée.");
    }
    try {
      return (await call(tv, route, rest)).result;
    } catch (error) {
      if (!error.offline || rest.signal?.aborted) throw error;
      const found = (await this.find(background ? SCAN_AGE_BACKGROUND : SCAN_AGE_COMMAND)).find(
        ({ id }) => id === tvId,
      );
      if (!found || (found.host === tv.host && found.port === tv.port)) throw error;
      const moved = { ...tv, host: found.host, port: found.port };
      const { result } = await call(moved, route, rest);
      // The pinned key answered at the new address: this is the same TV.
      if (this.store.tvs.has(tvId)) await this.store.set(moved);
      logger.info(`${tv.name} moved to a new address`);
      return result;
    }
  }

  /** Herald TVs announced on the network. Gladys listens, containers cannot. */
  async find(maxAge = 0) {
    if (Date.now() - this.scan.at >= maxAge) {
      this.scan = {
        at: Date.now(),
        result: this.gladys
          .scanNetwork('mdns', { timeoutSeconds: SCAN_SECONDS })
          .then((services) => services.map(readService).filter(Boolean))
          .catch((error) => {
            logger.warn(`Network scan failed: ${error.message}`);
            return [];
          }),
      };
    }
    return this.scan.result;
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
    await this.store.set({ id, name, host, port, pin, token: result.token });
    // Pairing again replaces the access: do not leave the old one on the TV.
    if (previous) await this.revoke({ ...previous, host, port, pin }).catch(() => {});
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
        features: FEATURES.map(({ key, ...feature }) => ({
          external_id: this.ids(tv).feature(key),
          has_feedback: false,
          min: 0,
          max: 1,
          ...feature,
          ...(key === 'theme' &&
            this.themeLists.has(tv.id) && { supported_options: this.themeLists.get(tv.id) }),
        })),
      })),
    );
    await this.gladys.setConnectionStatus(
      tvs.length > 0,
      tvs.length > 0 ? undefined : { en: 'No TV is paired yet.', fr: 'Aucune TV appairée.' },
    );
    this.gladys.requestWidgetRefresh(WIDGET);
  }

  findTv(device) {
    return [...this.store.tvs.values()].find((tv) => this.ids(tv).device === device.external_id);
  }

  /** Read the state of a TV. One that does not answer is shown as off. */
  async poll(device) {
    const tv = this.findTv(device);
    if (!tv) {
      await this.publishTransport(device, { transport: 'unreachable' });
      return;
    }
    let status;
    try {
      status = await this.request(tv.id, 'status', { background: true });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      await this.publishTransport(device, {
        transport: 'unreachable',
        ...(error.unpaired && { degraded: true, message: error.text }),
      });
      await this.publishStates(tv, { screen: 0 });
      return;
    }
    await this.show(tv.id, status);
  }

  /** Show in Gladys what a TV just said. */
  async show(tvId, status) {
    const tv = this.store.tvs.get(tvId);
    if (!tv) return;
    await this.license.offer(tv, status);
    const device = this.created(tv);
    if (!device) return;
    await this.publishTransport(device, {
      transport: 'local',
      ...(status.overlay_allowed === false && { degraded: true, message: OVERLAY_NOT_ALLOWED }),
    });
    await this.publishStates(tv, { screen: status.screen_on });
    // Herald Pro brings more themes, without any change of the settings.
    const proChanged = this.pro.get(tvId) !== status.pro;
    this.pro.set(tvId, status.pro);
    if (this.settings.get(tvId) !== status.settings_revision) await this.readSettings(tv);
    else if (proChanged) await this.readThemes(tv);
  }

  async readSettings(tv) {
    const { display, revision } = await this.request(tv.id, 'settings');
    await this.publishStates(tv, { do_not_disturb: display?.dnd });
    this.settings.set(tv.id, revision);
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
        logger.warn(`${tv.name}: the camera failed (${event.failure ?? 'unknown'})`);
      }
      this.media.get(event.id)?.(event);
    }
    if (event.type === 'screen') await this.publishStates(tv, { screen: event.on });
    if (event.type === 'settings.changed' && this.created(tv)) await this.readSettings(tv);
    if (event.type === 'license.changed' && this.created(tv)) {
      this.pro.set(tvId, event.pro);
      await this.readThemes(tv);
    }
    if (event.type === 'remote.key' && GESTURES[event.gesture]) {
      await this.gladys.publishSceneEvent('remote_key', {
        tv: this.ids(tv).device,
        tv_name: tv.name,
        key: event.name,
        gesture: GESTURES[event.gesture],
      });
    }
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

  async publishStates(tv, states) {
    if (!this.created(tv)) return;
    const known = Object.entries(states).filter(([, value]) => value !== undefined);
    await this.gladys.publishChangedStates(
      known.map(([key, value]) => ({
        device_feature_external_id: this.ids(tv).feature(key),
        ...(typeof value === 'string' ? { text: value } : { state: Number(value) }),
      })),
    );
  }

  /** The user, or a scene, used a feature of a TV. */
  async setValue(device, feature, value) {
    const tv = this.findTv(device);
    if (!tv) {
      throw new UserError('This TV is no longer paired.', "Cette TV n'est plus appairée.");
    }
    if (feature.external_id === this.ids(tv).feature('do_not_disturb')) {
      await this.setDnd(tv, Boolean(value));
    }
    if (feature.external_id === this.ids(tv).feature('theme')) {
      await this.themes.apply(tv, value);
      await this.publishStates(tv, { theme: value });
    }
    // "Play a spoken message": Gladys made the voice, and gives its address.
    if (feature.external_id === this.ids(tv).feature('speaker')) {
      const body = { url: readUrl(value), request_id: randomUUID() };
      await this.request(tv.id, 'announce', { body });
    }
  }

  async setDnd(tv, dnd) {
    const body = { display: { dnd } };
    const { revision } = await this.request(tv.id, 'settings', { method: 'PUT', body });
    this.settings.set(tv.id, revision);
    await this.publishStates(tv, { do_not_disturb: dnd });
  }

  // Gladys stores the badge with the device: only send it when it changes.
  async publishTransport(device, entry) {
    const value = JSON.stringify(entry);
    if (this.transports.get(device.external_id) === value) return;
    await this.gladys.publishTransports([{ external_id: device.external_id, ...entry }]);
    this.transports.set(device.external_id, value);
  }

  /** The user just added a TV to Gladys: show its state without waiting for a poll. */
  async added(device) {
    this.transports.delete(device.external_id);
    this.settings.delete(this.findTv(device)?.id);
    await this.poll(device);
  }
}

function readService({ name, addresses = [], port, txt = [] }) {
  const id = txt.find((entry) => entry.startsWith('id='))?.slice(3);
  const host = addresses.find(isIPv4);
  return id && host && port ? { id, name, host, port } : null;
}
