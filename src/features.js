// The controls of the device a TV has in Gladys, and which of them a TV can offer.
//
// `needs` names an ability, read below from what the TV says about itself. The abilities of a TV
// are remembered: one that is off, or that sends its sound to a soundbar for an evening, keeps
// its controls in Gladys and in the scenes.

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';

const { TELEVISION, SWITCH, MUSIC, TEXT, BUTTON } = DEVICE_FEATURE_CATEGORIES;
const { PERCENT } = DEVICE_FEATURE_UNITS;
const TYPES = DEVICE_FEATURE_TYPES;
const DAY = 24 * 60 * 60;

// What Gladys shows is what the TV confirms: a refused command must not look like a success, and
// a TV that dims by steps of 5 keeps 35 when a scene asks for 33. Without `has_feedback`, Gladys
// writes the value it asked for over the one the TV kept.
const confirmed = { read_only: false, has_feedback: true };
const shown = { category: MUSIC, read_only: true, max: 0 };

const toggle = { category: SWITCH, type: TYPES.SWITCH.BINARY, ...confirmed };
const slider = { category: SWITCH, type: TYPES.SWITCH.DIMMER, ...confirmed, unit: PERCENT };
const list = { category: TEXT, type: TYPES.TEXT.SELECT, ...confirmed, max: 0 };

// Gladys shows one text for all languages here.
const VISIBILITY = {
  always: 'Always / Toujours',
  with_cards: 'With a notification / Avec une notification',
  on_demand: 'In the HUD / Dans le HUD',
};
const VIEWING_MODES = {
  normal: 'Normal',
  auto: 'Auto',
  cinema: 'Cinema / Cinéma',
  gaming: 'Gaming / Jeu',
  guest: 'Guest / Invité',
  night: 'Night / Nuit',
};
const DECODERS = { auto: 'Auto', hardware: 'Hardware / Matériel', software: 'Software / Logiciel' };
const AT_NIGHT = {
  always: 'Always / Toujours',
  urgent: 'Urgent only / Urgent seulement',
  never: 'Never / Jamais',
};

/** The settings of Herald behind some of the controls: a group and a name in `/v1/settings`. */
const SETTINGS = {
  do_not_disturb: ['display', 'dnd'],
  clock: ['display', 'clock_enabled'],
  chime: ['audio', 'chime'],
  dim: ['display', 'tint_opacity'],
  announcement_volume: ['audio', 'volume_tv'],
  speaker_volume: ['audio', 'volume_speaker'],
  speaker_at_night: ['audio', 'speaker_at_night'],
  status_visibility: ['display', 'chip_visibility'],
  clock_visibility: ['display', 'clock_visibility'],
  video_decoder: ['display', 'video_decoder'],
};

const FEATURES = [
  { key: 'screen', name: 'Screen', category: TELEVISION, type: TYPES.TELEVISION.BINARY },
  { key: 'do_not_disturb', name: 'Do Not Disturb', ...toggle },
  // A list of the themes this TV has: Gladys learns them with each publication.
  { key: 'theme', name: 'Theme', ...list },
  {
    key: 'speaker',
    name: 'Speaker',
    category: MUSIC,
    type: TYPES.MUSIC.PLAY_NOTIFICATION,
    read_only: false,
  },
  {
    key: 'turn_on',
    name: 'Turn on',
    category: BUTTON,
    type: TYPES.BUTTON.PUSH,
    read_only: false,
    needs: 'power',
  },
  // The apps this TV has, and the one on its screen.
  {
    key: 'app',
    name: 'App',
    ...list,
    needs: 'apps',
  },
  // The Music box of Gladys shows a device that has these. Their keys are their types.
  {
    key: 'playback_state',
    name: 'Playback',
    category: MUSIC,
    type: TYPES.MUSIC.PLAYBACK_STATE,
    ...confirmed,
    max: 3,
    needs: 'playback',
  },
  {
    key: 'previous',
    name: 'Previous',
    category: MUSIC,
    type: TYPES.MUSIC.PREVIOUS,
    ...confirmed,
    needs: 'playback',
  },
  {
    key: 'next',
    name: 'Next',
    category: MUSIC,
    type: TYPES.MUSIC.NEXT,
    ...confirmed,
    needs: 'playback',
  },
  { key: 'title', name: 'Title', type: TYPES.MUSIC.TITLE, ...shown, needs: 'titles' },
  { key: 'artist', name: 'Artist', type: TYPES.MUSIC.ARTIST, ...shown, needs: 'titles' },
  { key: 'album', name: 'Album', type: TYPES.MUSIC.ALBUM, ...shown, needs: 'details' },
  { key: 'artwork', name: 'Artwork', type: TYPES.MUSIC.ARTWORK, ...shown, needs: 'details' },
  {
    key: 'duration',
    name: 'Duration',
    type: TYPES.MUSIC.DURATION,
    ...shown,
    max: DAY,
    needs: 'details',
  },
  {
    key: 'position',
    name: 'Position',
    category: MUSIC,
    type: TYPES.MUSIC.POSITION,
    ...confirmed,
    max: DAY,
    needs: 'details',
  },
  {
    key: 'volume',
    name: 'Volume',
    category: MUSIC,
    type: TYPES.MUSIC.VOLUME,
    ...confirmed,
    max: 100,
    needs: 'volume',
  },
  {
    key: 'mute',
    name: 'Mute',
    category: MUSIC,
    type: TYPES.MUSIC.MUTE,
    ...confirmed,
    needs: 'mute',
  },
  // What Herald shows and says, as in its settings on the TV.
  { key: 'viewing_mode', name: 'Viewing mode', ...list, options: VIEWING_MODES, needs: 'viewing' },
  { key: 'hud', name: 'HUD', ...toggle, needs: 'hud' },
  { key: 'clock', name: 'Clock', ...toggle, needs: 'clock' },
  {
    key: 'clock_visibility',
    name: 'Show the clock',
    ...list,
    options: VISIBILITY,
    needs: 'clock_visibility',
  },
  {
    key: 'status_visibility',
    name: 'Show the statuses',
    ...list,
    options: VISIBILITY,
    needs: 'status_visibility',
  },
  { key: 'dim', name: 'Screen dim', ...slider, max: 60, step: 5, needs: 'dim' },
  { key: 'chime', name: 'Announcement chime', ...toggle, needs: 'chime' },
  {
    key: 'announcement_volume',
    name: 'Announcement volume',
    ...slider,
    max: 100,
    needs: 'announcement_volume',
  },
  { key: 'speaker_volume', name: 'Speaker volume', ...slider, max: 100, needs: 'speaker_volume' },
  {
    key: 'speaker_at_night',
    name: 'Speaker at night',
    ...list,
    options: AT_NIGHT,
    needs: 'speaker_at_night',
  },
  {
    key: 'video_decoder',
    name: 'Video decoder',
    ...list,
    options: DECODERS,
    needs: 'video_decoder',
  },
];

const playback = ({ tv_control_v1: control, tv }) =>
  control === true && Boolean(tv) && tv.media_control_supported !== false;

/** LG reads what is playing itself. Android and Samsung say whether Herald may listen to it. */
const titles = (status) =>
  playback(status) &&
  (status.edition === 'webos' || status.tv.notification_listener_supported === true);

const known = (key) => (status, settings) => readSettings(settings)[key] !== undefined;
/** The speaker of the box itself, next to the one of the TV. Few boxes have one. */
const speaker = (key) => (status, settings) =>
  known(key)(status, settings) && status.outputs?.includes('speaker') === true;

// An older Herald says none of this: its TV keeps the first four controls.
const ABILITIES = {
  apps: ({ tv_control_v1: control, tv }) => control === true && tv?.app_launch_supported === true,
  playback,
  titles,
  // LG only knows a title and an artist.
  details: (status) => titles(status) && status.edition !== 'webos',
  volume: ({ tv }) => tv?.volume_set_supported === true,
  mute: ({ tv }) => typeof tv?.muted === 'boolean' && tv.volume_fixed !== true,
  // Every Herald that can turn a screen on says so, and the others say that they cannot.
  power: ({ screen_wake_v1: wakes }) => typeof wakes === 'boolean',
  viewing: ({ viewing_v1: modes }) => modes === true,
  hud: ({ hud_open: open }) => typeof open === 'boolean',
  // Not a control of the device: see scenes.js.
  tiles: ({ chip_actions_v1: actions }) => actions === true,
  web: ({ web_cards_v2: pages, webview_available: browser }) => pages === true && browser !== false,
  clock: known('clock'),
  clock_visibility: known('clock_visibility'),
  status_visibility: known('status_visibility'),
  dim: known('dim'),
  chime: known('chime'),
  announcement_volume: known('announcement_volume'),
  speaker_volume: speaker('speaker_volume'),
  speaker_at_night: speaker('speaker_at_night'),
  video_decoder: known('video_decoder'),
};

/** The abilities a TV had, and those its status and its settings show now. */
export function abilities(before = [], status = {}, settings = {}) {
  const now = Object.keys(ABILITIES).filter((name) => ABILITIES[name](status, settings));
  return [...new Set([...before, ...now])].sort();
}

/** The features of a TV with these abilities, ready to publish but for their ids. */
export const featuresOf = (can = []) =>
  FEATURES.filter(({ needs }) => !needs || can.includes(needs)).map(
    ({ needs: _needs, options, ...feature }) => ({
      read_only: true,
      has_feedback: false,
      min: 0,
      max: 1,
      ...feature,
      ...(options && {
        supported_options: Object.entries(options).map(([value, label], index) => ({
          value,
          label,
          sort_order: index,
        })),
      }),
    }),
  );

// --- The settings of Herald -------------------------------------------------

export const SETTING_KEYS = Object.keys(SETTINGS);

/** The value of each control, in the settings a TV sent. */
export const readSettings = (settings) =>
  Object.fromEntries(
    Object.entries(SETTINGS).map(([key, [group, name]]) => [key, settings?.[group]?.[name]]),
  );

/** The change to send for one control. Gladys gives numbers, Herald wants its own steps. */
export function writeSetting(key, value) {
  const [group, name] = SETTINGS[key];
  const { type, max, step = 1 } = FEATURES.find((feature) => feature.key === key);
  const values = {
    [TYPES.SWITCH.BINARY]: () => Boolean(value),
    [TYPES.SWITCH.DIMMER]: () => Math.min(max, Math.max(0, Math.round(value / step) * step)),
    [TYPES.TEXT.SELECT]: () => value,
  };
  return { [group]: { [name]: values[type]() } };
}
