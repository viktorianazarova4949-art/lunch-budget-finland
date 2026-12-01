import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  AccountError,
  hashPassword,
  hashToken,
  loadAccountState,
  normalizeEmail,
  publicRecipe,
  safeUser,
  validatePassword,
  validateRecipe,
  verifyPassword
} from './account-service.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const RECIPE_COLUMNS = `
  id::text AS id,
  user_id::text AS "userId",
  title,
  description,
  prep_minutes AS "prepMinutes",
  servings,
  estimated_cost AS "estimatedCost",
  photo_url AS "photoUrl",
  ingredients,
  instructions,
  consent_to_publish AS "consentToPublish",
  consent_at AS "consentAt",
  created_at AS "createdAt"
`;

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_salt text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash char(64) PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS recipes (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title varchar(100) NOT NULL,
    description varchar(500) NOT NULL,
    prep_minutes integer NOT NULL,
    servings integer NOT NULL,
    estimated_cost numeric(7, 2),
    photo_url text NOT NULL DEFAULT '',
    ingredients jsonb NOT NULL,
    instructions jsonb NOT NULL,
    consent_to_publish boolean NOT NULL DEFAULT false,
    consent_at timestamptz,
    created_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recipes_owner_created_idx ON recipes(user_id, created_at);
  CREATE INDEX IF NOT EXISTS recipes_public_created_idx ON recipes(created_at) WHERE consent_to_publish;
  CREATE TABLE IF NOT EXISTS saved_recipes (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipe_id varchar(100) NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, recipe_id)
  );
`;

function mapRecipe(row) {
  return {
    ...row,
    estimatedCost: row.estimatedCost === null ? null : Number(row.estimatedCost),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    consentAt: row.consentAt instanceof Date ? row.consentAt.toISOString() : row.consentAt
  };
}

function builtInRecipe(dish) {
  return {
    id: `dish:${dish.id}`,
    type: 'dish',
    title: dish.name,
    description: dish.desc,
    prepMinutes: dish.time,
    servings: 4,
    photoUrl: '',
    ingredients: dish.items,
    instructions: []
  };
}

async function importLegacyState(pool, filePath) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('lunch-budget-legacy-account-import'))");
    const result = await client.query('SELECT COUNT(*)::integer AS count FROM users');
    if (result.rows[0].count > 0) {
      await client.query('COMMIT');
      return;
    }
    const state = await loadAccountState(filePath);
    if (state.users.length === 0) {
      await client.query('COMMIT');
      return;
    }

    for (const user of state.users) {
      await client.query(
        `INSERT INTO users (id, email, password_salt, password_hash, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.id, user.email, user.passwordSalt, user.passwordHash, user.createdAt]
      );
      for (const recipe of user.recipes) {
        await client.query(
          `INSERT INTO recipes (
             id, user_id, title, description, prep_minutes, servings, estimated_cost,
             photo_url, ingredients, instructions, consent_to_publish, consent_at, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13)`,
          [
            recipe.id,
            user.id,
            recipe.title,
            recipe.description,
            recipe.prepMinutes,
            recipe.servings,
            recipe.estimatedCost,
            recipe.photoUrl,
            JSON.stringify(recipe.ingredients),
            JSON.stringify(recipe.instructions),
            recipe.consentToPublish === true,
            recipe.consentAt,
            recipe.createdAt
          ]
        );
      }
      for (const recipeId of user.savedRecipeIds) {
        await client.query(
          'INSERT INTO saved_recipes (user_id, recipe_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [user.id, recipeId]
        );
      }
    }

    for (const session of state.sessions) {
      await client.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [session.tokenHash, session.userId, new Date(session.expiresAt)]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function createPostgresAccountService({ databaseConfig, legacyFilePath, dishes = [] }) {
  if (!databaseConfig || typeof databaseConfig !== 'object') {
    throw new TypeError('databaseConfig is required.');
  }
  for (const key of ['host', 'database', 'user', 'password']) {
    if (typeof databaseConfig[key] !== 'string' || !databaseConfig[key]) {
      throw new TypeError(`databaseConfig.${key} is required.`);
    }
  }
  if (!Number.isInteger(databaseConfig.port) || databaseConfig.port < 1 || databaseConfig.port > 65535) {
    throw new TypeError('databaseConfig.port must be a valid TCP port.');
  }
  if (typeof legacyFilePath !== 'string' || !legacyFilePath) {
    throw new TypeError('legacyFilePath is required.');
  }

  const knownDishes = new Map(dishes.map((dish) => [dish.id, dish]));
  const pool = new Pool(databaseConfig);
  pool.on('error', (error) => console.error('Unexpected PostgreSQL pool error:', error));

  try {
    await pool.query('SELECT 1');
    await pool.query(schema);
    await importLegacyState(pool, legacyFilePath);
  } catch (error) {
    await pool.end();
    throw error;
  }

  async function issueSession(userId) {
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [hashToken(token), userId, new Date(Date.now() + SESSION_TTL_MS)]
    );
    await pool.query('DELETE FROM sessions WHERE expires_at <= now()');
    return token;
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
        createdAt: new Date().toISOString()
      };

      try {
        await pool.query(
          `INSERT INTO users (id, email, password_salt, password_hash, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [user.id, email, passwordSalt, passwordHash, user.createdAt]
        );
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'users_email_key') {
          throw new AccountError('email_exists');
        }
        throw error;
      }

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
      const result = await pool.query(
        `SELECT id::text AS id, email, password_salt AS "passwordSalt",
                password_hash AS "passwordHash"
         FROM users WHERE email = $1`,
        [email]
      );
      const user = result.rows[0];
      const passwordMatches = await verifyPassword(
        password,
        user?.passwordSalt,
        user?.passwordHash
      );
      if (!user || !passwordMatches) throw new AccountError('invalid_credentials');
      const token = await issueSession(user.id);
      return { token, user: safeUser(user) };
    },

    async getUser(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
      const result = await pool.query(
        `SELECT u.id::text AS id, u.email
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)]
      );
      return result.rows[0] ? safeUser(result.rows[0]) : null;
    },

    async logout(token) {
      if (typeof token !== 'string') return;
      await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
    },

    async getAccount(userId) {
      const userResult = await pool.query(
        'SELECT id::text AS id, email FROM users WHERE id = $1',
        [userId]
      );
      const user = userResult.rows[0];
      if (!user) return null;

      const savedResult = await pool.query(
        'SELECT recipe_id FROM saved_recipes WHERE user_id = $1 ORDER BY saved_at',
        [userId]
      );
      const savedIds = savedResult.rows.map((row) => row.recipe_id);
      const userRecipeIds = savedIds
        .filter((id) => id.startsWith('user:'))
        .map((id) => id.slice(5))
        .filter((id) => UUID_PATTERN.test(id));
      const savedUserRecipes = userRecipeIds.length === 0
        ? []
        : (await pool.query(
          `SELECT ${RECIPE_COLUMNS} FROM recipes
           WHERE id = ANY($1::uuid[]) AND (user_id = $2 OR consent_to_publish = true)`,
          [userRecipeIds, userId]
        )).rows.map(mapRecipe);
      const userRecipesById = new Map(savedUserRecipes.map((recipe) => [recipe.id, recipe]));
      const savedRecipes = savedIds.map((id) => {
        if (id.startsWith('dish:')) {
          const dish = knownDishes.get(id.slice(5));
          return dish ? builtInRecipe(dish) : null;
        }
        if (id.startsWith('user:')) {
          const recipe = userRecipesById.get(id.slice(5));
          return recipe ? { id, type: 'user', ...publicRecipe(recipe) } : null;
        }
        return null;
      }).filter(Boolean);

      const recipesResult = await pool.query(
        `SELECT ${RECIPE_COLUMNS} FROM recipes WHERE user_id = $1 ORDER BY created_at`,
        [userId]
      );
      const recipes = recipesResult.rows.map(mapRecipe).map((recipe) => ({
        ...publicRecipe(recipe),
        published: recipe.consentToPublish
      }));

      return { user: safeUser(user), savedRecipes, recipes };
    },

    async getPublicRecipes() {
      const result = await pool.query(
        `SELECT ${RECIPE_COLUMNS} FROM recipes
         WHERE consent_to_publish = true ORDER BY created_at`
      );
      return result.rows.map(mapRecipe).map(publicRecipe);
    },

    async saveRecipe(userId, recipeId, saved) {
      if (typeof recipeId !== 'string' || recipeId.length > 100 || typeof saved !== 'boolean') {
        throw new AccountError('invalid_recipe');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const userResult = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
        if (!userResult.rows[0]) throw new AccountError('account_not_found');

        const knownDish = recipeId.startsWith('dish:') && knownDishes.has(recipeId.slice(5));
        if (recipeId.startsWith('user:')) {
          const recipeIdValue = recipeId.slice(5);
          if (!UUID_PATTERN.test(recipeIdValue)) throw new AccountError('recipe_not_found');
          const recipeResult = await client.query(
            `SELECT user_id::text AS "userId", consent_to_publish AS "consentToPublish"
             FROM recipes WHERE id = $1 FOR SHARE`,
            [recipeIdValue]
          );
          const recipe = recipeResult.rows[0];
          if (!recipe || (recipe.userId !== userId && !recipe.consentToPublish)) {
            throw new AccountError('recipe_not_found');
          }
        } else if (!knownDish) {
          throw new AccountError('recipe_not_found');
        }

        if (saved) {
          await client.query(
            `INSERT INTO saved_recipes (user_id, recipe_id) VALUES ($1, $2)
             ON CONFLICT (user_id, recipe_id) DO NOTHING`,
            [userId, recipeId]
          );
        } else {
          await client.query(
            'DELETE FROM saved_recipes WHERE user_id = $1 AND recipe_id = $2',
            [userId, recipeId]
          );
        }
        const result = await client.query(
          'SELECT recipe_id FROM saved_recipes WHERE user_id = $1 ORDER BY saved_at',
          [userId]
        );
        await client.query('COMMIT');
        return { savedRecipeIds: result.rows.map((row) => row.recipe_id) };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async createRecipe(userId, input) {
      const recipe = {
        id: randomUUID(),
        userId,
        ...validateRecipe(input),
        createdAt: new Date().toISOString()
      };
      recipe.consentAt = recipe.consentToPublish ? recipe.createdAt : null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const userResult = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
        if (!userResult.rows[0]) throw new AccountError('account_not_found');
        const countResult = await client.query(
          'SELECT COUNT(*)::integer AS count FROM recipes WHERE user_id = $1',
          [userId]
        );
        if (countResult.rows[0].count >= 100) throw new AccountError('recipe_limit_reached');
        const result = await client.query(
          `INSERT INTO recipes (
             id, user_id, title, description, prep_minutes, servings, estimated_cost,
             photo_url, ingredients, instructions, consent_to_publish, consent_at, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13)
           RETURNING ${RECIPE_COLUMNS}`,
          [
            recipe.id,
            recipe.userId,
            recipe.title,
            recipe.description,
            recipe.prepMinutes,
            recipe.servings,
            recipe.estimatedCost,
            recipe.photoUrl,
            JSON.stringify(recipe.ingredients),
            JSON.stringify(recipe.instructions),
            recipe.consentToPublish,
            recipe.consentAt,
            recipe.createdAt
          ]
        );
        await client.query('COMMIT');
        const created = mapRecipe(result.rows[0]);
        return { ...publicRecipe(created), published: created.consentToPublish };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async setPublication(userId, recipeId, consentToPublish) {
      if (typeof consentToPublish !== 'boolean') throw new AccountError('invalid_consent');
      if (!UUID_PATTERN.test(recipeId)) throw new AccountError('recipe_not_found');
      const result = await pool.query(
        `UPDATE recipes
         SET consent_to_publish = $3, consent_at = $4
         WHERE id = $1 AND user_id = $2
         RETURNING ${RECIPE_COLUMNS}`,
        [recipeId, userId, consentToPublish, consentToPublish ? new Date() : null]
      );
      const recipe = result.rows[0] ? mapRecipe(result.rows[0]) : null;
      if (!recipe) throw new AccountError('recipe_not_found');
      return { ...publicRecipe(recipe), published: recipe.consentToPublish };
    },

    async deleteRecipe(userId, recipeId) {
      if (!UUID_PATTERN.test(recipeId)) throw new AccountError('recipe_not_found');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          'DELETE FROM recipes WHERE id = $1 AND user_id = $2 RETURNING id::text AS id',
          [recipeId, userId]
        );
        if (!result.rows[0]) throw new AccountError('recipe_not_found');
        await client.query(
          'DELETE FROM saved_recipes WHERE recipe_id = $1',
          [`user:${recipeId}`]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    async close() {
      await pool.end();
    }
  };
}
