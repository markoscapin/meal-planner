-- Account picture: an uploaded photo, or the picture linked to the email on Gravatar (fetched by the server and kept
-- here, so browsers never contact Gravatar). Also lets any published language pack be an account's language.
alter table users drop constraint if exists users_lang_check;
alter table users add column avatar_photo_id uuid references photos (id) on delete set null;
alter table users add column gravatar boolean not null default true;
alter table users add column gravatar_photo_id uuid references photos (id) on delete set null;
alter table users add column gravatar_checked_at timestamptz;
