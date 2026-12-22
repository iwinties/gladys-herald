// Wires the SDK to the TVs. index.js runs it, the tests give it a fake Gladys.

import { createLogger } from '@gladysassistant/integration-sdk';
import { Cameras } from './cameras.js';
import { Scenes } from './scenes.js';
import { Store } from './store.js';
import { UserError } from './text.js';
import { Tvs } from './tvs.js';

const logger = createLogger({ name: 'herald' });

export function createApp(gladys, { dataDirectory = '/data' } = {}) {
  const store = new Store(dataDirectory);
  const tvs = new Tvs(gladys, store);
  const cameras = new Cameras(store);
  const scenes = new Scenes(gladys, tvs, cameras);

  const actions = {
    start_pairing: ({ address }) => tvs.startPairing(address),
    finish_pairing: ({ code }) => tvs.finishPairing(code),
    test_notification: async ({ tv }) => {
      const { tv_count: shown } = await scenes.showNotification({
        tvs: tv,
        title: 'Gladys',
        message: 'Herald 👋',
        icon: 'home',
      });
      if (shown === 0) {
        throw new UserError(
          'The TV skipped it. Turn its screen on, and check Do Not Disturb in Herald.',
          "La TV l'a ignorée. Allumez son écran, et vérifiez le mode Ne pas déranger dans Herald.",
        );
      }
      return { en: 'Sent. Look at the TV.', fr: 'Envoyé. Regardez la TV.' };
    },
    unpair_tv: ({ tv }) => tvs.unpair(tv),
    save_camera: (fields) => cameras.save(fields),
    remove_camera: (fields) => cameras.remove(fields),
  };
  for (const [key, run] of Object.entries(actions)) {
    gladys.onAction(key, (fields) => run(fields ?? {}));
  }
  for (const [key, run] of Object.entries(scenes.actions)) {
    gladys.onSceneAction(key, (fields) => run(fields ?? {}));
  }
  gladys.onScanRequest(() => tvs.publish());
  gladys.onDeviceCreated((device) => tvs.added(device));
  gladys.onSetValue((device, feature, value) => tvs.setValue(device, feature, value));
  gladys.onPoll((device) => tvs.poll(device));
  gladys.on('connected', () =>
    tvs.publish().catch((error) => logger.error('The TVs could not be published', error)),
  );
  gladys.handleShutdown(() => tvs.streams.close());

  return { store, tvs, scenes, actions, start: () => store.load() };
}
