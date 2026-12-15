-- AI providers: each account picks Claude (Anthropic), OpenAI or Grok (xAI), with its own key and model per provider,
-- so switching back and forth keeps every saved key. The existing Claude key and model move into ai_creds.anthropic.
alter table users add column ai_provider text;
alter table users add column ai_creds jsonb not null default '{}'::jsonb;
update users
   set ai_creds = jsonb_build_object('anthropic', jsonb_strip_nulls(jsonb_build_object('enc', ai_key_enc, 'last4', ai_key_last4, 'model', ai_model)))
 where ai_key_enc is not null or ai_model is not null;
alter table users drop column ai_key_enc, drop column ai_key_last4, drop column ai_model;
