const main = document.querySelector('#main');
const shell = document.querySelector('#shell');
const signin = document.querySelector('#signin');
const dialog = document.querySelector('#recipe-dialog');
const toast = document.querySelector('#toast');
const state = { user: null, recipes: [], ingredients: [], view: 'home', chat: [], draft: null, editingId: null, filter: '' };

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const minutesLabel = recipe => {
  const total = (Number(recipe.prepMinutes) || 0) + (Number(recipe.cookMinutes) || 0);
  return total ? `${total} min` : 'Temps à préciser';
};
const tagHtml = (tag, cls = '') => `<span class="tag ${cls}">${escapeHtml(tag)}</span>`;
function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2900);
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers ?? {}) }
  });
  if (response.status === 401) {
    signin.hidden = false; shell.hidden = true;
    throw new Error('Votre session a expiré. Reconnectez-vous.');
  }
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || `Erreur ${response.status}`);
  return data;
}
function isEditor() { return Boolean(state.user?.roles?.some(role => ['editor','admin'].includes(role))); }
function setView(view, preserveDraft = false) {
  if (view === 'add' && !preserveDraft) { state.draft = null; state.editingId = null; }
  state.view = view;
  document.querySelectorAll('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  render();
}
function recipeCard(recipe) {
  const total = (recipe.ingredients ?? []).filter(item => !item.optional).length;
  const available = (recipe.ingredients ?? []).filter(item => !item.optional && ['available','usual'].includes(item.stockState)).length;
  const missing = (recipe.ingredients ?? []).filter(item => !item.optional && item.stockState === 'missing').length;
  const availability = total ? (missing === 0 && available >= total ? 'Ça se cuisine' : `${available}/${total} ingrédients là`) : 'Placard à préciser';
  const tags = [...(recipe.moodTags ?? []), ...(recipe.dietaryTags ?? [])].slice(0, 3);
  return `<article class="recipe-card" data-recipe="${escapeHtml(recipe.id)}" tabindex="0" role="button" aria-label="Voir ${escapeHtml(recipe.title)}">
    <div class="recipe-meta">${escapeHtml(minutesLabel(recipe))} <span aria-hidden="true">·</span> ${escapeHtml(availability)}</div>
    <h3>${escapeHtml(recipe.title)}</h3>
    <p class="recipe-summary">${escapeHtml(recipe.summary || 'Une recette à retrouver dans votre carnet.')}</p>
    <div class="tag-row">${tags.map((tag,i) => tagHtml(tag, i===0?'green':'')).join('')}</div>
  </article>`;
}
function emptyState(title, copy, action = '') {
  return `<div class="empty-state"><span class="empty-icon">✳</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(copy)}</p>${action}</div>`;
}
function renderHome() {
  const recent = state.recipes.slice(0, 3);
  const count = state.recipes.length;
  const pantryCount = state.ingredients.filter(item => ['available','usual'].includes(item.stockState)).length;
  main.innerHTML = `<section class="home-hero">
    <div class="home-copy">
      <p class="eyebrow">VOTRE PETITE MÉMOIRE CULINAIRE</p>
      <h1>On mange<br>quoi ce soir<span style="color:var(--tomato)"> ?</span></h1>
      <p class="lede">Les recettes sont déjà là. Donnez une envie, et on retrouve ensemble celle qui vous avait échappé.</p>
      <div class="hero-note"><span class="dot"></span><span>${plural(count, 'recette')} gardée${count===1?'':'s'} · ${plural(pantryCount, 'ingrédient')} marqué${pantryCount===1?'':'s'} disponible${pantryCount===1?'':'s'}</span></div>
    </div>
    <form id="choose-form" class="ask-card">
      <label class="ask-label" for="wish">Qu’est-ce qui vous ferait envie ?</label>
      <textarea id="wish" class="ask-input" placeholder="Un truc léger et frais, pas trop long à préparer…" maxlength="700"></textarea>
      <div class="ask-bottom"><label class="check-label"><input id="use-pantry" type="checkbox" checked> Privilégier ce qu’on a</label><button class="button primary" type="submit">Trouve-moi des idées <span aria-hidden="true">→</span></button></div>
      <div id="chat-log" class="chat-log">${state.chat.map(item => `<div class="chat-message ${item.role==='user'?'user':'assistant'}">${escapeHtml(item.content)}</div>`).join('')}</div>
      <div id="choice-results" class="recipe-grid" style="margin-top:14px">${(state.chat.at(-1)?.recipes ?? []).map(recipeCard).join('')}</div>
    </form>
  </section>
  <section class="suggestions"><div class="section-head"><div><p class="eyebrow">À GARDER EN TÊTE</p><h2>Vos recettes</h2></div><button class="button secondary small" data-view="recipes">Tout voir <span aria-hidden="true">→</span></button></div>
    ${recent.length ? `<div class="recipe-grid">${recent.map(recipeCard).join('')}</div>` : emptyState('La mémoire est encore vide', 'Ajoutez quelques recettes pour que les idées puissent remonter au bon moment.', isEditor()?'<button class="button primary" data-view="add">Ajouter une première recette</button>':'')}
  </section>`;
  document.querySelector('#choose-form').addEventListener('submit', onChoose);
  bindRecipeCards();
  bindViewButtons();
}
function renderRecipes() {
  const filtered = state.recipes.filter(recipe => `${recipe.title} ${recipe.summary} ${(recipe.moodTags??[]).join(' ')} ${(recipe.ingredients??[]).map(i=>i.name).join(' ')}`.toLocaleLowerCase('fr').includes(state.filter.toLocaleLowerCase('fr')));
  main.innerHTML = `<section class="page-intro"><p class="eyebrow">LE RÉPERTOIRE</p><h2>Les recettes à portée de main</h2><p class="lede">Le catalogue se construit au fil des envies, pas besoin de tout saisir d’un coup.</p></section>
  <div class="toolbar"><input class="search-input" id="recipe-search" type="text" placeholder="Chercher une recette, un ingrédient, une envie…" value="${escapeHtml(state.filter)}">${isEditor()?'<button class="button primary" data-view="add">+ Ajouter une recette</button>':''}<span class="section-kicker">${plural(filtered.length, 'résultat')}</span></div>
  ${filtered.length ? `<div class="recipe-grid">${filtered.map(recipeCard).join('')}</div>` : emptyState(state.filter?'Rien ne ressort pour cette recherche':'Pas encore de recettes', state.filter?'Essayez un autre mot ou cherchez par ingrédient.':'Ajoutez quelques recettes pour que votre répertoire prenne vie.', isEditor()?'<button class="button primary" data-view="add">Ajouter une recette</button>':'')}`;
  document.querySelector('#recipe-search').addEventListener('input', event => { state.filter = event.target.value; const pos = event.target.selectionStart; renderRecipes(); const input = document.querySelector('#recipe-search'); input.focus(); input.setSelectionRange(pos,pos); });
  bindRecipeCards(); bindViewButtons();
}
const stockNames = { unknown:'Je ne sais pas', available:'À la maison', usual:'Toujours là', missing:'À racheter' };
function renderPantry() {
  const list = [...state.ingredients].sort((a,b)=>a.name.localeCompare(b.name,'fr'));
  main.innerHTML = `<section class="page-intro"><p class="eyebrow">LE PLACARD, SANS INVENTAIRE PÉNIBLE</p><h2>Ce qu’on a sous la main</h2><p class="lede">Mettez à jour seulement ce qui vous aide à choisir. « Toujours là » convient aux basiques du placard.</p></section>
  ${list.length ? `<div class="pantry-list">${list.map(item=>`<div class="pantry-row"><div><div class="pantry-name">${escapeHtml(item.name)}</div><div class="pantry-used">Dans ${item.recipeCount} recette${item.recipeCount===1?'':'s'}</div></div><div class="stock-control">${Object.entries(stockNames).map(([key,label])=>`<button class="stock-button ${key==='missing'?'missing':''} ${item.stockState===key?'selected':''}" data-stock="${key}" data-ingredient="${escapeHtml(item.id)}">${label}</button>`).join('')}</div></div>`).join('')}</div>` : emptyState('Aucun ingrédient à suivre pour l’instant', 'Les ingrédients sont ajoutés automatiquement quand une recette est enregistrée.')}`;
  document.querySelectorAll('[data-stock]').forEach(button=>button.addEventListener('click', async()=>{
    try { await api(`/api/ingredients/${encodeURIComponent(button.dataset.ingredient)}/stock`, {method:'PATCH',body:JSON.stringify({stockState:button.dataset.stock})}); await loadData(); renderPantry(); }
    catch(error) { notify(error.message); }
  }));
}
function renderAdd() {
  const editing = Boolean(state.editingId);
  main.innerHTML = `<section class="page-intro"><p class="eyebrow">ENRICHIR LE RÉPERTOIRE</p><h2>${editing?'Modifier la fiche':'Une recette de plus ?'}</h2><p class="lede">Collez votre recette comme vous l’avez. L’assistant la met en forme, puis vous validez avant qu’elle rejoigne la bibliothèque.</p></section>
  <div class="add-layout"><section class="add-panel"><h3>La recette, en vrac</h3><p>Copiez ingrédients, étapes, notes ou proportions. Les détails absents resteront à compléter, rien ne sera inventé.</p><textarea id="recipe-source" class="recipe-text" placeholder="Ex. Pour deux : 200 g de pâtes, un citron, de la ricotta… Faire cuire les pâtes, mélanger avec le zeste et la ricotta…" maxlength="12000"></textarea>
    <div class="add-actions"><button id="blank-recipe" class="button secondary small" type="button">Partir d’une fiche vide</button><button id="parse-recipe" class="button primary" type="button">Structurer la recette →</button></div><div id="parse-note" style="margin-top:13px"></div></section>
    <section id="draft-container" class="draft-panel"><h3>Fiche à valider</h3><p class="muted">La recette apparaîtra ici avant d’être enregistrée.</p><div id="draft-form"></div></section></div>`;
  document.querySelector('#parse-recipe').addEventListener('click', parseRecipe);
  document.querySelector('#blank-recipe').addEventListener('click',()=>{state.editingId=null;state.draft={title:'',summary:'',servings:2,prepMinutes:null,cookMinutes:null,difficulty:'facile',moodTags:[],dietaryTags:[],seasonTags:[],ingredients:[],steps:[]}; renderDraft();});
  if (state.draft) renderDraft();
}
function renderDraft() {
  const host = document.querySelector('#draft-form');
  if (!host || !state.draft) return;
  const d = state.draft;
  host.innerHTML = `<form id="save-draft" class="draft-form">
    <div class="form-field"><label for="draft-title">Nom de la recette</label><input id="draft-title" type="text" value="${escapeHtml(d.title)}" required maxlength="180"></div>
    <div class="form-field"><label for="draft-summary">En quelques mots</label><input id="draft-summary" type="text" value="${escapeHtml(d.summary)}" maxlength="500" placeholder="Une phrase pour s’en souvenir"></div>
    <div class="form-grid"><div class="form-field"><label for="draft-servings">Portions</label><input id="draft-servings" type="number" min="1" max="40" value="${d.servings ?? ''}"></div><div class="form-field"><label for="draft-prep">Préparation (min)</label><input id="draft-prep" type="number" min="0" max="1440" value="${d.prepMinutes ?? ''}"></div><div class="form-field"><label for="draft-cook">Cuisson (min)</label><input id="draft-cook" type="number" min="0" max="1440" value="${d.cookMinutes ?? ''}"></div></div>
    <div class="form-field"><label>Ingrédients</label><div id="ingredient-editor" class="ingredient-editor">${(d.ingredients??[]).map(ingredientRow).join('')}</div><button id="add-ingredient" class="button secondary small" type="button">+ Ajouter un ingrédient</button></div>
    <div class="form-field"><label for="draft-steps">Étapes (une par ligne)</label><textarea id="draft-steps" class="step-text">${escapeHtml((d.steps??[]).join('\n'))}</textarea></div>
    <div class="form-field"><label for="draft-moods">Envies / ambiances (séparées par des virgules)</label><input id="draft-moods" type="text" value="${escapeHtml((d.moodTags??[]).join(', '))}" placeholder="léger, frais, réconfortant"></div>
    <div class="form-field"><label for="draft-dietary">Repères (séparés par des virgules)</label><input id="draft-dietary" type="text" value="${escapeHtml((d.dietaryTags??[]).join(', '))}" placeholder="végétarien, sans gluten"></div>
    <div class="form-field"><label for="draft-seasons">Saisons (séparées par des virgules)</label><input id="draft-seasons" type="text" value="${escapeHtml((d.seasonTags??[]).join(', '))}" placeholder="été, printemps"></div>
    <button class="button primary draft-submit" type="submit">${state.editingId?'Enregistrer les modifications':'Enregistrer la recette'}</button>
  </form>`;
  host.querySelector('#add-ingredient').addEventListener('click',()=>{state.draft.ingredients.push({name:'',amount:'',unit:'',optional:false,note:''}); renderDraft();});
  host.querySelector('#ingredient-editor').addEventListener('click',event=>{const button=event.target.closest('[data-remove-ing]'); if(button){state.draft.ingredients.splice(Number(button.dataset.removeIng),1); renderDraft();}});
  host.querySelector('#save-draft').addEventListener('submit', saveDraft);
}
function ingredientRow(item, index) {
  return `<div class="ingredient-edit-row"><input aria-label="Quantité" data-ing="amount" data-index="${index}" value="${escapeHtml(item.amount)}" placeholder="200 g"><input aria-label="Ingrédient" data-ing="name" data-index="${index}" value="${escapeHtml(item.name)}" placeholder="Ingrédient"><input aria-label="Unité" data-ing="unit" data-index="${index}" value="${escapeHtml(item.unit)}" placeholder="note"><button class="icon-button" type="button" data-remove-ing="${index}" aria-label="Supprimer">×</button></div>`;
}
async function parseRecipe() {
  const source = document.querySelector('#recipe-source').value.trim();
  if (!source) { notify('Collez d’abord la recette à structurer.'); return; }
  const button = document.querySelector('#parse-recipe');
  const note = document.querySelector('#parse-note');
  button.disabled = true; button.textContent = 'Je la mets en forme…'; note.innerHTML = '<div class="loading">Lecture de la recette en cours…</div>';
  try {
    const result = await api('/api/assistant/parse', {method:'POST',body:JSON.stringify({text:source})});
    state.draft = result.recipe;
    renderDraft();
    note.innerHTML = result.questions?.length ? `<div class="notice">À vérifier avant d’enregistrer : ${escapeHtml(result.questions.join(' · '))}</div>` : '<div class="notice">Fiche préparée. Relisez les quantités et les étapes, puis enregistrez.</div>';
  } catch(error) {
    note.innerHTML = `<div class="notice">${escapeHtml(error.message)} Vous pouvez partir d’une fiche vide et saisir les éléments vous-même.</div>`;
  } finally { button.disabled = false; button.textContent = 'Structurer la recette →'; }
}
async function saveDraft(event) {
  event.preventDefault();
  const d = state.draft;
  const ingredients = [...document.querySelectorAll('[data-ing="name"]')].map((input,index)=>({
    name: input.value.trim(), amount: document.querySelector(`[data-ing="amount"][data-index="${index}"]`)?.value.trim() ?? '',
    unit: document.querySelector(`[data-ing="unit"][data-index="${index}"]`)?.value.trim() ?? '', category: d.ingredients[index]?.category ?? 'Autres',
    optional: Boolean(d.ingredients[index]?.optional), note: d.ingredients[index]?.note ?? ''
  })).filter(item=>item.name);
  const commaList = id => document.querySelector(id).value.split(',').map(value=>value.trim()).filter(Boolean);
  const payload = {
    ...d, title:document.querySelector('#draft-title').value.trim(), summary:document.querySelector('#draft-summary').value.trim(),
    servings:Number(document.querySelector('#draft-servings').value)||null, prepMinutes:Number(document.querySelector('#draft-prep').value)||null,
    cookMinutes:Number(document.querySelector('#draft-cook').value)||null, ingredients,
    steps:document.querySelector('#draft-steps').value.split('\n').map(value=>value.trim()).filter(Boolean),
    moodTags:commaList('#draft-moods'), dietaryTags:commaList('#draft-dietary'), seasonTags:commaList('#draft-seasons')
  };
  try {
    const editing = Boolean(state.editingId);
    await api(editing?`/api/recipes/${encodeURIComponent(state.editingId)}`:'/api/recipes',{method:editing?'PUT':'POST',body:JSON.stringify(payload)});
    state.draft=null; state.editingId=null; document.querySelector('#recipe-source').value=''; await loadData(); notify(editing?'Modifications enregistrées.':'Recette enregistrée.'); setView('recipes');
  } catch(error) { notify(error.message); }
}
async function onChoose(event) {
  event.preventDefault();
  const box = document.querySelector('#wish');
  const message = box.value.trim();
  if (!message) { notify('Dites-nous ce qui vous ferait envie.'); box.focus(); return; }
  const prior = state.chat.slice(-8).map(({role,content})=>({role,content}));
  state.chat.push({role:'user',content:message}); box.value='';
  const log = document.querySelector('#chat-log');
  log.innerHTML = state.chat.map(item=>`<div class="chat-message ${item.role==='user'?'user':'assistant'}">${escapeHtml(item.content)}</div>`).join('');
  const results = document.querySelector('#choice-results');
  results.innerHTML = '<div class="loading">Je fouille dans vos recettes…</div>';
  const button = event.submitter; if(button){button.disabled=true;button.textContent='Un instant…';}
  try {
    const data = await api('/api/assistant/choose',{method:'POST',body:JSON.stringify({message,history:prior,preferAvailable:document.querySelector('#use-pantry').checked})});
    state.chat.push({role:'assistant',content:data.reply,recipes:data.recipes});
    log.innerHTML = state.chat.map(item=>`<div class="chat-message ${item.role==='user'?'user':'assistant'}">${escapeHtml(item.content)}</div>`).join('');
    results.innerHTML = data.recipes.length ? data.recipes.map(recipeCard).join('') : emptyState('Le carnet est encore vide','Ajoutez des recettes pour que je puisse choisir dans votre répertoire.',isEditor()?'<button class="button primary" data-view="add">Ajouter une recette</button>':'');
    bindRecipeCards();bindViewButtons();
  } catch(error) { results.innerHTML=''; notify(error.message); }
  finally { if(button){button.disabled=false;button.innerHTML='Trouve-moi des idées <span aria-hidden="true">→</span>';} }
}
function bindRecipeCards() {
  document.querySelectorAll('[data-recipe]').forEach(card=>{
    const open=()=>showRecipe(card.dataset.recipe);
    card.addEventListener('click',open); card.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open();}});
  });
}
function bindViewButtons() { document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>setView(button.dataset.view))); }
function showRecipe(id) {
  const recipe = state.recipes.find(item=>item.id===id) ?? state.chat.flatMap(item=>item.recipes??[]).find(item=>item.id===id);
  if(!recipe) return;
  const ingredients = (recipe.ingredients??[]).map(item=>`<li>${escapeHtml([item.amount,item.unit,item.name].filter(Boolean).join(' '))}${item.optional?' <span class="muted">(facultatif)</span>':''}</li>`).join('');
  const steps = (recipe.steps??[]).map(step=>`<li>${escapeHtml(step)}</li>`).join('');
  dialog.innerHTML = `<div class="dialog-inner"><div class="dialog-top"><div><p class="eyebrow">${escapeHtml(minutesLabel(recipe))}${recipe.servings?` · ${escapeHtml(recipe.servings)} portions`:''}</p><h2>${escapeHtml(recipe.title)}</h2></div><button class="dialog-close" aria-label="Fermer">×</button></div>
    <p class="dialog-summary">${escapeHtml(recipe.summary||'')}</p><div class="tag-row">${[...(recipe.moodTags??[]),...(recipe.dietaryTags??[])].map((tag,i)=>tagHtml(tag,i===0?'green':'')).join('')}</div>
    <div class="detail-columns"><section><h4>Ingrédients</h4><ul class="ingredient-list">${ingredients||'<li>À compléter</li>'}</ul></section><section><h4>Étapes</h4><ol class="steps-list">${steps||'<li>À compléter</li>'}</ol></section></div>
    ${isEditor()?`<div class="dialog-actions" style="gap:8px"><button class="button secondary small" data-edit="${escapeHtml(recipe.id)}">Modifier la fiche</button><button class="button secondary small" data-delete="${escapeHtml(recipe.id)}">Supprimer cette recette</button></div>`:''}</div>`;
  dialog.querySelector('.dialog-close').addEventListener('click',()=>dialog.close());
  dialog.querySelector('[data-edit]')?.addEventListener('click',()=>{
    state.draft=JSON.parse(JSON.stringify(recipe)); state.editingId=recipe.id; dialog.close(); setView('add',true);
  });
  dialog.querySelector('[data-delete]')?.addEventListener('click',async()=>{
    if(!confirm(`Supprimer « ${recipe.title} » ?`)) return;
    try {await api(`/api/recipes/${encodeURIComponent(recipe.id)}`,{method:'DELETE'});dialog.close();await loadData();render();notify('Recette supprimée.');}catch(error){notify(error.message);}
  });
  dialog.showModal();
}
async function loadData() {
  const [recipes,ingredients]=await Promise.all([api('/api/recipes'),api('/api/ingredients')]);
  state.recipes=recipes;state.ingredients=ingredients;
  document.querySelector('#recipe-count').textContent=recipes.length;
  document.querySelector('#footer-count').textContent=`${recipes.length} recette${recipes.length===1?'':'s'} · données exportables`;
}
function render() {
  if(state.view==='home') renderHome();
  else if(state.view==='recipes') renderRecipes();
  else if(state.view==='pantry') renderPantry();
  else if(state.view==='add') renderAdd();
}
async function start() {
  document.querySelector('#signin-error').hidden=!new URLSearchParams(location.search).has('loginError');
  try {
    const session=await api('/api/session');
    if(!session.user){signin.hidden=false;shell.hidden=true;return;}
    state.user=session.user;
    if (!session.user.roles?.some(role => ['member','editor','admin'].includes(role))) {
      document.querySelector('#signin-error').textContent='Votre compte est connecté, mais il n’a pas encore reçu le rôle member. Demandez à l’administrateur de l’installation de vous ajouter.';
      document.querySelector('#signin-error').hidden=false; signin.hidden=false; shell.hidden=true; return;
    }
    document.querySelector('#user-name').textContent=session.user.name||session.user.email||'Connecté';
    document.querySelector('#add-nav').hidden=!isEditor();
    await loadData();signin.hidden=true;shell.hidden=false;render();
  } catch(error) {
    if(error.message.includes('session')) return;
    signin.hidden=false;shell.hidden=true;
  }
}
start();
