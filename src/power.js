// Turning a TV on. Android TV and Fire TV do it themselves when Herald is asked. Samsung and LG
// need Wake-on-LAN: a packet for the network address (MAC) of the TV, which Gladys sends.
//
// Nobody types that address: while the TV is on, it answers a search on the network, and
// Gladys tells from which address. Turning a TV off is not here, because Herald cannot do it.

import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '@gladysassistant/integration-sdk';
import { call, proNeeded } from './herald.js';
import { UserError } from './text.js';

const logger = createLogger({ name: 'power' });

const SCAN_SECONDS = 4;
// A TV that is on is looked for a few times, then once a day: it may change from Wi-Fi to a cable.
const SEARCH_AGAIN = 5 * 60_000;
const SEARCHES = 6;
const CHECK_AGAIN = 24 * 60 * 60_000;
const ANSWER = 2000;
const NEEDS_PACKET = ['webos', 'tizen'];
// Gladys sends one packet every two seconds, and a TV can miss one.
const TIMES = { packets: 3, pace: 2100, look: 1000, limit: 60_000 };

/** A network address that can be the one of a TV: neither empty nor shared by several devices. */
export function cleanMac(raw) {
  const digits = String(raw ?? '')
    .replace(/[:.\s-]/g, '')
    .toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(digits) || /^0+$/.test(digits)) return undefined;
  if (Number.parseInt(digits.slice(0, 2), 16) % 2 === 1) return undefined;
  return digits.match(/../g).join(':');
}

export class Power {
  constructor(gladys, tvs, store, times = {}) {
    this.gladys = gladys;
    this.tvs = tvs;
    this.store = store;
    this.times = { ...TIMES, ...times };
    this.searchedAt = -Infinity;
    // How often each TV was looked for in vain.
    this.missed = new Map();
    this.line = Promise.resolve();
  }

  // --- Finding the address ----------------------------------------------------

  /** A TV just answered: learn how to wake it while it can be found. */
  async learn(tv, status) {
    if (!NEEDS_PACKET.includes(status.edition)) return;
    const { mac } = this.store.tvs.get(tv.id) ?? tv;
    const missed = this.missed.get(tv.id) ?? 0;
    const pause = mac || missed >= SEARCHES ? CHECK_AGAIN : SEARCH_AGAIN;
    if (Date.now() - this.searchedAt < pause) return;
    this.searchedAt = Date.now();
    const answers = await this.tvs.search('ssdp', SCAN_SECONDS);
    for (const { id, host, mac: known } of [...this.store.tvs.values()]) {
      const found = answers.find((it) => it.source_ip === host && cleanMac(it.source_mac));
      // Only this TV is known to be on: the others may just be off.
      if (!found && id === tv.id) this.missed.set(id, missed + 1);
      if (found && cleanMac(found.source_mac) !== known) {
        await this.store.update(id, { mac: cleanMac(found.source_mac) });
      }
    }
  }

  // --- Turning it on ----------------------------------------------------------

  /** Resolves with the status of a TV that answers now, without looking for it elsewhere. */
  async ask(tv) {
    try {
      return (await call(this.store.tvs.get(tv.id) ?? tv, 'status', { timeout: ANSWER })).result;
    } catch (error) {
      if (!error.offline) throw error;
      return undefined;
    }
  }

  /**
   * Turn a TV on. Resolves with whether it was on already, and with `wait` once its screen is
   * on and Herald answers. It needs Pro, unless it is to show a card.
   */
  async turnOn(tv, { wait = false, card = false } = {}) {
    if ((await this.ask(tv))?.screen_on) return true;
    if (NEEDS_PACKET.includes(this.store.tvs.get(tv.id)?.edition)) await this.wake(tv, card);
    else await this.tvs.request(tv.id, 'tv/media', { body: { command: 'wake' } });
    if (wait) await this.awake(tv);
    return false;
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

  /** Send the packets. Resolves once the first one left: the others follow. */
  async wake(tv, card = false) {
    const { pro, mac } = this.store.tvs.get(tv.id) ?? tv;
    const name = this.tvs.name(tv);
    if (!mac) {
      throw new UserError(
        `Gladys does not know yet how to wake ${name}. Turn it on once with its remote, and leave it on for ten minutes.`,
        `Gladys ne sait pas encore réveiller ${name}. Allumez-la une fois avec sa télécommande, et laissez-la allumée dix minutes.`,
      );
    }
    // A TV that sleeps cannot refuse: this is the answer it would give.
    if (pro !== true && !card) throw proNeeded();
    const [first, ...others] = Array.from({ length: this.times.packets }, () => this.packet(mac));
    for (const packet of others) {
      packet.catch((error) => logger.warn(`Wake-on-LAN failed: ${error.message}`));
    }
    await first;
  }

  /** One packet at a time, for every TV of the home. */
  packet(mac) {
    const sent = this.line.then(() => this.gladys.wakeOnLan(mac));
    this.line = sent.catch(() => {}).then(() => delay(this.times.pace, undefined, { ref: false }));
    return sent;
  }

  async awake(tv) {
    const deadline = Date.now() + this.times.limit;
    while (Date.now() < deadline) {
      await delay(this.times.look);
      if ((await this.ask(tv))?.screen_on) return;
    }
    const name = this.tvs.name(tv);
    throw new UserError(
      `${name} did not come on, or Herald did not start on it.`,
      `${name} ne s'est pas allumée, ou Herald n'y a pas démarré.`,
    );
  }
}
