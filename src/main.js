import { dishes } from './data/dishes.js';
import { dishPhotos, dishPhotoCredits } from './data/photos.js';
import { recipeInstructions } from './data/recipe-instructions.js';
import { names, storeLinks } from './data/stores.js';
import {
  copy,
  mealCopy,
  formatCurrency,
  formatDate,
  getLocale,
  getSupportedLanguage
} from './i18n/index.js';
import {
  findCheapestStore,
  filterDishes,
  sortDishesByBudget
} from './services/calculation-service.js';
import { getDemoDishPrices } from './services/price-service.js';
import { scaleIngredientQuantities } from './services/recipe-scaling-service.js';
import { loadSettings, saveSettings } from './services/storage-service.js';
import { accountCopy } from './i18n/account.js';

const savedSettings=loadSettings();
let filter=savedSettings.filter;
let lang=getSupportedLanguage(savedSettings.language);
let accountState = null;
let authMode = 'login';
let communityRecipes = [];
const accountText = () => accountCopy[lang];
const fmt=(amount)=>formatCurrency(amount,lang);
function personLabel(count) {
  return lang === 'en'
    ? (count === 1 ? 'person' : 'people')
    : lang === 'sv'
      ? (count === 1 ? 'person' : 'personer')
      : lang === 'fi'
        ? (count === 1 ? 'henkilö' : 'henkilöä')
        : (count === 1 ? 'человек' : count % 10 >= 2 && count % 10 <= 4 && !(count % 100 >= 12 && count % 100 <= 14) ? 'человека' : 'человек');
}
function applyLanguage(){const t=copy[lang];document.documentElement.lang=lang;document.title=t.title;document.querySelector('.brand').innerHTML='<span class="mark">🍲</span> '+t.brand;document.querySelector('#recipeDialogBrand').textContent='🍲 '+t.brand;document.querySelector('#recipeBackLabel').textContent=t.recipeBack;document.querySelector('.eyebrow').textContent=t.eyebrow;document.querySelector('.hero h1').innerHTML=t.hero;document.querySelector('.hero p').textContent=t.intro;document.querySelector('.badge').textContent=t.compare;document.querySelector('.controls h2').textContent=t.plan;document.querySelector('label[for="budget"]').textContent=t.budget;document.querySelector('label[for="people"]').textContent=t.people;document.querySelector('[data-filter="all"]').textContent=t.all;document.querySelector('[data-filter="vegetarian"]').textContent=t.veg;document.querySelector('[data-filter="quick"]').textContent=t.quick;document.querySelector('.stores-box h2').textContent=t.stores;document.querySelector('[value="prisma"]~.store-label .store-note').textContent=t.prismaNote;document.querySelector('[value="citymarket"]~.store-label .store-note').textContent=t.kNote;document.querySelector('[value="lidl"]~.store-label .store-note').textContent=t.lidlNote;document.querySelector('.section-head h2').textContent=t.cook;const notice=document.querySelector('.notice div');notice.innerHTML='<strong>'+t.warningTitle+'</strong> '+t.warning;const foot=document.querySelector('.foot');foot.children[0].textContent=t.footer;const links=foot.querySelectorAll('a');links[0].textContent=t.sLink;links[1].textContent=t.kLink;links[2].textContent=t.lLink;document.querySelector('#language').value=lang;document.querySelector('#today').textContent=formatDate(new Date(),lang);render()}

function applyGeminiLanguage() {
  const t = copy[lang];
  document.querySelector('#aiIdeas').textContent = `✨ ${t.aiButton}`;
  document.querySelector('#aiNote').textContent = t.aiNote;
  document.querySelector('#aiStatus').textContent = '';
  const results = document.querySelector('#aiResults');
  results.setAttribute('aria-label', t.aiResultsLabel);
  results.replaceChildren();
}

function renderSeasonalRecipes(recipes) {
  const t = copy[lang];
  const root = document.querySelector('#aiResults');
  root.replaceChildren();

  recipes.forEach((recipe) => {
    const card = document.createElement('article');
    card.className = 'ai-recipe';

    const title = document.createElement('h3');
    title.textContent = recipe.title;
    card.append(title);

    const description = document.createElement('p');
    description.textContent = recipe.description;
    card.append(description);

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `◷ ${recipe.prepMinutes} ${t.minute}`;
    card.append(meta);

    const ingredientsHeading = document.createElement('h4');
    ingredientsHeading.textContent = t.aiIngredients;
    card.append(ingredientsHeading);

    const ingredients = document.createElement('ul');
    recipe.ingredients.forEach((ingredient) => {
      const item = document.createElement('li');
      item.textContent = ingredient;
      ingredients.append(item);
    });
    card.append(ingredients);
    root.append(card);
  });
}

async function accountApi(path, options = {}) {
  const request = {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : {}
  };
  if (options.body) request.body = JSON.stringify(options.body);
  const response = await fetch(path, request);
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    if (response.ok) throw new Error('invalid_response');
  }
  if (!response.ok) throw new Error(payload.errorCode || 'request_failed');
  return payload;
}

function accountErrorMessage(error) {
  const keys = {
    email_exists: 'emailExists',
    invalid_credentials: 'authError',
    invalid_email: 'invalidEmail',
    invalid_password: 'invalidPassword',
    too_many_attempts: 'tooManyAttempts',
    invalid_recipe: 'recipeError',
    invalid_title: 'recipeError',
    invalid_description: 'recipeError',
    invalid_prep_minutes: 'recipeError',
    invalid_servings: 'recipeError',
    invalid_estimated_cost: 'recipeError',
    invalid_photo_url: 'recipeError',
    invalid_ingredients: 'recipeError',
    invalid_instructions: 'recipeError'
  };
  return accountText()[keys[error.message]] || accountText().requestError;
}

function showAccount(mode = null) {
  document.querySelector('#accountPanel').hidden = false;
  if (mode) setAuthMode(mode);
  document.querySelector('#accountPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setAuthMode(mode) {
  authMode = mode;
  const t = accountText();
  const isLogin = mode === 'login';
  document.querySelector('#loginMode').classList.toggle('active', isLogin);
  document.querySelector('#registerMode').classList.toggle('active', !isLogin);
  document.querySelector('#authSubmit').textContent = isLogin ? t.login : t.register;
  document.querySelector('#accountPassword').autocomplete = isLogin ? 'current-password' : 'new-password';
  document.querySelector('#authStatus').textContent = '';
}

function renderAccountLanguage() {
  const t = accountText();
  document.querySelector('#accountToggle').textContent = accountState?.user.email || t.open;
  document.querySelector('#accountPanelTitle').textContent = t.title;
  document.querySelector('#accountPanelIntro').textContent = t.intro;
  document.querySelector('#loginMode').textContent = t.login;
  document.querySelector('#registerMode').textContent = t.register;
  document.querySelector('#accountEmailLabel').textContent = t.email;
  document.querySelector('#accountPasswordLabel').textContent = t.password;
  document.querySelector('#accountPasswordHint').textContent = t.passwordHint;
  document.querySelector('#logoutButton').textContent = t.logout;
  document.querySelector('#savedRecipesTitle').textContent = t.savedTitle;
  document.querySelector('#myRecipesTitle').textContent = t.recipesTitle;
  document.querySelector('#newRecipeTitle').textContent = t.newRecipe;
  document.querySelector('#recipeTitleLabel').textContent = t.titleLabel;
  document.querySelector('#recipeDescriptionLabel').textContent = t.descriptionLabel;
  document.querySelector('#recipePrepLabel').textContent = t.prepLabel;
  document.querySelector('#recipeServingsLabel').textContent = t.servingsLabel;
  document.querySelector('#recipeCostLabel').textContent = t.costLabel;
  document.querySelector('#recipePhotoLabel').textContent = t.photoLabel;
  document.querySelector('#recipeIngredientsLabel').textContent = t.ingredientsLabel;
  document.querySelector('#recipeInstructionsLabel').textContent = t.instructionsLabel;
  document.querySelector('#recipeLinesHint').textContent = t.linesHint;
  document.querySelector('#publishConsentLabel').textContent = t.publishConsent;
  document.querySelector('#publishConsentHint').textContent = t.publishHint;
  document.querySelector('#addRecipeButton').textContent = t.addRecipe;
  document.querySelector('#communityTitle').textContent = t.publicTitle;
  document.querySelector('#accountClose').setAttribute('aria-label', t.close || t.title);
  setAuthMode(authMode);
  renderAccountData();
  renderCommunityRecipes();
}

function createTextElement(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function renderRecipeDetail(dish) {
  const t = copy[lang];
  const translation = mealCopy[lang]?.[dish.id];
  const title = translation?.[0] || dish.name;
  const description = translation?.[2] || dish.desc;
  const people = Math.min(20, Math.max(1, Number(document.querySelector('#people').value) || 1));
  const activeStores = [...document.querySelectorAll('.store input:checked')].map((input) => input.value);
  const prices = getDemoDishPrices(dish.id, people, activeStores);
  const cheapest = findCheapestStore(prices);
  const ingredients = scaleIngredientQuantities(
    translation?.[3] || dish.items,
    people,
    getLocale(lang)
  );
  const root = document.querySelector('#recipeDetailContent');
  root.replaceChildren();

  const hero = createTextElement('section', 'recipe-detail-hero', '');
  const visual = createTextElement('div', 'recipe-detail-visual', '');
  visual.append(createTextElement('span', 'recipe-detail-emoji', dish.emoji));
  const photo = dishPhotos[dish.id];
  if (photo) {
    const image = document.createElement('img');
    image.src = photo;
    image.alt = title;
    image.addEventListener('error', () => image.remove(), { once: true });
    visual.append(image);
  }
  const credit = dishPhotoCredits[dish.id];
  if (credit) {
    const creditLine = createTextElement('span', 'recipe-detail-photo-credit', '');
    const source = createTextElement('a', '', credit.author);
    source.href = credit.sourceUrl;
    source.target = '_blank';
    source.rel = 'noreferrer';
    const license = createTextElement('a', '', credit.license);
    license.href = credit.licenseUrl;
    license.target = '_blank';
    license.rel = 'noreferrer';
    creditLine.append('© ', source, ' · ', license);
    visual.append(creditLine);
  }
  hero.append(visual);

  const intro = createTextElement('div', 'recipe-detail-intro', '');
  intro.append(createTextElement('p', 'recipe-detail-kicker', `${dish.time} ${t.minute} · ${people} ${personLabel(people)}`));
  intro.append(createTextElement('h1', '', title));
  intro.lastElementChild.id = 'recipeDialogTitle';
  intro.append(createTextElement('p', 'recipe-detail-description', description));
  if (Object.keys(prices).length > 0) {
    const priceList = createTextElement('div', 'recipe-detail-prices', '');
    priceList.setAttribute('aria-label', t.recipePriceTitle);
    Object.entries(prices).forEach(([storeId, price]) => {
      const priceItem = createTextElement(
        'span',
        `recipe-detail-price ${storeId === cheapest ? 'is-cheapest' : ''}`,
        `${names[storeId]} · ${fmt(price)}`
      );
      priceList.append(priceItem);
    });
    intro.append(priceList);
  }
  hero.append(intro);
  root.append(hero);

  const layout = createTextElement('div', 'recipe-detail-layout', '');
  const shopping = createTextElement('section', 'recipe-detail-panel recipe-shopping-panel', '');
  shopping.append(createTextElement('h2', '', t.recipeShoppingTitle));
  shopping.append(createTextElement('p', 'recipe-detail-hint', t.recipeShoppingHint));
  const ingredientList = createTextElement('ul', 'recipe-ingredient-list', '');
  ingredients.forEach((ingredient, index) => {
    const item = createTextElement('li', '', '');
    const label = createTextElement('label', '', '');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `recipe-ingredient-${index}`;
    label.htmlFor = checkbox.id;
    label.append(checkbox, createTextElement('span', '', ingredient));
    item.append(label);
    ingredientList.append(item);
  });
  shopping.append(ingredientList);

  const method = createTextElement('section', 'recipe-detail-panel recipe-method-panel', '');
  method.append(createTextElement('h2', '', t.recipeDirectionsTitle));
  const steps = createTextElement('ol', 'recipe-detail-steps', '');
  (recipeInstructions[lang]?.[dish.id] || []).forEach((step) => {
    steps.append(createTextElement('li', '', step));
  });
  method.append(steps);

  layout.append(shopping, method);
  root.append(layout);
}

function recipeMetadata(recipe) {
  return `${recipe.prepMinutes} ${accountText().minutes} · ${recipe.servings} ${accountText().servings}`;
}

function renderAccountData() {
  const t = accountText();
  const authView = document.querySelector('#authView');
  const profileView = document.querySelector('#profileView');
  authView.hidden = Boolean(accountState);
  profileView.hidden = !accountState;
  if (!accountState) return;

  document.querySelector('#profileEmail').textContent = accountState.user.email;
  const savedRoot = document.querySelector('#savedRecipes');
  savedRoot.replaceChildren();
  if (accountState.savedRecipes.length === 0) {
    savedRoot.append(createTextElement('p', 'account-empty', t.savedEmpty));
  }
  accountState.savedRecipes.forEach((recipe) => {
    const dishId = recipe.type === 'dish' ? recipe.id.slice(5) : null;
    const translation = dishId ? mealCopy[lang]?.[dishId] : null;
    const item = createTextElement('article', 'account-recipe', '');
    item.append(createTextElement('h4', '', translation?.[0] || recipe.title));
    item.append(createTextElement('p', 'account-recipe-description', translation?.[2] || recipe.description));
    item.append(createTextElement('span', 'account-recipe-meta', recipeMetadata(recipe)));
    const remove = createTextElement('button', 'text-action', t.unsave);
    remove.type = 'button';
    remove.addEventListener('click', () => updateSavedRecipe(recipe.id, false));
    item.append(remove);
    savedRoot.append(item);
  });

  const ownRoot = document.querySelector('#myRecipes');
  ownRoot.replaceChildren();
  if (accountState.recipes.length === 0) {
    ownRoot.append(createTextElement('p', 'account-empty', t.myRecipesEmpty));
  }
  accountState.recipes.forEach((recipe) => {
    const item = createTextElement('article', 'account-recipe', '');
    item.append(createTextElement('h4', '', recipe.title));
    item.append(createTextElement('p', 'account-recipe-description', recipe.description));
    item.append(createTextElement('span', `recipe-visibility ${recipe.published ? 'is-public' : ''}`,
      recipe.published ? t.published : t.private));
    if (recipe.published) {
      const withdraw = createTextElement('button', 'text-action', t.withdraw);
      withdraw.type = 'button';
      withdraw.addEventListener('click', () => updateRecipePublication(recipe.id, false));
      item.append(withdraw);
    } else {
      const publish = createTextElement('button', 'text-action', t.publish);
      publish.type = 'button';
      publish.addEventListener('click', () => updateRecipePublication(recipe.id, true));
      item.append(publish);
    }
    const remove = createTextElement('button', 'text-action danger-action', t.delete);
    remove.type = 'button';
    remove.addEventListener('click', () => deleteUserRecipe(recipe.id));
    item.append(remove);
    ownRoot.append(item);
  });
}

function recipeIsSaved(recipeId) {
  return Boolean(accountState?.savedRecipes.some((recipe) => recipe.id === recipeId));
}

function renderCommunityRecipes() {
  const t = accountText();
  const root = document.querySelector('#communityRecipes');
  root.replaceChildren();
  if (communityRecipes.length === 0) {
    root.append(createTextElement('p', 'community-empty', t.publicEmpty));
    return;
  }

  communityRecipes.forEach((recipe) => {
    const card = createTextElement('article', 'community-recipe', '');
    const visual = createTextElement('div', 'community-photo', '');
    if (recipe.photoUrl) {
      const image = document.createElement('img');
      image.src = recipe.photoUrl;
      image.alt = recipe.title;
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => image.remove(), { once: true });
      visual.append(image);
    }
    card.append(visual);
    const content = createTextElement('div', 'community-content', '');
    content.append(createTextElement('h3', '', recipe.title));
    content.append(createTextElement('p', 'description', recipe.description));
    content.append(createTextElement('span', 'account-recipe-meta', recipeMetadata(recipe)));
    if (recipe.estimatedCost !== null) {
      content.append(createTextElement('p', 'community-cost',
        `${t.communityCost}: ${fmt(recipe.estimatedCost)}`));
    }
    const ingredientsHeading = createTextElement('h4', '', t.ingredients);
    content.append(ingredientsHeading);
    const ingredients = document.createElement('ul');
    recipe.ingredients.forEach((ingredient) => ingredients.append(createTextElement('li', '', ingredient)));
    content.append(ingredients);
    const method = document.createElement('details');
    method.append(createTextElement('summary', '', t.steps));
    const steps = document.createElement('ol');
    recipe.instructions.forEach((step) => steps.append(createTextElement('li', '', step)));
    method.append(steps);
    content.append(method);
    if (accountState) {
      const recipeId = `user:${recipe.id}`;
      const alreadySaved = recipeIsSaved(recipeId);
      const save = createTextElement('button', `btn community-save ${alreadySaved ? 'is-saved' : ''}`,
        alreadySaved ? t.saved : t.save);
      save.type = 'button';
      save.disabled = alreadySaved;
      save.addEventListener('click', () => updateSavedRecipe(recipeId, true));
      content.append(save);
    }
    card.append(content);
    root.append(card);
  });
}

async function loadAccount() {
  const account = await accountApi('/api/account');
  accountState = account.authenticated ? account : null;
  renderAccountData();
  render();
}

async function loadCommunityRecipes() {
  const payload = await accountApi('/api/public-recipes');
  communityRecipes = payload.recipes;
  renderCommunityRecipes();
}

async function updateSavedRecipe(recipeId, saved) {
  try {
    await accountApi('/api/account/saved-recipes', {
      method: 'POST',
      body: { recipeId, saved }
    });
    await loadAccount();
    renderCommunityRecipes();
    toast(saved ? accountText().saved : accountText().unsave);
  } catch (error) {
    if (error.message === 'authentication_required') {
      showAccount('login');
      document.querySelector('#authStatus').textContent = accountText().loginRequired;
      return;
    }
    document.querySelector('#authStatus').textContent = accountErrorMessage(error);
  }
}

async function updateRecipePublication(recipeId, consentToPublish) {
  if (consentToPublish && !window.confirm(accountText().confirmPublish)) return;
  try {
    await accountApi(`/api/account/recipes/${recipeId}/publication`, {
      method: 'PATCH',
      body: { consentToPublish }
    });
    await Promise.all([loadAccount(), loadCommunityRecipes()]);
    toast(consentToPublish ? accountText().recipePublished : accountText().publicationWithdrawn);
  } catch (error) {
    document.querySelector('#recipeStatus').textContent = accountErrorMessage(error);
  }
}

async function deleteUserRecipe(recipeId) {
  if (!window.confirm(accountText().confirmDelete)) return;
  try {
    await accountApi(`/api/account/recipes/${recipeId}`, { method: 'DELETE' });
    await Promise.all([loadAccount(), loadCommunityRecipes()]);
    toast(accountText().recipeDeleted);
  } catch (error) {
    document.querySelector('#recipeStatus').textContent = accountErrorMessage(error);
  }
}

function render() {
  const t = copy[lang];
  const accountLabels = accountText();
  const budget = Math.max(0, Number(document.querySelector('#budget').value) || 0);
  const people = Math.min(20, Math.max(1, Number(document.querySelector('#people').value) || 1));
  const active = [...document.querySelectorAll('.store input:checked')].map((input) => input.value);
  const root = document.querySelector('#results');
  const portion = lang === 'en'
    ? (people === 1 ? 'serving' : 'servings')
    : lang === 'sv'
      ? (people === 1 ? 'portion' : 'portioner')
    : lang === 'fi'
      ? (people === 1 ? 'annos' : 'annosta')
      : (people === 1 ? 'порция' : people % 10 >= 2 && people % 10 <= 4 && !(people % 100 >= 12 && people % 100 <= 14) ? 'порции' : 'порций');

  document.querySelector('#resultCount').textContent =
    `${people} ${portion} · ${t.budgetWord} ${fmt(budget)}`;

  if (!active.length) {
    root.innerHTML = `<div class="empty">${t.empty}</div>`;
    return;
  }

  const filteredDishes = filterDishes(dishes, filter)
    .map((dish) => ({
      ...dish,
      costs: getDemoDishPrices(dish.id, people, active)
    }));
  const list = sortDishesByBudget(filteredDishes, budget);

  if (!list.length) {
    root.innerHTML = `<div class="empty">${t.noMatch}</div>`;
    return;
  }

  root.innerHTML = list.map((dish, index) => {
    const min = Math.min(...Object.values(dish.costs));
    const winner = findCheapestStore(dish.costs);
    const over = min > budget;
    const previousDish = list[index - 1];
    const previousMin = previousDish
      ? Math.min(...Object.values(previousDish.costs))
      : null;
    const previousFits = previousMin === null ? null : previousMin <= budget;
    const groupTitle = previousFits !== !over
      ? `<h3 class="recipe-group-title">${over ? t.over : t.within}</h3>`
      : '';
    const translated = mealCopy[lang]?.[dish.id];
    const name = translated?.[0] || dish.name;
    const tag = translated?.[1] || dish.tag;
    const desc = translated?.[2] || dish.desc;
    const savedRecipeId = `dish:${dish.id}`;
    const isSaved = recipeIsSaved(savedRecipeId);
    const maxCost = Math.max(...Object.values(dish.costs));

    return `${groupTitle}<article class="recipe ${!over ? 'featured' : ''}">
      <div class="dish-visual visual-${dish.id}">
        <span class="emoji">${dish.emoji}</span>
        ${dishPhotos[dish.id] ? `<img class="dish-photo" src="${dishPhotos[dish.id]}" alt="${name}" loading="lazy" onerror="this.style.display='none'">` : ''}
        ${dishPhotoCredits[dish.id] ? `<span class="dish-photo-credit">© <a href="${dishPhotoCredits[dish.id].sourceUrl}" target="_blank" rel="noreferrer">${dishPhotoCredits[dish.id].author}</a> · <a href="${dishPhotoCredits[dish.id].licenseUrl}" target="_blank" rel="noreferrer">${dishPhotoCredits[dish.id].license}</a></span>` : ''}
      </div>
      <div class="recipe-top"><span class="tag">${tag}</span><button class="save-recipe ${isSaved ? 'is-saved' : ''}" type="button" data-save-recipe="${savedRecipeId}" aria-label="${isSaved ? accountLabels.unsave : accountLabels.save}: ${name}" title="${isSaved ? accountLabels.unsave : accountLabels.save}">${isSaved ? '♥' : '♡'}</button></div>
      <h3>${name}</h3>
      <p class="description">${desc}</p>
      <div class="meta"><span>◷ ${dish.time} ${t.minute}</span><span>♧ ${people} ${personLabel(people)}</span></div>
      <div class="costs">${Object.entries(dish.costs).map(([storeId, cost]) => `
        <div class="cost ${storeId === winner ? 'winner' : ''}">
          <div class="cost-row">
            <span>${names[storeId]} ${storeId === winner ? t.cheaper : ''}</span>
            <div class="cost-bar"><i style="width:${Math.max(8, 100 * cost / maxCost)}%"></i></div>
            <b>${fmt(cost)}</b>
          </div>
        </div>`).join('')}
      </div>
      <div class="fine ${over ? 'over-budget' : 'within-budget'}">${over ? t.over : t.within} ${t.forAll}</div>
      <div class="recipe-bottom">
        <button class="btn" data-id="${dish.id}">${t.items}</button>
        <button class="btn secondary" data-store="${winner}">${t.store}</button>
      </div>
    </article>`;
  }).join('');

  root.querySelectorAll('[data-id]').forEach((button) => {
    button.onclick = () => {
      const dish = dishes.find((item) => item.id === button.dataset.id);
      if (!dish) throw new Error(`Unknown recipe: ${button.dataset.id}`);
      renderRecipeDetail(dish);
      document.querySelector('#recipeDialog').showModal();
    };
  });
  root.querySelectorAll('[data-store]').forEach((button) => {
    button.onclick = () => {
      window.open(storeLinks[button.dataset.store], '_blank', 'noopener');
    };
  });
  root.querySelectorAll('[data-save-recipe]').forEach((button) => {
    button.onclick = () => updateSavedRecipe(button.dataset.saveRecipe, !recipeIsSaved(button.dataset.saveRecipe));
  });
}

const recipeDialog = document.querySelector('#recipeDialog');
document.querySelector('#recipeDialogClose').addEventListener('click', () => recipeDialog.close());
recipeDialog.addEventListener('click', (event) => {
  if (event.target === recipeDialog) recipeDialog.close();
});

function toast(s){const t=document.querySelector('#toast');t.textContent=s;t.classList.add('show');clearTimeout(window.tt);window.tt=setTimeout(()=>t.classList.remove('show'),4200)}
document.querySelectorAll('#budget,#people,.store input').forEach(el=>el.addEventListener('input',()=>{
  persistSettings();
  render();
}));

function persistSettings() {
  saveSettings({
    language: lang,
    budget: Number(document.querySelector('#budget').value),
    people: Number(document.querySelector('#people').value),
    stores: [...document.querySelectorAll('.store input:checked')].map((input)=>input.value),
    filter
  });
}

document.querySelectorAll('.tab').forEach((button)=>{
  button.onclick=()=>{
    document.querySelector('.tab.active').classList.remove('active');
    button.classList.add('active');
    filter=button.dataset.filter;
    persistSettings();
    render();
  };
});

document.querySelector('#accountToggle').addEventListener('click', () => {
  const panel = document.querySelector('#accountPanel');
  if (panel.hidden) showAccount();
  else panel.hidden = true;
});

document.querySelector('#accountClose').addEventListener('click', () => {
  document.querySelector('#accountPanel').hidden = true;
});

document.querySelectorAll('[data-auth-mode]').forEach((button) => {
  button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
});

document.querySelector('#authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = document.querySelector('#authSubmit');
  const status = document.querySelector('#authStatus');
  const form = event.currentTarget;
  const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
  submit.disabled = true;
  status.textContent = '';
  try {
    await accountApi(endpoint, {
      method: 'POST',
      body: {
        email: form.elements.email.value,
        password: form.elements.password.value
      }
    });
    form.reset();
    await loadAccount();
    renderCommunityRecipes();
  } catch (error) {
    status.textContent = accountErrorMessage(error);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector('#logoutButton').addEventListener('click', async () => {
  try {
    await accountApi('/api/auth/logout', { method: 'POST', body: {} });
    accountState = null;
    renderAccountLanguage();
    render();
    renderCommunityRecipes();
  } catch (error) {
    document.querySelector('#authStatus').textContent = accountErrorMessage(error);
  }
});

document.querySelector('#recipeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const status = document.querySelector('#recipeStatus');
  const submit = document.querySelector('#addRecipeButton');
  const lines = (name) => String(values.get(name) || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  submit.disabled = true;
  status.textContent = '';
  try {
    const result = await accountApi('/api/account/recipes', {
      method: 'POST',
      body: {
        title: values.get('title'),
        description: values.get('description'),
        prepMinutes: Number(values.get('prepMinutes')),
        servings: Number(values.get('servings')),
        estimatedCost: values.get('estimatedCost') || null,
        photoUrl: values.get('photoUrl'),
        ingredients: lines('ingredients'),
        instructions: lines('instructions'),
        consentToPublish: document.querySelector('#recipeConsent').checked
      }
    });
    form.reset();
    await Promise.all([loadAccount(), loadCommunityRecipes()]);
    status.textContent = result.recipe.published
      ? accountText().recipePublished
      : accountText().recipeAdded;
  } catch (error) {
    status.textContent = accountErrorMessage(error);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector('#language').addEventListener('change',(event)=>{
  lang=getSupportedLanguage(event.target.value);
  persistSettings();
  applyLanguage();
  applyGeminiLanguage();
  renderAccountLanguage();
});

document.querySelector('#aiIdeas').addEventListener('click', async () => {
  const t = copy[lang];
  const button = document.querySelector('#aiIdeas');
  const status = document.querySelector('#aiStatus');
  const budget = Number(document.querySelector('#budget').value);
  const people = Number(document.querySelector('#people').value);
  if (!Number.isFinite(budget) || budget < 1 || budget > 500 || !Number.isInteger(people) || people < 1 || people > 20) {
    status.textContent = t.aiInvalidInput;
    return;
  }

  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = t.aiLoading;
  status.textContent = '';
  document.querySelector('#aiResults').replaceChildren();

  try {
    const response = await fetch('/api/seasonal-recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ budget, people, language: lang })
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(t.aiFailed);
    }

    if (!response.ok) {
      const messageKey = {
        api_key_missing: 'aiMissingKey',
        gemini_rate_limited: 'aiRateLimited',
        gemini_timeout: 'aiTimeout'
      }[payload.errorCode];
      throw new Error(messageKey ? t[messageKey] : t.aiFailed);
    }
    if (!Array.isArray(payload.recipes) || payload.recipes.length === 0) {
      throw new Error(t.aiFailed);
    }

    renderSeasonalRecipes(payload.recipes);
    status.textContent = t.aiReady;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : t.aiFailed;
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = `✨ ${copy[lang].aiButton}`;
  }
});

document.querySelector('#budget').value=String(savedSettings.budget);
document.querySelector('#people').value=String(savedSettings.people);
document.querySelectorAll('.store input').forEach((input)=>{
  input.checked=savedSettings.stores.includes(input.value);
});
const savedTab=document.querySelector(`.tab[data-filter="${filter}"]`);
if(savedTab){
  document.querySelector('.tab.active')?.classList.remove('active');
  savedTab.classList.add('active');
}

applyLanguage();
applyGeminiLanguage();
renderAccountLanguage();
loadAccount().catch((error) => {
  document.querySelector('#authStatus').textContent = accountErrorMessage(error);
});
loadCommunityRecipes().catch((error) => {
  const root = document.querySelector('#communityRecipes');
  root.replaceChildren(createTextElement('p', 'community-empty', accountErrorMessage(error)));
});