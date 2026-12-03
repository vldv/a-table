export function normalizeText(value = '') {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR')
    .trim();
}

export function safeJson(text) {
  if (typeof text !== 'string') throw new Error('La réponse de l’assistant n’est pas du texte.');
  const cleaned = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first < 0 || last <= first) throw new Error('La réponse de l’assistant ne contient pas de JSON exploitable.');
  return JSON.parse(cleaned.slice(first, last + 1));
}

function cleanList(value, max = 12) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item ?? '').trim()).filter(Boolean))].slice(0, max);
}

export function normalizeRecipeDraft(raw = {}) {
  const source = raw.recipe && typeof raw.recipe === 'object' ? raw.recipe : raw;
  const title = String(source.title ?? '').trim().slice(0, 180);
  if (!title) throw new Error('Il faut un titre pour enregistrer la recette.');
  const ingredients = (Array.isArray(source.ingredients) ? source.ingredients : [])
    .map(item => ({
      name: String(item?.name ?? '').trim().slice(0, 150),
      amount: String(item?.amount ?? '').trim().slice(0, 80),
      unit: String(item?.unit ?? '').trim().slice(0, 40),
      category: String(item?.category ?? 'Autres').trim().slice(0, 60) || 'Autres',
      optional: Boolean(item?.optional),
      note: String(item?.note ?? '').trim().slice(0, 200)
    }))
    .filter(item => item.name)
    .slice(0, 80);
  const steps = Array.isArray(source.steps)
    ? source.steps.map(step => String(step ?? '').trim()).filter(Boolean).slice(0, 40)
    : String(source.instructions ?? '').split(/\n+/).map(step => step.trim()).filter(Boolean).slice(0, 40);
  const numberOrNull = value => {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.min(1440, Math.round(number)) : null;
  };
  return {
    title,
    summary: String(source.summary ?? source.description ?? '').trim().slice(0, 500),
    servings: numberOrNull(source.servings),
    prepMinutes: numberOrNull(source.prepMinutes ?? source.preparationMinutes),
    cookMinutes: numberOrNull(source.cookMinutes ?? source.cookingMinutes),
    difficulty: ['facile', 'moyen', 'ambitieux'].includes(String(source.difficulty).toLocaleLowerCase('fr-FR'))
      ? String(source.difficulty).toLocaleLowerCase('fr-FR') : 'facile',
    moodTags: cleanList(source.moodTags ?? source.tags, 10),
    dietaryTags: cleanList(source.dietaryTags, 10),
    seasonTags: cleanList(source.seasonTags, 8),
    sourceUrl: String(source.sourceUrl ?? '').trim().slice(0, 1000),
    ingredients,
    steps
  };
}

const TOPIC_TERMS = {
  'léger': ['leger', 'light', 'digeste'],
  'frais': ['frais', 'fraiche', 'cru', 'salade', 'herbe', 'citron'],
  'réconfortant': ['reconfort', 'comfort', 'chaud', 'mijote', 'cremeux'],
  'rapide': ['rapide', 'vite', 'express', 'minutes'],
  'végétarien': ['vegetarien', 'vegetarienne', 'sans viande', 'legume']
};

export function fallbackRecommendations(recipes, request = '') {
  const query = normalizeText(request);
  const terms = Object.entries(TOPIC_TERMS)
    .filter(([, words]) => words.some(word => query.includes(word)))
    .flatMap(([tag, words]) => [normalizeText(tag), ...words]);
  return [...recipes].map(recipe => {
    const tags = [
      ...(recipe.moodTags ?? []), ...(recipe.dietaryTags ?? []), ...(recipe.seasonTags ?? [])
    ].map(normalizeText);
    const haystack = normalizeText(`${recipe.title} ${recipe.summary} ${tags.join(' ')}`);
    let score = tags.reduce((sum, tag) => sum + (query && (query.includes(tag) || tag.includes(query)) ? 3 : 0), 0);
    score += terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1.2 : 0), 0);
    let available = 0;
    let missing = 0;
    let checked = 0;
    for (const ingredient of recipe.ingredients ?? []) {
      if (ingredient.optional) continue;
      checked++;
      if (['available', 'usual'].includes(ingredient.stockState)) available++;
      if (ingredient.stockState === 'missing') missing++;
    }
    if (checked) score += (available / checked) * 2.5 - (missing / checked) * 1.2;
    return { recipe, score, available, missing, checked };
  }).sort((a, b) => b.score - a.score || a.recipe.title.localeCompare(b.recipe.title, 'fr'))
    .slice(0, 3);
}
