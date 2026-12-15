-- Items the user adds to a week's shopping list by hand.
create table shopping_extras (
  user_id    uuid not null references users (id) on delete cascade,
  id         uuid not null default gen_random_uuid(),
  week       date not null,
  text       text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index shopping_extras_week_idx on shopping_extras (user_id, week);

-- Edits to items that come from planned recipes: new text, or removed from the list.
create table shopping_overrides (
  user_id   uuid not null references users (id) on delete cascade,
  item_key  text not null,
  text      text,
  hidden    boolean not null default false,
  primary key (user_id, item_key)
);
