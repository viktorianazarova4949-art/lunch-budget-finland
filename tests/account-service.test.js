import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccountService } from '../src/services/account-service.js';

const dishes = [{
  id: 'soup',
  name: 'Salmon soup',
  desc: 'A warm lunch',
  time: 35,
  items: ['Salmon', 'Potatoes']
}];

async function createTestService(t) {
  const directory = await mkdtemp(join(tmpdir(), 'lunch-budget-account-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'accounts.json');
  return {
    filePath,
    service: await createAccountService({ filePath, dishes })
  };
}

async function register(service, email = 'cook@example.fi') {
  return service.register({ email, password: 'a-long-passphrase-42' });
}

function recipeInput(overrides = {}) {
  return {
    title: 'Creamy salmon soup',
    description: 'A comforting soup for a cold day.',
    prepMinutes: 35,
    servings: 4,
    estimatedCost: '12.5',
    photoUrl: 'https://images.unsplash.com/soup.jpg',
    ingredients: ['400 g salmon', '700 g potatoes', '2 dl cream'],
    instructions: ['Chop and boil the vegetables.', 'Add salmon and simmer until cooked.'],
    consentToPublish: false,
    ...overrides
  };
}

test('accounts persist salted password hashes and sessions across restarts', async (t) => {
  const { filePath, service } = await createTestService(t);
  const account = await register(service, '  Cook@Example.fi ');
  assert.equal(account.user.email, 'cook@example.fi');
  assert.equal(service.getUser(account.token).id, account.user.id);

  const stored = await readFile(filePath, 'utf8');
  assert.equal(stored.includes('a-long-passphrase-42'), false);

  const restarted = await createAccountService({ filePath, dishes });
  assert.equal(restarted.getUser(account.token).email, 'cook@example.fi');
  const login = await restarted.login({ email: 'COOK@example.fi', password: 'a-long-passphrase-42' });
  assert.equal(login.user.id, account.user.id);
  await restarted.logout(login.token);
  assert.equal(restarted.getUser(login.token), null);
});

test('rejects weak passwords and duplicate email registrations', async (t) => {
  const { service } = await createTestService(t);
  await assert.rejects(
    service.register({ email: 'cook@example.fi', password: 'short' }),
    { code: 'invalid_password' }
  );
  await register(service);
  await assert.rejects(register(service, 'COOK@example.fi'), { code: 'email_exists' });
  await assert.rejects(
    service.login({ email: 'cook@example.fi', password: 'incorrect-password' }),
    { code: 'invalid_credentials' }
  );
});

test('saved recipes include built-in dishes and only accessible user recipes', async (t) => {
  const { service } = await createTestService(t);
  const owner = await register(service, 'owner@example.fi');
  const visitor = await register(service, 'visitor@example.fi');
  await service.saveRecipe(owner.user.id, 'dish:soup', true);
  assert.equal(service.getAccount(owner.user.id).savedRecipes[0].title, 'Salmon soup');

  const privateRecipe = await service.createRecipe(owner.user.id, recipeInput());
  await assert.rejects(
    service.saveRecipe(visitor.user.id, `user:${privateRecipe.id}`, true),
    { code: 'recipe_not_found' }
  );
  const publishedRecipe = await service.createRecipe(owner.user.id, recipeInput({
    consentToPublish: true
  }));
  assert.equal(service.getPublicRecipes().length, 1);
  await service.saveRecipe(visitor.user.id, `user:${publishedRecipe.id}`, true);
  assert.equal(service.getAccount(visitor.user.id).savedRecipes[0].title, 'Creamy salmon soup');
  assert.equal(JSON.stringify(service.getPublicRecipes()).includes('owner@example.fi'), false);

  await service.setPublication(owner.user.id, publishedRecipe.id, false);
  assert.equal(service.getPublicRecipes().length, 0);
  assert.equal(service.getAccount(visitor.user.id).savedRecipes.length, 0);
});

test('validates recipe fields and requires HTTPS for optional photos', async (t) => {
  const { service } = await createTestService(t);
  const owner = await register(service);
  await assert.rejects(
    service.createRecipe(owner.user.id, recipeInput({ photoUrl: 'javascript:alert(1)' })),
    { code: 'invalid_photo_url' }
  );
  await assert.rejects(
    service.createRecipe(owner.user.id, recipeInput({ photoUrl: 'https://example.fi/soup.jpg' })),
    { code: 'invalid_photo_url' }
  );
  await assert.rejects(
    service.createRecipe(owner.user.id, recipeInput({ instructions: [] })),
    { code: 'invalid_instructions' }
  );
});
