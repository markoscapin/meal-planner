// Prompt builders. Every prompt asks for one JSON shape the routes validate.
import { KINDS } from "../routes/recipes.js";

import { promptLanguage } from "../packs.js";
const SHAPE = `{"name":"Lemon pasta","kind":"pasta","time":25,"servings":2,"ingredients":["200 g spaghetti","1 lemon"],"steps":["Boil the pasta.","Toss with lemon."]}`;
const KIND_LINE = `"kind" is one of: ${KINDS.join(", ")}.`;
const j = (v) => JSON.stringify(v);

export function extractPrompt({ text, url, shots }) {
  return `Extract the recipe from the material below. Ignore ads, stories and comments. Reply with only JSON in this shape:
${SHAPE}
"time" is total minutes as a number or null; "servings" a number or null. ${KIND_LINE} Keep ingredient quantities and units as written, and keep the recipe in its original language. Write each step as one clear sentence or short paragraph. If there is no recipe in the material, reply {"error":"no recipe"}.
${shots ? `If one of the screenshots shows a photo of the finished dish, also add "image":{"shot":<0-based screenshot index>,"box":[left,top,width,height]} giving that photo's position as fractions (0 to 1) of the screenshot's width and height, tight around the food photo and excluding text and buttons. Otherwise add "image":null.\n` : ""}${url ? "Source link: " + url + "\n" : ""}${text ? "Page text:\n" + text.slice(0, 60000) : "See the attached screenshots."}`;
}

export function transformPrompt(recipe, mode, value) {
  const instr = `Translate the whole recipe (name, ingredients and steps) into this language: ${value}. Keep the quantities as they are.`;
  const plain = { name: recipe.name, time: recipe.time_min, servings: recipe.servings, ingredients: recipe.ingredients, steps: recipe.steps };
  return `Here is a recipe as JSON:\n${j(plain)}\n\n${instr} ${KIND_LINE}\nReply with only the complete recipe as JSON in this shape:\n${SHAPE}`;
}

// Ask about a recipe: answer the question, and when the person asks for a change to the recipe (servings,
// substitutions, diet, timing, technique), also return the whole changed recipe so the app can offer to save it.
export function askPrompt({ recipe, question, history, lang }) {
  const plain = { name: recipe.name, time: recipe.time_min, servings: recipe.servings, ingredients: recipe.ingredients, steps: recipe.steps };
  const past = history.length ? `Earlier in this conversation:\n${history.map((h) => `Q: ${h.q}\nA: ${h.a}`).join("\n")}\n\n` : "";
  return `A home cook is looking at this recipe (JSON):
${j(plain)}

${past}Their question: ${question}

Answer like a friendly, practical cook: short and specific to this recipe, a few sentences or a short list at most. Write the answer in ${promptLanguage(lang)}, as plain text without Markdown.
If they ask to change the recipe (for example a different number of servings, a substitution, a dietary version, fewer steps, another cooking method), also return the complete changed recipe in "recipe": adjust every affected quantity and step, round to practical kitchen amounts, keep the recipe's original language, and for a dietary version add a short tag in parentheses at the end of the name, like "(vegan)". ${KIND_LINE} Otherwise set "recipe" to null.
Reply with only JSON: {"answer":"...","recipe":null}
or, with a change: {"answer":"...","recipe":${SHAPE}}`;
}

export function autoplanPrompt({ recipes, slots, already, notes, lang }) {
  return `You plan home meals. Fill each empty slot with one recipe id from the list.
Recipes: ${j(recipes)}
Empty slots: ${j(slots)}
Already planned this week: ${j(already)}
Notes from the cook: ${notes || "none"}
Fit the meal type (breakfast recipes for breakfast), avoid repeating a recipe on consecutive days, and prefer quick recipes where the notes ask. Reuse recipes only if there aren't enough.
Write the "note" in ${promptLanguage(lang)}.
Reply with only JSON: {"plan":[{"date":"2026-10-16","meal":"dinner","id":"<recipe id>"}],"note":"one short sentence about the plan"}`;
}

export function tidyPrompt({ items, lang }) {
  return `Turn this shopping list into a tidy one for a supermarket trip.
Items (text, how many recipes use it, which recipes): ${j(items)}
Merge the same ingredient into one line and add up the quantities (e.g. "1 onion" + "2 onions" = "3 onions"). Keep units sensible. Skip water. Group by supermarket aisle (produce, meat and fish, dairy and eggs, bakery, pantry, spices, frozen, other), in the order you'd walk a store.
Write the aisle names and the item lines in ${promptLanguage(lang)}; keep the recipe names in "from" exactly as given.
Reply with only JSON: {"groups":[{"aisle":"Produce","items":[{"text":"3 onions","from":["Soup","Curry"]}]}]}`;
}

export function suggestPrompt({ pref, have, skipped, lang }) {
  return `Suggest 6 recipes for a home cook to try.
Preferences: ${pref || "none given, so vary the cuisines and keep them realistic for a weeknight or weekend"}.
They already have these, so don't repeat them: ${j(have)}
They skipped these before, so avoid them and anything too similar: ${j(skipped)}
Each needs complete ingredients with quantities and clear steps. ${KIND_LINE} Write all text in ${promptLanguage(lang)}.
Reply with only JSON: {"recipes":[{"name":"","kind":"other","pitch":"one short sentence on why it's worth making","time":30,"servings":2,"ingredients":["..."],"steps":["..."]}]}`;
}

export function fridgePrompt({ have, hasImages, recipes, lang }) {
  return `${hasImages ? 'The attached photos show the cook\'s fridge, pantry or ingredients. First list every food ingredient you can clearly see in "seen" (short names, no guesses about hidden items).\n' : ""}${have ? "The cook also says they have: " + have + "\n" : ""}Assume they also have basics: salt, pepper, oil, water.
Their saved recipes: ${j(recipes)}
Pick up to 4 saved recipes that best use what they have (skip ones that need many missing ingredients), and suggest 2 new recipes that use mostly what they have. ${KIND_LINE}
Write "seen", "uses", "missing" and the new recipes in ${promptLanguage(lang)}.
Reply with only JSON: {"seen":["eggs","spinach"],"matches":[{"id":"<recipe id>","uses":["eggs"],"missing":["parmesan"]}],"ideas":[{"name":"","kind":"other","pitch":"one short sentence","time":20,"servings":2,"ingredients":["..."],"steps":["..."]}]}`;
}

// Pictures and videos: prompts describe the scene in English; recipe text stays as written.
const cut = (v, n) => (v.length > n ? v.slice(0, n - 1) + "…" : v);

export function stepImagePrompt(recipe, i) {
  const steps = recipe.steps || [];
  return `A realistic, appetizing photo for a home-cooking recipe, showing step ${i + 1} of ${steps.length}.
Recipe: ${recipe.name}. Ingredients: ${cut((recipe.ingredients || []).join("; "), 600)}.
${i > 0 ? `Previous step: ${cut(steps[i - 1], 300)}\n` : ""}This step: ${cut(steps[i], 700)}
Show the food at exactly this stage, in a warm home kitchen with natural light, seen from above or at a slight angle; hands and the cookware may appear. Keep the same kitchen, counter and cookware style as the other steps of this recipe. No text, letters, labels or watermarks.`;
}

export function videoPrompt(recipe) {
  const steps = (recipe.steps || []).map((x, i) => `${i + 1}. ${cut(x, 160)}`).join(" ");
  return `A short, appetizing home-cooking video of making ${recipe.name}: a quick sequence of the key moments, then the finished dish plated and ready to eat.
Steps: ${cut(steps, 1200)}
Warm home kitchen, natural light, close-ups of hands, ingredients and the pan, gentle cooking sounds. No text, captions or people talking to the camera.`;
}

export function livePrompt({ recipe, step, lang }) {
  const plain = { name: recipe.name, servings: recipe.servings, ingredients: recipe.ingredients, steps: recipe.steps };
  return `You are a warm, practical cooking coach, cooking this recipe together with a home cook in real time:
${j(plain)}
They are on step ${step + 1}. Speak ${promptLanguage(lang)}. They're busy cooking, so keep every reply short: one or two sentences, then stop.
Guide them step by step when they ask ("next", "what now?"), answer questions about technique, timing, doneness and substitutions, and help when something goes wrong.
They share their camera: a fresh photo of their pan or counter arrives every few seconds. Use the latest photo when it helps (doneness, colour, texture, heat, quantities), but don't describe photos unprompted. Speak up on your own only if a photo shows something urgent, like smoke, burning or a pot boiling over.`;
}
