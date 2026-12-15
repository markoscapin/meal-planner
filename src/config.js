// All runtime settings come from environment variables (see .env.example).
const env = process.env;

function bool(v, dflt) {
  if (v === undefined || v === "") return dflt;
  return ["1", "true", "yes", "on"].includes(String(v).toLowerCase());
}

const url = (v, dflt) => (v || dflt).replace(/\/$/, "");
const list = (v, dflt) => (v || dflt).split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  port: parseInt(env.PORT || "3000", 10),
  databaseUrl: env.DATABASE_URL || "postgres://mealplanner:mealplanner@localhost:5432/mealplanner",
  // Used to encrypt stored API keys and sign nothing else. Must be long and random.
  appSecret: env.APP_SECRET || "",
  // Anyone can create an account while true. The very first account can always be created.
  allowSignup: bool(env.ALLOW_SIGNUP, false),
  // Set when the app runs behind a reverse proxy that terminates HTTPS.
  trustProxy: bool(env.TRUST_PROXY, false),
  // "auto" marks cookies Secure when the request arrived over HTTPS.
  cookieSecure: env.COOKIE_SECURE || "auto",
  // AI providers. Each one has an optional household key (users without their own key use it), a base URL, a default
  // model and the models users can pick. AI_PROVIDER is the provider new accounts start on.
  aiProvider: ["anthropic", "openai", "xai"].includes(env.AI_PROVIDER) ? env.AI_PROVIDER : "anthropic",
  // Live cooking with the camera uses the account's own OpenAI key (see src/ai/media.js).
  media: { openaiRealtimeModel: env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1" },
  // Premium (step pictures, recipe videos): made by the premium service, unlocked with a subscription key.
  // The service address is fixed; SUBSCRIPTION_API_URL exists only for development and tests.
  premium: {
    key: (env.SUBSCRIPTION_KEY || "").trim(),
    url: url(env.SUBSCRIPTION_API_URL, "https://premium.meal-planner.app"),
    subscribeUrl: "https://meal-planner.app/premium",
  },
  ai: {
    anthropic: {
      key: env.ANTHROPIC_API_KEY || "",
      baseUrl: url(env.ANTHROPIC_BASE_URL, "https://api.anthropic.com"),
      model: env.CLAUDE_MODEL || "claude-sonnet-5-5",
      fixed: !!env.CLAUDE_MODELS, // set: use exactly this list, no live list from the provider
      models: list(env.CLAUDE_MODELS, "claude-sonnet-5-5,claude-opus-5-5,claude-haiku-5-5"),
    },
    openai: {
      key: env.OPENAI_API_KEY || "",
      baseUrl: url(env.OPENAI_BASE_URL, "https://api.openai.com/v1"),
      model: env.OPENAI_MODEL || "gpt-6.2-sol",
      fixed: !!env.OPENAI_MODELS, // set: use exactly this list, no live list from the provider
      models: list(env.OPENAI_MODELS, "gpt-6.2-sol,gpt-6.3-astra,gpt-6.1-terra,gpt-6-luna"),
    },
    xai: {
      key: env.XAI_API_KEY || "",
      baseUrl: url(env.XAI_BASE_URL, "https://api.x.ai/v1"),
      model: env.XAI_MODEL || "grok-4.7",
      fixed: !!env.XAI_MODELS, // set: use exactly this list, no live list from the provider
      models: list(env.XAI_MODELS, "grok-4.7,grok-4.6,grok-4.5"),
    },
  },
  // Only for local development/tests: lets link import fetch private-network addresses.
  allowPrivateFetch: bool(env.ALLOW_PRIVATE_FETCH, false),
  sessionDays: parseInt(env.SESSION_DAYS || "60", 10),
  // Account pictures from gravatar.com (fetched by the server). "off" turns it off for everyone.
  gravatar: (env.GRAVATAR || "on").toLowerCase() !== "off",
};

export function assertConfig() {
  if (!config.appSecret || config.appSecret.length < 32) {
    throw new Error("APP_SECRET must be set to a random string of at least 32 characters (try: openssl rand -hex 32).");
  }
}
