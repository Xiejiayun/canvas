import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COPILOT_SECRET = "github-copilot-client-secret";

function requireValue(value, name, pattern) {
  if (typeof value !== "string" || value === "" || value.trim() !== value || (pattern !== undefined && !pattern.test(value))) {
    throw new Error(`${name} is missing or invalid.`);
  }
  return value;
}

function googleAccessPolicy(value = "false") {
  requireValue(value, "GOOGLE_ACCESS_RESTRICTED", /^(?:true|false)$/u);
  return value === "true";
}

export function validateCanvasDeploymentEnvironment(env) {
  for (const name of ["AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"]) requireValue(env[name], name, UUID);
  requireValue(env.AZURE_RESOURCE_GROUP, "AZURE_RESOURCE_GROUP", /^[\w().-]{1,90}$/u);
  requireValue(env.AZURE_CONTAINER_APP, "AZURE_CONTAINER_APP", /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/u);
  requireValue(env.AZURE_CONTAINER_REGISTRY, "AZURE_CONTAINER_REGISTRY", /^[a-zA-Z0-9]{5,50}$/u);
  requireValue(env.COPILOT_CLIENT_ID, "COPILOT_CLIENT_ID", /^[A-Za-z0-9_.-]{1,128}$/u);
  googleAccessPolicy(env.GOOGLE_ACCESS_RESTRICTED);
}

function one(items, predicate, description) {
  const found = Array.isArray(items) ? items.filter(predicate) : [];
  if (found.length !== 1) throw new Error(`Expected exactly one ${description} in the existing Canvas app.`);
  return found[0];
}

function replaceNamed(items, name, replacement) {
  const matches = items.filter((item) => item.name === name);
  if (matches.length > 1) throw new Error(`Duplicate ${name} configuration.`);
  if (matches.length === 0) items.push(replacement);
  else items[items.indexOf(matches[0])] = replacement;
}

function deploymentTemplate(value) {
  const template = structuredClone(value);
  for (const container of [...(template.containers ?? []), ...(template.initContainers ?? [])]) {
    // Newer Azure CLI models can include this default even though the pinned
    // 2024-03-01 deployment API rejects the property, including a null value.
    if (container.imageType !== undefined && container.imageType !== null && container.imageType !== "ContainerImage") {
      throw new Error("Existing Canvas container uses an unsupported imageType for this deployment API.");
    }
    delete container.imageType;
  }
  return template;
}

export function prepareCanvasDeployment(resource, options) {
  requireValue(resource?.id, "existing Container App resource id", /^\/subscriptions\/[0-9a-f-]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.App\/containerApps\/[^/]+$/iu);
  const subscriptionId = requireValue(options.subscriptionId, "AZURE_SUBSCRIPTION_ID", UUID);
  const resourceGroup = requireValue(options.resourceGroup, "AZURE_RESOURCE_GROUP", /^[\w().-]{1,90}$/u);
  const containerApp = requireValue(options.containerApp, "AZURE_CONTAINER_APP", /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/u);
  const expectedResourceId = `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.App/containerApps/${containerApp}`;
  if (resource.id.toLowerCase() !== expectedResourceId.toLowerCase() || resource.name?.toLowerCase() !== containerApp.toLowerCase()) throw new Error("Existing Container App does not match the configured subscription, resource group and app.");
  requireValue(options.revisionSuffix, "revision suffix", /^[a-z0-9][a-z0-9-]{0,39}$/u);
  const rollbackRevisionName = `${containerApp}--rollback-${options.revisionSuffix}`;
  if (rollbackRevisionName.length > 63) {
    throw new Error(`Rollback revision name exceeds Azure Container Apps' 63-character limit (${rollbackRevisionName.length} characters).`);
  }
  const productVersion = requireValue(options.productVersion, "PRODUCT_VERSION", RELEASE_VERSION);
  requireValue(options.copilotClientId, "COPILOT_CLIENT_ID", /^[A-Za-z0-9_.-]{1,128}$/u);
  if (resource.properties?.configuration?.activeRevisionsMode !== "Single") throw new Error("Existing Canvas deployment requires Single revision mode.");
  if (resource.properties.provisioningState !== "Succeeded" || typeof resource.properties.latestRevisionName !== "string" || resource.properties.latestRevisionName === "" || resource.properties.latestRevisionName !== resource.properties.latestReadyRevisionName) throw new Error("Existing Canvas revision must be successfully provisioned and ready before preparing a rollback template.");
  const originalTemplate = deploymentTemplate(resource.properties.template);
  const template = structuredClone(originalTemplate);
  const product = one(template.containers, (item) => item.name === "product", "product container");
  const runner = one(template.containers, (item) => item.name === "browser-runner", "browser-runner container");
  const googleAccessRestricted = options.googleAccessRestricted ?? false;
  if (typeof googleAccessRestricted !== "boolean") throw new Error("googleAccessRestricted must be a boolean.");
  const allowlistNames = new Set(["AUTH_ALLOWED_EMAILS", "AUTH_ALLOWED_DOMAINS"]);
  if (googleAccessRestricted) {
    const hasAllowlist = product.env?.some((entry) => allowlistNames.has(entry.name)
      && (typeof entry.secretRef === "string" && entry.secretRef.trim() !== ""
        || typeof entry.value === "string" && entry.value.split(",").some((value) => value.trim() !== "")));
    if (!hasAllowlist) throw new Error("Restricted login requires an existing Google allowlist; configure it before deploying.");
  } else if (Array.isArray(product.env)) {
    product.env = product.env.filter((entry) => !allowlistNames.has(entry.name));
  }
  for (const [image, container, repository] of [[options.productImage, product, "canvas-product"], [options.browserRunnerImage, runner, "canvas-browser-runner"]]) {
    const registry = container.image?.split("/")[0];
    if (typeof image !== "string" || !/^[a-z0-9.-]+\.azurecr\.io\/[a-z0-9-]+@sha256:[0-9a-f]{64}$/u.test(image) || !image.startsWith(`${registry}/${repository}@sha256:`)) {
      throw new Error(`${repository} must be a digest-pinned image from the app's existing registry.`);
    }
    container.image = image;
  }
  const origin = one(product.env, (item) => item.name === "PRODUCT_PUBLIC_ORIGIN", "Product public origin").value;
  const publicUrl = new URL(requireValue(origin, "Product public origin"));
  if (publicUrl.protocol !== "https:" || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash || publicUrl.pathname !== "/") throw new Error("Product public origin must be an HTTPS origin.");
  const publicHostnames = [resource.properties.configuration.ingress?.fqdn, ...(resource.properties.configuration.ingress?.customDomains ?? []).map((entry) => entry.name)];
  if (!publicHostnames.includes(publicUrl.hostname)) throw new Error("Product public origin must match its existing ingress hostname.");

  const googleSecret = one(resource.properties.configuration.secrets, (item) => item.name === "google-client-secret", "Google Key Vault secret reference");
  const vaultUrl = new URL(requireValue(googleSecret.keyVaultUrl, "Google secret Key Vault URL"));
  if (vaultUrl.protocol !== "https:" || !vaultUrl.hostname.endsWith(".vault.azure.net") || vaultUrl.username || vaultUrl.password || vaultUrl.search || vaultUrl.hash || !vaultUrl.pathname.startsWith("/secrets/")) throw new Error("Google secret must reference an Azure Key Vault secret.");
  const identity = requireValue(googleSecret.identity, "Key Vault reference identity");
  if (identity !== "system" && !Object.keys(resource.identity?.userAssignedIdentities ?? {}).some((id) => id.toLowerCase() === identity.toLowerCase())) throw new Error("The Key Vault reference identity must already be assigned to Canvas.");
  const secretReference = `${COPILOT_SECRET}=keyvaultref:${vaultUrl.origin}/secrets/${COPILOT_SECRET},identityref:${identity}`;
  const mount = one(product.volumeMounts, (item) => item.mountPath === "/mnt/product-secrets", "Product secrets mount");
  const volume = one(template.volumes, (item) => item.name === mount.volumeName && item.storageType === "Secret", "Product secrets volume");
  if (!Array.isArray(volume.secrets)) throw new Error("Product secret files must be explicitly enumerated.");
  const conflictingFiles = volume.secrets.filter((item) => item.path === COPILOT_SECRET || item.secretRef === COPILOT_SECRET);
  if (conflictingFiles.some((item) => item.path !== COPILOT_SECRET || item.secretRef !== COPILOT_SECRET) || conflictingFiles.length > 1) throw new Error("The Copilot secret file conflicts with an existing volume entry.");
  if (conflictingFiles.length === 0) volume.secrets.push({ secretRef: COPILOT_SECRET, path: COPILOT_SECRET });
  for (const [name, value] of Object.entries({
    GITHUB_COPILOT_CLIENT_ID: options.copilotClientId,
    GITHUB_COPILOT_CLIENT_SECRET_FILE: `/mnt/product-secrets/${COPILOT_SECRET}`,
    GITHUB_COPILOT_REDIRECT_URI: `${publicUrl.origin}/api/auth/github-copilot/callback`,
  })) replaceNamed(product.env, name, { name, value });
  template.revisionSuffix = options.revisionSuffix;
  return {
    patch: { properties: { template } },
    rollback: { properties: { template: { ...originalTemplate, revisionSuffix: `rollback-${options.revisionSuffix}` } } },
    metadata: { resourceId: expectedResourceId, productUrl: publicUrl.origin, productVersion, secretReference, revisionName: `${containerApp}--${options.revisionSuffix}`, googleAccessRestricted },
  };
}

export async function verifyCanvasDeploymentEndpoints(productUrl, fetchImpl = fetch, options = {}) {
  const productVersion = requireValue(options.productVersion, "PRODUCT_VERSION", RELEASE_VERSION);
  const googleAccessRestricted = options.googleAccessRestricted ?? false;
  if (typeof googleAccessRestricted !== "boolean") throw new Error("googleAccessRestricted must be a boolean.");
  const homepage = await fetchImpl(new URL("/", productUrl), { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (homepage.status !== 200) throw new Error(`Canvas deployment check failed for /: HTTP ${homepage.status}.`);
  const versionTags = ((await homepage.text()).match(/<meta\b[^>]*>/giu) ?? []).filter((tag) => /\sname\s*=\s*["']canvas-version["']/iu.test(tag));
  const advertisedVersion = versionTags[0]?.match(/\scontent\s*=\s*["']([^"']*)["']/iu)?.[1];
  if (versionTags.length !== 1 || advertisedVersion !== productVersion) throw new Error(`Canvas deployment returned an invalid homepage product version; expected ${productVersion}.`);
  const checks = [
    ["/health", 200, (body) => body.status === "ok"],
    ["/ready", 200, (body) => body.status === "ready"],
    ["/api/auth/config", 200, (body) => body.googleEnabled === true && body.developmentAuth === false && body.accessRestricted === googleAccessRestricted],
    ["/api/account/github-copilot", 401, (body) => body.error?.code === "authentication_required"],
    ["/api/auth/github-copilot/callback", 302, undefined],
  ];
  await Promise.all(checks.map(async ([path, status, check]) => {
    const response = await fetchImpl(new URL(path, productUrl), { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (response.status !== status) throw new Error(`Canvas deployment check failed for ${path}: HTTP ${response.status}.`);
    if (check !== undefined && !check(await response.json())) throw new Error(`Canvas deployment returned an invalid ${path} response.`);
    if (path.endsWith("/callback") && response.headers.get("location") !== "/?copilotError=session_expired") throw new Error("GitHub Copilot callback is not configured correctly.");
  }));
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [command, ...paths] = process.argv.slice(2);
    if (command === "validate" && paths.length === 0) validateCanvasDeploymentEnvironment(process.env);
    else if (command === "prepare" && paths.length === 4) {
      const [input, patchPath, rollbackPath, metadataPath] = paths;
      const prepared = prepareCanvasDeployment(JSON.parse(readFileSync(input, "utf8")), {
        subscriptionId: process.env.AZURE_SUBSCRIPTION_ID,
        resourceGroup: process.env.AZURE_RESOURCE_GROUP,
        containerApp: process.env.AZURE_CONTAINER_APP,
        productImage: process.env.PRODUCT_IMAGE,
        productVersion: process.env.PRODUCT_VERSION,
        browserRunnerImage: process.env.BROWSER_RUNNER_IMAGE,
        revisionSuffix: process.env.REVISION_SUFFIX,
        copilotClientId: process.env.COPILOT_CLIENT_ID,
        googleAccessRestricted: googleAccessPolicy(process.env.GOOGLE_ACCESS_RESTRICTED),
      });
      for (const [path, value] of [[patchPath, prepared.patch], [rollbackPath, prepared.rollback], [metadataPath, prepared.metadata]]) writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    } else if (command === "verify" && paths.length === 1) {
      const release = JSON.parse(readFileSync(paths[0], "utf8"));
      await verifyCanvasDeploymentEndpoints(release.productUrl, fetch, { productVersion: release.productVersion, googleAccessRestricted: release.googleAccessRestricted });
    } else throw new Error("Usage: canvas_deployment.mjs validate | prepare <snapshot> <patch> <rollback> <metadata> | verify <metadata>");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Canvas deployment preparation failed.");
    process.exitCode = 1;
  }
}
