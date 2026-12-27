// What a scene can show as a camera or a picture: a camera saved in the
// configuration, an address, or the picture of a Gladys camera.

import { UserError } from './text.js';

const MAX_CAMERAS = 50;
const MAX_NAME = 40;
// The limit of Herald for a picture sent with a card.
const MAX_PICTURE_BYTES = 1024 * 1024;
const PICTURE = /^(?:data:)?image\/[\w.+-]+;base64,/i;
const WEB = ['http:', 'https:'];
// "https:example.com" passes in a browser, but a TV finds no host in it.
const HOST = /^[a-z]+:\/\/[^/\\]/i;
const PROTOCOLS = { url: ['rtsp:', 'rtsps:', ...WEB], whep: WEB, mjpeg: WEB, snapshot: WEB };

export const text = (value) => String(value ?? '').trim();

export function readUrl(value, protocols = WEB) {
  const url = text(value);
  if (!url) return undefined;
  if (!HOST.test(url) || !URL.canParse(url) || !protocols.includes(new URL(url).protocol)) {
    // The address can hold a password: it is not repeated in the error.
    const list = protocols.map((protocol) => `${protocol}//`).join(', ');
    throw new UserError(
      `This address is not valid. It must start with ${list}.`,
      `Cette adresse n'est pas valide. Elle doit commencer par ${list}.`,
    );
  }
  return url;
}

/** The address of a web page, for the browser of a TV. */
export function readPage(value) {
  const url = readUrl(value);
  if (!url) {
    throw new UserError('Enter the address of a page.', "Saisissez l'adresse d'une page.");
  }
  const { username, password } = new URL(url);
  if (username || password) {
    throw new UserError(
      'Use the address of a page without a user name or a password: the TV would keep them.',
      "Utilisez l'adresse d'une page sans nom d'utilisateur ni mot de passe : la TV les garderait.",
    );
  }
  if (/[\s\p{Cc}]/u.test(url)) {
    throw new UserError(
      'The address of a page has no spaces. Write each of them as %20.',
      "L'adresse d'une page ne contient pas d'espaces. Écrivez %20 à la place de chacun.",
    );
  }
  return url;
}

/** The picture Gladys keeps of its cameras: "image/jpg;base64,…". */
function readPicture(value) {
  const header = PICTURE.exec(text(value));
  if (!header) return undefined;
  const data = text(value).slice(header[0].length);
  if ((data.length * 3) / 4 > MAX_PICTURE_BYTES) {
    throw new UserError('This picture is larger than 1 MB.', 'Cette image dépasse 1 Mo.');
  }
  return { data };
}

/** The `image` of a card. */
export function readImage(value) {
  const url = !PICTURE.test(text(value)) && readUrl(value);
  return url ? { url } : readPicture(value);
}

export class Cameras {
  constructor(store) {
    this.store = store;
  }

  find(name) {
    const wanted = text(name).toLowerCase();
    return this.store.cameras.find((camera) => camera.name.toLowerCase() === wanted);
  }

  /** The saved camera, when there is a single one. */
  only() {
    return this.store.cameras.length === 1 ? this.store.cameras[0] : undefined;
  }

  /** What to put in a card: `{ video }`, or `{ image }` for a picture. */
  read(value, type = 'url') {
    const image = readPicture(value);
    if (image) return { image };
    const saved = this.find(value);
    if (saved) return { video: { [saved.type]: saved.url }, name: saved.name };
    if (!text(value)) {
      throw new UserError(
        'The camera is empty. For the picture of a Gladys camera, use its last_value_string variable.',
        "La caméra est vide. Pour l'image d'une caméra Gladys, utilisez sa variable last_value_string.",
      );
    }
    if (!text(value).includes('://')) {
      // Only the names: a typo must not print a password.
      throw new UserError(
        `No saved camera has this name. ${this.list().en}`,
        `Aucune caméra enregistrée ne porte ce nom. ${this.list().fr}`,
      );
    }
    return { video: { [type]: readUrl(value, PROTOCOLS[type]) } };
  }

  async save({ name, address, source = 'url' }) {
    const camera = { name: text(name), type: source, url: readUrl(address, PROTOCOLS[source]) };
    if (!camera.name || camera.name.length > MAX_NAME || camera.name.includes('://')) {
      throw new UserError(
        `Enter a name of ${MAX_NAME} characters at most.`,
        `Saisissez un nom de ${MAX_NAME} caractères au maximum.`,
      );
    }
    if (!camera.url) {
      throw new UserError('Enter a camera address.', "Saisissez l'adresse d'une caméra.");
    }
    const previous = this.find(name);
    if (!previous && this.store.cameras.length >= MAX_CAMERAS) {
      throw new UserError('Too many saved cameras.', 'Trop de caméras sont enregistrées.');
    }
    await this.store.setCameras([
      ...this.store.cameras.filter((item) => item !== previous),
      camera,
    ]);
    return {
      en: `${camera.name} is saved. Type this name in your scenes. ${this.list().en}`,
      fr: `${camera.name} est enregistrée. Saisissez ce nom dans vos scènes. ${this.list().fr}`,
    };
  }

  async remove({ name }) {
    const camera = this.find(name);
    if (!camera) {
      throw new UserError(
        `No saved camera has this name. ${this.list().en}`,
        `Aucune caméra enregistrée ne porte ce nom. ${this.list().fr}`,
      );
    }
    await this.store.setCameras(this.store.cameras.filter((item) => item !== camera));
    return {
      en: `${camera.name} is removed. ${this.list().en}`,
      fr: `${camera.name} est supprimée. ${this.list().fr}`,
    };
  }

  names() {
    return this.store.cameras.map(({ name }) => name);
  }

  list() {
    const names = this.names().join(', ');
    return names
      ? { en: `Saved cameras: ${names}.`, fr: `Caméras enregistrées : ${names}.` }
      : { en: 'No camera is saved.', fr: 'Aucune caméra enregistrée.' };
  }
}
