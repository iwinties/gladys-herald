// Client for the Herald HTTPS API (https://github.com/iwinties/herald/blob/main/docs/API.md).
//
// A TV has a self-signed certificate, so trust comes from its public key: it is
// recorded when the user pairs the TV (they compare the fingerprint on screen)
// and checked on every connection before a single byte is sent.

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { UserError, clean, pick } from './text.js';

export const CLIENT_NAME = 'Gladys';
const DEFAULT_PORT = 7979;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

// Refusals a user can act on, by the `error` text of the TV. No other text of a TV is ever shown
// or logged: it could repeat what Gladys sent, such as a key or a camera password.
const REFUSALS = {
  'wrong code': [
    'Wrong code. Check the code on the TV.',
    'Code incorrect. Vérifiez le code sur la TV.',
  ],
  'pairing expired': [
    'The code expired. Show a new one.',
    'Le code a expiré. Affichez-en un nouveau.',
  ],
  'no pairing': [
    'No code is active. Show a new one.',
    "Aucun code n'est actif. Affichez-en un nouveau.",
  ],
  'try later': [
    'Too many wrong codes. Wait one minute.',
    'Trop de codes incorrects. Attendez une minute.',
  ],
  'screen off': ['Turn the TV on first.', "Allumez d'abord la TV."],
  'pairing disabled': [
    'Pairing is turned off in Herald on the TV.',
    "L'appairage est désactivé dans Herald sur la TV.",
  ],
  'too many clients': [
    'The TV has too many paired apps. Remove one in Herald.',
    "Trop d'applications sont appairées à la TV. Retirez-en une dans Herald.",
  ],
  'overlay not allowed': [
    'Allow Herald to display over other apps on the TV.',
    "Autorisez Herald à s'afficher par-dessus les autres applications sur la TV.",
  ],
  'output not available': ['The TV has no audio output.', "La TV n'a pas de sortie audio."],
  'speech engine not ready': [
    'The TV has no text-to-speech engine ready.',
    "Aucune synthèse vocale n'est prête sur la TV.",
  ],
  'unknown path': [
    'Herald on this TV cannot do this. Update it, or use another TV.',
    'Herald ne peut pas faire cela sur cette TV. Mettez-le à jour, ou utilisez une autre TV.',
  ],
  'bad settings': [
    'Herald on this TV does not know this setting. Update Herald on the TV.',
    'Herald sur cette TV ne connaît pas ce réglage. Mettez Herald à jour sur la TV.',
  ],
  'built-in look': [
    'Herald brings this theme: it cannot be deleted.',
    'Ce thème est fourni par Herald : il ne peut pas être supprimé.',
  ],
  'tour inactive': [
    'This tour is not running on the TV.',
    "Cette ronde n'est pas en cours sur la TV.",
  ],
  'tour conflict': [
    'Another app, such as Home Assistant, runs a camera tour on this TV.',
    'Une autre application, comme Home Assistant, a une ronde de caméras en cours sur cette TV.',
  ],
  'camera missing': [
    'A camera of this tour is no longer on the TV. Change the tour in Herald on the TV.',
    "Une caméra de cette ronde n'est plus sur la TV. Modifiez la ronde dans Herald sur la TV.",
  ],
  'too many chips': [
    'The TV has no room for one more. Remove a status or a Quick Control.',
    "La TV n'a plus de place. Retirez un statut ou une tuile Quick Controls.",
  ],
  'bad look': ['The TV does not have this theme.', "La TV n'a pas ce thème."],
  'media session unavailable': [
    'Nothing the TV lets Herald control is playing.',
    'La TV ne lit rien que Herald puisse contrôler.',
  ],
  'media command failed': [
    'The app on the TV did not take the command.',
    "L'application de la TV n'a pas pris la commande.",
  ],
  'volume not supported': [
    'This TV does not let Herald set its volume. The sound may go to a soundbar.',
    'Cette TV ne laisse pas Herald régler son volume. Le son passe peut-être par une barre de son.',
  ],
  'volume not changed': [
    'The TV kept its volume. The sound may go to a soundbar.',
    'La TV a gardé son volume. Le son passe peut-être par une barre de son.',
  ],
  'seek not supported': [
    'The app on the TV does not let Herald move the position.',
    "L'application de la TV ne laisse pas Herald changer la position.",
  ],
  'not supported on platform': [
    'This TV does not let Herald control playback.',
    'Cette TV ne laisse pas Herald contrôler la lecture.',
  ],
  'tv control unavailable': [
    'This TV does not let Herald open apps.',
    "Cette TV ne laisse pas Herald ouvrir d'application.",
  ],
  'app not found': ['The TV no longer has this app.', "La TV n'a plus cette application."],
  'launch failed': [
    'The TV did not open this app. Try again.',
    "La TV n'a pas ouvert cette application. Réessayez.",
  ],
  'not available': [
    'Herald cannot do this on this TV. Home and Back need the Herald Remote Keys add-on, on Android TV or Fire TV.',
    'Herald ne peut pas faire cela sur cette TV. Accueil et Retour nécessitent le module Herald Remote Keys, sur Android TV ou Fire TV.',
  ],
  'revision conflict': [
    'Herald changed at the same moment. Try again.',
    'Herald a changé au même moment. Réessayez.',
  ],
  'HUD is empty': [
    'The HUD of this TV has nothing to show: no status, no clock.',
    "Le HUD de cette TV n'a rien à afficher : ni statut, ni horloge.",
  ],
  'another card has focus': [
    'Someone is using a notification on the TV. Try again after it.',
    "Quelqu'un utilise une notification sur la TV. Réessayez ensuite.",
  ],
  'HUD focus unavailable': [
    'The TV does not let Herald open its HUD now. Try again.',
    'La TV ne laisse pas Herald ouvrir son HUD maintenant. Réessayez.',
  ],
  'audio unavailable': [
    'The TV did not change its sound. Try again.',
    "La TV n'a pas changé son volume. Réessayez.",
  ],
  'tv control timeout': [
    'The TV was too slow to answer. Try again.',
    'La TV a mis trop de temps à répondre. Réessayez.',
  ],
  'shortcut off': [
    'Home and Back need the Accessibility access of Herald. Allow it in the settings of the TV.',
    "Accueil et Retour nécessitent l'accès Accessibilité de Herald. Autorisez-le dans les réglages de la TV.",
  ],
  'quiet hours': ['Herald is in quiet hours.', 'Herald est en heures calmes.'],
  dnd: [
    'The TV stays silent: Do Not Disturb is on.',
    'La TV reste silencieuse : Ne pas déranger est activé.',
  ],
  quiet: [
    'The TV stays silent: its viewing mode does not allow sound.',
    'La TV reste silencieuse : son mode de visionnage ne permet pas le son.',
  ],
  privacy: [
    'The TV stays silent: its guest mode is on.',
    'La TV reste silencieuse : son mode invité est activé.',
  ],
};

const ACTIVATE = [
  'Activate it in the configuration of the Herald integration, or in Herald on the TV.',
  "Activez-le dans la configuration de l'intégration Herald, ou dans Herald sur la TV.",
];

// What Herald Free allows, by the `error` text of the TV: a scene goes a step further.
const FREE_LIMITS = [
  [
    /more than (\d+) quick controls/,
    (count) => [
      `Herald Free shows ${count} Quick Controls on a TV, with those of Home Assistant. Remove one, or use Herald Pro.`,
      `Herald Free affiche ${count} tuiles Quick Controls sur une TV, celles de Home Assistant comprises. Retirez-en une, ou utilisez Herald Pro.`,
    ],
  ],
  [
    /more than three status chips/,
    () => [
      'Herald Free shows 3 statuses on a TV. Remove one, or use Herald Pro.',
      'Herald Free affiche 3 statuts sur une TV. Retirez-en un, ou utilisez Herald Pro.',
    ],
  ],
  [
    /more than (two|four) buttons/,
    (count) => [
      `Herald Free shows ${count} answers. Leave the others empty, or use Herald Pro.`,
      `Herald Free affiche ${count === 'two' ? 'deux' : 'quatre'} réponses. Laissez les autres vides, ou utilisez Herald Pro.`,
    ],
  ],
  [
    /automatic camera rotation/,
    () => [
      'Herald Free does not change the camera by itself. Choose a wall, or one at a time with the remote, or use Herald Pro.',
      'Herald Free ne change pas de caméra tout seul. Choisissez un mur, ou une à la fois avec la télécommande, ou utilisez Herald Pro.',
    ],
  ],
  [
    /automatic wall paging/,
    () => [
      'Herald Free changes the pages of a wall with the remote. Leave the interval empty, or use Herald Pro.',
      "Herald Free change les pages d'un mur avec la télécommande. Laissez l'intervalle vide, ou utilisez Herald Pro.",
    ],
  ],
  [
    /more than four wall feeds/,
    () => [
      'Herald Free shows 4 cameras at once. Choose 4 per page, or use Herald Pro.',
      'Herald Free affiche 4 caméras à la fois. Choisissez 4 par page, ou utilisez Herald Pro.',
    ],
  ],
  [
    /named camera tours/,
    () => [
      'The tours saved on the TV need Herald Pro.',
      'Les rondes enregistrées sur la TV nécessitent Herald Pro.',
    ],
  ],
  [
    /Quick Controls cards/,
    () => [
      'The filled look needs Herald Pro. Choose another look, or use Herald Pro.',
      "L'apparence remplie nécessite Herald Pro. Choisissez-en une autre, ou utilisez Herald Pro.",
    ],
  ],
];

/** A request the TV refused, or that never reached it (`offline`). */
export class HeraldError extends UserError {
  constructor(en, fr, { status, code, offline = false } = {}) {
    super(en, fr);
    this.status = status;
    this.code = code;
    this.offline = offline;
    this.unpaired = status === 401;
  }
}

const offline = () =>
  new HeraldError(
    'The TV did not answer. Check that it is on and that Herald is running.',
    "La TV n'a pas répondu. Vérifiez qu'elle est allumée et que Herald est actif.",
    { offline: true },
  );

/** What a TV says to a feature of Herald Pro, for a TV that is too fast asleep to say it. */
export const proNeeded = () => refusal(402);

/** What a reason of the TV means, for the logs. */
export const explain = (reason) =>
  pick(REFUSALS, reason)?.[0] ?? 'The TV gave a reason Gladys does not know.';

function refusal(status, body) {
  const code = typeof body?.error === 'string' ? body.error.slice(0, 80) : '';
  if (status === 402) {
    const [limit, say] = FREE_LIMITS.find(([error]) => error.test(code)) ?? [];
    const [en, fr] = limit
      ? say(limit.exec(code)[1])
      : ['This needs Herald Pro.', 'Cette option nécessite Herald Pro.'];
    return new HeraldError(`${en} ${ACTIVATE[0]}`, `${fr} ${ACTIVATE[1]}`, { status, code });
  }
  if (status === 401) {
    return new HeraldError(
      'The TV no longer accepts Gladys. Pair it again.',
      "La TV n'accepte plus Gladys. Appairez-la à nouveau.",
      { status, code },
    );
  }
  const [en, fr] = pick(REFUSALS, code) ?? [
    `The TV refused the request (${status}).`,
    `La TV a refusé la demande (${status}).`,
  ];
  return new HeraldError(en, fr, { status, code });
}

/** Parse "192.168.1.20", "192.168.1.20:7979" or "[fd00::1]:7979". */
export function parseAddress(input) {
  const match = /^(?:\[([a-f0-9:]+)\]|([\w.-]+))(?::(\d{1,5}))?$/i.exec(String(input ?? '').trim());
  const port = Number(match?.[3] ?? DEFAULT_PORT);
  if (!match || port < 1 || port > 65535 || (match[1] && isIP(match[1]) !== 6)) {
    throw new UserError(
      'Enter the address of the TV, for example 192.168.1.20.',
      "Saisissez l'adresse de la TV, par exemple 192.168.1.20.",
    );
  }
  return { host: match[1] ?? match[2], port };
}

/** "3FA9 01BC 77D2 E410", as Herald shows it on the TV. */
export const formatFingerprint = (fingerprint) =>
  fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g).join(' ');

/**
 * Send one request. Resolves with the JSON body and the identity of the peer.
 * Without `pin` (a TV we do not know yet) only the public identity can be read.
 * With `binary`, the body is a picture, and comes as a Buffer.
 */
export async function call(
  { host, port, pin, token },
  route,
  { method, body, timeout = 5000, signal, binary = false } = {},
) {
  if (!pin && route !== 'info') {
    throw new Error('Refusing to talk to a TV whose key is unknown');
  }
  const limit = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  const socket = tls.connect({ host, port, minVersion: 'TLSv1.2', rejectUnauthorized: false });
  // Destroying the socket at the end can still emit an error nobody waits for.
  socket.on('error', () => {});
  try {
    await once(socket, 'secureConnect', { signal: limit });
    const certificate = socket.getPeerX509Certificate();
    const peer = {
      fingerprint: createHash('sha256').update(certificate.raw).digest('hex'),
      pin: createHash('sha256')
        .update(certificate.publicKey.export({ type: 'spki', format: 'der' }))
        .digest('base64'),
    };
    if (pin && peer.pin !== pin) {
      throw new HeraldError(
        'Another device answered at this address. Pair the TV again.',
        'Un autre appareil a répondu à cette adresse. Appairez à nouveau la TV.',
        { code: 'identity changed', offline: true },
      );
    }

    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const request = http.request({
      createConnection: () => socket,
      host,
      port,
      method: method ?? (payload ? 'POST' : 'GET'),
      path: `/v1/${route}`,
      signal: limit,
      headers: {
        Connection: 'close',
        ...(payload && { 'Content-Type': 'application/json', 'Content-Length': payload.length }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
    });
    request.on('error', () => {});
    request.end(payload);
    const [response] = await once(request, 'response', { signal: limit });
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) throw new Error('Response too large');
      chunks.push(chunk);
    }
    const content = Buffer.concat(chunks);
    // A picture. A refusal stays a JSON text, like everything else the TV says.
    if (binary && response.statusCode === 200) return { result: content, peer };
    const result = JSON.parse(content.toString('utf8'));
    if (response.statusCode !== 200 || result?.ok !== true) {
      throw refusal(response.statusCode, result);
    }
    return { result, peer };
  } catch (error) {
    // Network errors, timeouts and unreadable answers all mean the same thing
    // to the user, and must not echo a request that can carry a camera password.
    throw error instanceof UserError ? error : offline();
  } finally {
    socket.destroy();
  }
}

/** Read who answers at an address, and check that it is a Herald TV. */
export async function identify({ host, port }) {
  const { result, peer } = await call({ host, port }, 'info');
  if (
    result.app !== 'herald' ||
    result.api !== 2 ||
    typeof result.id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(result.id) ||
    result.cert_sha256 !== peer.fingerprint ||
    result.pin_sha256 !== peer.pin
  ) {
    throw new UserError(
      'The device at this address is not a supported Herald TV.',
      "L'appareil à cette adresse n'est pas une TV Herald compatible.",
    );
  }
  return {
    id: result.id,
    name: clean(result.name, 60) || clean(result.model, 60) || 'TV',
    host,
    port,
    ...peer,
  };
}
