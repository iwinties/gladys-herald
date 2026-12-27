// Wires the SDK to the TVs. index.js runs it, the tests give it a fake Gladys.

import { createLogger } from '@gladysassistant/integration-sdk';
import { CameraTest } from './camera-test.js';
import { Cameras } from './cameras.js';
import { Categories } from './categories.js';
import { License } from './license.js';
import { Power } from './power.js';
import { Scenes } from './scenes.js';
import { Statuses } from './statuses.js';
import { Store } from './store.js';
import { answer } from './text.js';
import { Themes } from './themes.js';
import { Tvs } from './tvs.js';
import { WIDGET, Widget } from './widget.js';

const logger = createLogger({ name: 'herald' });

export function createApp(gladys, { dataDirectory = '/data', lookUpTheme, times } = {}) {
  const store = new Store(dataDirectory);
  const tvs = new Tvs(gladys, store, times);
  const cameras = new Cameras(store);
  const themes = new Themes(tvs, store, lookUpTheme);
  tvs.themes = themes;
  const categories = new Categories(tvs);
  const license = new License(tvs, store);
  tvs.license = license;
  const power = new Power(gladys, tvs, store, times);
  tvs.power = power;
  tvs.statuses = new Statuses(tvs, store);
  const scenes = new Scenes(gladys, tvs, cameras);
  const cameraTest = new CameraTest(tvs, scenes, cameras);
  const widget = new Widget(tvs, scenes, themes);

  const actions = {
    start_pairing: ({ address }) => tvs.startPairing(address),
    finish_pairing: ({ code }) => tvs.finishPairing(code),
    test_notification: async ({ tv }) => {
      const card = { tvs: tv, title: 'Gladys', message: 'Herald 👋', icon: 'home' };
      await scenes.notify(card, { test: true });
      return { en: 'Sent. Look at the TV.', fr: 'Envoyé. Regardez la TV.' };
    },
    unpair_tv: ({ tv }) => tvs.unpair(tv),
    save_camera: (fields) => cameras.save(fields),
    test_camera: (fields) => cameraTest.run(fields),
    remove_camera: (fields) => cameras.remove(fields),
    import_theme: (fields) => themes.import(fields),
    edit_category: (fields) => categories.edit(fields),
    activate_pro: (fields) => license.activate(fields),
  };
  for (const [key, run] of Object.entries(actions)) {
    gladys.onAction(key, (fields) => answer(() => run(fields ?? {})));
  }
  for (const key of Object.keys(scenes.actions)) {
    gladys.onSceneAction(key, (fields) => scenes.run(key, fields ?? {}));
  }
  gladys.onWidgetGet(WIDGET, (request) => widget.content(request));
  gladys.onWidgetAction(WIDGET, (key, params, { values }) => widget.run(key, params, values));
  gladys.onScanRequest(() => tvs.publish());
  gladys.onDeviceCreated((device) => tvs.added(device));
  gladys.onDeviceUpdated((device) => tvs.added(device));
  gladys.onSetValue((device, feature, value) => tvs.setValue(device, feature, value));
  gladys.onMusicGetArtwork((key) => tvs.television.readArtwork(key));
  gladys.onPoll((device) => tvs.poll(device));
  gladys.on('connected', () =>
    tvs.publish().catch((error) => logger.error('The TVs could not be published', error)),
  );
  gladys.handleShutdown(() => {
    power.stop();
    tvs.streams.close();
  });

  return { store, tvs, scenes, themes, license, cameraTest, actions, start: () => store.load() };
}
