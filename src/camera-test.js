// "Test a camera": show it on a TV, and say what the TV made of it.
//
// Herald reports the first picture, a failure with its reason, and what it knows of the
// video. None of that holds the address of the camera: the answer can be shared.

import { UserError } from './text.js';

// A camera can take 12 seconds to start, and fail a few seconds after its first picture.
const START = 25_000;
const HOLD = 10_000;

const SYSTEMS = { android: 'Android', tizen: 'Samsung Tizen', webos: 'LG webOS' };

const REASONS = {
  host: ['the TV does not find this address', 'la TV ne trouve pas cette adresse'],
  connect: ['the camera refused the connection', 'la caméra a refusé la connexion'],
  timeout: ['no picture arrived in time', "aucune image n'est arrivée à temps"],
  login: ['wrong user name or password', "nom d'utilisateur ou mot de passe incorrect"],
  not_found: ['the camera has no such stream', "la caméra n'a pas ce flux"],
  format: ['the TV does not know this format', 'la TV ne connaît pas ce format'],
  decode: ['the TV cannot decode this video', 'la TV ne peut pas décoder cette vidéo'],
  stream_error: [
    'the stream could not be opened, or was cut',
    "le flux n'a pas pu être ouvert, ou a été coupé",
  ],
  no_picture: ['the stream has no picture', "le flux n'a pas d'image"],
  silent: ['the TV reported nothing', "la TV n'a rien signalé"],
};

/** "LG webOS 9.2, Herald 0.4.0, H264, 1920×1080, 25 fps, rtsp_hls_bridge, timeout" */
function describe({ version } = {}, { platform = {}, media_attempts: attempts = [] } = {}) {
  const video = attempts.at(-1) ?? {};
  return [
    [SYSTEMS[platform.os], platform.os_version !== 'unknown' && platform.os_version]
      .filter(Boolean)
      .join(' '),
    version && `Herald ${version}`,
    video.codec?.toUpperCase(),
    video.width && `${video.width}×${video.height}`,
    video.fps && `${Math.round(video.fps)} fps`,
    video.engine,
    video.outcome,
  ]
    .filter(Boolean)
    .join(', ');
}

export class CameraTest {
  constructor(tvs, scenes, cameras) {
    this.tvs = tvs;
    this.scenes = scenes;
    this.cameras = cameras;
    this.start = START;
    this.hold = HOLD;
  }

  async run({ tv: externalId, camera }) {
    const [tv, another] = this.tvs.select(externalId);
    if (another) throw new UserError('Choose a TV.', 'Choisissez une TV.');
    const tvName = this.tvs.name(tv);
    const { video, name } = this.cameras.read(camera || this.cameras.only()?.name);
    const outcome = Promise.withResolvers();
    let timer = setTimeout(outcome.resolve, this.start, { failure: 'silent' });
    const onMedia = ({ state, failure, after_first_frame: late }) => {
      clearTimeout(timer);
      if (state === 'playing') timer = setTimeout(outcome.resolve, this.hold, {});
      else outcome.resolve({ failure: failure ?? 'unknown', late });
    };
    let card;
    try {
      card = await this.scenes.display(
        { tvs: externalId, title: name },
        { icon: 'camera', video, style: { duration: 60, stacking: 'stack' } },
        { onCard: (id) => this.tvs.media.set(id, onMedia) },
      );
      this.scenes.checkShown(card);
      const { failure, late } = await outcome.promise;
      const facts = describe(
        await this.ask(tv, 'info'),
        // Older versions of Herald do not have it.
        await this.ask(tv, 'diagnostics'),
      );
      if (!failure) {
        return {
          en: `The camera plays on ${tvName}. (${facts})`,
          fr: `La caméra s'affiche sur ${tvName}. (${facts})`,
        };
      }
      const [en, fr] = REASONS[failure] ?? [failure, failure];
      throw late
        ? new UserError(
            `The camera stopped on ${tvName}: ${en}. (${facts})`,
            `La caméra s'est arrêtée sur ${tvName} : ${fr}. (${facts})`,
          )
        : new UserError(
            `The camera does not play on ${tvName}: ${en}. (${facts})`,
            `La caméra ne s'affiche pas sur ${tvName} : ${fr}. (${facts})`,
          );
    } finally {
      clearTimeout(timer);
      if (card) {
        this.tvs.media.delete(card.id);
        await this.ask(tv, `cards/${card.id}`, { method: 'DELETE' });
      }
    }
  }

  ask(tv, route, options) {
    return this.tvs.request(tv.id, route, options).catch(() => undefined);
  }
}
