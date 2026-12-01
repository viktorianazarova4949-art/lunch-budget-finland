const DEFAULT_RECIPE_SERVINGS = 4;

export function scaleIngredientQuantities(ingredients, servings, locale = 'en') {
  if (!Array.isArray(ingredients)) return [];
  const portions = Number(servings);
  if (!Number.isFinite(portions) || portions <= 0) return [...ingredients];

  const factor = portions / DEFAULT_RECIPE_SERVINGS;
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return ingredients.map((ingredient) => {
    if (typeof ingredient !== 'string') return ingredient;
    const separator = ingredient.indexOf('—');
    if (separator < 0) return ingredient;

    const prefix = ingredient.slice(0, separator + 1);
    const quantity = ingredient.slice(separator + 1).replace(/\d+(?:[.,]\d+)?/g, (value) => {
      const amount = Number(value.replace(',', '.')) * factor;
      const rounded = Math.round((amount + Number.EPSILON) * 100) / 100;
      return formatter.format(rounded);
    });
    return `${prefix}${quantity}`;
  });
}
