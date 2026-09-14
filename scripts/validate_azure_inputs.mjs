import { pathToFileURL } from "node:url";

const ENVIRONMENTS = new Set(["demo", "staging", "production"]);
const PROVIDER_MODES = new Set(["fake", "aerial"]);
const EMAIL = /^[^@\s]+@[^@\s]+$/u;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const AZURE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CERTIFICATE_ID = /^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/resourceGroups\/[^/]+\/providers\/Microsoft\.App\/managedEnvironments\/[^/]+\/(?:certificates|managedCertificates)\/[^/]+$/iu;

function text(value, name, { allowEmpty = false, maxLength } = {}) {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (normalized !== value) throw new Error(`${name} must not have leading or trailing whitespace`);
  if (!allowEmpty && normalized.length === 0) throw new Error(`${name} must not be empty`);
  if (maxLength !== undefined && normalized.length > maxLength) throw new Error(`${name} must be at most ${maxLength} characters`);
  return normalized;
}

function budget(value) {
  if (typeof value !== "string" || !/^\d+$/u.test(value)) throw new Error("monthly_budget_usd must be an integer from 1 through 1000");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) throw new Error("monthly_budget_usd must be an integer from 1 through 1000");
  return parsed;
}

function budgetEmails(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("budget_alert_emails_json must be a non-empty JSON email-address array");
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((email) => typeof email !== "string" || !EMAIL.test(email))) {
    throw new Error("budget_alert_emails_json must be a non-empty JSON email-address array");
  }
  return parsed;
}

function customDomain(value) {
  const normalized = text(value, "custom_domain", { allowEmpty: true });
  if (normalized === "") return normalized;
  const labels = normalized.split(".");
  if (normalized.length > 253 || labels.length < 2 || labels.some((label) => !DNS_LABEL.test(label))) {
    throw new Error("custom_domain must be a lowercase DNS hostname without scheme, port, or path");
  }
  return normalized;
}

function aerialBaseUrl(value, providerMode) {
  const normalized = text(value, "aerial_base_url", { allowEmpty: true });
  if (providerMode !== "aerial") return normalized;
  if (normalized === "") throw new Error("aerial_base_url is required in aerial mode");
  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error("aerial_base_url must be a usable HTTPS URL without credentials, query, or fragment");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.hostname.endsWith(".invalid")) {
    throw new Error("aerial_base_url must be a usable HTTPS URL without credentials, query, or fragment");
  }
  return normalized;
}

function azureUuid(value, name) {
  const normalized = text(value, name);
  if (!AZURE_UUID.test(normalized)) throw new Error(`${name} must be a UUID`);
  return normalized;
}

export function validateAzureDeploymentInputs(raw) {
  const environmentName = text(raw.environmentName, "environment_name");
  if (!ENVIRONMENTS.has(environmentName)) throw new Error("environment_name must be demo, staging, or production");
  const azureLocation = text(raw.azureLocation, "azure_location");
  if (!/^[a-z0-9]+$/u.test(azureLocation)) throw new Error("azure_location must be a lowercase Azure region name");
  const resourcePrefix = text(raw.resourcePrefix, "resource_prefix");
  if (!/^[a-z0-9]{3,12}$/u.test(resourcePrefix)) throw new Error("resource_prefix must contain 3-12 lowercase letters or numbers");
  const ownerTag = text(raw.ownerTag, "owner_tag", { maxLength: 256 });
  const monthlyBudgetUsd = budget(raw.monthlyBudgetUsd);
  const parsedBudgetEmails = budgetEmails(raw.budgetAlertEmailsJson);
  const providerMode = text(raw.providerMode, "provider_mode");
  if (!PROVIDER_MODES.has(providerMode)) throw new Error("provider_mode must be fake or aerial");
  const googleAccessRestricted = text(raw.googleAccessRestricted ?? "false", "google_access_restricted");
  if (googleAccessRestricted !== "true" && googleAccessRestricted !== "false") throw new Error("google_access_restricted must be true or false");
  const parsedAerialBaseUrl = aerialBaseUrl(raw.aerialBaseUrl, providerMode);
  const imageModelId = text(raw.imageModelId, "image_model_id", { allowEmpty: true, maxLength: 160 });
  const parsedCustomDomain = customDomain(raw.customDomain);
  const certificateId = text(raw.customDomainCertificateId, "custom_domain_certificate_id", { allowEmpty: true });
  if (certificateId !== "" && !CERTIFICATE_ID.test(certificateId)) {
    throw new Error("custom_domain_certificate_id must be a complete Container Apps Environment certificate ARM id");
  }
  if ((parsedCustomDomain === "") !== (certificateId === "")) {
    throw new Error("custom_domain and custom_domain_certificate_id must be provided together on every deployment");
  }
  return {
    environmentName,
    azureLocation,
    resourcePrefix,
    ownerTag,
    monthlyBudgetUsd,
    budgetAlertEmails: parsedBudgetEmails,
    providerMode,
    googleAccessRestricted: googleAccessRestricted === "true",
    aerialBaseUrl: parsedAerialBaseUrl,
    imageModelId,
    customDomain: parsedCustomDomain,
    customDomainCertificateId: certificateId,
  };
}

export function azureDeploymentInputsFromEnv(env) {
  return {
    environmentName: env.ENVIRONMENT_NAME,
    azureLocation: env.AZURE_LOCATION,
    resourcePrefix: env.RESOURCE_PREFIX,
    ownerTag: env.OWNER_TAG,
    monthlyBudgetUsd: env.MONTHLY_BUDGET_USD,
    budgetAlertEmailsJson: env.BUDGET_ALERT_EMAILS_JSON,
    providerMode: env.PROVIDER_MODE,
    googleAccessRestricted: env.GOOGLE_ACCESS_RESTRICTED ?? "false",
    aerialBaseUrl: env.AERIAL_BASE_URL ?? "",
    imageModelId: env.IMAGE_MODEL_ID ?? "",
    customDomain: env.CUSTOM_DOMAIN ?? "",
    customDomainCertificateId: env.CUSTOM_DOMAIN_CERTIFICATE_ID ?? "",
  };
}

export function validateAzureOidcConfiguration(raw) {
  return {
    clientId: azureUuid(raw.clientId, "AZURE_CLIENT_ID"),
    tenantId: azureUuid(raw.tenantId, "AZURE_TENANT_ID"),
    subscriptionId: azureUuid(raw.subscriptionId, "AZURE_SUBSCRIPTION_ID"),
  };
}

export function azureOidcConfigurationFromEnv(env) {
  return {
    clientId: env.AZURE_CLIENT_ID,
    tenantId: env.AZURE_TENANT_ID,
    subscriptionId: env.AZURE_SUBSCRIPTION_ID,
  };
}

export function parseAzureInputValidationArgs(args) {
  if (args.length === 0) return { requireOidc: false };
  if (args.length === 1 && args[0] === "--require-oidc") return { requireOidc: true };
  throw new Error("Usage: node scripts/validate_azure_inputs.mjs [--require-oidc]");
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = parseAzureInputValidationArgs(process.argv.slice(2));
    validateAzureDeploymentInputs(azureDeploymentInputsFromEnv(process.env));
    if (options.requireOidc) validateAzureOidcConfiguration(azureOidcConfigurationFromEnv(process.env));
    console.info(`Azure deployment inputs${options.requireOidc ? " and OIDC configuration" : ""} are valid.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
