import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  azureDeploymentInputsFromEnv,
  azureOidcConfigurationFromEnv,
  parseAzureInputValidationArgs,
  validateAzureDeploymentInputs,
  validateAzureOidcConfiguration,
} from "../validate_azure_inputs.mjs";

const BASE = {
  environmentName: "staging",
  azureLocation: "eastasia",
  resourcePrefix: "canvas",
  ownerTag: "jiaxie",
  monthlyBudgetUsd: "75",
  budgetAlertEmailsJson: '["owner@example.com"]',
  providerMode: "fake",
  googleAccessRestricted: "false",
  aerialBaseUrl: "",
  imageModelId: "",
  customDomain: "",
  customDomainCertificateId: "",
};

const OIDC_ENV = {
  AZURE_CLIENT_ID: "b4f47c42-7a09-4605-855b-37df49634bf6",
  AZURE_TENANT_ID: "72f988bf-86f1-41af-91ab-2d7cd011db47",
  AZURE_SUBSCRIPTION_ID: "39675fbf-5b47-472e-9bb9-5570c6edbd4f",
};

function input(overrides = {}) {
  return { ...BASE, ...overrides };
}

test("accepts the safe staging defaults and returns normalized typed inputs", () => {
  assert.deepEqual(validateAzureDeploymentInputs(input()), {
    environmentName: "staging",
    azureLocation: "eastasia",
    resourcePrefix: "canvas",
    ownerTag: "jiaxie",
    monthlyBudgetUsd: 75,
    budgetAlertEmails: ["owner@example.com"],
    providerMode: "fake",
    googleAccessRestricted: false,
    aerialBaseUrl: "",
    imageModelId: "",
    customDomain: "",
    customDomainCertificateId: "",
  });
  assert.deepEqual(azureDeploymentInputsFromEnv({
    ENVIRONMENT_NAME: "staging",
    AZURE_LOCATION: "eastasia",
    RESOURCE_PREFIX: "canvas",
    OWNER_TAG: "jiaxie",
    MONTHLY_BUDGET_USD: "75",
    BUDGET_ALERT_EMAILS_JSON: '["owner@example.com"]',
    PROVIDER_MODE: "fake",
  }), BASE);
});

test("validates the explicit Google login access policy", () => {
  assert.equal(validateAzureDeploymentInputs(input({ googleAccessRestricted: "true" })).googleAccessRestricted, true);
  assert.equal(azureDeploymentInputsFromEnv({ GOOGLE_ACCESS_RESTRICTED: "true" }).googleAccessRestricted, "true");
  for (const googleAccessRestricted of ["", "False", "yes", false]) {
    assert.throws(() => validateAzureDeploymentInputs(input({ googleAccessRestricted })), /google_access_restricted/u);
  }
});

test("accepts paired custom-domain and Aerial inputs", () => {
  const certificateId = "/subscriptions/39675fbf-5b47-472e-9bb9-5570c6edbd4f/resourceGroups/canvas-rg-staging/providers/Microsoft.App/managedEnvironments/canvas-env-staging/managedCertificates/canvas-cert";
  const result = validateAzureDeploymentInputs(input({
    providerMode: "aerial",
    aerialBaseUrl: "https://provider.example.com/v1",
    imageModelId: "image-model-1",
    customDomain: "canvas.example.com",
    customDomainCertificateId: certificateId,
  }));
  assert.equal(result.aerialBaseUrl, "https://provider.example.com/v1");
  assert.equal(result.customDomain, "canvas.example.com");
  assert.equal(result.customDomainCertificateId, certificateId);
});

test("accepts the three non-secret Azure OIDC identifiers", () => {
  assert.deepEqual(validateAzureOidcConfiguration(azureOidcConfigurationFromEnv(OIDC_ENV)), {
    clientId: OIDC_ENV.AZURE_CLIENT_ID,
    tenantId: OIDC_ENV.AZURE_TENANT_ID,
    subscriptionId: OIDC_ENV.AZURE_SUBSCRIPTION_ID,
  });
  assert.deepEqual(parseAzureInputValidationArgs([]), { requireOidc: false });
  assert.deepEqual(parseAzureInputValidationArgs(["--require-oidc"]), { requireOidc: true });
  assert.throws(() => parseAzureInputValidationArgs(["--unknown"]), /Usage/u);
});

test("rejects missing, malformed, or padded Azure OIDC identifiers", () => {
  for (const [overrides, expected] of [
    [{ clientId: undefined }, /AZURE_CLIENT_ID/u],
    [{ clientId: "not-a-uuid" }, /AZURE_CLIENT_ID/u],
    [{ tenantId: " 72f988bf-86f1-41af-91ab-2d7cd011db47" }, /AZURE_TENANT_ID/u],
    [{ subscriptionId: "" }, /AZURE_SUBSCRIPTION_ID/u],
  ]) {
    assert.throws(() => validateAzureOidcConfiguration({
      clientId: OIDC_ENV.AZURE_CLIENT_ID,
      tenantId: OIDC_ENV.AZURE_TENANT_ID,
      subscriptionId: OIDC_ENV.AZURE_SUBSCRIPTION_ID,
      ...overrides,
    }), expected, JSON.stringify(overrides));
  }
});

test("keeps the GitHub deployment workflow on the shared validator", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/deploy-azure.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("      - name: Validate deployment request");
  const end = workflow.indexOf("\n      - name:", start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const validationStep = workflow.slice(start, end);
  for (const binding of [
    "AERIAL_BASE_URL: ${{ inputs.aerial_base_url }}",
    "AZURE_LOCATION: ${{ inputs.azure_location }}",
    "BUDGET_ALERT_EMAILS_JSON: ${{ inputs.budget_alert_emails_json }}",
    "CUSTOM_DOMAIN: ${{ inputs.custom_domain }}",
    "CUSTOM_DOMAIN_CERTIFICATE_ID: ${{ inputs.custom_domain_certificate_id }}",
    "ENVIRONMENT_NAME: ${{ inputs.environment_name }}",
    "GOOGLE_ACCESS_RESTRICTED: ${{ inputs.google_access_restricted }}",
    "IMAGE_MODEL_ID: ${{ inputs.image_model_id }}",
    "MONTHLY_BUDGET_USD: ${{ inputs.monthly_budget_usd }}",
    "OWNER_TAG: ${{ inputs.owner_tag }}",
    "PROVIDER_MODE: ${{ inputs.provider_mode }}",
    "RESOURCE_PREFIX: ${{ inputs.resource_prefix }}",
    "AZURE_CLIENT_ID: ${{ vars.AZURE_CLIENT_ID }}",
    "AZURE_TENANT_ID: ${{ vars.AZURE_TENANT_ID }}",
    "AZURE_SUBSCRIPTION_ID: ${{ vars.AZURE_SUBSCRIPTION_ID }}",
    "run: node scripts/validate_azure_inputs.mjs --require-oidc",
  ]) {
    assert.ok(validationStep.includes(binding), `missing workflow binding: ${binding}`);
  }
  assert.doesNotMatch(validationStep, /\[\[ "\$RESOURCE_PREFIX"/u);
  assert.ok(start < workflow.indexOf("      - name: Install dependencies"));
  assert.ok(start < workflow.indexOf("      - name: Log in to Azure with GitHub OIDC"));

  // Pre-push verification & Trivy scanning must execute before pushing to ACR, and rollback must be opt-in.
  const verifyPackagedIdx = workflow.indexOf("      - name: Verify packaged Product and Browser Runner images before push");
  const trivyProductIdx = workflow.indexOf("      - name: Reject critical Product vulnerabilities before push");
  const pushProductIdx = workflow.indexOf("      - name: Push verified Product image");
  assert.ok(verifyPackagedIdx > 0 && trivyProductIdx > verifyPackagedIdx && pushProductIdx > trivyProductIdx);
  assert.ok(workflow.includes("allow_automatic_rollback:"));
  assert.ok(workflow.includes("if: ${{ failure() && inputs.allow_automatic_rollback &&"));
  assert.doesNotMatch(workflow, /secrets\.AZURE_(?:CLIENT|TENANT|SUBSCRIPTION)_ID/u);
});

test("rejects every unsafe or incomplete deployment-input family", () => {
  const cases = [
    [{ environmentName: "qa" }, /environment_name/u],
    [{ azureLocation: "East Asia" }, /azure_location/u],
    [{ resourcePrefix: "Ca" }, /resource_prefix/u],
    [{ resourcePrefix: " canvas" }, /resource_prefix/u],
    [{ ownerTag: "   " }, /owner_tag/u],
    [{ ownerTag: "x".repeat(257) }, /owner_tag/u],
    [{ monthlyBudgetUsd: "0" }, /monthly_budget_usd/u],
    [{ monthlyBudgetUsd: "1.5" }, /monthly_budget_usd/u],
    [{ monthlyBudgetUsd: "1001" }, /monthly_budget_usd/u],
    [{ budgetAlertEmailsJson: "[]" }, /budget_alert_emails_json/u],
    [{ budgetAlertEmailsJson: '["not-an-email"]' }, /budget_alert_emails_json/u],
    [{ budgetAlertEmailsJson: "not-json" }, /budget_alert_emails_json/u],
    [{ providerMode: "live" }, /provider_mode/u],
    [{ providerMode: "aerial", aerialBaseUrl: "" }, /aerial_base_url/u],
    [{ providerMode: "aerial", aerialBaseUrl: "http://provider.example.com" }, /aerial_base_url/u],
    [{ providerMode: "aerial", aerialBaseUrl: "https://user:secret@provider.example.com" }, /aerial_base_url/u],
    [{ providerMode: "aerial", aerialBaseUrl: "https://provider.example.com?v=1" }, /aerial_base_url/u],
    [{ providerMode: "aerial", aerialBaseUrl: "https://provider.invalid/v1" }, /aerial_base_url/u],
    [{ imageModelId: "x".repeat(161) }, /image_model_id/u],
    [{ customDomain: "Canvas.example.com" }, /custom_domain/u],
    [{ customDomain: " " }, /custom_domain/u],
    [{ customDomain: "https://canvas.example.com" }, /custom_domain/u],
    [{ customDomain: "localhost" }, /custom_domain/u],
    [{ customDomain: "canvas.example.com" }, /provided together/u],
    [{ customDomainCertificateId: "/subscriptions/not-a-certificate" }, /certificate ARM id/u],
  ];
  for (const [overrides, expected] of cases) {
    assert.throws(() => validateAzureDeploymentInputs(input(overrides)), expected, JSON.stringify(overrides));
  }
});
