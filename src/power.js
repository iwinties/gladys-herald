// Turning a TV on. Android TV and Fire TV do it themselves when Herald is asked. Samsung and LG
// need Wake-on-LAN: a packet for the network address (MAC) of the TV, which Gladys sends.
//
// Nobody types that address: while the TV is on, it answers a search on the network, and
// Gladys tells from which address. Turning a TV off is not here, because Herald cannot do it.

import { isIPv4 } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '@gladysassistant/integration-sdk';
import { call, proNeeded } from './herald.js';
import { UserError, notPaired } from './text.js';

const logger = createLogger({ name: 'power' });

const SCAN_SECONDS = 4;
// A TV that is on is looked for a few times, then once a day: it may change from Wi-Fi to a cable.
const SEARCH_AGAIN = 5 * 60_000;
const SEARCHES = 6;
const CHECK_AGAIN = 24 * 60 * 60_000;
const ANSWER = 2000;
const NEEDS_PACKET = ['webos', 'tizen'];
// Gladys sends one packet every two seconds, and a TV can miss one. `limit` is how long a TV
// has to come on, and `answer` how long a button waits for its first packet: Gladys gives up on
// the button after five seconds, two of which can go to asking the TV.
const TIMES = { packets: 3, pace: 2100, look: 1000, limit: 60_000, answer: 2000 };

/** A network address that can be the one of a TV: neither empty nor shared by several devices. */
export function cleanMac(raw) {
  const digits = String(raw ?? '')
    .replace(/[:.\s-]/g, '')
    .toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(digits) || /^0+$/.test(digits)) return undefined;
  if (Number.parseInt(digits.slice(0, 2), 16) % 2 === 1) return undefined;
  return digits.match(/../g).join(':');
}

/** Whether a TV had Herald Pro when it last answered, and still has it. */
const stillPro = ({ pro, pro_expires_at: until }) =>
  pro === true && (until === undefined || until * 1000 > Date.now());

export class Power {
  constructor(gladys, tvs, store, times = {}) {
    this.gladys = gladys;
    this.tvs = tvs;
    this.store = store;
    this.times = { ...TIMES, ...times };
    // When each TV was last looked for, and how often in vain.
    this.searches = new Map();
    // The TVs being turned on: what is left to send to each.
    this.wakes = new Map();
    this.sending = false;
    this.stopped = false;
  }

  // --- Finding the address ----------------------------------------------------

  /**
   * The network address of a TV: one that was found while this very TV answered with its key.
   * A test version could keep the one of another device, under `mac`: it is not used.
   */
  addressOf(tvId) {
    const { pin, wake_address: found } = this.store.tvs.get(tvId) ?? {};
    return found && found.pin === pin ? found.mac : undefined;
  }

  /** A TV just answered: learn how to wake it while it can be found. */
  async learn(tv, status) {
    if (status.screen_on) this.cancel(tv.id);
    const { host, pin } = this.store.tvs.get(tv.id) ?? {};
    const mac = this.addressOf(tv.id);
    // A search only tells IPv4 addresses.
    if (!NEEDS_PACKET.includes(status.edition) || !isIPv4(host)) return;
    const { at = -Infinity, missed = 0 } = this.searches.get(tv.id) ?? {};
    const pause = mac || missed >= SEARCHES ? CHECK_AGAIN : SEARCH_AGAIN;
    if (Date.now() - at < pause) return;
    this.searches.set(tv.id, { at: Date.now(), missed: missed + 1 });
    const found = (await this.search())
      .filter(({ source_ip: source }) => source === host)
      .map(({ source_mac: address }) => cleanMac(address))
      .find(Boolean);
    if (!found) return;
    // The search does not say who answered: another device may have this address by now.
    if (!(await this.ask(tv))) return;
    const now = this.store.tvs.get(tv.id);
    if (now?.host !== host || now.pin !== pin) return;
    this.searches.set(tv.id, { at: Date.now(), missed: 0 });
    if (found !== mac) await this.store.update(tv.id, { wake_address: { mac: found, pin } });
  }

  /** One search serves the TVs that ask for it at the same time. */
  search() {
    this.searching ??= this.tvs.search('ssdp', SCAN_SECONDS).finally(() => {
      this.searching = undefined;
    });
    return this.searching;
  }

  // --- Turning it on ----------------------------------------------------------

  /** Resolves with the status of a TV that answers now, without looking for it elsewhere. */
  async ask(tv) {
    const known = this.store.tvs.get(tv.id);
    if (!known) throw notPaired();
    this.tvs.television.asked(tv.id);
    try {
      return (await call(known, 'status', { timeout: ANSWER })).result;
    } catch (error) {
      if (!error.offline) throw error;
      return undefined;
    } finally {
      this.tvs.television.asked(tv.id);
    }
  }

  /** The same, and what it says of Herald Pro counts from now on, also for what is on its way. */
  async askAgain(tv) {
    const status = await this.ask(tv);
    if (status && (await this.tvs.learn(tv.id, status))) await this.tvs.publish();
    return status;
  }

  /**
   * Turn a TV on, and with `wait` resolve once its screen is on and Herald answers. It needs
   * Pro, unless it is to show a card. Resolves with whether the TV itself said that it was off:
   * one that does not answer may be on, with someone in front of it.
   */
  async turnOn(tv, { wait = false, card = false } = {}) {
    const deadline = Date.now() + this.times.limit;
    const status = await this.askAgain(tv);
    if (status?.screen_on) return false;
    if (NEEDS_PACKET.includes(this.store.tvs.get(tv.id)?.edition)) {
      const first = this.wake(tv, { card, deadline });
      await Promise.race([first, delay(this.times.answer, undefined, { ref: false })]);
    } else {
      await this.tvs.request(tv.id, 'tv/media', { body: { command: 'wake' } });
    }
    if (wait) await this.awake(tv, deadline);
    return status?.screen_on === false;
  }

  /**
   * Turn a TV on for a card, which needs no Pro. Resolves with whether the card must ask for it:
   * Android TV and Fire TV then turn on only if they show it.
   */
  async forCard(tv) {
    if (NEEDS_PACKET.includes(this.store.tvs.get(tv.id)?.edition)) {
      await this.turnOn(tv, { wait: true, card: true });
      return false;
    }
    // A TV that does not answer, or may not show anything, says so when it gets the card.
    const { screen_on: on, screen_wake_v1: wakes } = (await this.ask(tv)) ?? {};
    if (on === false && wakes === undefined) {
      const name = this.tvs.name(tv);
      throw new UserError(
        `The Herald on ${name} is too old to turn the screen on. Update it.`,
        `Le Herald de ${name} est trop ancien pour allumer l'écran. Mettez-le à jour.`,
      );
    }
    return wakes === true;
  }

  /**
   * Send packets to a TV until it is on. Resolves once the first one left. Two scenes that wake
   * the same TV share them.
   */
  wake(tv, { card, deadline }) {
    // The TV answered after the integration was told to stop.
    if (this.stopped) throw new UserError('Herald is stopping.', "Herald s'arrête.");
    const known = this.store.tvs.get(tv.id);
    const name = this.tvs.name(tv);
    // A TV that sleeps cannot refuse: this is the answer it would give.
    if (!card && !stillPro(known)) throw proNeeded();
    const mac = this.addressOf(tv.id);
    if (!mac) {
      throw isIPv4(known.host)
        ? new UserError(
            `Gladys does not know yet how to wake ${name}. Turn it on once with its remote, and leave it on for ten minutes.`,
            `Gladys ne sait pas encore réveiller ${name}. Allumez-la une fois avec sa télécommande, et laissez-la allumée dix minutes.`,
          )
        : new UserError(
            `Gladys can only wake a TV paired by its IPv4 address, such as 192.168.1.20. Pair ${name} again with it.`,
            `Gladys ne peut réveiller qu'une TV appairée par son adresse IPv4, par exemple 192.168.1.20. Appairez à nouveau ${name} avec elle.`,
          );
    }
    const running = this.wakes.get(tv.id);
    if (running) {
      running.deadline = Math.max(running.deadline, deadline);
      running.card ||= card;
      return running.first.promise;
    }
    const first = Promise.withResolvers();
    this.wakes.set(tv.id, { mac, deadline, card, first, sent: 0 });
    this.send();
    return first.promise;
  }

  /** One packet at a time for the whole home: the first of each TV goes before any other. */
  async send() {
    if (this.sending) return;
    this.sending = true;
    while (this.wakes.size > 0) {
      const [[tvId, wake]] = [...this.wakes].sort(([, a], [, b]) => a.sent - b.sent);
      if (Date.now() >= wake.deadline) {
        this.cancel(tvId, wake);
        continue;
      }
      // The TV may have said meanwhile that it has no Herald Pro any more. A card needs none.
      if (!wake.card && !stillPro(this.store.tvs.get(tvId))) {
        wake.first.reject(proNeeded());
        this.cancel(tvId, wake);
        continue;
      }
      wake.sent += 1;
      try {
        await this.gladys.wakeOnLan(wake.mac);
        wake.first.resolve();
      } catch (error) {
        logger.warn(`Wake-on-LAN failed: ${error.message}`);
        if (wake.sent === 1) {
          wake.first.reject(error);
          this.cancel(tvId, wake);
        }
      }
      if (wake.sent >= this.times.packets) this.cancel(tvId, wake);
      await delay(this.times.pace, undefined, { ref: false });
    }
    this.sending = false;
  }

  /** Send nothing more to a TV: it is on, no longer paired, or has had its time. */
  cancel(tvId, wake = this.wakes.get(tvId)) {
    wake?.first.resolve();
    if (this.wakes.get(tvId) === wake) this.wakes.delete(tvId);
  }

  stop() {
    this.stopped = true;
    for (const tvId of [...this.wakes.keys()]) this.cancel(tvId);
  }

  async awake(tv, deadline) {
    while (Date.now() < deadline) {
      await delay(this.times.look);
      let status;
      try {
        status = await this.askAgain(tv);
      } catch (error) {
        // It answers, but not to Gladys any more: more packets would be of no use.
        this.cancel(tv.id);
        throw error;
      }
      if (status?.screen_on) {
        this.cancel(tv.id);
        return;
      }
    }
    const name = this.tvs.name(tv);
    throw new UserError(
      `${name} did not come on, or Herald did not start on it.`,
      `${name} ne s'est pas allumée, ou Herald n'y a pas démarré.`,
    );
  }
}
