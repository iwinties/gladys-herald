// Herald Pro. A household key turns it on for every TV of the home.
//
// The TV checks the key: the integration only carries it, and keeps it in /data for the TVs
// paired later. It never goes to Gladys, to the logs or outside the home.

import { createLogger } from '@gladysassistant/integration-sdk';
import { text } from './cameras.js';
import { UserError } from './text.js';

const logger = createLogger({ name: 'license' });

// "HRLD1.<what it allows>.<signature>", and a TV reads nothing longer.
const KEY = /^HRLD1\.[\w-]+\.[\w-]+$/;
const MAX_KEY_LENGTH = 1024;
const TIMEOUT = 3000;

const NOT_ACCEPTED = [
  'The TV does not accept this key. Copy it again from the page or the e-mail of your purchase.',
  "La TV n'accepte pas cette clé. Copiez-la à nouveau depuis la page ou l'e-mail de votre achat.",
];

export class License {
  constructor(tvs, store) {
    this.tvs = tvs;
    this.store = store;
    // The key each TV refused: it is not offered the same one at every poll.
    this.refused = new Map();
    // How many times the button was used, and the last use that changed the kept key.
    this.uses = 0;
    this.changed = 0;
  }

  /** Keep this key, or none, unless a later use of the button already decided. */
  async keep(key, use) {
    if (use < this.changed) return;
    this.changed = use;
    await this.store.setLicense(key);
  }

  /** Give a TV the key. The TV keeps a better license it already has: that is a success too. */
  async send(tv, key, options) {
    try {
      await this.tvs.request(tv.id, 'license', { body: { token: key }, ...options });
    } catch (error) {
      if (['bad token', 'invalid license'].includes(error.code)) {
        throw new UserError(...NOT_ACCEPTED);
      }
      throw error;
    }
  }

  /**
   * The button "Activate Herald Pro". With a key: give it to the chosen TVs, and keep it once
   * a TV accepted it. With `resend`, only give them the kept one. Otherwise it only tells which
   * TVs have Herald Pro.
   */
  async activate({ tv: externalIds, key: raw, resend = false, forget = false }) {
    // Taken before any wait: a TV can answer after the next use of the button.
    this.uses += 1;
    const use = this.uses;
    if (forget) {
      await this.keep(undefined, use);
      this.refused.clear();
      return {
        en: 'Gladys no longer keeps the key. The TVs keep Herald Pro: turn it off in Herald on a TV.',
        fr: 'Gladys ne conserve plus la clé. Les TV gardent Herald Pro : désactivez-le dans Herald sur une TV.',
      };
    }
    const entered = text(raw).replace(/\s/g, '');
    if (entered && (entered.length > MAX_KEY_LENGTH || !KEY.test(entered))) {
      throw new UserError(
        'This is not a Herald Pro key. It starts with HRLD1.',
        "Ce n'est pas une clé Herald Pro. Elle commence par HRLD1.",
      );
    }
    if (resend && !entered && !this.store.license) {
      throw new UserError(
        'Gladys keeps no key. Paste it in Household key.',
        'Gladys ne conserve aucune clé. Collez-la dans Clé de foyer.',
      );
    }
    const tvs = this.tvs.select(externalIds);
    const key = entered || (resend && this.store.license);
    if (!key) return this.report(tvs);

    // The user asks: a TV where Herald Pro was turned off gets the key too.
    const results = await Promise.allSettled(tvs.map((tv) => this.send(tv, key)));
    if (results.every(({ status }) => status === 'rejected')) throw results[0].reason;
    const broken = results.find(({ reason }) => reason && !(reason instanceof UserError));
    if (broken) throw broken.reason;
    if (entered) await this.keep(entered, use);
    this.refused.clear();

    const names = (wanted) =>
      results.flatMap(({ status }, index) =>
        status === wanted ? [this.tvs.name(tvs[index])] : [],
      );
    const failures = (language, colon) =>
      results
        .flatMap(({ reason }, index) =>
          reason ? [` ${this.tvs.name(tvs[index])}${colon} ${reason.text[language]}`] : [],
        )
        .join('');
    const active = names('fulfilled').join(', ');
    const [en, fr] =
      this.store.license === key
        ? [
            'Gladys keeps the key and gives it to every paired TV without Herald Pro, unless you turned it off on that TV.',
            "Gladys conserve la clé et la donne à toute TV appairée sans Herald Pro, sauf si vous l'avez désactivé sur cette TV.",
          ]
        : [
            'Gladys does not keep this key: it was forgotten or replaced in the meantime.',
            'Gladys ne conserve pas cette clé : elle a été oubliée ou remplacée entre-temps.',
          ];
    return {
      en: `Herald Pro is active on ${active}. ${en}${failures('en', ':')}`,
      fr: `Herald Pro est actif sur ${active}. ${fr}${failures('fr', ' :')}`,
    };
  }

  /** Which TVs have Herald Pro. */
  async report(tvs) {
    const results = await Promise.allSettled(
      tvs.map((tv) => this.tvs.request(tv.id, 'status', { timeout: TIMEOUT })),
    );
    if (results.every(({ status }) => status === 'rejected')) throw results[0].reason;
    const broken = results.find(({ reason }) => reason && !(reason instanceof UserError));
    if (broken) throw broken.reason;
    const lines = (language, colon) =>
      results
        .map(({ value, reason }, index) => {
          const state = reason
            ? reason.text[language]
            : value.pro === true
              ? { en: 'Herald Pro is active.', fr: 'Herald Pro est actif.' }[language]
              : 'Herald Free.';
          return `${this.tvs.name(tvs[index])}${colon} ${state}`;
        })
        .join(' ');
    const free = results.some(({ value }) => value && value.pro !== true);
    const next = this.store.license
      ? {
          en: ' To activate it, check "Send the kept key again".',
          fr: " Pour l'activer, cochez « Renvoyer la clé conservée ».",
        }
      : {
          en: ' Paste a key to activate Herald Pro.',
          fr: ' Collez une clé pour activer Herald Pro.',
        };
    return {
      en: `${lines('en', ':')}${free ? next.en : ''}`,
      fr: `${lines('fr', ' :')}${free ? next.fr : ''}`,
    };
  }

  /**
   * A TV just said what it has. One without Herald Pro gets the kept key, unless its owner
   * turned Herald Pro off on that TV, its Herald is too old to say so, or the TV already
   * refused this key.
   */
  async offer(tv, status) {
    const key = this.store.license;
    if (!key || status.pro !== false || status.pro_deactivated !== false) return;
    if (this.refused.get(tv.id) === key) return;
    // Before the request: the TV says its new state while it answers, and must not be asked twice.
    this.refused.set(tv.id, key);
    try {
      await this.send(tv, key, { background: true });
      this.refused.delete(tv.id);
      logger.info(`${tv.name} now has Herald Pro`);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      // A TV that did not answer is asked again at its next news.
      if (error.offline) this.refused.delete(tv.id);
      else logger.warn(`${tv.name} did not take the Herald Pro key: ${error.text.en}`);
    }
  }
}
