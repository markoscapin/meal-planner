// Prompt builders. Every prompt asks for one JSON shape the routes validate.
import { KINDS } from "../routes/recipes.js";

export const LANG_NAME = { en: "English", it: "Italian", ja: "Japanese" };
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
  const instr =
    mode === "translate"
      ? `Translate the whole recipe (name, ingredients and steps) into this language: ${value}. Keep the quantities as they are.`
      : mode === "scale"
      ? `Rescale it from ${recipe.servings || "its current number of"} servings to ${value} servings. Adjust every quantity, rounding to practical kitchen amounts, and set "servings" to ${value}. Only change steps where amounts, pan sizes or cooking times need it. Keep the recipe's original language.`
      : `Adapt it: ${value}. Replace ingredients with good substitutes, update the steps to match, and add a short tag in parentheses at the end of the name, like "(vegan)". Keep the recipe's original language.`;
  const plain = { name: recipe.name, time: recipe.time_min, servings: recipe.servings, ingredients: recipe.ingredients, steps: recipe.steps };
  return `Here is a recipe as JSON:\n${j(plain)}\n\n${instr} ${KIND_LINE}\nReply with only the complete recipe as JSON in this shape:\n${SHAPE}`;
}

export function autoplanPrompt({ recipes, slots, already, notes, lang }) {
  return `You plan home meals. Fill each empty slot with one recipe id from the list.
Recipes: ${j(recipes)}
Empty slots: ${j(slots)}
Already planned this week: ${j(already)}
Notes from the cook: ${notes || "none"}
Fit the meal type (breakfast recipes for breakfast), avoid repeating a recipe on consecutive days, and prefer quick recipes where the notes ask. Reuse recipes only if there aren't enough.
Write the "note" in ${LANG_NAME[lang]}.
Reply with only JSON: {"plan":[{"date":"2026-10-16","meal":"dinner","id":"<recipe id>"}],"note":"one short sentence about the plan"}`;
}

export function tidyPrompt({ items, lang }) {
  return `Turn this shopping list into a tidy one for a supermarket trip.
Items (text, how many recipes use it, which recipes): ${j(items)}
Merge the same ingredient into one line and add up the quantities (e.g. "1 onion" + "2 onions" = "3 onions"). Keep units sensible. Skip water. Group by supermarket aisle (produce, meat and fish, dairy and eggs, bakery, pantry, spices, frozen, other), in the order you'd walk a store.
Write the aisle names and the item lines in ${LANG_NAME[lang]}; keep the recipe names in "from" exactly as given.
Reply with only JSON: {"groups":[{"aisle":"Produce","items":[{"text":"3 onions","from":["Soup","Curry"]}]}]}`;
}

export function suggestPrompt({ pref, have, skipped, lang }) {
  return `Suggest 6 recipes for a home cook to try.
Preferences: ${pref || "none given, so vary the cuisines and keep them realistic for a weeknight or weekend"}.
They already have these, so don't repeat them: ${j(have)}
They skipped these before, so avoid them and anything too similar: ${j(skipped)}
Each needs complete ingredients with quantities and clear steps. ${KIND_LINE} Write all text in ${LANG_NAME[lang]}.
Reply with only JSON: {"recipes":[{"name":"","kind":"other","pitch":"one short sentence on why it's worth making","time":30,"servings":2,"ingredients":["..."],"steps":["..."]}]}`;
}

export function fridgePrompt({ have, hasImages, recipes, lang }) {
  return `${hasImages ? 'The attached photos show the cook\'s fridge, pantry or ingredients. First list every food ingredient you can clearly see in "seen" (short names, no guesses about hidden items).\n' : ""}${have ? "The cook also says they have: " + have + "\n" : ""}Assume they also have basics: salt, pepper, oil, water.
Their saved recipes: ${j(recipes)}
Pick up to 4 saved recipes that best use what they have (skip ones that need many missing ingredients), and suggest 2 new recipes that use mostly what they have. ${KIND_LINE}
Write "seen", "uses", "missing" and the new recipes in ${LANG_NAME[lang]}.
Reply with only JSON: {"seen":["eggs","spinach"],"matches":[{"id":"<recipe id>","uses":["eggs"],"missing":["parmesan"]}],"ideas":[{"name":"","kind":"other","pitch":"one short sentence","time":20,"servings":2,"ingredients":["..."],"steps":["..."]}]}`;
}
