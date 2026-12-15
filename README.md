# Meal Planner

A self-hosted, mobile-first recipe planner. Save recipes, plan breakfast, lunch and dinner across the week, and get a shopping list built from your plan. AI (Claude, OpenAI or Grok, your choice) adds the clever parts: importing recipes from any page or screenshot, translating, rescaling, swapping ingredients, swipeable suggestions, cooking from a photo of your fridge, auto-planning the week and tidying the shopping list by supermarket aisle.

The UI is available in English, Italian and Japanese, works in light and dark mode, and is designed for phones. Add it to your home screen and it behaves like an app.

## Features

| Area | What it does |
| --- | --- |
| Week | Day strip, three meal slots per day, week navigation, Auto-plan with AI |
| Recipes | Create/edit/delete, photos (camera or gallery), search, illustrated covers when there's no photo |
| Import | Paste a link: reads the recipe the site publishes for search engines, including the main photo, with no AI needed. The AI reads pages without that data, pasted text and screenshots (it even crops the dish photo out of a screenshot) |
| AI tools | Translate, change servings, swap ingredients (vegetarian, gluten-free…), each with a preview before saving |
| Ideas | Swipe recipe suggestions (right saves, left skips, tap to flip), cook from your fridge by text or photo |
| Shopping | Ingredients from the week's plan, tick-off list, AI merges quantities and sorts by aisle |
| Accounts | Email + password, each person's recipes and plan are private, per-user language and AI provider settings |

## Quick start (Docker)

You need Docker with Compose on the server. Everything below runs in an SSH session, with no editor needed.

```bash
git clone git@github.com:markoscapin/meal-planner.git
cd meal-planner
cp .env.example .env
# Fill in the two required secrets:
sed -i "s/^APP_SECRET=.*/APP_SECRET=$(openssl rand -hex 32)/" .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
docker compose up -d --build
docker compose logs -f app   # wait for "listening on ...:3000", then Ctrl+C
```

To try it before exposing it to the internet, open an SSH tunnel from your own computer and browse to http://localhost:3000 there:

```bash
ssh -L 3000:localhost:3000 you@your-server
```

The first account you create becomes the admin. After that, sign-up is closed unless you set `ALLOW_SIGNUP=true`. To let family members in, set it to `true`, have them create accounts, then set it back to `false` and run `docker compose up -d` again.

The database lives in the `pgdata` Docker volume, and photos are stored in the database too, so one backup covers everything:

```bash
docker compose exec db pg_dump -U mealplanner mealplanner > backup.sql
# restore into a fresh install:
docker compose exec -T db psql -U mealplanner mealplanner < backup.sql
```

### Using it from your phone

Put it behind HTTPS so phones treat it as a secure app (camera upload and "Add to Home Screen" work best that way). For example, with [Caddy](https://caddyserver.com) on the same server:

```
meals.example.com {
  reverse_proxy localhost:3000
}
```

Then set `TRUST_PROXY=true` and `APP_BIND=127.0.0.1` in `.env` and run `docker compose up -d`, so the app is only reachable through the proxy. A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or [Tailscale](https://tailscale.com) works well if you'd rather not open ports.

## AI: Claude, OpenAI or Grok

The smart features (ideas, fridge photos, auto-planning, the tidy shopping list, importing from text or screenshots) run on the server through the AI provider each person picks in Settings → Configuration:

| Provider | API | Keys from |
| --- | --- | --- |
| Claude (Anthropic) | [Messages API](https://docs.claude.com/en/api/overview) | [Claude Console](https://platform.claude.com/) |
| OpenAI | [Responses API](https://developers.openai.com/api/docs) | [OpenAI Platform](https://platform.openai.com/) |
| Grok (xAI) | Responses API, served by xAI | [xAI Console](https://console.x.ai/) |

There are two ways to provide a key, and you can combine them:

1. **Per user (default).** Each person picks a provider in Settings and pastes their own API key for it. Usage is billed to their own account. Everyone can keep a key and a model for each provider and switch between them. Keys are encrypted at rest with AES-256-GCM using `APP_SECRET` and never sent back to the browser.
2. **Household keys (optional).** Set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `XAI_API_KEY` in `.env`. Anyone without their own key for that provider uses it, billed to you.

Without any key the app still works fully as a planner, and link import still works on sites that publish structured recipes. AI buttons point people to Settings.

**Test connection** in Settings checks a key with the provider before or after saving it, by asking for its model list, which uses no tokens. It reports a rejected key, an account out of credit or a provider that can't be reached.

**Models stay current on their own.** The model menu appears once a key is saved, and comes from each provider's model list with the key the person uses. It is kept on the server for 6 hours. OpenAI's list is trimmed to chat models (no image, audio, embedding or dated snapshot models), Grok's to text models. If a saved model is retired, the app moves to the default model, or the newest one. Without a key, or when a provider doesn't answer, the built-in list is used. To offer a fixed list instead, set `CLAUDE_MODELS`, `OPENAI_MODELS` or `XAI_MODELS`.

`OPENAI_BASE_URL` and `XAI_BASE_URL` can point at another server that speaks the same Responses API.

### On a recipe

Every recipe has four actions:

| Action | What it does | Needs |
| --- | --- | --- |
| **Translate** | Translates the recipe into your language | Any AI provider |
| **Cook together** | Hands-free mode: one step at a time, read aloud, with timers and spoken questions | Any AI provider |
| | Live with the camera: the AI watches the pan and talks you through it | OpenAI (Realtime) |
| | Recipe video: a short clip of the dish being made | Premium |
| **Step pictures** | One picture per step, shown in the recipe and in cook mode | Premium |
| **Ask** | Questions about the recipe. Asking for other servings, a swap or a diet change proposes a new version you can save | Any AI provider |

The AI actions are greyed out until the account has an AI set up. The live mode needs camera and microphone access, and the browser connects straight to OpenAI with a short-lived key from the server.

### Premium

Step pictures and recipe videos are Premium. They're made by the Meal Planner Premium service, so there are no providers or keys to set up. They're included on the hosted app. On your own server, add a subscription key to `.env`:

```bash
SUBSCRIPTION_KEY=your-key
```

Without a key, the app works as before and the Premium features show a badge that explains how to get them. Settings shows the plan and how much of this month's allowance is used. Step pictures are cleared when a recipe's steps change. The service's API is described in [docs/premium-api.md](docs/premium-api.md).

### Why not a Claude Pro/Max subscription?

Anthropic doesn't allow third-party apps to sign in with Claude.ai accounts or to send requests through Free, Pro or Max plan credentials, and apps may not collect or store Claude.ai login tokens. Developers building on Claude are asked to use API keys instead. See [Claude Code: Legal and compliance → Authentication and credential use](https://code.claude.com/docs/en/legal-and-compliance). That's why this app uses API keys only.

## Configuration

All settings are environment variables (see `.env.example`).

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_SECRET` | (required) | 32+ random characters. Encrypts stored API keys. Changing it means users must re-enter their keys |
| `DATABASE_URL` | set by Compose | Postgres connection string |
| `ALLOW_SIGNUP` | `false` | Allow new accounts (the first one is always allowed) |
| `AI_PROVIDER` | `anthropic` | Provider new accounts start on: `anthropic`, `openai` or `xai` |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `XAI_API_KEY` | empty | Optional household key for each provider |
| `CLAUDE_MODEL` / `OPENAI_MODEL` / `XAI_MODEL` | `claude-sonnet-5-5` / `gpt-6.2-sol` / `grok-4.7` | Default model for each provider |
| `CLAUDE_MODELS` / `OPENAI_MODELS` / `XAI_MODELS` | live from each provider | A fixed list of models users can choose from, instead of the provider's live list |
| `SUBSCRIPTION_KEY` | — | Unlocks Premium (step pictures, recipe videos) on this server |
| `OPENAI_REALTIME_MODEL` | `gpt-realtime-2.1` | Model for live cooking with the camera |
| `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` / `XAI_BASE_URL` | the providers' own | API addresses (for a proxy or a compatible server) |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from your reverse proxy |
| `COOKIE_SECURE` | `auto` | Secure cookies on HTTPS requests |
| `SESSION_DAYS` | `60` | How long a sign-in lasts |
| `GRAVATAR` | `on` | Account pictures from gravatar.com for people who haven't added a photo. The server fetches them (by a SHA-256 hash of the email) and stores them, so browsers never contact Gravatar. Each person can turn it off in Settings; `off` turns it off for everyone |
| `APP_PORT` | `3000` | Host port in Compose |
| `APP_BIND` | `0.0.0.0` | Host address the port is published on. Use `127.0.0.1` behind a reverse proxy or when you only reach it through an SSH tunnel |

### Updating

```bash
cd meal-planner
git pull
docker compose up -d --build
```

Database migrations run automatically when the app starts.

## Development

### With Docker (no rebuilds)

`docker-compose.dev.yml` runs the app from your working copy: edits to `public/` show on the next browser reload, and edits to `src/` restart the server. To use it with a plain `docker compose up -d`, add this to `.env` on your machine (not on a server):

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.dev.yml
```

Rebuild (`docker compose up -d --build`) only after changing `package.json`.

### Without Docker

Requires Node 22+ and a Postgres 14+ database.

```bash
npm install
export DATABASE_URL=postgres://mealplanner:mealplanner@localhost:5432/mealplanner
export APP_SECRET=$(openssl rand -hex 32)
export ALLOW_SIGNUP=true
npm run dev        # restarts on file changes, http://localhost:3000
```

Migrations in `src/migrations` run automatically at start-up (`npm run migrate` runs them on their own).

### Language packs

All of the app's text comes from language packs in `public/catalog/<lang>/`:

- `strings.json`: the interface text. `_meta` gives the language's name, its locale (for dates and plurals) and the English name used in instructions to the AI. `{0}` is an argument, `{0|lower}` lowercases it, and a plural is an object such as `{"one": "{0} serving", "other": "{0} servings"}`.
- `items.txt`: the shopping catalog, one item per line (`id | category | name;synonym`). The id links the same item across languages.
- `examples.json`: the example recipes given to new accounts.

Devices download the packs they use and keep them, so the app works offline. English is always kept as the fallback for missing strings. At start-up the app checks `public/catalog/index.json` and updates any installed pack with a newer version. The server reads the same index, so a new language works as soon as its folder is published.

After editing a pack, or adding a language folder (copy `en/` and translate it), run:

```bash
npm run catalog
```

It rebuilds `public/catalog/index.json` and bumps the version of every changed pack. The tests fail if you forget, or if a pack is missing strings or has different placeholders from English.

### Tests

```bash
createdb mealplanner_test
TEST_DATABASE_URL=postgres://mealplanner:mealplanner@localhost:5432/mealplanner_test npm test
```

The API tests wipe that database, start the server, and replace the AI providers and recipe websites with local fakes, so they spend no credits. Without `TEST_DATABASE_URL` only the unit tests run. CI runs both on every push and also builds the Docker image.

### Project layout

```
src/
  server.js          HTTP server, static files, security headers, CSRF check
  config.js          environment variables
  db.js, migrations/ Postgres client (postgres.js) and schema
  auth.js            sessions (HttpOnly cookie, hashed tokens in the DB)
  routes/            account, recipes/plan/shopping, photos, AI + link import
  ai/                AI client (Claude, OpenAI, Grok) and prompts
  import/            safe page fetching and schema.org recipe parsing
  packs.js           language packs (public/catalog): strings, shopping catalog, example recipes
public/              the app: index.html, app.js, i18n.js, styles.css (no build step)
test/                node:test unit and API tests
```

## Security notes

- Passwords are hashed with scrypt; sessions are random tokens stored hashed, in HttpOnly SameSite cookies.
- Every state-changing request needs an app-only header and a matching Origin, which blocks cross-site requests.
- Sign-in, sign-up, AI and import endpoints are rate limited.
- Each user can only read and change their own recipes, plan and photos.
- Link import refuses private and internal network addresses at connect time (so DNS tricks can't reach your LAN or cloud metadata), caps download size and follows at most a few redirects.
- Uploaded photos are checked by their actual bytes and served with `nosniff`. The app sends a strict Content-Security-Policy.
