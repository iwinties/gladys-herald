// The controls of the device a TV has in Gladys, and which of them a TV can offer.
//
// `needs` names an ability, read below from what the TV says about itself. The abilities of a TV
// are remembered: one that is off, or that sends its sound to a soundbar for an evening, keeps
// its controls in Gladys and in the scenes.

import { DEVICE_FEATURE_CATEGORIES, DEVICE_FEATURE_TYPES } from '@gladysassistant/integration-sdk';

const { TELEVISION, SWITCH, MUSIC, TEXT, BUTTON } = DEVICE_FEATURE_CATEGORIES;
const TYPES = DEVICE_FEATURE_TYPES;
const DAY = 24 * 60 * 60;

// What Gladys shows is what the TV confirms: a refused command must not look like a success.
const confirmed = { read_only: false, has_feedback: true };
const shown = { category: MUSIC, read_only: true, max: 0 };

const FEATURES = [
  { key: 'screen', name: 'Screen', category: TELEVISION, type: TYPES.TELEVISION.BINARY },
  {
    key: 'do_not_disturb',
    name: 'Do Not Disturb',
    category: SWITCH,
    type: TYPES.SWITCH.BINARY,
    read_only: false,
  },
  // A list of the themes this TV has: Gladys learns them with each publication.
  {
    key: 'theme',
    name: 'Theme',
    category: TEXT,
    type: TYPES.TEXT.SELECT,
    read_only: false,
    max: 0,
  },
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
    category: TEXT,
    type: TYPES.TEXT.SELECT,
    ...confirmed,
    max: 0,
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
    read_only: false,
    needs: 'playback',
  },
  {
    key: 'next',
    name: 'Next',
    category: MUSIC,
    type: TYPES.MUSIC.NEXT,
    read_only: false,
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
];

const playback = ({ tv_control_v1: control, tv }) =>
  control === true && Boolean(tv) && tv.media_control_supported !== false;

/** LG reads what is playing itself. Android and Samsung say whether Herald may listen to it. */
const titles = (status) =>
  playback(status) &&
  (status.edition === 'webos' || status.tv.notification_listener_supported === true);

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
};

/** The abilities a TV had, and those its status shows now. */
export function abilities(known = [], status) {
  const now = Object.keys(ABILITIES).filter((name) => ABILITIES[name](status));
  return [...new Set([...known, ...now])].sort();
}

/** The features of a TV with these abilities, ready to publish but for their ids. */
export const featuresOf = (known = []) =>
  FEATURES.filter(({ needs }) => !needs || known.includes(needs)).map(
    ({ needs: _needs, ...feature }) => ({
      read_only: true,
      has_feedback: false,
      min: 0,
      max: 1,
      ...feature,
    }),
  );
