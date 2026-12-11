// All runtime settings come from environment variables (see .env.example).
const env = process.env;

function bool(v, dflt) {
  if (v === undefined || v === "") return dflt;
  return ["1", "true", "yes", "on"].includes(String(v).toLowerCase());
}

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
  // Optional household key: users without their own key use this one.
  anthropicApiKey: env.ANTHROPIC_API_KEY || "",
  anthropicBaseUrl: (env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, ""),
  defaultModel: env.CLAUDE_MODEL || "claude-sonnet-5-5",
  models: (env.CLAUDE_MODELS || "claude-sonnet-5-5,claude-opus-5-5,claude-haiku-5-5").split(",").map((s) => s.trim()).filter(Boolean),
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
