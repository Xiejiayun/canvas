import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { azureDeploymentInputsFromEnv, validateAzureDeploymentInputs } from "../validate_azure_inputs.mjs";

const BASE = {
  environmentName: "staging",
  azureLocation: "eastasia",
  resourcePrefix: "canvas",
  ownerTag: "jiaxie",
  monthlyBudgetUsd: "75",
  budgetAlertEmailsJson: '["owner@example.com"]',
  providerMode: "fake",
  aerialBaseUrl: "",
  imageModelId: "",
  customDomain: "",
  customDomainCertificateId: "",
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

test("keeps the GitHub deployment workflow on the shared validator", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/deploy-azure.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("      - name: Validate deployment inputs");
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
    "IMAGE_MODEL_ID: ${{ inputs.image_model_id }}",
    "MONTHLY_BUDGET_USD: ${{ inputs.monthly_budget_usd }}",
    "OWNER_TAG: ${{ inputs.owner_tag }}",
    "PROVIDER_MODE: ${{ inputs.provider_mode }}",
    "RESOURCE_PREFIX: ${{ inputs.resource_prefix }}",
    "run: node scripts/validate_azure_inputs.mjs",
  ]) {
    assert.ok(validationStep.includes(binding), `missing workflow binding: ${binding}`);
  }
  assert.doesNotMatch(validationStep, /\[\[ "\$RESOURCE_PREFIX"/u);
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
