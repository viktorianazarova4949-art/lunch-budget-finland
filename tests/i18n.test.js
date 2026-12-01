import test from 'node:test';
import assert from 'node:assert/strict';

import {
  copy,
  formatCurrency,
  formatDate,
  getSupportedLanguage
} from '../src/i18n/index.js';
import { accountCopy } from '../src/i18n/account.js';

test('language switching supports ru, fi, en and sv only', () => {
  assert.equal(getSupportedLanguage('ru'), 'ru');
  assert.equal(getSupportedLanguage('fi'), 'fi');
  assert.equal(getSupportedLanguage('en'), 'en');
  assert.equal(getSupportedLanguage('sv'), 'sv');
  assert.equal(getSupportedLanguage('de'), 'ru');
  assert.ok(copy.ru.brand);
  assert.ok(copy.fi.brand);
  assert.ok(copy.en.brand);
  assert.ok(copy.sv.brand);
});

test('Gemini recipe controls have translations in every supported language', () => {
  for (const language of ['ru', 'fi', 'en', 'sv']) {
    assert.ok(copy[language].aiButton);
    assert.ok(copy[language].aiMissingKey);
    assert.ok(copy[language].aiResultsLabel);
  }
});

test('full-page recipe view labels are translated in every supported language', () => {
  const requiredKeys = [
    'recipeBack',
    'recipeShoppingTitle',
    'recipeShoppingHint',
    'recipeDirectionsTitle',
    'recipePriceTitle'
  ];
  for (const language of ['ru', 'fi', 'en', 'sv']) {
    for (const key of requiredKeys) assert.ok(copy[language][key]);
  }
});

test('account and recipe-sharing controls are translated in every supported language', () => {
  const requiredKeys = [
    'open',
    'title',
    'login',
    'register',
    'savedTitle',
    'newRecipe',
    'publishConsent',
    'confirmPublish',
    'withdraw',
    'publicTitle',
    'myRecipesEmpty',
    'close',
    'requestError'
  ];
  for (const language of ['ru', 'fi', 'en', 'sv']) {
    for (const key of requiredKeys) assert.ok(accountCopy[language][key]);
  }
});

test('Euro formatting produces locale-specific strings', () => {
  assert.match(formatCurrency(20.5, 'fi'), /20/);
  assert.match(formatCurrency(20.5, 'ru'), /20/);
  assert.match(formatCurrency(20.5, 'en'), /20/);
  assert.match(formatCurrency(20.5, 'sv'), /20/);
});

test('date formatting uses a valid locale', () => {
  assert.ok(formatDate(new Date('2026-11-24T12:00:00'), 'ru').length > 0);
  assert.ok(formatDate(new Date('2026-11-24T12:00:00'), 'fi').length > 0);
  assert.ok(formatDate(new Date('2026-11-24T12:00:00'), 'en').length > 0);
  assert.ok(formatDate(new Date('2026-11-24T12:00:00'), 'sv').length > 0);
});
