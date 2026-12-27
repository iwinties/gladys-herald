import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refused, run, setup } from './helpers/setup.js';

/** The answer of a button of the Configuration tab. */
const press = async (command) => (await run(command)).message;
const edits = (tv) => tv.sent('categories/doorbell').filter(({ method }) => method === 'PUT');

test('the button gives a category its settings on every TV, and tells the result', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  const answer = await press(
    fake.action('edit_category', {
      category: 'doorbell',
      icon: 'bell',
      color: '#E57373',
      duration: '20',
      position: 'bottom_right',
      size: 'large',
      sound: 'chime',
    }),
  );
  for (const tv of tvs) {
    assert.deepEqual(
      edits(tv).map(({ body }) => body),
      [
        {
          style: {
            icon: 'bell',
            accent: '#E57373',
            duration: 20,
            placement: 'bottom_right',
            size: 'large',
            sound: 'chime',
          },
        },
      ],
    );
  }
  const settings = (name) =>
    `${name}, Doorbell: icon Bell, color Red, 20 seconds, position Bottom right, size Large, sound Chime.`;
  assert.equal(answer.en, `Saved. ${settings('TV 1')} ${settings('TV 2')}`);
  assert.equal(
    answer.fr,
    'Enregistré. TV 1, Sonnette : icône Cloche, couleur Rouge, 20 secondes, position En bas à droite, taille Grande, son Carillon.' +
      ' TV 2, Sonnette : icône Cloche, couleur Rouge, 20 secondes, position En bas à droite, taille Grande, son Carillon.',
  );
});

test('an empty field keeps what the TV has, and starting again gives back what Herald ships', async (t) => {
  const { fake, tvs, deviceId } = await setup(t, 2);
  const [tv, other] = tvs;
  tv.categoryStyles.doorbell = { icon: 'bell', accent: '#E57373', size: 'large' };

  const kept = await press(
    fake.action('edit_category', { tv: deviceId(tv), category: 'doorbell', duration: '0' }),
  );
  assert.deepEqual(edits(tv).at(-1).body, { style: { duration: 0 } });
  assert.equal(
    kept.en,
    'Saved. TV 1, Doorbell: icon Bell, color Red, Until it is dismissed, position Top right, size Large, sound None.',
  );
  assert.deepEqual(edits(other), []);

  const fresh = await press(
    fake.action('edit_category', {
      tv: deviceId(tv),
      category: 'doorbell',
      reset: true,
      icon: 'camera',
    }),
  );
  assert.deepEqual(edits(tv).at(-1).body, {
    style: {
      icon: 'camera',
      accent: null,
      duration: null,
      placement: null,
      size: null,
      sound: null,
    },
  });
  assert.equal(
    fresh.en,
    'Saved. TV 1, Doorbell: icon Camera, color Orange, 30 seconds, position Top right, size Medium, sound None.',
  );
});

test('without a change the button tells what the TV has, in the words of the TV where the form has none', async (t) => {
  const { fake, tv } = await setup(t);
  tv.categoryStyles.doorbell = { icon: 'emoji:🚪', accent: '#123456', duration: 45 };
  const answer = await press(fake.action('edit_category', { category: 'doorbell', icon: '' }));
  assert.deepEqual(edits(tv), []);
  assert.equal(
    answer.en,
    'TV 1, Doorbell: icon 🚪, color #123456, 45 seconds, position Top right, size Medium, sound None.',
  );
  assert.match(answer.fr, /^TV 1, Sonnette : icône 🚪, couleur #123456, 45 secondes,/);
});

test('a TV that is off does not keep the others from the change', async (t) => {
  const { fake, tvs } = await setup(t, 2);
  await tvs[1].close();
  const answer = await press(fake.action('edit_category', { category: 'doorbell', size: 'small' }));
  assert.match(
    answer.en,
    /^Saved\. TV 1, Doorbell: .* size Small, .* TV 2: The TV did not answer\./,
  );
  assert.match(answer.fr, /TV 2 : La TV n'a pas répondu\./);
  assert.equal(tvs[0].categoryStyles.doorbell.size, 'small');
});

test('the button says what is missing, and what an older Herald does not know', async (t) => {
  const { fake, tv } = await setup(t);
  const missing = await refused(fake.action('edit_category', { icon: 'bell' }));
  assert.equal(missing.en, 'Choose a category.');
  assert.deepEqual(tv.sent('categories/doorbell'), []);

  // An icon this TV does not have yet.
  const unknown = await refused(
    fake.action('edit_category', { category: 'doorbell', icon: 'megaphone' }),
  );
  assert.match(unknown.en, /does not know this setting\. Update Herald on the TV\./);
  assert.deepEqual(tv.categoryStyles.doorbell ?? {}, {});
});
