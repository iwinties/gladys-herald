import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));

// What Gladys itself calls its triggers, actions, options and widgets, in 5.3.8.
const OF_GLADYS = {
  en: [
    'Device state change',
    'Scheduled trigger',
    'Set device value',
    'Get device value',
    'Condition on variables',
    'Wait',
    'Turn Off the Lights',
    'Toggle the Lights',
    'Toggle the Switches',
    'Execute only when threshold is passed',
    'Start the scene on any state change',
    'Add a parallel action',
    'Start',
    'Scene',
  ],
  fr: [
    "Changement d'état de l'appareil",
    'Déclenchement programmé',
    'Contrôler un appareil',
    'Récupérer le dernier état',
    'Condition sur variables',
    'Attendre',
    'Eteindre les lumières',
    'Inverser les lumières',
    'Inverser les prises',
    'Exécuter seulement lorsque le seuil est passé',
    "Démarrer la scène à chaque changement d'état",
    'Ajouter une action en parallèle',
    'Démarrer',
    'Scène',
  ],
};
// The controls of the TV device have one name for all languages: see features.js.
const CONTROLS = ['Title', 'Artist', 'App'];
const GUIDES = [
  { lang: 'en', chapter: 'Recipes', count: 9 },
  { lang: 'fr', chapter: 'Recettes', count: 9 },
].map((guide) => ({ ...guide, text: read(`docs/${guide.lang}.md`) }));

const steps = [...manifest.scene_actions, ...manifest.scene_triggers];
const chapterOf = ({ text, chapter }) => text.split(`\n## ${chapter}\n`)[1].split('\n## ')[0];

/** The steps of a recipe that Herald brings: `{ step, fields: [[name, value]] }`. */
function heraldSteps(recipe, lang) {
  const found = [];
  let step;
  for (const line of recipe.split('\n')) {
    const [, name] = line.match(/^\d\. \S+ \*\*(.+?)\*\*/) ?? [];
    const [, field, value] = line.match(/^ {3}- \*\*(.+?)\*\* ?: (.+)$/) ?? [];
    if (/^\d\. /.test(line)) {
      step = steps.find(({ label }) => label[lang] === name);
      if (step) found.push({ step, fields: [] });
    } else if (field) {
      assert.ok(step, `"${field}" belongs to a step of Herald`);
      found.at(-1).fields.push([field, value]);
    }
  }
  return found;
}

for (const guide of GUIDES) {
  const { lang, text, count } = guide;

  test(`the recipes only name what exists (${lang})`, () => {
    const known = new Set([...OF_GLADYS[lang], ...CONTROLS]);
    JSON.stringify(manifest, (key, value) => {
      if (key === 'label') known.add(value[lang]);
      return value;
    });
    // A name can continue on the next line.
    const names = [...chapterOf(guide).matchAll(/\*\*([^*]+)\*\*/g)];
    for (const [, name] of names) assert.ok(known.has(name.replace(/\s+/g, ' ')), name);
  });

  test(`the recipes fill in fields that their step has (${lang})`, () => {
    const recipes = chapterOf(guide).split('\n### ').slice(1);
    assert.equal(recipes.length, count);
    for (const recipe of recipes) {
      for (const { step, fields } of heraldSteps(recipe, lang)) {
        const where = `${recipe.split('\n')[0]}: ${step.key}`;
        const filled = fields.map(([name, value]) => {
          const field = step.fields.find(({ label }) => label[lang] === name);
          assert.ok(field, `${where} has no "${name}"`);
          const choice = value.match(/^\*\*(.+)\*\*$/)?.[1];
          const typed = value.match(/^`(.+)`$/)?.[1];
          if (field.options) {
            const labels = field.options.map(({ label }) => label[lang]);
            assert.ok(labels.includes(choice), `${where}, ${name}: ${value}`);
          } else if (field.type === 'number') {
            const inside = Number(typed) >= field.min && Number(typed) <= field.max;
            assert.ok(inside, `${where}, ${name}: ${value}`);
          } else if (field.type === 'string') {
            assert.ok(typed, `${where}, ${name}: ${value}`);
          }
          return field.key;
        });
        for (const { key, required } of step.fields) {
          assert.ok(!required || filled.includes(key), `${where} needs ${key}`);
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
