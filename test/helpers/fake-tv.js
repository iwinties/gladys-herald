// A Herald TV on localhost: real TLS with its own certificate, in-memory cards.

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

export async function createFakeTv({ id = randomUUID(), name = 'Living room' } = {}) {
  const pem = createCertificate();
  const x509 = new X509Certificate(pem.cert);
  const tv = {
    id,
    name,
    code: '123456',
    tokens: new Set(),
    requests: [],
    cards: new Map(),
    chips: new Map(),
    dnd: false,
    revision: 1,
    overlay: true,
    apps: [{ package: 'com.example.video', label: 'Video', leanback: true }],
    events: [],
    stream: randomUUID(),
    screenOn: true,
    refuse: {},
    fingerprint: createHash('sha256').update(x509.raw).digest('hex'),
    waiting: new Set(),
  };
  let issued = 0;

  tv.emit = (type, fields) => {
    tv.events.push({ seq: tv.events.length + 1, time: Date.now(), type, ...fields });
    for (const wake of tv.waiting) wake();
  };
  tv.press = (button, cardId = [...tv.cards.keys()].at(-1)) => {
    tv.cards.delete(cardId);
    tv.emit('card.button', { id: cardId, button });
    tv.emit('card.ended', { id: cardId, reason: 'button' });
  };
  tv.end = (cardId = [...tv.cards.keys()].at(-1), reason = 'dismissed') => {
    tv.cards.delete(cardId);
    tv.emit('card.ended', { id: cardId, reason });
  };
  tv.turn = (on) => {
    tv.screenOn = on;
    tv.emit('screen', { on });
  };
  tv.setDnd = (dnd) => {
    tv.dnd = dnd;
    tv.revision += 1;
    tv.emit('settings.changed', { revision: tv.revision });
  };
  tv.reboot = () => {
    tv.stream = randomUUID();
    tv.events = [];
    tv.cards.clear();
    for (const wake of tv.waiting) wake();
  };
  tv.sent = (route) => tv.requests.filter((request) => request.route === route);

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
    }),
    'GET settings': () => ({ revision: tv.revision, display: { dnd: tv.dnd } }),
    'PUT settings': ({ body }) => {
      tv.setDnd(body.display.dnd);
      return { revision: tv.revision, display: { dnd: tv.dnd } };
    },
    'GET events': async ({ query, signal }) => {
      const after = Number(query.get('after'));
      const fresh = () => tv.events.filter(({ seq }) => seq > after);
      if (fresh().length === 0) {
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
      if (!tv.screenOn) return { id: body.id, state: 'skipped', reason: 'screen_off' };
      if (tv.dnd && body.priority !== 'critical') {
        return { id: body.id, state: 'skipped', reason: 'dnd' };
      }
      tv.cards.set(body.id, body);
      return { id: body.id, state: 'showing', reason: null };
    },
    'GET cards': () => ({ cards: [...tv.cards.values()].map((card) => ({ id: card.id })) }),
    'POST monitors': ({ body }) => {
      tv.cards.set(body.id, body);
      return { id: body.id, state: 'showing', reason: null };
    },
    'GET chips': () => ({ chips: [...tv.chips.keys()].map((chipId) => ({ id: chipId })) }),
    'POST announce': () => (tv.dnd ? [409, 'dnd'] : { job: randomUUID() }),
    'GET diagnostics': () => tv.diagnostics,
    'POST stop': () => ({}),
    'GET tv/apps': () => ({ apps: tv.apps }),
    'POST tv/launch': ({ body }) => body,
    'POST tv/media': ({ body }) => body,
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
    } else if (route.startsWith('chips/')) {
      const chipId = route.slice(6);
      if (request.method === 'PUT') tv.chips.set(chipId, body);
      answer = request.method === 'PUT' ? {} : { found: tv.chips.delete(chipId) };
    } else {
      const query = url.searchParams;
      answer = (await routes[`${request.method} ${route}`]?.({
        body,
        token,
        query,
        signal: controller.signal,
      })) ?? [404, 'not found'];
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
  tv.close = async () => {
    if (!server.listening) return;
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };
  await tv.listen();
  return tv;
}
