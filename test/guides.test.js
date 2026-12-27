import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { added, run, until } from './helpers/setup.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));

// What Gladys itself calls its triggers, actions, options and widgets, in 5.3.8. Both languages
// have them in the same order.
const TRIGGERS = {
  en: ['Device state change', 'Scheduled trigger'],
  fr: ["Changement d'état de l'appareil", 'Déclenchement programmé'],
};
const ACTIONS = {
  en: [
    'Set device value',
    'Get device value',
    'Condition on variables',
    'Wait',
    'Turn On the Lights',
    'Turn Off the Lights',
    'Toggle the Lights',
    'Toggle the Switches',
  ],
  fr: [
    'Contrôler un appareil',
    'Récupérer le dernier état',
    'Condition sur variables',
    'Attendre',
    'Allumer les lumières',
    'Eteindre les lumières',
    'Inverser les lumières',
    'Inverser les prises',
  ],
};
const READS = 1;
const PARALLEL = { en: 'Add a parallel action', fr: 'Ajouter une action en parallèle' };
const OTHERS = {
  en: [
    'Execute only when threshold is passed',
    'Start the scene on any state change',
    PARALLEL.en,
    'Playing',
    'Start',
    'Scene',
  ],
  fr: [
    'Exécuter seulement lorsque le seuil est passé',
    "Démarrer la scène à chaque changement d'état",
    PARALLEL.fr,
    'En lecture',
    'Démarrer',
    'Scène',
  ],
};
// The controls of the TV device have one name for all languages: see features.js.
const CONTROLS = ['Title', 'Artist', 'App', 'Playback'];
const WORDS = { en: ['Trigger', 'Action'], fr: ['Déclencheur', 'Action'] };
const GUIDES = [
  { lang: 'en', chapter: 'Recipes', count: 9 },
  { lang: 'fr', chapter: 'Recettes', count: 9 },
].map((guide) => ({ ...guide, text: read(`docs/${guide.lang}.md`) }));

const chapterOf = ({ text, chapter }) => text.split(`\n## ${chapter}\n`)[1].split('\n## ')[0];

/** A value of a recipe: `{ choice }` of a list, `{ typed }` text, or words such as "one TV". */
const readValue = (value) => ({
  choice: value.match(/^\*\*(.+)\*\*$/)?.[1],
  typed: value.match(/^`(.+)`$/)?.[1],
});

/** The variables in a text: `[{ all, group, index }]`, for the action that Gladys reads there. */
const variablesOf = (typed) =>
  [...(typed ?? '').matchAll(/\{\{(?:(\d+)\.(\d+)\.last_value(?:_string)?)?.*?\}\}/g)].map(
    ([all, group, index]) => ({ all, group: Number(group), index: Number(index) }),
  );

/**
 * The scenes of a recipe: lists of `{ step, own, beside, fields: [{ field, choice, typed }] }`.
 * `beside` counts the actions added in parallel to that one.
 */
function scenesOf(recipe, lang) {
  const scenes = [];
  // A step can continue on the next line.
  for (const line of recipe.replace(/\n {3}(?=[^\s-])/g, ' ').split('\n')) {
    if (/^\d+\. /.test(line)) {
      const [, number, word, name] = line.match(/^(\d+)\. (\S+) \*\*(.+?)\*\*/) ?? [];
      const kind = WORDS[lang].indexOf(word);
      assert.ok(kind >= 0, `"${line}" is no step`);
      const herald = [manifest.scene_triggers, manifest.scene_actions][kind];
      const step = herald.find(({ label }) => label[lang] === name);
      const own = step ? undefined : [TRIGGERS, ACTIONS][kind][lang].indexOf(name);
      assert.ok(step || own >= 0, `no ${word} is named "${name}"`);
      if (number === '1') scenes.push([]);
      const beside = line.split(PARALLEL[lang]).length - 1;
      scenes.at(-1).push({ kind, step, own, beside, fields: [] });
    } else if (/^ {3}- /.test(line)) {
      const [, name, value] = line.match(/^ {3}- \*\*(.+?)\*\* ?: (.+)$/) ?? [];
      const { step, fields } = scenes.at(-1).at(-1);
      const field = step?.fields.find(({ label }) => label[lang] === name);
      assert.ok(field, `no "${line.trim()}" in ${step?.key}`);
      fields.push({ field, value, ...readValue(value) });
    }
  }
  return scenes;
}

const recipesOf = (guide) =>
  chapterOf(guide)
    .split('\n### ')
    .slice(1)
    .map((recipe) => ({
      title: recipe.split('\n')[0],
      scenes: scenesOf(recipe, guide.lang),
    }));

/** What a field of a recipe gives its action, with `read(variable)` in place of a variable. */
function given({ field, choice, typed }, lang, read) {
  if (choice) return field.options.find(({ label }) => label[lang] === choice).value;
  if (field.type === 'number') return Number(typed);
  return typed?.replace(/\{\{.+?\}\}/g, read);
}

for (const guide of GUIDES) {
  const { lang, text, count } = guide;

  test(`the recipes only name what exists (${lang})`, () => {
    const known = new Set([...TRIGGERS[lang], ...ACTIONS[lang], ...OTHERS[lang], ...CONTROLS]);
    JSON.stringify(manifest, (key, value) => {
      if (key === 'label') known.add(value[lang]);
      return value;
    });
    // A name can continue on the next line.
    const names = [...chapterOf(guide).matchAll(/\*\*([^*]+)\*\*/g)];
    for (const [, name] of names) assert.ok(known.has(name.replace(/\s+/g, ' ')), name);
  });

  test(`the recipes fill in their steps with what these take (${lang})`, () => {
    const recipes = recipesOf(guide);
    assert.equal(recipes.length, count);
    for (const { title, scenes } of recipes) {
      const actions = scenes.flatMap((scene) => scene.filter(({ kind }) => kind === 1));
      for (const scene of scenes) {
        for (const { step, fields } of scene.filter((it) => it.step)) {
          const where = `${title}: ${step.key}`;
          for (const { field, value, choice, typed } of fields) {
            if (field.options) {
              const labels = field.options.map(({ label }) => label[lang]);
              assert.ok(labels.includes(choice), `${where}, ${field.key}: ${value}`);
            } else if (field.type === 'number') {
              const inside = Number(typed) >= field.min && Number(typed) <= field.max;
              assert.ok(inside, `${where}, ${field.key}: ${value}`);
            } else if (field.type === 'string') {
              assert.ok(typed, `${where}, ${field.key}: ${value}`);
            }
          }
          for (const { key, required } of step.fields) {
            assert.ok(
              !required || fields.some(({ field }) => field.key === key),
              `${where} needs ${key}`,
            );
          }
          // What a trigger waits for is what another scene of the recipe shows.
          const waited = { button_pressed: 'button', status_pressed: 'name' }[step.key];
          const shown = actions.flatMap((it) => it.fields).map(({ typed }) => typed);
          const [asked] = fields.filter(({ field }) => field.key === waited);
          assert.ok(!waited || shown.includes(asked?.typed), `${where}, ${waited}`);
        }
      }
    }
  });

  test(`the recipes work on a TV, also with variables that are empty (${lang})`, async (t) => {
    const { fake, tv } = await added(t, 'android');
    for (const { title, scenes } of recipesOf(guide)) {
      for (const scene of scenes) {
        // A trigger has no number of its own in a variable.
        const actions = scene.filter(({ kind }) => kind === 1);
        for (const [index, { step, fields }] of actions.entries()) {
          if (!step) continue;
          const variables = fields.flatMap(({ typed }) => variablesOf(typed));
          for (const { all, group, index: place } of variables) {
            const read = group < index && actions[group].own === READS;
            assert.ok(read && place <= actions[group].beside, `${title}: ${all}`);
          }
          // Each of them can be empty, also in a scene that checked something else before.
          const names = variables.map(({ all }) => all);
          for (const empty of [[], ...names.map((name) => [name]), names]) {
            const values = Object.fromEntries(
              fields.map((it) => [
                it.field.key,
                given(it, lang, (name) => (empty.includes(name) ? '' : '1')),
              ]),
            );
            delete values.tvs;
            if (values.camera) {
              const camera = { name: values.camera, address: 'rtsp://192.0.2.1/a' };
              await run(fake.action('save_camera', camera));
            }
            tv.cards.clear();
            const done = fake.sceneAction(step.key, values);
            if (step.key === 'ask') {
              await until(() => tv.cards.size, 'the question');
              tv.press('button_1');
            }
            const { success, error } = await done;
            assert.ok(success, `${title}, ${step.key} without "${empty}": ${error}`);
          }
        }
      }
    }
  });

  test(`the links of the guide lead somewhere (${lang})`, () => {
    const anchors = [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .replaceAll(' ', '-'),
    );
    for (const [, anchor] of text.matchAll(/\]\(#([^)]+)\)/g)) {
      assert.ok(anchors.includes(anchor), anchor);
    }
  });
}

test('both guides build the same scenes', () => {
  const [en, fr] = GUIDES.map((guide) =>
    recipesOf(guide).map(({ scenes }) =>
      scenes.map((scene) =>
        scene.map(({ kind, step, own, fields }) => ({
          kind,
          step: step?.key ?? own,
          fields: fields.map((it) => [
            it.field.key,
            // Words differ, but not what is chosen, counted or read from another step.
            it.choice || it.field.type === 'number'
              ? given(it, guide.lang)
              : [typeof it.typed, ...variablesOf(it.typed).map(({ all }) => all)],
          ]),
        })),
      ),
    ),
  );
  assert.deepEqual(fr, en);
});
