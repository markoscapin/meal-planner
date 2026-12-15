-- AI media for recipes: a picture per step (photo ids by step index, null where there is none) and one short video.
-- Pictures are cleared when the steps change, since they would no longer match.
alter table recipes add column step_photos jsonb not null default '[]'::jsonb;
-- video: { "status": "pending" | "done" | "failed", "job": provider request id, "id": videos.id, "error": text, "at": iso time }
alter table recipes add column video jsonb;

create table videos (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  mime        text not null,
  data        bytea not null,
  created_at  timestamptz not null default now()
);
create index videos_user_idx on videos (user_id);
