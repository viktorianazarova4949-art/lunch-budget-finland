import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const recipeImageHosts = new Set([
  'images.unsplash.com',
  'upload.wikimedia.org',
  'images.pexels.com',
  'cdn.pixabay.com'
]);

export class AccountError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') throw new AccountError('invalid_email');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AccountError('invalid_email');
  }
  return email;
}

export function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 ||
      Buffer.byteLength(value, 'utf8') > 256) {
    throw new AccountError('invalid_password');
  }
  return value;
}

function validateText(value, field, minLength, maxLength) {
  if (typeof value !== 'string') throw new AccountError(`invalid_${field}`);
  const text = value.trim();
  if (text.length < minLength || text.length > maxLength) {
    throw new AccountError(`invalid_${field}`);
  }
  return text;
}

function validateLines(value, field, maxItems, maxLength) {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxItems) {
    throw new AccountError(`invalid_${field}`);
  }
  return value.map((line) => validateText(line, field, 1, maxLength));
}

export function validateRecipe(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AccountError('invalid_recipe');
  }
  const title = validateText(input.title, 'title', 3, 100);
  const description = validateText(input.description, 'description', 5, 500);
  const prepMinutes = Number(input.prepMinutes);
  const servings = Number(input.servings);
  const estimatedCost = input.estimatedCost === undefined || input.estimatedCost === '' || input.estimatedCost === null
    ? null
    : Number(input.estimatedCost);

  if (!Number.isInteger(prepMinutes) || prepMinutes < 1 || prepMinutes > 600) {
    throw new AccountError('invalid_prep_minutes');
  }
  if (!Number.isInteger(servings) || servings < 1 || servings > 50) {
    throw new AccountError('invalid_servings');
  }
  if (estimatedCost !== null && (!Number.isFinite(estimatedCost) || estimatedCost < 0 || estimatedCost > 10000)) {
    throw new AccountError('invalid_estimated_cost');
  }

  let photoUrl = '';
  if (input.photoUrl) {
    if (typeof input.photoUrl !== 'string' || input.photoUrl.length > 1000) {
      throw new AccountError('invalid_photo_url');
    }
    let url;
    try {
      url = new URL(input.photoUrl);
    } catch {
      throw new AccountError('invalid_photo_url');
    }
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !recipeImageHosts.has(url.hostname.toLowerCase())
    ) {
      throw new AccountError('invalid_photo_url');
    }
    photoUrl = url.href;
  }

  return {
    title,
    description,
    prepMinutes,
    servings,
    estimatedCost,
    photoUrl,
    ingredients: validateLines(input.ingredients, 'ingredients', 30, 200),
    instructions: validateLines(input.instructions, 'instructions', 20, 1000),
    consentToPublish: input.consentToPublish === true
  };
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function hashesMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function safeUser(user) {
  return { id: user.id, email: user.email };
}

export function publicRecipe(recipe) {
  return {
    id: recipe.id,
    title: recipe.title,
    description: recipe.description,
    prepMinutes: recipe.prepMinutes,
    servings: recipe.servings,
    estimatedCost: recipe.estimatedCost,
    photoUrl: recipe.photoUrl,
    ingredients: recipe.ingredients,
    instructions: recipe.instructions,
    createdAt: recipe.createdAt
  };
}

export async function loadAccountState(filePath) {
  let contents;
  try {
    contents = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, users: [], sessions: [] };
    throw error;
  }
  let state;
  try {
    state = JSON.parse(contents);
  } catch {
    throw new Error('Account storage contains invalid JSON.');
  }
  if (state?.version !== 1 || !Array.isArray(state.users) || !Array.isArray(state.sessions)) {
    throw new Error('Account storage has an unsupported format.');
  }
  return state;
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const passwordHash = await scrypt(password, salt, 64, SCRYPT_OPTIONS);
  return {
    passwordSalt: salt.toString('hex'),
    passwordHash: passwordHash.toString('hex')
  };
}

export async function verifyPassword(password, passwordSalt, passwordHash) {
  const salt = passwordSalt ? Buffer.from(passwordSalt, 'hex') : DUMMY_SALT;
  const actualHash = await scrypt(password, salt, 64, SCRYPT_OPTIONS);
  const expectedHash = passwordHash || Buffer.alloc(64).toString('hex');
  return Boolean(passwordSalt && passwordHash && hashesMatch(actualHash.toString('hex'), expectedHash));
}

export async function createAccountService({ filePath, dishes = [] }) {
  if (typeof filePath !== 'string' || !filePath) throw new TypeError('filePath is required.');
  const knownDishes = new Map(dishes.map((dish) => [dish.id, dish]));
  let state = await loadAccountState(filePath);
  let writeQueue = Promise.resolve();

  async function persist(nextState) {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(nextState), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryPath, filePath);
    } catch (error) {
      try {
        await unlink(temporaryPath);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
      throw error;
    }
  }

  function updateState(mutator) {
    const operation = writeQueue.then(async () => {
      const nextState = JSON.parse(JSON.stringify(state));
      const result = await mutator(nextState);
      await persist(nextState);
      state = nextState;
      return result;
    });
    writeQueue = operation.catch(() => {});
    return operation;
  }

  function findSession(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    const tokenHash = hashToken(token);
    const session = state.sessions.find((item) => hashesMatch(item.tokenHash, tokenHash));
    if (!session || session.expiresAt <= Date.now()) return null;
    const user = state.users.find((item) => item.id === session.userId);
    return user ? { session, user } : null;
  }

  async function issueSession(userId) {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + SESSION_TTL_MS;
    await updateState((nextState) => {
      const now = Date.now();
      nextState.sessions = nextState.sessions.filter((session) => session.expiresAt > now);
      nextState.sessions.push({ tokenHash, userId, expiresAt });
    });
    return token;
  }

  function savedRecipe(user, recipeId) {
    if (recipeId.startsWith('dish:')) {
      const dish = knownDishes.get(recipeId.slice(5));
      return dish ? {
        id: recipeId,
        type: 'dish',
        title: dish.name,
        description: dish.desc,
        prepMinutes: dish.time,
        servings: 4,
        photoUrl: '',
        ingredients: dish.items,
        instructions: []
      } : null;
    }
    if (recipeId.startsWith('user:')) {
      const recipe = state.users.flatMap((item) => item.recipes)
        .find((item) => item.id === recipeId.slice(5));
      if (!recipe || (recipe.userId !== user.id && !recipe.consentToPublish)) return null;
      return { id: recipeId, type: 'user', ...publicRecipe(recipe) };
    }
    return null;
  }

  return {
    async register(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AccountError('invalid_input');
      }
      const email = normalizeEmail(input.email);
      const password = validatePassword(input.password);
      const { passwordSalt, passwordHash } = await hashPassword(password);
      const user = {
        id: randomUUID(),
        email,
        passwordSalt,
        passwordHash,
        savedRecipeIds: [],
        recipes: [],
        createdAt: new Date().toISOString()
      };
      await updateState((nextState) => {
        if (nextState.users.some((item) => item.email === email)) throw new AccountError('email_exists');
        nextState.users.push(user);
      });
      const token = await issueSession(user.id);
      return { token, user: safeUser(user) };
    },

    async login(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AccountError('invalid_input');
      }
      let email;
      try {
        email = normalizeEmail(input.email);
      } catch {
        email = '';
      }
      const password = typeof input.password === 'string' ? input.password.slice(0, 256) : '';
      const user = state.users.find((item) => item.email === email);
      if (!await verifyPassword(password, user?.passwordSalt, user?.passwordHash)) {
        throw new AccountError('invalid_credentials');
      }
      const token = await issueSession(user.id);
      return { token, user: safeUser(user) };
    },

    getUser(token) {
      const match = findSession(token);
      return match ? safeUser(match.user) : null;
    },

    async logout(token) {
      if (typeof token !== 'string') return;
      const tokenHash = hashToken(token);
      await updateState((nextState) => {
        nextState.sessions = nextState.sessions.filter((session) => !hashesMatch(session.tokenHash, tokenHash));
      });
    },

    getAccount(userId) {
      const user = state.users.find((item) => item.id === userId);
      if (!user) return null;
      return {
        user: safeUser(user),
        savedRecipes: user.savedRecipeIds
          .map((recipeId) => savedRecipe(user, recipeId))
          .filter(Boolean),
        recipes: user.recipes.map((recipe) => ({
          ...publicRecipe(recipe),
          published: recipe.consentToPublish
        }))
      };
    },

    getPublicRecipes() {
      return state.users.flatMap((user) =>
        user.recipes.filter((recipe) => recipe.consentToPublish).map(publicRecipe)
      );
    },

    async saveRecipe(userId, recipeId, saved) {
      if (typeof recipeId !== 'string' || recipeId.length > 100 || typeof saved !== 'boolean') {
        throw new AccountError('invalid_recipe');
      }
      return updateState((nextState) => {
        const user = nextState.users.find((item) => item.id === userId);
        if (!user) throw new AccountError('account_not_found');
        const knownDish = recipeId.startsWith('dish:') && knownDishes.has(recipeId.slice(5));
        const userRecipe = recipeId.startsWith('user:')
          ? nextState.users.flatMap((item) => item.recipes).find((item) => item.id === recipeId.slice(5))
          : null;
        if (!knownDish && (!userRecipe || (userRecipe.userId !== userId && !userRecipe.consentToPublish))) {
          throw new AccountError('recipe_not_found');
        }
        user.savedRecipeIds = saved
          ? [...new Set([...user.savedRecipeIds, recipeId])]
          : user.savedRecipeIds.filter((item) => item !== recipeId);
        return { savedRecipeIds: user.savedRecipeIds };
      });
    },

    async createRecipe(userId, input) {
      const recipe = {
        id: randomUUID(),
        userId,
        ...validateRecipe(input),
        createdAt: new Date().toISOString()
      };
      recipe.consentAt = recipe.consentToPublish ? recipe.createdAt : null;
      await updateState((nextState) => {
        const user = nextState.users.find((item) => item.id === userId);
        if (!user) throw new AccountError('account_not_found');
        if (user.recipes.length >= 100) throw new AccountError('recipe_limit_reached');
        user.recipes.push(recipe);
      });
      return { ...publicRecipe(recipe), published: recipe.consentToPublish };
    },

    async setPublication(userId, recipeId, consentToPublish) {
      if (typeof consentToPublish !== 'boolean') throw new AccountError('invalid_consent');
      return updateState((nextState) => {
        const user = nextState.users.find((item) => item.id === userId);
        const recipe = user?.recipes.find((item) => item.id === recipeId);
        if (!recipe) throw new AccountError('recipe_not_found');
        recipe.consentToPublish = consentToPublish;
        recipe.consentAt = consentToPublish ? new Date().toISOString() : null;
        return { ...publicRecipe(recipe), published: recipe.consentToPublish };
      });
    },

    async deleteRecipe(userId, recipeId) {
      return updateState((nextState) => {
        const owner = nextState.users.find((item) => item.id === userId);
        if (!owner || !owner.recipes.some((item) => item.id === recipeId)) {
          throw new AccountError('recipe_not_found');
        }
        owner.recipes = owner.recipes.filter((item) => item.id !== recipeId);
        for (const user of nextState.users) {
          user.savedRecipeIds = user.savedRecipeIds.filter((id) => id !== `user:${recipeId}`);
        }
      });
    }
  };
}
