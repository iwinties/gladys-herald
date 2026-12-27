// A Herald TV on localhost: real TLS with its own certificate, in-memory cards.

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// What Herald gives the cards of a category, before its owner changes anything.
const CATEGORY_BASE = { placement: 'top_right', size: 'medium', sound: 'none' };
const CATEGORY_DEFAULTS = {
  general: { icon: 'info', accent: '#4FC3F7', duration: 10 },
  doorbell: { icon: 'door', accent: '#FFB74D', duration: 30 },
};
const ICONS = ['none', 'info', 'bell', 'door', 'camera', 'alarm'];

// What a Herald of today says of each kind of TV. None of them can do everything:
// - webos tells its player only from the second time it is asked, and has no artwork;
// - tizen never says which app is open;
// - only android can turn its screen on.
const MAKES = {
  android: {
    status: { edition: 'remote_shortcut', tv_control_v1: true, screen_wake_v1: true },
    tv: {
      app_launch_supported: true,
      notification_listener_supported: true,
      notification_listener_connected: true,
      volume_set_supported: true,
      volume_fixed: false,
    },
  },
  webos: {
    status: { edition: 'webos', tv_control_v1: true, screen_wake_v1: false },
    tv: {
      app_launch_supported: true,
      media_control_supported: true,
      notification_listener_supported: false,
      notification_listener_connected: false,
      volume_set_supported: true,
      volume_fixed: false,
    },
  },
  tizen: {
    status: { edition: 'tizen', tv_control_v1: true, screen_wake_v1: false },
    tv: {
      app_launch_supported: true,
      notification_listener_supported: true,
      notification_listener_connected: true,
      volume_set_supported: true,
      volume_fixed: false,
    },
  },
};
const SETTINGS = {
  display: {
    dnd: false,
    clock_enabled: false,
    tint_opacity: 0,
    chip_visibility: 'always',
    clock_visibility: 'always',
    video_decoder: 'auto',
  },
  audio: { volume_tv: 70, volume_speaker: 50, speaker_at_night: 'urgent', chime: true },
};
const VISIBILITIES = ['always', 'with_cards', 'on_demand'];
const percent = (value) => Number.isInteger(value) && value >= 0 && value <= 100;
// What Herald takes for each setting. It refuses the rest, and what it does not know.
const VALID = {
  tint_opacity: (value) => percent(value) && value <= 60 && value % 5 === 0,
  chip_visibility: (value) => VISIBILITIES.includes(value),
  clock_visibility: (value) => VISIBILITIES.includes(value),
  video_decoder: (value) => ['auto', 'hardware', 'software'].includes(value),
  volume_tv: percent,
  volume_speaker: percent,
  speaker_at_night: (value) => ['always', 'urgent', 'never'].includes(value),
};
const COLOR = /^#(?:[A-F0-9]{2})?[A-F0-9]{6}$/i;
// One line, neither empty nor too long.
const line = (value) =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' && value.length <= 40 && value.trim() && !/[\x00-\x1f]/.test(value);
const among =
  (...choices) =>
  (value) =>
    choices.includes(value);
const whole = (max) => (value) => Number.isInteger(value) && value >= 0 && value <= max;
// Until someone closes it, or from three seconds to an hour.
const stays = (value) => value === 0 || (value >= 3 && whole(3600)(value));
// What Herald takes for each field of a status. It ignores the fields it does not know.
const CHIP = {
  text: (value) => value === '' || line(value),
  sublabel: line,
  color: (value) => COLOR.test(value),
  icon: (value) => /^(?:mdi:[a-z0-9-]+|[a-z]+)$/.test(value),
  position: among('top_left', 'top', 'top_right', 'bottom_left', 'bottom', 'bottom_right'),
  expires: whole(604800),
  countdown_until: whole(253402300799),
  kind: among('status', 'control'),
  state: among('on', 'off'),
  source: among('quick_controls'),
  variant: among('chip', 'tile', 'square', 'quick_control', 'icon', 'compact'),
  indicator: among('none', 'toggle', 'action', 'level', 'lock'),
  visibility: among('always', 'with_cards', 'on_demand'),
  meter: ({ value, min, max }) => [value, min, max].every(Number.isFinite) && max > min,
  button: ({ id, label, keep = false, confirm = false, ...unknown }) =>
    /^[\w.-]{1,64}$/.test(id) &&
    line(label) &&
    typeof keep === 'boolean' &&
    typeof confirm === 'boolean' &&
    Object.keys(unknown).length === 0,
  occurrence: (value) => /^[\w-][\w.-]{0,63}$/.test(value),
};
const VIEWING = ['normal', 'auto', 'cinema', 'gaming', 'guest', 'night'];
const COMMANDS = ['play', 'pause', 'play_pause', 'stop', 'next', 'previous', 'volume_up']
  .concat(['volume_down', 'volume_set', 'mute', 'seek', 'wake', 'home', 'back'])
  .sort();

function createCertificate() {
  const directory = mkdtempSync(join(tmpdir(), 'fake-tv-'));
  const [key, cert] = [join(directory, 'key.pem'), join(directory, 'cert.pem')];
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
      ].concat(['-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=Herald']),
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

/** Without `make`, the TV runs an old Herald that says nothing about the TV itself. */
export async function createFakeTv({ id = randomUUID(), name = 'Living room', make } = {}) {
  const pem = createCertificate();
  const x509 = new X509Certificate(pem.cert);
  const tv = {
    id,
    name,
    code: '123456',
    tokens: new Set(),
    requests: [],
    cards: new Map(),
    // Those that wait for their speech, by job. They are in no list.
    unsaid: new Map(),
    // The categories it reads aloud, unless a card says otherwise.
    reads: [],
    // Those that left the screen: Herald still knows them for ten minutes.
    past: new Set(),
    chips: new Map(),
    revision: 1,
    // An old Herald knows fewer settings than one of today.
    settings: { display: { dnd: false }, ...(make && structuredClone(SETTINGS)) },
    outputs: ['tv'],
    hud: false,
    // Why this TV does not open its HUD.
    hudRefusal: null,
    viewing: { revision: 3, selection: 'normal' },
    // The tours of cameras saved on the TV, and the one that runs.
    tours: [],
    tour: '',
    overlay: true,
    // Why this TV does not say a card.
    silence: null,
    apps: [{ package: 'com.example.video', label: 'Video', leanback: true }],
    events: [],
    stream: randomUUID(),
    screenOn: true,
    pro: false,
    proDeactivated: false,
    // When a subscription ends, in seconds. A key for the home has no end.
    proExpiresAt: undefined,
    // The only key this TV accepts.
    validKey: 'HRLD1.household.signature',
    categoryStyles: {},
    categoryThemes: { general: 'glass', doorbell: 'classic' },
    looks: ['classic', 'glass', 'minimal', 'banner', 'alert', 'pill', 'paper-note']
      .concat(['night-shift', 'on-air', 'viewport', 'terminal'])
      .map((lookId) => ({ id: lookId, name: lookId, builtin: true, style: {} })),
    // How many themes of its owner it shows without Herald Pro. It keeps the others.
    freeLooks: 3,
    refuse: {},
    // Routes that answer late: what each waits for.
    hold: {},
    fingerprint: createHash('sha256').update(x509.raw).digest('hex'),
    waiting: new Set(),
    make: MAKES[make] && structuredClone(MAKES[make]),
    app: null,
    media: null,
    // Whether Herald can use a browser of the TV.
    browser: true,
    // Whether the player confirms a command: a media key alone is not confirmed.
    confirms: true,
    volume: 20,
    // The TV has steps of its own.
    volumeStep: 1,
    muted: false,
    // Whether the TV takes a change of its sound. A soundbar may not.
    mutes: true,
    // LG reads its sound and its player every ten seconds at most, and tells the old state
    // meanwhile. The time is counted for the sound: a question that comes too early is not even
    // told that the state is old.
    soundMemory: 0,
    playerJustRead: false,
    artwork: null,
  };
  let issued = 0;
  let lastRead = null;
  let lastMuted = tv.muted;
  let soundAt = -Infinity;

  tv.emit = (type, fields) => {
    tv.events.push({ seq: tv.events.length + 1, time: Date.now(), type, ...fields });
    for (const wake of tv.waiting) wake();
  };
  tv.press = (button, cardId = [...tv.cards.keys()].at(-1)) => {
    tv.emit('card.button', { id: cardId, button });
    tv.end(cardId, 'button');
  };
  tv.end = (cardId = [...tv.cards.keys()].at(-1), reason = 'dismissed') => {
    tv.cards.delete(cardId);
    tv.past.add(cardId);
    tv.emit('card.ended', { id: cardId, reason });
  };
  // The first word of a speech shows its card.
  tv.say = () => {
    for (const card of tv.unsaid.values()) tv.cards.set(card.id, card);
  };
  // Stopped before its first word, a card never shows, and the TV only tells of the speech.
  tv.hush = (result = 'stopped') => {
    for (const [job, { id: cardId }] of tv.unsaid) {
      tv.emit('announce.ended', { job, result, voice_at: null });
      if (result === 'stopped' && tv.cards.has(cardId)) tv.end(cardId, 'stopped');
    }
    tv.unsaid.clear();
    return {};
  };
  tv.turn = (on) => {
    tv.screenOn = on;
    tv.emit('screen', { on });
  };
  tv.setDnd = (dnd) => {
    tv.dnd = dnd;
    tv.changed();
  };
  tv.putSettings = (changes) => {
    const entries = Object.entries(changes).flatMap(([group, values]) =>
      Object.entries(values).map(([name, value]) => ({ group, name, value })),
    );
    const known = ({ group, name }) => tv.settings[group]?.[name] !== undefined;
    const valid = ({ name, value }) => (VALID[name] ?? ((it) => typeof it === 'boolean'))(value);
    if (!entries.every((entry) => known(entry) && valid(entry))) return [400, 'bad settings'];
    for (const { group, name, value } of entries) tv.settings[group][name] = value;
    tv.changed();
    return { revision: tv.revision, ...tv.settings };
  };
  // The same on the TV itself, with its remote.
  tv.openHud = (open) => {
    tv.hud = open;
    tv.emit('hud', { open });
    return { open, paused: false };
  };
  tv.select = (selection) => {
    tv.viewing = { revision: tv.viewing.revision + 1, selection };
    tv.emit('viewing.changed', { mode: selection, revision: tv.viewing.revision });
    return tv.viewing;
  };
  tv.reboot = () => {
    tv.stream = randomUUID();
    tv.events = [];
    tv.cards.clear();
    for (const wake of tv.waiting) wake();
  };
  // What a TV answers to the sound of a card: it shows the card, whatever it says of the sound.
  tv.cardRefusal = ({ buttons = [], web, announce, style = {} }) => {
    if (style.duration !== undefined && !stays(style.duration)) return [400, 'bad style'];
    if (web) {
      const { url, height = 120, zoom = 50, ...unknown } = web;
      const sizes = whole(900)(height) && height >= 120 && whole(200)(zoom) && zoom >= 50;
      if (!/^https?:\/\/[^/\s]+\S*$/.test(url) || !sizes || Object.keys(unknown).length) {
        return [400, 'bad web'];
      }
      if (!tv.pro) return [402, 'Herald Pro required for web cards'];
    }
    const known = ['text', 'volume', 'chime'];
    const { volume = 0, ...others } = announce ?? {};
    if (!percent(volume) || !Object.keys(others).every((key) => known.includes(key))) {
      return [400, 'bad announce'];
    }
    if (!tv.pro && buttons.length > 2)
      return [402, 'Herald Pro required for more than two buttons'];
    return undefined;
  };
  // Why a card is not on the screen now. One without an end waits for the screen.
  tv.hides = ({ id: cardId, priority, style }) => {
    if (!tv.screenOn && style?.duration === 0) {
      tv.cards.set(cardId, { id: cardId });
      return { id: cardId, state: 'waiting', reason: null };
    }
    if (!tv.screenOn) return { id: cardId, state: 'skipped', reason: 'screen_off' };
    return tv.dnd && priority !== 'critical'
      ? { id: cardId, state: 'skipped', reason: 'dnd' }
      : undefined;
  };
  // Several cameras in one view. A mode refuses the fields of another one.
  tv.monitorRefusal = ({ mode = 'single', interval, max, streams, style = {} }) => {
    const seconds = Number.isInteger(interval) && interval >= 5 && interval <= 600;
    if (interval !== undefined && (mode === 'single' || !seconds)) return [400, 'bad monitor'];
    if (max !== undefined && (mode !== 'wall' || !(whole(9)(max) && max >= 1))) {
      return [400, 'bad monitor'];
    }
    if (streams.length < 1 || streams.length > 16) return [400, 'bad streams'];
    if (style.duration !== undefined && !stays(style.duration)) return [400, 'bad style'];
    if (tv.pro) return undefined;
    if (mode === 'rotate') return [402, 'Herald Pro required for automatic camera rotation'];
    if (interval) return [402, 'Herald Pro required for automatic wall paging'];
    if (Math.min(max ?? 4, streams.length) > 4) {
      return [402, 'Herald Pro required for more than four wall feeds'];
    }
    return undefined;
  };
  // Herald Free of today shows 3 statuses and 2 Quick Controls, whoever sent them.
  tv.putChip = (chipId, chip) => {
    const valid = Object.entries(chip).every(([key, value]) => CHIP[key]?.(value) ?? true);
    if ('occurrence' in chip && !chip.button) return [400, 'bad chip'];
    if (!valid || !(chip.text || chip.countdown_until || (chip.icon ?? 'none') !== 'none')) {
      return [400, 'bad chip'];
    }
    if (!tv.pro && chip.variant === 'quick_control') {
      return [402, 'Herald Pro required for Quick Controls cards'];
    }
    const others = [...tv.chips].filter(([id]) => id !== chipId).map(([, other]) => other);
    const alike = others.filter(({ source }) => source === chip.source).length;
    if (chip.source) {
      if (!tv.pro && alike >= 2) return [402, 'Herald Pro required for more than 2 quick controls'];
      if (alike >= 10) return [409, 'too many chips'];
    } else {
      if (!tv.pro && alike >= 3)
        return [402, 'Herald Pro required for more than three status chips'];
      if (alike >= 12) return [409, 'too many chips'];
    }
    // Another text or occurrence sends it to the end of its corner.
    const before = tv.chips.get(chipId);
    if (before?.text !== chip.text || before?.occurrence !== chip.occurrence) {
      tv.chips.delete(chipId);
    }
    tv.chips.set(chipId, chip);
    return {};
  };
  // OK on a status or a tile, in the HUD.
  tv.pressChip = (label) => {
    const [chipId, chip] = [...tv.chips].find(([, { button }]) => button?.label === label);
    if (!chip.button.keep) tv.chips.delete(chipId);
    const { occurrence } = chip;
    tv.emit('chip.button', {
      id: chipId,
      button: chip.button.id,
      ...(occurrence && { occurrence }),
    });
  };
  tv.sent = (route) => tv.requests.filter((request) => request.route === route);
  // Herald Free has the first ten themes, and room for three of its owner.
  tv.lookRefusal = (lookId) => {
    const index = tv.looks.findIndex((look) => look.id === lookId);
    if (index === -1) return [400, 'bad look'];
    return index >= 10 && tv.looks[index].builtin && !tv.pro ? [402, 'pro required'] : undefined;
  };
  tv.changed = () => {
    tv.revision += 1;
    tv.emit('settings.changed', { revision: tv.revision });
  };
  tv.category = (id) => {
    const style = tv.categoryStyles[id] ?? {};
    const effective = { ...CATEGORY_BASE, ...CATEGORY_DEFAULTS[id], ...style };
    return { id, look: tv.categoryThemes[id], style, effective };
  };
  // Like Herald: each key of `style` replaces one setting, and null gives back its own.
  tv.putCategory = (id, { look, style = {} }) => {
    if (look !== undefined) {
      const refusal = tv.lookRefusal(look);
      if (refusal) return refusal;
      tv.categoryThemes[id] = look;
    }
    if ('icon' in style && style.icon !== null && !ICONS.includes(style.icon)) {
      return [400, 'bad settings'];
    }
    if ('duration' in style && style.duration !== null && !stays(style.duration)) {
      return [400, 'bad settings'];
    }
    const merged = { ...tv.categoryStyles[id], ...style };
    tv.categoryStyles[id] = Object.fromEntries(
      Object.entries(merged).filter(([, value]) => value !== null),
    );
    tv.changed();
    // Herald on Android answers without `effective`.
    return { category: { id, look: tv.categoryThemes[id], style: tv.categoryStyles[id] } };
  };
  // LG reads its sound by itself too, when its firmware tells it of a change.
  tv.readSound = () => {
    lastMuted = tv.muted;
  };
  // The app on the screen changed.
  tv.show = (app) => {
    tv.app = app;
    if (make !== 'tizen') tv.emit('tv.app', app ?? { package: null, label: null });
  };
  // Something else plays, or nothing: `null`.
  tv.play = (media) => {
    tv.media = media;
    if (make !== 'webos') tv.emit('tv.media', media ?? { state: 'idle' });
  };
  tv.about = () => {
    if (!tv.make) return {};
    const media = make === 'webos' ? lastRead : tv.media;
    if (!tv.playerJustRead) lastRead = tv.media;
    const app = make === 'tizen' ? null : tv.app;
    const muted = make === 'webos' ? lastMuted : tv.muted;
    if (Date.now() - soundAt >= tv.soundMemory) {
      soundAt = Date.now();
      lastMuted = tv.muted;
    }
    const sound = { volume_level: tv.volume, muted };
    return {
      ...tv.make.status,
      outputs: tv.outputs,
      hud_open: tv.hud,
      viewing_v1: true,
      chip_actions_v1: true,
      web_cards_v2: true,
      webview_available: tv.browser,
      viewing_selection: tv.viewing.selection,
      allowances_v1: { custom_looks: tv.pro ? 32 : tv.freeLooks },
      tv: { ...tv.make.tv, ...sound, app, media },
    };
  };
  tv.control = ({ command, level, position_ms: position }) => {
    if (!COMMANDS.includes(command)) return [400, 'bad command'];
    if (command === 'volume_set' && !(Number.isInteger(level) && level >= 0 && level <= 100)) {
      return [400, 'bad level'];
    }
    if (command === 'seek' && !(Number.isInteger(position) && position >= 0)) {
      return [400, 'bad position_ms'];
    }
    if (!tv.pro) return [402, 'Herald Pro required for TV media control'];
    if (command === 'home' || command === 'back') return [404, 'not available'];
    if (command === 'wake') {
      if (make !== 'android') return [409, 'wake not supported'];
      tv.turn(true);
      return { command, method: 'activity', confirmed: false };
    }
    if (command === 'volume_set') {
      if (!tv.make?.tv.volume_set_supported) return [409, 'volume not supported'];
      tv.volume = Math.round(level / tv.volumeStep) * tv.volumeStep;
      return { command, confirmed: true, volume_level: tv.volume };
    }
    if (command === 'mute' && tv.mutes) tv.muted = !tv.muted;
    if (command === 'mute') lastMuted = tv.muted;
    if (command === 'mute' || command.startsWith('volume_')) return { command, confirmed: true };
    if (!tv.media) return [409, 'media session unavailable'];
    if (command === 'seek' && make !== 'android') return [409, 'seek not supported'];
    return { command, method: 'transport', confirmed: tv.confirms };
  };
  tv.activate = (token) => {
    if (typeof token !== 'string') return [400, 'bad token'];
    if (token !== tv.validKey) return [400, 'invalid license'];
    tv.pro = true;
    tv.proDeactivated = false;
    tv.emit('license.changed', { pro: true });
    return { pro: true, pro_source: 'license' };
  };
  tv.saveLook = (lookId, { name, style }) => {
    const kept = tv.looks.filter((look) => look.id !== lookId);
    if (!tv.pro && (style.background_effect || kept.filter((look) => !look.builtin).length >= 3)) {
      return [402, 'pro required'];
    }
    if ('unknown' in style) return [400, 'bad settings'];
    tv.looks = [...kept, { id: lookId, name, builtin: false, style }];
    tv.changed();
    return { look: tv.looks.at(-1) };
  };

  // Whatever used the theme gets Glass, in the same change.
  tv.deleteLook = (lookId) => {
    const look = tv.looks.find((it) => it.id === lookId);
    if (!look) return [404, 'unknown look'];
    if (look.builtin) return [409, 'built-in look'];
    tv.looks = tv.looks.filter((it) => it !== look);
    for (const [id, theme] of Object.entries(tv.categoryThemes)) {
      if (theme === lookId) tv.categoryThemes[id] = 'glass';
    }
    tv.changed();
    return {};
  };

  const routes = {
    'GET info': () => ({
      app: 'herald',
      version: '0.4.0',
      api: 2,
      id: tv.id,
      name: tv.name,
      cert_sha256: tv.fingerprint,
      pin_sha256: createHash('sha256')
        .update(x509.publicKey.export({ type: 'spki', format: 'der' }))
        .digest('base64'),
    }),
    'POST pair/start': () => ({}),
    'POST pair/finish': ({ body }) => {
      if (body.code !== tv.code) return [403, 'wrong code'];
      const token = `token-${(issued += 1)}`;
      tv.tokens.add(token);
      return { token, id: tv.id };
    },
    'DELETE clients/self': ({ token }) => {
      tv.tokens.delete(token);
      return {};
    },
    'GET status': () => ({
      stream: tv.stream,
      event_seq: tv.events.length,
      screen_on: tv.screenOn,
      overlay_allowed: tv.overlay,
      settings_revision: tv.revision,
      pro: tv.pro,
      pro_deactivated: tv.proDeactivated,
      ...(tv.proExpiresAt && { pro_expires_at: tv.proExpiresAt }),
      ...tv.about(),
    }),
    'POST license': ({ body }) => tv.activate(body.token),
    // Those of the owner in the order of their ids. The settings have them as they were saved.
    'GET looks': () => {
      const [builtin, own] = [true, false].map((it) => tv.looks.filter((l) => l.builtin === it));
      return { looks: [...builtin, ...own.sort((a, b) => (a.id < b.id ? -1 : 1))] };
    },
    'GET categories': () => ({
      categories: Object.keys(tv.categoryThemes).map(tv.category),
    }),
    'GET settings': () => ({
      revision: tv.revision,
      ...tv.settings,
      looks: tv.looks.filter(({ builtin }) => !builtin),
    }),
    'PUT settings': ({ body }) => tv.putSettings(body),
    'PUT hud': ({ body }) => {
      if (!tv.make) return undefined;
      return body.open && tv.hudRefusal ? [409, tv.hudRefusal] : tv.openHud(body.open);
    },
    'GET viewing': () => tv.make && tv.viewing,
    'PUT viewing': ({ body }) => {
      if (!VIEWING.includes(body.selection)) return [400, 'bad viewing'];
      if (!tv.pro && body.selection !== 'normal') {
        return [402, 'Herald Pro required for viewing profiles'];
      }
      if (body.revision !== tv.viewing.revision) return [409, 'revision conflict'];
      return tv.select(body.selection);
    },
    'GET events': async ({ query, signal }) => {
      const after = Number(query.get('after'));
      const fresh = () => tv.events.filter(({ seq }) => seq > after);
      if (fresh().length === 0 && !signal.aborted) {
        await new Promise((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            tv.waiting.delete(wake);
            resolve();
          };
          const timer = setTimeout(wake, Number(query.get('wait')) * 1000);
          tv.waiting.add(wake);
          signal.addEventListener('abort', wake);
        });
      }
      return {
        stream: tv.stream,
        events: fresh(),
        seq: tv.events.length,
        gap: false,
        reset: after > tv.events.length,
      };
    },
    'POST cards': ({ body }) => {
      const refusal = (body.look && tv.lookRefusal(body.look)) || tv.cardRefusal(body);
      if (refusal) return refusal;
      if (!tv.screenOn && body.wake === true && tv.about().screen_wake_v1) {
        // It answers before the screen is on, then shows the card.
        tv.cards.set(body.id, body);
        tv.turn(true);
        return { id: body.id, state: 'waiting', reason: null };
      }
      const hidden = tv.hides(body);
      if (hidden) return hidden;
      const answer = { id: body.id, state: 'showing', reason: null };
      const announce = body.announce ?? tv.reads.includes(body.category ?? 'general');
      if (announce && !tv.silence) {
        const job = randomUUID();
        tv.unsaid.set(job, body);
        return { ...answer, state: 'pending_voice', announce: { ok: true, job } };
      }
      tv.cards.set(body.id, body);
      return announce ? { ...answer, announce: tv.silence } : answer;
    },
    'GET cards': () => ({ cards: [...tv.cards.values()].map((card) => ({ id: card.id })) }),
    'POST monitors': ({ body }) => {
      const refusal = tv.monitorRefusal(body);
      if (refusal) return refusal;
      // Several cameras stay until they are dismissed, unless a duration says otherwise.
      const hidden = tv.hides({ ...body, style: { duration: 0, ...body.style } });
      if (hidden) return hidden;
      tv.cards.set(body.id, body);
      return { id: body.id, state: 'showing', reason: null };
    },
    'GET tours': () => {
      if (!tv.make) return undefined;
      if (tv.viewing.selection === 'guest') {
        return { items: [], active: '', state: 'idle', reason: 'privacy' };
      }
      return { items: tv.tours, active: tv.tour, state: tv.tour ? 'running' : 'idle' };
    },
    'POST tours/run': ({ body: { id, action } }) => {
      if (action === 'start') {
        if (!tv.tours.some((tour) => tour.id === id)) return [404, 'unknown tour'];
        if (!tv.pro) return [402, 'Herald Pro required for named camera tours'];
        if (!tv.screenOn) return [409, 'screen off'];
        tv.tour = id;
      } else if (tv.tour !== id) return [409, 'tour inactive'];
      if (action === 'stop') tv.tour = '';
      return { active: tv.tour };
    },
    'GET chips': () => ({ chips: [...tv.chips.keys()].map((chipId) => ({ id: chipId })) }),
    'POST announce': () => (tv.dnd ? [409, 'dnd'] : { job: randomUUID() }),
    'GET diagnostics': () => tv.diagnostics,
    'POST stop': () => tv.hush(),
    'GET tv/apps': () => ({ apps: tv.apps }),
    'GET tv/artwork': () => (make !== 'webos' && tv.artwork) || [404, 'no artwork'],
    'POST tv/launch': ({ body }) => {
      if (!tv.pro) return [402, 'Herald Pro required for TV app launch'];
      const { package: id } = body;
      return id && !tv.apps.some((app) => app.package === id) ? [404, 'app not found'] : body;
    },
    'POST tv/media': ({ body }) => tv.control(body),
  };

  const server = https.createServer(pem, async (request, response) => {
    const url = new URL(request.url, 'https://tv');
    const route = url.pathname.replace('/v1/', '');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const token = request.headers.authorization?.replace('Bearer ', '');
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    tv.requests.push({ method: request.method, route, body, token });

    let answer;
    const open = route === 'info' || route.startsWith('pair/');
    if (!open && !tv.tokens.has(token)) answer = [401, 'unauthorized'];
    else if (tv.refuse[route]) answer = tv.refuse[route];
    else if (request.method === 'DELETE' && route.startsWith('cards/')) {
      const cardId = route.slice(6);
      const found = tv.cards.has(cardId);
      if (found) tv.end(cardId, 'cleared');
      answer = { found };
    } else if (request.method === 'GET' && route.startsWith('cards/')) {
      const cardId = route.slice(6);
      const found = tv.cards.has(cardId) || tv.past.has(cardId);
      answer = found ? { id: cardId } : [404, 'unknown card'];
    } else if (request.method === 'PUT' && route.startsWith('looks/')) {
      answer = tv.saveLook(route.slice(6), body);
    } else if (request.method === 'DELETE' && route.startsWith('looks/')) {
      answer = tv.deleteLook(route.slice(6));
    } else if (request.method === 'PUT' && route.startsWith('categories/')) {
      answer = tv.putCategory(route.slice(11), body);
    } else if (route.startsWith('chips/')) {
      const chipId = route.slice(6);
      answer =
        request.method === 'PUT' ? tv.putChip(chipId, body) : { found: tv.chips.delete(chipId) };
    } else {
      const query = url.searchParams;
      answer = (await routes[`${request.method} ${route}`]?.({
        body,
        token,
        query,
        signal: controller.signal,
      })) ?? [404, 'not found'];
    }
    await tv.hold[route];
    if (Buffer.isBuffer(answer)) {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' });
      response.end(answer);
      return;
    }
    const [status, payload] = Array.isArray(answer)
      ? [answer[0], { ok: false, error: answer[1] }]
      : [200, { ok: true, ...answer }];
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  });

  tv.listen = async (port = 0) => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    tv.port = server.address().port;
    tv.address = `127.0.0.1:${tv.port}`;
    tv.service = {
      name: tv.name,
      host: 'tv.local',
      addresses: ['fe80::1', '127.0.0.1'],
      port: tv.port,
      txt: ['api=2', `id=${tv.id}`],
    };
  };
  // A connection still being secured is not known to closeAllConnections().
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  tv.close = async () => {
    if (!server.listening) return;
    server.close();
    for (const socket of sockets) socket.destroy();
    await once(server, 'close');
  };
  Object.defineProperty(tv, 'dnd', {
    get: () => tv.settings.display.dnd,
    set: (dnd) => {
      tv.settings.display.dnd = dnd;
    },
  });
  Object.defineProperty(tv, 'theme', {
    get: () => tv.categoryThemes.general,
    set: (look) => {
      tv.categoryThemes.general = look;
    },
  });
  await tv.listen();
  return tv;
}
