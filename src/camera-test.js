// "Test a camera": show it on a TV, and say what the TV made of it.
//
// Herald reports the first picture, a failure with its reason, and what it knows of the
// video. None of that holds the address of the camera: the answer can be shared.

import { UserError, pick } from './text.js';

// A camera can take 12 seconds to start, and fail a few seconds after its first picture.
const START = 25_000;
const HOLD = 10_000;

const SYSTEMS = { android: 'Android', tizen: 'Samsung Tizen', webos: 'LG webOS' };

// What a TV can say of a video. Anything else it says is left out: an answer never repeats an
// address or a password.
const CODECS = ['h264', 'h265', 'vp8', 'vp9', 'av1', 'mjpeg', 'jpeg'];
const ENGINES = [
  'exoplayer',
  'webview',
  'webrtc_hls_bridge',
  'rtsp_hls_bridge',
  'tizen_player',
].concat(['mjpeg', 'snapshot', 'push_image', 'html_video', 'hls_js']);
const OUTCOMES = [
  'in_progress',
  'playing',
  'ended',
  'failed_before_frame',
  'failed_after_frame',
].concat(['timeout', 'stall', 'fallback', 'cancelled']);

/** Why a TV does not play a camera, by the word it sends. */
export const FAILURES = {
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
  status: ['the camera answered with an error', 'la caméra a répondu par une erreur'],
  audio: ['the sound of the stream does not play', 'le son du flux ne passe pas'],
  webrtc: ['the WebRTC connection failed', 'la connexion WebRTC a échoué'],
  relay: ['Herald could not pass the stream on', "Herald n'a pas pu relayer le flux"],
  certificate: [
    'the certificate of the camera was refused',
    'le certificat de la caméra a été refusé',
  ],
  tls: ['the secure connection failed', 'la connexion sécurisée a échoué'],
  silent: ['the TV reported nothing', "la TV n'a rien signalé"],
};

/** "LG webOS 9.2, Herald 0.4.0, H264, 1920×1080, 25 fps, rtsp_hls_bridge, timeout" */
function describe({ version } = {}, { platform = {}, media_attempts: attempts = [] } = {}) {
  const video = attempts.at(-1) ?? {};
  const known = (list, word) => list.find((it) => it === word);
  const digits = (value) => /^\d{1,4}(?:\.\d{1,4}){0,3}/.exec(value)?.[0];
  return [
    [pick(SYSTEMS, platform.os), digits(platform.os_version)].filter(Boolean).join(' '),
    digits(version) && `Herald ${digits(version)}`,
    known(CODECS, video.codec)?.toUpperCase(),
    video.width > 0 && video.height > 0 && `${Number(video.width)}×${Number(video.height)}`,
    video.fps > 0 && `${Math.round(video.fps)} fps`,
    known(ENGINES, video.engine),
    known(OUTCOMES, video.outcome),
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
      else outcome.resolve({ failure: failure || 'unknown', late });
    };
    let id;
    let shown = false;
    try {
      const card = await this.scenes.display(
        { tvs: externalId, title: name },
        { icon: 'camera', video, style: { duration: 60, stacking: 'stack' } },
        {
          test: true,
          onCard: (cardId) => {
            id = cardId;
            this.tvs.media.set(id, onMedia);
          },
        },
      );
      shown = true;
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
      const [en, fr] = pick(FAILURES, failure) ?? [
        'the TV does not say why',
        'la TV ne dit pas pourquoi',
      ];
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
      this.tvs.media.delete(id);
      if (shown) await this.ask(tv, `cards/${id}`, { method: 'DELETE' });
    }
  }

  ask(tv, route, options) {
    return this.tvs.request(tv.id, route, options).catch(() => undefined);
  }
}
