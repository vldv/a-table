import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, normalizeRecipeDraft, safeJson, fallbackRecommendations } from '../lib/recipes.js';

test('normalizes accents for French search', () => {
  assert.equal(normalizeText('Très FRAÎCHE'), 'tres fraiche');
});

test('normalizes a structured recipe and drops unnamed ingredients', () => {
  const recipe = normalizeRecipeDraft({
    title: 'Salade fraîche', prepMinutes: '15', moodTags: ['frais', 'frais'],
    ingredients: [{ name: 'Tomates', amount: '2' }, { name: '' }],
    steps: ['Couper les tomates.']
  });
  assert.equal(recipe.prepMinutes, 15);
  assert.equal(recipe.ingredients.length, 1);
  assert.deepEqual(recipe.moodTags, ['frais']);
});

test('extracts JSON from a fenced model response', () => {
  assert.deepEqual(safeJson('```json\n{"ok":true}\n```'), { ok: true });
});

test('fallback chooser favors matching tags and available ingredients', () => {
  const results = fallbackRecommendations([
    { id: 'a', title: 'Salade', moodTags: ['frais', 'léger'], ingredients: [{stockState:'available'}] },
    { id: 'b', title: 'Gratin', moodTags: ['réconfortant'], ingredients: [{stockState:'missing'}] }
  ], 'un truc léger et frais');
  assert.equal(results[0].recipe.id, 'a');
});
