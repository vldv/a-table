import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import pg from 'pg';
import * as oidc from 'openid-client';
import { normalizeRecipeDraft, safeJson, fallbackRecommendations } from './lib/recipes.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 8080);
const isDevelopment = process.env.NODE_ENV !== 'production' && process.env.DEV_AUTH === '1';
const coreUrl = process.env.MA_CORE_URL?.replace(/\/$/, '');
const coreToken = process.env.MA_CORE_TOKEN;
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 8, idleTimeoutMillis: 30000 }) : null;
const PgSessionStore = connectPgSimple(session);
const sessionStore = pool ? new PgSessionStore({ pool, tableName: 'a_table_sessions', createTableIfMissing: false, pruneSessionInterval: 15 * 60 }) : undefined;
const memory = { recipes: [], ingredients: [] };
let oidcClientPromise;

app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));
app.use(session({
  name: 'a-table.sid',
  secret: coreToken || 'local-only-development-secret-change-me',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 12 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public'), { etag: true, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));

function coreEndpoint(pathname) {
  if (!coreUrl) throw new Error('Le core Managed Artefact n’est pas disponible.');
  return `${coreUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
}
async function getOidcClient() {
  if (!oidcClientPromise) {
    oidcClientPromise = (async () => {
      if (!coreToken) throw new Error('Connexion Managed Artefact non configurée.');
      const response = await fetch(coreEndpoint('/v1/installation'), { headers: { Authorization: `Bearer ${coreToken}` } });
      if (!response.ok) throw new Error(`Impossible de lire la configuration de connexion (${response.status}).`);
      const installation = await response.json();
      const openid = installation.openid;
      if (!openid?.issuer || !openid?.clientId) throw new Error('Configuration OpenID incomplète.');
      return oidc.discovery(new URL(openid.issuer), openid.clientId, coreToken);
    })().catch(error => { oidcClientPromise = undefined; throw error; });
  }
  return oidcClientPromise;
}
function currentUser(req) {
  if (isDevelopment) return { sub: 'local-user', name: 'Cuisine maison', email: 'local@a-table.test', roles: ['admin','editor','member'] };
  return req.session?.user ?? null;
}
function requireMember(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Connectez-vous pour continuer.' });
  if (!user.roles?.some(role => ['member','editor','admin'].includes(role))) return res.status(403).json({ error: 'Votre compte doit recevoir le rôle member dans la console.' });
  req.user = user;
  next();
}
function requireEditor(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Connectez-vous pour continuer.' });
  if (!user.roles?.some(role => ['editor','admin'].includes(role))) return res.status(403).json({ error: 'Le rôle editor est nécessaire pour ajouter ou supprimer une recette.' });
  req.user = user;
  next();
}
function appBase(req) {
  return process.env.MA_APP_URL || `${req.protocol}://${req.get('host')}`;
}
function splitTags(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(value => String(value).trim()).filter(Boolean))].slice(0, 12);
}
function mappedRecipe(row) {
  return {
    id: row.id, title: row.title, summary: row.summary ?? '', servings: row.servings,
    prepMinutes: row.prep_minutes, cookMinutes: row.cook_minutes, difficulty: row.difficulty,
    moodTags: row.mood_tags ?? [], dietaryTags: row.dietary_tags ?? [], seasonTags: row.season_tags ?? [],
    sourceUrl: row.source_url ?? '', steps: row.steps ?? [], ingredients: row.ingredients ?? [], updatedAt: row.updated_at
  };
}
async function listRecipes() {
  if (!pool) return [...memory.recipes].sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const { rows } = await pool.query(`
    SELECT r.*, COALESCE(json_agg(json_build_object(
      'id', i.id, 'name', i.name, 'amount', ri.amount, 'unit', ri.unit,
      'category', i.category, 'optional', ri.optional, 'note', ri.note,
      'stockState', i.stock_state
    ) ORDER BY ri.position) FILTER (WHERE i.id IS NOT NULL), '[]'::json) AS ingredients
    FROM recipes r
    LEFT JOIN recipe_ingredients ri ON ri.recipe_id = r.id
    LEFT JOIN ingredients i ON i.id = ri.ingredient_id
    GROUP BY r.id ORDER BY r.updated_at DESC
  `);
  return rows.map(mappedRecipe);
}
async function listIngredients() {
  if (!pool) return [...memory.ingredients].map(item => ({...item, recipeCount:memory.recipes.filter(recipe => recipe.ingredients?.some(link => link.id === item.id)).length})).sort((a,b)=>a.name.localeCompare(b.name,'fr'));
  const { rows } = await pool.query(`
    SELECT i.id, i.name, i.category, i.stock_state AS "stockState", COUNT(DISTINCT ri.recipe_id)::int AS "recipeCount"
    FROM ingredients i LEFT JOIN recipe_ingredients ri ON ri.ingredient_id=i.id
    GROUP BY i.id ORDER BY i.name
  `);
  return rows;
}
async function saveRecipe(draft, existingId = null) {
  const recipe = normalizeRecipeDraft(draft);
  if (recipe.ingredients.length < 1) throw new Error('Ajoutez au moins un ingrédient.');
  if (recipe.steps.length < 1) throw new Error('Ajoutez au moins une étape.');
  const id = existingId || crypto.randomUUID();
  if (!pool) {
    const existingIndex = memory.recipes.findIndex(item => item.id === id);
    if (existingId && existingIndex < 0) throw new Error('Recette introuvable.');
    const now = new Date().toISOString();
    const ingredients = recipe.ingredients.map((ingredient, position) => {
      const key = ingredient.name.trim().toLocaleLowerCase('fr-FR');
      let saved = memory.ingredients.find(item => item.nameKey === key);
      if (!saved) {
        saved = { id: crypto.randomUUID(), name: ingredient.name, nameKey: key, category: ingredient.category, stockState: 'unknown', recipeCount: 0 };
        memory.ingredients.push(saved);
      }
      return { id: saved.id, name: saved.name, amount: ingredient.amount, unit: ingredient.unit, category: saved.category, optional: ingredient.optional, note: ingredient.note, stockState: saved.stockState, position };
    });
    const savedRecipe = { id, ...recipe, ingredients, updatedAt: now };
    if (existingIndex >= 0) memory.recipes.splice(existingIndex, 1, savedRecipe);
    else memory.recipes.unshift(savedRecipe);
    return savedRecipe;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (existingId) {
      const foundRecipe = await client.query('SELECT id FROM recipes WHERE id=$1 FOR UPDATE', [id]);
      if (!foundRecipe.rowCount) throw new Error('Recette introuvable.');
      await client.query(`UPDATE recipes SET title=$2,summary=$3,servings=$4,prep_minutes=$5,cook_minutes=$6,difficulty=$7,mood_tags=$8,dietary_tags=$9,season_tags=$10,source_url=$11,steps=$12,updated_at=now() WHERE id=$1`, [
        id, recipe.title, recipe.summary, recipe.servings, recipe.prepMinutes, recipe.cookMinutes, recipe.difficulty,
        splitTags(recipe.moodTags), splitTags(recipe.dietaryTags), splitTags(recipe.seasonTags), recipe.sourceUrl, JSON.stringify(recipe.steps)
      ]);
      await client.query('DELETE FROM recipe_ingredients WHERE recipe_id=$1', [id]);
    } else {
      await client.query(`INSERT INTO recipes (id,title,summary,servings,prep_minutes,cook_minutes,difficulty,mood_tags,dietary_tags,season_tags,source_url,steps)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [
        id, recipe.title, recipe.summary, recipe.servings, recipe.prepMinutes, recipe.cookMinutes, recipe.difficulty,
        splitTags(recipe.moodTags), splitTags(recipe.dietaryTags), splitTags(recipe.seasonTags), recipe.sourceUrl, JSON.stringify(recipe.steps)
      ]);
    }
    for (const [position, item] of recipe.ingredients.entries()) {
      const nameKey = item.name.trim().toLocaleLowerCase('fr-FR').normalize('NFKC');
      const ingredientId = crypto.randomUUID();
      await client.query(`INSERT INTO ingredients (id,name,name_key,category) VALUES ($1,$2,$3,$4) ON CONFLICT (name_key) DO NOTHING`, [ingredientId,item.name.trim(),nameKey,item.category]);
      const { rows: found } = await client.query('SELECT id FROM ingredients WHERE name_key=$1', [nameKey]);
      await client.query(`INSERT INTO recipe_ingredients (recipe_id,ingredient_id,amount,unit,optional,note,position) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id,found[0].id,item.amount,item.unit,item.optional,item.note,position]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  return (await listRecipes()).find(item => item.id === id);
}
async function changeStock(id, stockState) {
  if (!['unknown','available','usual','missing'].includes(stockState)) throw new Error('État du placard invalide.');
  if (!pool) {
    const ingredient = memory.ingredients.find(item => item.id === id);
    if (!ingredient) return false;
    ingredient.stockState = stockState;
    return true;
  }
  const result = await pool.query('UPDATE ingredients SET stock_state=$2, updated_at=now() WHERE id=$1', [id,stockState]);
  return result.rowCount > 0;
}
async function deleteRecipe(id) {
  if (!pool) {
    const old = memory.recipes.length;
    memory.recipes = memory.recipes.filter(item => item.id !== id);
    return memory.recipes.length < old;
  }
  const result = await pool.query('DELETE FROM recipes WHERE id=$1', [id]);
  return result.rowCount > 0;
}
async function initDatabase() {
  if (!pool) {
    if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL est obligatoire en production.');
    const ingredient = (name, stockState='unknown') => ({ id: crypto.randomUUID(), name, nameKey:name.toLocaleLowerCase('fr-FR'), category:'Autres', stockState, recipeCount:1 });
    const tomato = ingredient('Tomates', 'available'); const feta=ingredient('Feta','available'); const lentils=ingredient('Lentilles vertes','usual'); const mint=ingredient('Menthe','unknown');
    const lemon=ingredient('Citron','available'); const ricotta=ingredient('Ricotta','available'); const pasta=ingredient('Pâtes','usual'); const carrot=ingredient('Carottes','available'); const ginger=ingredient('Gingembre','unknown');
    memory.ingredients.push(tomato,feta,lentils,mint,lemon,ricotta,pasta,carrot,ginger);
    const now=new Date().toISOString();
    memory.recipes.push(
      {id:crypto.randomUUID(),title:'Salade de lentilles, feta & menthe',summary:'Fraîche, nourrissante, avec une vinaigrette citronnée.',servings:2,prepMinutes:15,cookMinutes:20,difficulty:'facile',moodTags:['frais','léger'],dietaryTags:['végétarien'],seasonTags:['printemps','été'],steps:['Cuire les lentilles puis les laisser tiédir.','Émietter la feta et ciseler la menthe.','Mélanger avec citron, huile d’olive, sel et poivre.'],ingredients:[{...lentils,amount:'160',unit:'g',optional:false},{...feta,amount:'100',unit:'g',optional:false},{...mint,amount:'quelques',unit:'feuilles',optional:false}],updatedAt:now},
      {id:crypto.randomUUID(),title:'Pâtes citron & ricotta',summary:'Un plat rapide, doux et lumineux.',servings:2,prepMinutes:10,cookMinutes:12,difficulty:'facile',moodTags:['rapide','frais'],dietaryTags:['végétarien'],seasonTags:['toute saison'],steps:['Faire cuire les pâtes dans une grande casserole d’eau salée.','Mélanger la ricotta avec le zeste et le jus de citron.','Ajouter les pâtes égouttées et un peu d’eau de cuisson.'],ingredients:[{...pasta,amount:'200',unit:'g',optional:false},{...lemon,amount:'1',unit:'pièce',optional:false},{...ricotta,amount:'150',unit:'g',optional:false}],updatedAt:now},
      {id:crypto.randomUUID(),title:'Carottes rôties au gingembre',summary:'À servir avec du yaourt ou une céréale du placard.',servings:2,prepMinutes:10,cookMinutes:30,difficulty:'facile',moodTags:['léger','parfumé'],dietaryTags:['végétarien'],seasonTags:['automne','hiver'],steps:['Couper les carottes en bâtonnets.','Mélanger avec huile, gingembre râpé, sel et poivre.','Rôtir à 210 °C environ 30 minutes.'],ingredients:[{...carrot,amount:'500',unit:'g',optional:false},{...ginger,amount:'1',unit:'cm',optional:false}],updatedAt:now}
    );
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS a_table_sessions (
      sid varchar NOT NULL PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS a_table_sessions_expire_idx ON a_table_sessions (expire);
    COMMENT ON TABLE a_table_sessions IS 'Sessions web temporaires ; elles ne contiennent pas de jeton d’accès fournisseur.';
    CREATE TABLE IF NOT EXISTS recipes (
      id text PRIMARY KEY, title text NOT NULL, summary text NOT NULL DEFAULT '', servings integer,
      prep_minutes integer, cook_minutes integer, difficulty text NOT NULL DEFAULT 'facile',
      mood_tags text[] NOT NULL DEFAULT '{}', dietary_tags text[] NOT NULL DEFAULT '{}', season_tags text[] NOT NULL DEFAULT '{}',
      source_url text NOT NULL DEFAULT '', steps jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    COMMENT ON TABLE recipes IS 'Recettes partagées du foyer, avec temps, étapes et qualificatifs.';
    CREATE TABLE IF NOT EXISTS ingredients (
      id text PRIMARY KEY, name text NOT NULL, name_key text NOT NULL UNIQUE, category text NOT NULL DEFAULT 'Autres',
      stock_state text NOT NULL DEFAULT 'unknown' CHECK (stock_state IN ('unknown','available','usual','missing')),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    COMMENT ON TABLE ingredients IS 'Référentiel des ingrédients et indication légère de disponibilité dans le placard.';
    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      recipe_id text NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      ingredient_id text NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
      amount text NOT NULL DEFAULT '', unit text NOT NULL DEFAULT '', optional boolean NOT NULL DEFAULT false,
      note text NOT NULL DEFAULT '', position integer NOT NULL DEFAULT 0,
      PRIMARY KEY (recipe_id, ingredient_id, position)
    );
    COMMENT ON TABLE recipe_ingredients IS 'Lien ordonné entre une recette et ses ingrédients, quantités et notes.';
    CREATE INDEX IF NOT EXISTS recipes_updated_idx ON recipes(updated_at DESC);
    CREATE INDEX IF NOT EXISTS recipe_ingredients_ingredient_idx ON recipe_ingredients(ingredient_id);
  `);
}
async function callModel(messages, userSub) {
  const response = await fetch(coreEndpoint('/v1/chat/completions'), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${coreToken}`,
      'Content-Type': 'application/json',
      ...(userSub ? {'X-MA-User': userSub} : {})
    },
    body: JSON.stringify({ messages, temperature: 0.25 })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || `Le service IA répond ${response.status}.`);
  const text = body?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Le service IA n’a pas renvoyé de réponse.');
  return text;
}

app.get('/healthz', (_req,res) => res.status(200).json({status:'ok'}));
app.get('/auth/login', async (req,res) => {
  if (isDevelopment) return res.redirect('/');
  try {
    const client = await getOidcClient();
    const verifier = oidc.randomPKCECodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    req.session.oidc = { verifier, state, nonce };
    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: new URL('/auth/callback', appBase(req)).toString(),
      scope: 'openid profile email', code_challenge: challenge, code_challenge_method: 'S256', state, nonce
    });
    res.redirect(url.href);
  } catch (error) {
    console.error('OIDC login setup failed:', error.message);
    res.redirect('/?loginError=1');
  }
});
app.get('/auth/callback', async (req,res) => {
  try {
    const client = await getOidcClient();
    const currentUrl = new URL(req.originalUrl, `${req.protocol}://${req.get('host')}`);
    const expected = req.session.oidc;
    if (!expected?.verifier || !expected?.state || !expected?.nonce) throw new Error('État de connexion manquant.');
    const tokens = await oidc.authorizationCodeGrant(client, currentUrl, {
      pkceCodeVerifier: expected.verifier, expectedState: expected.state, expectedNonce: expected.nonce
    });
    const claims = tokens.claims();
    const user = {
      sub: claims.sub,
      email: claims.email ?? '',
      name: claims.name ?? claims.preferred_username ?? claims.email ?? 'Utilisateur',
      roles: Array.isArray(claims.roles) ? claims.roles : []
    };
    await new Promise((resolve,reject)=>req.session.regenerate(error=>error?reject(error):resolve()));
    req.session.user = user;
    res.redirect('/');
  } catch (error) {
    console.error('OIDC callback failed:', error.message);
    res.redirect('/?loginError=1');
  }
});
app.get('/auth/logout', async (req,res) => {
  if (isDevelopment) return res.redirect('/');
  let logoutUrl = new URL('/', appBase(req)).toString();
  try {
    const client = await getOidcClient();
    const endpoint = client.serverMetadata().end_session_endpoint;
    if (endpoint) {
      const url = new URL(endpoint);
      url.searchParams.set('post_logout_redirect_uri', new URL('/',appBase(req)).toString());
      logoutUrl = url.toString();
    }
  } catch (error) { console.error('OIDC logout setup failed:', error.message); }
  await new Promise(resolve=>req.session.destroy(()=>resolve()));
  res.clearCookie('a-table.sid', { httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV==='production' });
  res.redirect(logoutUrl);
});
app.get('/api/session', (req,res) => {
  const user=currentUser(req);
  if (!user) return res.json({user:null});
  res.json({user:{sub:user.sub,email:user.email,name:user.name,roles:user.roles}});
});
app.get('/api/recipes', requireMember, async (_req,res) => {
  try { res.json(await listRecipes()); } catch(error) { console.error(error); res.status(500).json({error:'Impossible de charger les recettes.'}); }
});
app.get('/api/ingredients', requireMember, async (_req,res) => {
  try { res.json(await listIngredients()); } catch(error) { console.error(error); res.status(500).json({error:'Impossible de charger les ingrédients.'}); }
});
app.patch('/api/ingredients/:id/stock', requireMember, async (req,res) => {
  try {
    const changed=await changeStock(req.params.id, String(req.body?.stockState ?? ''));
    if(!changed) return res.status(404).json({error:'Ingrédient introuvable.'});
    res.json({ok:true});
  } catch(error) { res.status(400).json({error:error.message}); }
});
app.post('/api/assistant/parse', requireEditor, async (req,res) => {
  const text=String(req.body?.text ?? '').trim();
  if(text.length<8 || text.length>12000) return res.status(400).json({error:'La recette doit contenir entre 8 et 12 000 caractères.'});
  try {
    const known=(await listIngredients()).slice(0,150).map(item=>item.name);
    const raw=await callModel([
      {role:'system',content:`Tu es le bibliothécaire culinaire de « À table ». Tu aides à transformer une recette dictée ou copiée en fiche claire, en français. Ne complète jamais une quantité, un ingrédient ou une étape par invention. Garde les détails absents vides et propose au plus trois questions de vérification. Réutilise les noms d’ingrédients connus quand c’est clairement le même ingrédient. Réponds uniquement avec un objet JSON valide, sans Markdown, de forme : {"questions":[],"recipe":{"title":"","summary":"","servings":null,"prepMinutes":null,"cookMinutes":null,"difficulty":"facile","moodTags":[],"dietaryTags":[],"seasonTags":[],"sourceUrl":"","ingredients":[{"name":"","amount":"","unit":"","category":"","optional":false,"note":""}],"steps":[]}}. Utilise les tags d’envie utiles (léger, frais, réconfortant, rapide, épicé, etc.), quelques tags de régime si explicitement indiqués, et une saison seulement si elle est évidente.`},
      {role:'user',content:`Ingrédients déjà connus dans le carnet : ${known.join(', ') || 'aucun'}\n\nTexte de la recette à structurer :\n${text}`}
    ],req.user.sub);
    const parsed=safeJson(raw);
    const recipe=normalizeRecipeDraft(parsed.recipe ?? parsed);
    res.json({recipe,questions:Array.isArray(parsed.questions)?parsed.questions.map(String).slice(0,3):[]});
  } catch(error) {
    console.error('Recipe parse failed:',error.message);
    const message=/not available|no model|provider|configuration|model/i.test(error.message)
      ? 'L’assistant IA n’est pas encore configuré sur cette installation.'
      : 'La recette n’a pas pu être structurée. Réessayez ou saisissez-la dans une fiche vide.';
    res.status(503).json({error:message});
  }
});
app.post('/api/assistant/choose', requireMember, async (req,res) => {
  const message=String(req.body?.message ?? '').trim();
  if(!message || message.length>700) return res.status(400).json({error:'Décrivez votre envie en 1 à 700 caractères.'});
  try {
    const all=await listRecipes();
    if(!all.length) return res.json({reply:'Le carnet est vide pour le moment. Ajoutez quelques recettes et je pourrai choisir parmi elles.',recipes:[]});
    const candidates=all.slice(0,50).map(recipe=>({
      id:recipe.id,title:recipe.title,summary:recipe.summary,prepMinutes:recipe.prepMinutes,cookMinutes:recipe.cookMinutes,
      moodTags:recipe.moodTags,dietaryTags:recipe.dietaryTags,seasonTags:recipe.seasonTags,
      ingredients:(recipe.ingredients??[]).map(item=>({name:item.name,amount:item.amount,unit:item.unit,optional:item.optional,stockState:item.stockState}))
    }));
    const history=Array.isArray(req.body?.history)?req.body.history.slice(-8).filter(item=>['user','assistant'].includes(item?.role)).map(item=>({role:item.role,content:String(item.content??'').slice(0,700)})):[];
    const prompt=[
      {role:'system',content:`Tu aides un couple à choisir quoi cuisiner, avec chaleur et sans blabla. Le catalogue fourni est la seule source de vérité : ne propose jamais un plat absent. Utilise les envies et les précisions de la conversation. Si « privilégier ce qu’on a » est vrai, favorise les recettes dont les ingrédients sont déjà disponibles ou habituels, mais ne bannis pas automatiquement les autres. Réponds uniquement en JSON valide : {"reply":"une ou deux phrases naturelles en français","ids":["identifiants exacts, au plus 3"]}. Si aucune recette ne correspond parfaitement, propose les meilleures voisines et explique l’écart. N’invente aucun ingrédient absent de la fiche.`},
      ...history,
      {role:'user',content:`Demande actuelle : ${message}\nPrivilégier le placard : ${req.body?.preferAvailable===false?'non':'oui'}\nCatalogue : ${JSON.stringify(candidates)}`}
    ];
    let chosen=[];let reply='';
    try {
      const raw=await callModel(prompt,req.user.sub);
      const parsed=safeJson(raw);
      const ids=Array.isArray(parsed.ids)?parsed.ids.map(String):[];
      chosen=ids.map(id=>all.find(recipe=>recipe.id===id)).filter(Boolean).slice(0,3);
      reply=String(parsed.reply??'').trim().slice(0,800);
    } catch(error) {
      console.warn('Chooser fallback:',error.message);
    }
    if(!chosen.length) {
      const fallback=fallbackRecommendations(all,message);
      chosen=fallback.map(item=>item.recipe);
      reply=chosen.length
        ? 'Je n’ai pas réussi à consulter l’assistant cette fois, alors je vous propose les recettes du carnet qui collent le mieux à cette envie.'
        : 'Je n’ai pas encore trouvé de recette à proposer. Ajoutez-en quelques-unes au carnet.';
    }
    res.json({reply,recipes:chosen});
  } catch(error) { console.error('Chooser failed:',error); res.status(500).json({error:'Impossible de parcourir les recettes pour le moment.'}); }
});
app.post('/api/recipes', requireEditor, async (req,res) => {
  try { const recipe=await saveRecipe(req.body??{}); res.status(201).json(recipe); }
  catch(error) { res.status(400).json({error:error.message}); }
});
app.put('/api/recipes/:id', requireEditor, async (req,res) => {
  try { const recipe=await saveRecipe(req.body??{}, req.params.id); res.json(recipe); }
  catch(error) { res.status(400).json({error:error.message}); }
});
app.delete('/api/recipes/:id', requireEditor, async (req,res) => {
  try {
    const removed=await deleteRecipe(req.params.id);
    if(!removed) return res.status(404).json({error:'Recette introuvable.'});
    res.status(204).end();
  } catch(error) { console.error(error); res.status(500).json({error:'La recette n’a pas pu être supprimée.'}); }
});
app.get('/api/export.json', requireMember, async (_req,res) => {
  try {
    const [recipes,ingredients]=await Promise.all([listRecipes(),listIngredients()]);
    res.setHeader('Content-Disposition',`attachment; filename="a-table-export-${new Date().toISOString().slice(0,10)}.json"`);
    res.json({schemaVersion:1,exportedAt:new Date().toISOString(),recipes,ingredients});
  } catch(error) { console.error(error); res.status(500).json({error:'Export impossible pour le moment.'}); }
});

app.use((error,_req,res,_next)=>{
  console.error('Unhandled request error:',error);
  res.status(500).json({error:'Une erreur est survenue.'});
});

async function start() {
  await initDatabase();
  const server=app.listen(PORT,'0.0.0.0',()=>console.log(`À table écoute sur ${PORT}`));
  const shutdown=async()=>{server.close();if(pool)await pool.end();process.exit(0);};
  process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch(error=>{console.error('Startup failed:',error);process.exit(1);});
}
export { app, normalizeRecipeDraft, listRecipes, listIngredients };
