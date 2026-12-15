-- Which meals the plan shows, chosen per account: breakfast, lunch, dinner, and "sides" (a side-dish slot
-- next to lunch and dinner).
alter table plan_entries drop constraint if exists plan_entries_meal_check;
alter table plan_entries add constraint plan_entries_meal_check
  check (meal in ('breakfast', 'lunch', 'lunch_side', 'dinner', 'dinner_side'));
alter table users add column meals text[] not null default '{breakfast,lunch,dinner}';
