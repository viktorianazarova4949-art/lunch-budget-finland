import test from 'node:test';
import assert from 'node:assert/strict';
import { scaleIngredientQuantities } from '../src/services/recipe-scaling-service.js';

test('scales default four-serving ingredient quantities to the chosen servings', () => {
  const ingredients = ['Rice — 350 g', 'Cream — 2 dl', 'Dill — 1 bunch', 'Salt to taste'];

  assert.deepEqual(scaleIngredientQuantities(ingredients, 2, 'en'), [
    'Rice — 175 g',
    'Cream — 1 dl',
    'Dill — 0.5 bunch',
    'Salt to taste'
  ]);
  assert.deepEqual(scaleIngredientQuantities(ingredients, 8, 'en'), [
    'Rice — 700 g',
    'Cream — 4 dl',
    'Dill — 2 bunch',
    'Salt to taste'
  ]);
});

test('formats fractional quantities for the selected locale and preserves invalid inputs', () => {
  assert.deepEqual(
    scaleIngredientQuantities(['Milk — 1 dl'], 2, 'fi-FI'),
    ['Milk — 0,5 dl']
  );
  assert.deepEqual(scaleIngredientQuantities(['Milk — 1 dl'], 0), ['Milk — 1 dl']);
  assert.deepEqual(scaleIngredientQuantities(null, 2), []);
});
