// The TV itself: what it plays, its volume and its apps. It feeds the Music box of Gladys,
// and takes the commands of that box, of the device and of the scenes.
//
// Changing anything here needs Herald Pro on the TV. Reading it does not.

import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MUSIC_PLAYBACK_STATE } from '@gladysassistant/integration-sdk';
import { Queue } from './queue.js';
import { UserError, clean } from './text.js';

const { PLAYING, PAUSED, IDLE, BUFFERING } = MUSIC_PLAYBACK_STATE;

const STATES = {
  playing: PLAYING,
  fast_forwarding: PLAYING,
  rewinding: PLAYING,
  paused: PAUSED,
  buffering: BUFFERING,
  connecting: BUFFERING,
};
const COMMANDS = { [PLAYING]: 'play', [PAUSED]: 'pause', [IDLE]: 'stop' };

const NOTHING = { state: 'idle' };
// LG reads its player and its sound every ten seconds at most, and tells the old state meanwhile.
const LG_MEMORY = 10_000;
// How long a command waits for the end of that. Gladys waits five seconds for the whole of it.
const PATIENCE = 2500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the App list shows for the home screen, Herald, and an app the TV does not list. */
const OTHER_APP = 'other';
const OTHER_OPTION = { value: OTHER_APP, label: 'Other / Autre' };

/** Whether an idle player is a fact, or only something this TV cannot see. */
const canSeePlayer = (status) =>
  status.edition === 'webos' || status.tv?.notification_listener_connected === true;

/** Where the player is now, in seconds: the TV says where it was, and when. */
function readPosition(media) {
  const { state, position_ms: at, updated_at_ms: since, duration_ms: length } = media;
  if (typeof at !== 'number') return undefined;
  const passed = state === 'playing' && since > 0 ? Date.now() - since : 0;
  const speed = Number.isFinite(media.playback_speed) ? media.playback_speed : 1;
  // A TV whose clock is wrong would send the bar anywhere.
  const now = at + (passed > 0 && passed < DAY_MS ? passed * speed : 0);
  return Math.max(0, length > 0 ? Math.min(now, length) : now) / 1000;
}

export class Television {
  constructor(gladys, tvs, { memory = LG_MEMORY, patience = PATIENCE } = {}) {
    this.gladys = gladys;
    this.tvs = tvs;
    this.memory = memory;
    this.patience = patience;
    // When each TV was last asked for its status.
    this.askedAt = new Map();
    // The apps of each TV, as the options of its App list.
    this.apps = new Map();
    // The app each TV shows but does not list: its list was read again for it.
    this.unlisted = new Map();
    // The TVs whose screen is off.
    this.off = new Set();
    // When each TV last took a playback command, and any command.
    this.commandedAt = new Map();
    this.changedAt = new Map();
    // How often each TV told by itself what its player does.
    this.news = new Map();
    // The TV and the picture behind each artwork key given to Gladys.
    this.artworks = new Map();
    // Our last change of the sound of each TV that it confirmed: `{ at, token }`.
    this.soundSet = new Map();
    // Two changes of the sound of one TV must not cross.
    this.muting = new Queue();
  }

  /** A question for the status of a TV leaves, or is over. */
  asked(tvId) {
    this.askedAt.set(tvId, Date.now());
  }

  /** Show what a TV said about itself, when it was `asked`. */
  async show(tv, status, asked = Date.now()) {
    await this.turn(tv, status.screen_on !== false);
    // It took a command in between: what it said before that is over.
    const over = asked <= (this.changedAt.get(tv.id) ?? -Infinity);
    const old =
      status.edition === 'webos' &&
      Date.now() - (this.commandedAt.get(tv.id) ?? -Infinity) < LG_MEMORY;
    const sees = canSeePlayer(status);
    if (sees && !old && !over) await this.showMedia(tv, status.tv?.media);
    if (sees !== Boolean(tv.sees) && !over) {
      // It may not see its player any more: what Gladys still shows is over.
      if (!sees) await this.showMedia(tv, null);
      await this.tvs.store.update(tv.id, { sees });
    }
    const { volume_level: volume, muted: mute } = (!over && status.tv) || {};
    await this.publish(tv, {
      ...(typeof volume === 'number' && { volume }),
      ...(typeof mute === 'boolean' && { mute }),
    });
    if (this.tvs.can(tv, 'apps')) {
      if (!this.apps.has(tv.id)) await this.readApps(tv);
      // Samsung never says which app is open. The others say when they do not know it any more.
      if (status.edition !== 'tizen') await this.showApp(tv, status.tv?.app?.package);
    }
  }

  /** The screen of the TV went on or off. Nothing plays on one that is off. */
  async turn(tv, on) {
    if (on) this.off.delete(tv.id);
    else this.off.add(tv.id);
    if (!on) await this.hear(tv, null);
  }

  /** What the TV tells by itself. The answer to a command that is on its way is older. */
  async hear(tv, media) {
    this.news.set(tv.id, (this.news.get(tv.id) ?? 0) + 1);
    await this.showMedia(tv, media);
  }

  /** What the TV plays. Without `media`, it plays nothing. */
  async showMedia(tv, media) {
    if (!this.tvs.can(tv, 'playback')) return;
    // An app can go on in the background.
    const playing = (!this.off.has(tv.id) && media) || NOTHING;
    const position = readPosition(playing);
    await this.publish(tv, {
      playback_state: STATES[playing.state] ?? IDLE,
      title: clean(playing.title),
      artist: clean(playing.artist),
      ...(this.tvs.can(tv, 'details') && {
        album: clean(playing.album),
        // Only the picture the TV holds: one on the internet would have to be fetched there.
        artwork_url: playing.artwork_hash ? this.artwork(tv, playing.artwork_hash) : null,
        duration: Math.max(0, playing.duration_ms ?? 0) / 1000,
        position: position ?? 0,
      }),
    });
  }

  async publish(tv, values) {
    if (!this.tvs.created(tv) || Object.keys(values).length === 0) return 0;
    return (await this.gladys.publishNowPlaying(this.tvs.ids(tv).device, values)).count;
  }

  /** As Tvs.confirm(), for the player: the SDK remembers what it published of it apart. */
  async confirm(tv, key, value) {
    if ((await this.publish(tv, { [key]: value })) > 0) return;
    await this.gladys.publishStates(this.tvs.entries(tv, { [key]: value }));
  }

  // --- Apps -------------------------------------------------------------------

  /** The apps the TV can open. LG without root only names its inputs. */
  async readApps(tv) {
    let found;
    try {
      found = await this.tvs.request(tv.id, 'tv/apps', { background: true });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return;
    }
    const labels = new Map(
      found.apps.map(({ package: id, label }) => [id, clean(label) || clean(id)]),
    );
    labels.delete(OTHER_APP);
    const options = [...labels].map(([value, label]) => ({ value, label }));
    // Samsung never says which app is open: its list only opens them.
    if (tv.edition !== 'tizen') options.push(OTHER_OPTION);
    const known = JSON.stringify(this.apps.get(tv.id));
    this.apps.set(
      tv.id,
      options.map((option, index) => ({ ...option, sort_order: index })),
    );
    if (JSON.stringify(this.apps.get(tv.id)) !== known) await this.tvs.publish();
  }

  /** The app on the screen. An unknown one may just have been installed. */
  async showApp(tv, id) {
    const listed = () => this.apps.get(tv.id)?.some(({ value }) => value === id);
    if (id && !listed() && this.unlisted.get(tv.id) !== id) {
      this.unlisted.set(tv.id, id);
      await this.readApps(tv);
    }
    await this.tvs.publishStates(tv, { app: id && listed() ? id : OTHER_APP });
  }

  /** The name of an app, as in the list of the device. LG does not always tell it. */
  appName(tv, { package: id, label }) {
    const known = this.apps.get(tv.id)?.find(({ value }) => value === id);
    return known?.label ?? (clean(label) || clean(id));
  }

  async openApp(tv, id) {
    if (id === OTHER_APP) throw new UserError('Choose an app.', 'Choisissez une application.');
    await this.tvs.request(tv.id, 'tv/launch', { body: { package: id } });
  }

  // --- Commands ---------------------------------------------------------------

  async command(tv, command, values) {
    const answer = await this.tvs.request(tv.id, 'tv/media', { body: { command, ...values } });
    this.changedAt.set(tv.id, Date.now());
    return answer;
  }

  async play(tv, state) {
    const news = this.news.get(tv.id);
    const { confirmed } = await this.command(tv, COMMANDS[state]);
    this.commandedAt.set(tv.id, Date.now());
    // Not confirmed: Android sent a key, and nobody said that they took it. A TV that sees its
    // player will tell. The others never do: Gladys then does not know what plays.
    if (confirmed) await this.confirmPlayer(tv, news, 'playback_state', state);
  }

  async setVolume(tv, value) {
    const level = Math.round(Math.min(100, Math.max(0, value)));
    // The TV has steps of its own: it says which one it took.
    const { volume_level: taken = level } = await this.command(tv, 'volume_set', { level });
    await this.confirm(tv, 'volume', taken);
  }

  /**
   * The TV only knows how to change over from one to the other: what it says decides, before and
   * after. After a change every TV tells what it just did. When its remote came in between, a
   * second one puts it right.
   */
  setMute(tv, wanted) {
    return this.muting.run(tv.id, async () => {
      if (tv.edition === 'webos' && !this.trustsSound(tv)) await this.refreshSound(tv);
      let muted = this.readMute(await this.tvs.request(tv.id, 'status', { background: true }));
      for (let tries = 0; muted !== wanted && tries < 2; tries += 1) {
        // A change that fails, or that the TV does not confirm, leaves nothing to rely on.
        this.soundSet.delete(tv.id);
        await this.command(tv, 'mute');
        muted = this.readMute(await this.tvs.request(tv.id, 'status'));
        if (muted === wanted) this.soundSet.set(tv.id, { at: Date.now(), token: tv.token });
      }
      await this.confirm(tv, 'mute', muted);
      if (muted !== wanted) {
        throw new UserError(
          'The TV did not change its sound. Use its remote.',
          "La TV n'a pas changé son. Utilisez sa télécommande.",
        );
      }
    });
  }

  /**
   * Whether the sound LG tells is known without a new reading: for ten seconds after a change of
   * ours that it confirmed. It then tells what we did, or what it read since. Only its remote can
   * have changed the sound without LG knowing. A TV that was paired again starts from nothing.
   */
  trustsSound(tv) {
    const { at, token } = this.soundSet.get(tv.id) ?? {};
    return Date.now() - at < this.memory && token === this.tvs.store.tvs.get(tv.id)?.token;
  }

  /**
   * Have LG read its sound: it does so for a question that comes ten seconds after the last one,
   * and tells it at the next. Before that, it would tell an old state without saying so.
   */
  async refreshSound(tv) {
    const left = () => (this.askedAt.get(tv.id) ?? -Infinity) + this.memory - Date.now();
    if (left() > 0 && left() <= this.patience) await delay(left() + 50);
    if (left() > 0) {
      throw new UserError(
        'The TV did not confirm its sound. Try again in ten seconds, or use its remote.',
        "La TV n'a pas confirmé son état sonore. Réessayez dans dix secondes, ou utilisez sa télécommande.",
      );
    }
    await this.tvs.request(tv.id, 'status', { background: true });
    await delay(this.tvs.reading);
  }

  readMute(status) {
    if (typeof status.tv?.muted === 'boolean') return status.tv.muted;
    throw new UserError(
      'The TV does not say whether its sound is off. Use its remote.',
      'La TV ne dit pas si son son est coupé. Utilisez sa télécommande.',
    );
  }

  async seek(tv, seconds) {
    const position = Math.min(DAY_MS / 1000, Math.max(0, Math.round(seconds)));
    const news = this.news.get(tv.id);
    await this.command(tv, 'seek', { position_ms: position * 1000 });
    await this.confirmPlayer(tv, news, 'position', position);
  }

  /** As confirm(), unless the screen is off or the TV told something since that `news`. */
  async confirmPlayer(tv, news, key, value) {
    if (this.off.has(tv.id) || this.news.get(tv.id) !== news) return;
    await this.confirm(tv, key, value);
  }

  // --- Artwork ----------------------------------------------------------------

  artwork(tv, hash) {
    const url = `herald:${tv.id}:${hash}`;
    this.artworks.set(this.gladys.artworkKey(url), { tvId: tv.id, hash });
    // A TV shows one picture at a time: the older ones are gone from it.
    for (const [key, it] of this.artworks) {
      if (it.tvId === tv.id && it.hash !== hash) this.artworks.delete(key);
    }
    return url;
  }

  /** The picture behind a key, in base64. */
  async readArtwork(key) {
    const known = this.artworks.get(key);
    if (!known) throw new Error('This artwork is no longer on the TV');
    const image = await this.tvs.request(known.tvId, 'tv/artwork', { binary: true });
    // Gladys keeps a picture for an hour under its key: never the one of the next title.
    if (createHash('sha256').update(image).digest('hex').slice(0, 16) !== known.hash) {
      throw new Error('The TV already shows another artwork');
    }
    return image.toString('base64');
  }

  /** Forget what is only known while the TV answers. */
  forget(tvId) {
    this.apps.delete(tvId);
    this.unlisted.delete(tvId);
  }
}
