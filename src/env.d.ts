// Secrets set with `wrangler secret put` (see README). `wrangler types` generates the bindings.
interface __BaseEnv_Env {
  ENCRYPTION_KEY: string;
  SLACK_SIGNING_SECRET: string;
  SLACK_CLIENT_ID: string;
  SLACK_CLIENT_SECRET: string;
  LINEAR_CLIENT_ID: string;
  LINEAR_CLIENT_SECRET: string;
  LINEAR_WEBHOOK_SECRET: string;
  GITHUB_APP_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
  SLACK_ALERT_WEBHOOK_URL?: string; // Slack incoming webhook for Robin's own errors
  ALLOWED_EMAIL_DOMAINS?: string; // who can sign up, comma-separated (a secret, so it stays out of the repo)
  ANTHROPIC_API_KEY?: string; // the orchestrator; without it Robin sends every message to the VM
  DEV_MODE?: string; // "true" only in .dev.vars
}

declare module "*.md?raw" {
  const text: string;
  export default text;
}
