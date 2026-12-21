// Pi 将环境中的供应商资格，如 GEMINI_API_KEY，作为连接的提供者处理。测试在没有开发者自己的情况下开始；测试需要一个分贝。
const PROVIDER_CREDENTIAL = /_API_KEY$|^AWS_/i;
const PROVIDER_AUTH_ENV = new Set([
  "HF_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GCLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
]);

for (const name of Object.keys(process.env)) {
  if (
    PROVIDER_CREDENTIAL.test(name) ||
    PROVIDER_AUTH_ENV.has(name.toUpperCase())
  ) {
    delete process.env[name];
  }
}

// 模型目录在测试中保持离线，除非案件明确提供假网络刷新。
process.env.PI_OFFLINE = "1";
