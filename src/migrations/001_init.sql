create extension if not exists pgcrypto;

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  name          text not null default '',
  password_hash text not null,
  is_admin      boolean not null default false,
  lang          text not null default 'en' check (lang in ('en', 'it', 'ja')),
  -- Anthropic API key, AES-256-GCM encrypted with APP_SECRET. Never sent back to the browser.
  ai_key_enc    text,
  ai_key_last4  text,
  ai_model      text,
  skipped       jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table sessions (
  token_hash  text primary key,
  user_id     uuid not null references users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_user_idx on sessions (user_id);

create table photos (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  mime        text not null,
  data        bytea not null,
  created_at  timestamptz not null default now()
);
create index photos_user_idx on photos (user_id);

create table recipes (
  id          text not null,
  user_id     uuid not null references users (id) on delete cascade,
  name        text not null,
  kind        text,
  time_min    integer,
  servings    integer,
  ingredients jsonb not null default '[]'::jsonb,
  steps       jsonb not null default '[]'::jsonb,
  source      text,
  photo_id    uuid references photos (id) on delete set null,
  example     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);

create table plan_entries (
  user_id    uuid not null references users (id) on delete cascade,
  day        date not null,
  meal       text not null check (meal in ('breakfast', 'lunch', 'dinner')),
  recipe_id  text not null,
  primary key (user_id, day, meal),
  foreign key (user_id, recipe_id) references recipes (user_id, id) on delete cascade
);

create table shopping_checks (
  user_id   uuid not null references users (id) on delete cascade,
  item_key  text not null,
  primary key (user_id, item_key)
);

-- Claude-tidied shopping list per week (merged quantities grouped by aisle).
create table smart_lists (
  user_id    uuid not null references users (id) on delete cascade,
  week       date not null,
  sig        text not null,
  groups     jsonb not null,
  primary key (user_id, week)
);
