// Wires the SDK to the TVs. index.js runs it, the tests give it a fake Gladys.

import { createLogger } from '@gladysassistant/integration-sdk';
import { CameraTest } from './camera-test.js';
import { Cameras } from './cameras.js';
import { Scenes } from './scenes.js';
import { Store } from './store.js';
import { answer } from './text.js';
import { Tvs } from './tvs.js';
import { WIDGET, Widget } from './widget.js';

const logger = createLogger({ name: 'herald' });

export function createApp(gladys, { dataDirectory = '/data' } = {}) {
  const store = new Store(dataDirectory);
  const tvs = new Tvs(gladys, store);
  const cameras = new Cameras(store);
  const scenes = new Scenes(gladys, tvs, cameras);
  const cameraTest = new CameraTest(tvs, scenes, cameras);
  const widget = new Widget(tvs, scenes);

  const actions = {
    start_pairing: ({ address }) => tvs.startPairing(address),
    finish_pairing: ({ code }) => tvs.finishPairing(code),
    test_notification: async ({ tv }) => {
      await scenes.notify({ tvs: tv, title: 'Gladys', message: 'Herald 👋', icon: 'home' });
      return { en: 'Sent. Look at the TV.', fr: 'Envoyé. Regardez la TV.' };
    },
    unpair_tv: ({ tv }) => tvs.unpair(tv),
    save_camera: (fields) => cameras.save(fields),
    test_camera: (fields) => cameraTest.run(fields),
    remove_camera: (fields) => cameras.remove(fields),
  };
  for (const [key, run] of Object.entries(actions)) {
    gladys.onAction(key, (fields) => answer(() => run(fields ?? {})));
  }
  for (const [key, run] of Object.entries(scenes.actions)) {
    gladys.onSceneAction(key, (fields) => run(fields ?? {}));
  }
  gladys.onWidgetGet(WIDGET, (request) => widget.content(request));
  gladys.onWidgetAction(WIDGET, (key, params, { values }) => widget.run(key, params, values));
  gladys.onScanRequest(() => tvs.publish());
  gladys.onDeviceCreated((device) => tvs.added(device));
  gladys.onSetValue((device, feature, value) => tvs.setValue(device, feature, value));
  gladys.onPoll((device) => tvs.poll(device));
  gladys.on('connected', () =>
    tvs.publish().catch((error) => logger.error('The TVs could not be published', error)),
  );
  gladys.handleShutdown(() => tvs.streams.close());

  return { store, tvs, scenes, cameraTest, actions, start: () => store.load() };
}
