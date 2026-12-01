import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const root = fileURLToPath(new URL('../', import.meta.url));

test('direct HTTPS requires both certificate and private-key paths', async () => {
  const env = {
    ...process.env,
    HTTPS_CERT_PATH: 'certificate.pem',
    HTTPS_KEY_PATH: '',
    PORT: '4173',
    NODE_ENV: 'test'
  };
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env,
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exit = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(exit.code, 1);
  assert.match(stderr, /HTTPS_CERT_PATH and HTTPS_KEY_PATH must be set together/);
});

async function reservePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForServer(baseUrl, child, readErrors) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited early: ${readErrors()}`);
    try {
      const response = await fetch(`${baseUrl}/api/public-recipes`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Server did not start: ${readErrors()}`);
}

test('account API protects private data and publishes only with consent', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lunch-budget-api-'));
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      HTTPS_CERT_PATH: '',
      HTTPS_KEY_PATH: '',
      ACCOUNT_STORE_PATH: join(directory, 'private', 'accounts.json')
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const readErrors = () => errors;

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit').catch(() => {});
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child, readErrors);
  const headers = { origin: baseUrl, 'content-type': 'application/json' };
  const unauthorized = await fetch(`${baseUrl}/api/account`);
  assert.equal(unauthorized.status, 200);
  assert.deepEqual(await unauthorized.json(), { authenticated: false });

  const rejectedOrigin = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { ...headers, origin: 'https://other.example' },
    body: JSON.stringify({ email: 'owner@example.fi', password: 'a-long-passphrase-42' })
  });
  assert.equal(rejectedOrigin.status, 403);

  const registration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: 'owner@example.fi', password: 'a-long-passphrase-42' })
  });
  assert.equal(registration.status, 201);
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  assert.match(registration.headers.get('set-cookie'), /HttpOnly/);
  assert.match(registration.headers.get('set-cookie'), /SameSite=Lax/);
  assert.equal((await registration.json()).user.email, 'owner@example.fi');

  const privateRecipeInput = {
    title: 'Private soup recipe',
    description: 'A soup that is still private.',
    prepMinutes: 25,
    servings: 3,
    estimatedCost: null,
    photoUrl: '',
    ingredients: ['Potatoes', 'Cream'],
    instructions: ['Boil the potatoes.', 'Add cream.'],
    consentToPublish: false
  };
  const privateRecipeResponse = await fetch(`${baseUrl}/api/account/recipes`, {
    method: 'POST',
    headers: { ...headers, cookie },
    body: JSON.stringify(privateRecipeInput)
  });
  assert.equal(privateRecipeResponse.status, 201);
  const privateRecipe = (await privateRecipeResponse.json()).recipe;
  assert.equal(privateRecipe.published, false);
  assert.equal((await (await fetch(`${baseUrl}/api/public-recipes`)).json()).recipes.length, 0);

  const saved = await fetch(`${baseUrl}/api/account/saved-recipes`, {
    method: 'POST',
    headers: { ...headers, cookie },
    body: JSON.stringify({ recipeId: 'dish:soup', saved: true })
  });
  assert.equal(saved.status, 200);
  const account = await (await fetch(`${baseUrl}/api/account`, { headers: { cookie } })).json();
  assert.equal(account.savedRecipes[0].title, 'Лососевый суп по-фински');

  const publicRecipeResponse = await fetch(`${baseUrl}/api/account/recipes`, {
    method: 'POST',
    headers: { ...headers, cookie },
    body: JSON.stringify({ ...privateRecipeInput, title: 'Shared soup', consentToPublish: true })
  });
  assert.equal(publicRecipeResponse.status, 201);
  const publicRecipe = (await publicRecipeResponse.json()).recipe;
  assert.equal(publicRecipe.published, true);
  const publicListResponse = await fetch(`${baseUrl}/api/public-recipes`);
  const publicList = await publicListResponse.json();
  assert.equal(publicList.recipes.length, 1);
  assert.equal(publicListResponse.headers.get('cache-control'), 'no-store');
  assert.equal(JSON.stringify(publicList).includes('owner@example.fi'), false);

  const privateStorageResponse = await fetch(`${baseUrl}/.data/accounts.json`);
  assert.equal(privateStorageResponse.status, 404);

  const withdrawal = await fetch(`${baseUrl}/api/account/recipes/${publicRecipe.id}/publication`, {
    method: 'PATCH',
    headers: { ...headers, cookie },
    body: JSON.stringify({ consentToPublish: false })
  });
  assert.equal(withdrawal.status, 200);
  assert.equal((await (await fetch(`${baseUrl}/api/public-recipes`)).json()).recipes.length, 0);

  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { ...headers, cookie },
    body: '{}'
  });
  assert.equal(logout.status, 200);
  const loggedOut = await fetch(`${baseUrl}/api/account`, { headers: { cookie } });
  assert.equal(loggedOut.status, 200);
  assert.deepEqual(await loggedOut.json(), { authenticated: false });
});
