-- A photo per item name (e.g. the exact milk you buy), shown whenever that item is on a list.
create table shopping_photos (
  user_id   uuid not null references users (id) on delete cascade,
  name_key  text not null,
  photo_id  uuid not null references photos (id) on delete cascade,
  primary key (user_id, name_key)
);
create index shopping_photos_photo_idx on shopping_photos (photo_id);
