import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareCanvasDeployment, validateCanvasDeploymentEnvironment, verifyCanvasDeploymentEndpoints } from "../canvas_deployment.mjs";

function workspaceFile(path) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}
const DEPLOYMENT_IDENTITY = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/canvas-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/runtime";
const DEPLOYMENT_OPTIONS = {
  subscriptionId: "11111111-2222-3333-4444-555555555555",
  resourceGroup: "canvas-rg",
  containerApp: "canvas",
  productImage: `registry.azurecr.io/canvas-product@sha256:${"a".repeat(64)}`,
  productVersion: "1.2.3",
  browserRunnerImage: `registry.azurecr.io/canvas-browser-runner@sha256:${"b".repeat(64)}`,
  revisionSuffix: "release-123-1",
  copilotClientId: "public-copilot-client",
};

function existingCanvas() {
  return {
    id: "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/canvas-rg/providers/Microsoft.App/containerApps/canvas",
    name: "canvas",
    identity: { userAssignedIdentities: { [DEPLOYMENT_IDENTITY]: { clientId: "readonly" } } },
    properties: {
      latestRevisionName: "canvas--previous",
      latestReadyRevisionName: "canvas--previous",
      provisioningState: "Succeeded",
      configuration: {
        activeRevisionsMode: "Single",
        ingress: { fqdn: "canvas.region.azurecontainerapps.io", customDomains: [{ name: "canvas.example.com", certificateId: "keep-certificate" }] },
        secrets: [
          { name: "google-client-secret", keyVaultUrl: "https://canvas-kv.vault.azure.net/secrets/google-client-secret/version-1", identity: DEPLOYMENT_IDENTITY },
          { name: "redacted-direct-secret" },
        ],
      },
      template: {
        revisionSuffix: "previous",
        containers: [
          { name: "product", image: `registry.azurecr.io/canvas-product@sha256:${"c".repeat(64)}`, env: [{ name: "PRODUCT_PUBLIC_ORIGIN", value: "https://canvas.example.com" }, { name: "DATABASE_URL", secretRef: "database-url" }, { name: "MODEL_CONNECTION_ENCRYPTION_KEY_FILE", value: "/mnt/product-secrets/model-connection-encryption-key" }], volumeMounts: [{ mountPath: "/mnt/product-secrets", volumeName: "product-secrets" }], probes: [{ type: "Readiness", httpGet: { path: "/ready", port: 3000 } }], resources: { cpu: 1, memory: "2Gi" } },
          { name: "browser-runner", image: `registry.azurecr.io/canvas-browser-runner@sha256:${"d".repeat(64)}`, env: [{ name: "BROWSER_RUNNER_TOKEN_FILE", value: "/mnt/runner-secrets/browser-runner-token" }], volumeMounts: [{ mountPath: "/mnt/runner-secrets", volumeName: "runner-secrets" }] },
        ],
        volumes: [
          { name: "product-secrets", storageType: "Secret", secrets: [{ path: "supabase-ca.crt", secretRef: "supabase-ca" }, { path: "model-connection-encryption-key", secretRef: "model-connection-encryption-key" }] },
          { name: "runner-secrets", storageType: "Secret", secrets: [{ path: "browser-runner-token", secretRef: "browser-runner-token" }] },
        ],
        scale: { minReplicas: 1, maxReplicas: 1 },
      },
    },
  };
}

test("updates both existing images and Copilot files without rewriting secrets, ingress, identity or readonly fields", () => {
  const app = existingCanvas();
  const before = structuredClone(app);
  const prepared = prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS);
  assert.deepEqual(app, before);
  assert.deepEqual(Object.keys(prepared.patch), ["properties"]);
  assert.deepEqual(Object.keys(prepared.patch.properties), ["template"]);
  const template = prepared.patch.properties.template;
  assert.equal(template.containers[0].image, DEPLOYMENT_OPTIONS.productImage);
  assert.equal(template.containers[1].image, DEPLOYMENT_OPTIONS.browserRunnerImage);
  assert.deepEqual(template.containers[0].probes, before.properties.template.containers[0].probes);
  assert.deepEqual(template.containers[0].resources, before.properties.template.containers[0].resources);
  assert.deepEqual(template.containers[0].env.slice(0, 3), before.properties.template.containers[0].env);
  assert.deepEqual(template.containers[1].env, before.properties.template.containers[1].env);
  assert.deepEqual(template.volumes[1], before.properties.template.volumes[1]);
  assert.deepEqual(template.volumes[0].secrets.slice(0, 2), before.properties.template.volumes[0].secrets);
  assert.deepEqual(template.containers[0].env.at(-1), { name: "GITHUB_COPILOT_REDIRECT_URI", value: "https://canvas.example.com/api/auth/github-copilot/callback" });
  assert.equal(prepared.metadata.secretReference, `github-copilot-client-secret=keyvaultref:https://canvas-kv.vault.azure.net/secrets/github-copilot-client-secret,identityref:${DEPLOYMENT_IDENTITY}`);
  assert.equal(prepared.metadata.productVersion, DEPLOYMENT_OPTIONS.productVersion);
  assert.deepEqual(prepared.rollback, { properties: { template: { ...before.properties.template, revisionSuffix: "rollback-release-123-1" } } });
  assert.doesNotMatch(JSON.stringify(prepared), /redacted-direct-secret|keep-certificate|readonly|provisioningState/u);
});

test("repeated deployment preserves one Copilot environment binding and one volume file", () => {
  const app = existingCanvas();
  const first = prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS);
  app.properties.template = first.patch.properties.template;
  const second = prepareCanvasDeployment(app, { ...DEPLOYMENT_OPTIONS, revisionSuffix: "release-124-1" });
  const template = second.patch.properties.template;
  assert.equal(template.containers[0].env.filter((entry) => entry.name === "GITHUB_COPILOT_CLIENT_ID").length, 1);
  assert.equal(template.volumes[0].secrets.filter((entry) => entry.secretRef === "github-copilot-client-secret").length, 1);
});

test("public Google login removes both allowlists while retaining owners and the exact rollback policy", () => {
  const app = existingCanvas();
  const owner = { name: "WORKSPACE_OWNER_EMAILS", secretRef: "workspace-owner-emails" };
  app.properties.template.containers[0].env.push(
    owner,
    { name: "AUTH_ALLOWED_EMAILS", secretRef: "auth-allowed-emails" },
    { name: "AUTH_ALLOWED_DOMAINS", value: "example.com" },
  );
  const before = structuredClone(app.properties.template);
  const prepared = prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS);
  const env = prepared.patch.properties.template.containers[0].env;
  assert.equal(env.some((entry) => entry.name === "AUTH_ALLOWED_EMAILS" || entry.name === "AUTH_ALLOWED_DOMAINS"), false);
  assert.deepEqual(env.find((entry) => entry.name === "WORKSPACE_OWNER_EMAILS"), owner);
  assert.deepEqual(prepared.rollback.properties.template, { ...before, revisionSuffix: "rollback-release-123-1" });
  assert.equal(prepared.metadata.googleAccessRestricted, false);
});

test("restricted Google login preserves an existing allowlist and rejects missing restrictions", () => {
  for (const allowlist of [{ name: "AUTH_ALLOWED_EMAILS", secretRef: "auth-allowed-emails" }, { name: "AUTH_ALLOWED_DOMAINS", value: "example.com" }]) {
    const app = existingCanvas();
    app.properties.template.containers[0].env.push(allowlist);
    const prepared = prepareCanvasDeployment(app, { ...DEPLOYMENT_OPTIONS, googleAccessRestricted: true });
    assert.deepEqual(prepared.patch.properties.template.containers[0].env.find((entry) => entry.name === allowlist.name), allowlist);
    assert.equal(prepared.metadata.googleAccessRestricted, true);
  }
  for (const value of [undefined, "", " , "]) {
    const app = existingCanvas();
    if (value !== undefined) app.properties.template.containers[0].env.push({ name: "AUTH_ALLOWED_EMAILS", value });
    assert.throws(() => prepareCanvasDeployment(app, { ...DEPLOYMENT_OPTIONS, googleAccessRestricted: true }), /existing Google allowlist/u);
  }
  assert.throws(() => prepareCanvasDeployment(existingCanvas(), { ...DEPLOYMENT_OPTIONS, googleAccessRestricted: "false" }), /must be a boolean/u);
});

test("normalizes default CLI imageType fields for both deployment and rollback without changing other configuration", () => {
  const app = existingCanvas();
  app.properties.template.containers[0].imageType = null;
  app.properties.template.containers[1].imageType = "ContainerImage";
  app.properties.template.initContainers = [{ name: "initialize", image: "registry.azurecr.io/initialize:existing", imageType: null, command: ["prepare"], env: [{ name: "CONFIG", secretRef: "existing-config" }] }];
  const original = structuredClone(app);
  const prepared = prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS);
  assert.deepEqual(app, original);
  for (const template of [prepared.patch.properties.template, prepared.rollback.properties.template]) {
    for (const container of [...template.containers, ...template.initContainers]) assert.equal(Object.hasOwn(container, "imageType"), false);
  }
  const expectedRollback = structuredClone(original.properties.template);
  for (const container of [...expectedRollback.containers, ...expectedRollback.initContainers]) delete container.imageType;
  expectedRollback.revisionSuffix = `rollback-${DEPLOYMENT_OPTIONS.revisionSuffix}`;
  assert.deepEqual(prepared.rollback.properties.template, expectedRollback);
  assert.deepEqual(prepared.patch.properties.template.initContainers, expectedRollback.initContainers);
  assert.deepEqual(prepared.patch.properties.template.containers[0].resources, original.properties.template.containers[0].resources);
  assert.deepEqual(prepared.patch.properties.template.containers[0].env.slice(0, 3), original.properties.template.containers[0].env);
});

test("rejects artifact and unknown image modes rather than silently changing an existing container", () => {
  for (const imageType of ["Artifact", "UnknownImageType"]) {
    for (const initContainer of [false, true]) {
      const app = existingCanvas();
      if (initContainer) app.properties.template.initContainers = [{ name: "initialize", imageType }];
      else app.properties.template.containers[0].imageType = imageType;
      assert.throws(() => prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS), /unsupported imageType/u);
    }
  }
});

test("requires a successfully provisioned ready baseline for rollback", () => {
  for (const properties of [
    { provisioningState: "Failed" },
    { latestRevisionName: "canvas--failed-latest" },
    { latestReadyRevisionName: undefined },
    { latestRevisionName: "", latestReadyRevisionName: "" },
  ]) {
    const app = existingCanvas();
    Object.assign(app.properties, properties);
    assert.throws(() => prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS), /ready before preparing a rollback/u);
  }
});

test("rejects resources outside the configured subscription, group or app and tolerates ARM id casing", () => {
  for (const overrides of [
    { subscriptionId: "99999999-2222-3333-4444-555555555555" },
    { resourceGroup: "another-group" },
    { containerApp: "another-app" },
  ]) assert.throws(() => prepareCanvasDeployment(existingCanvas(), { ...DEPLOYMENT_OPTIONS, ...overrides }), /does not match the configured/u);
  const app = existingCanvas();
  app.id = app.id.toUpperCase();
  app.name = app.name.toUpperCase();
  const prepared = prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS);
  assert.equal(prepared.metadata.resourceId, existingCanvas().id);
  assert.equal(prepared.metadata.revisionName, "canvas--release-123-1");
});

test("rejects mutable or foreign images and unexpected existing app layouts before creating an update", () => {
  assert.throws(() => prepareCanvasDeployment(existingCanvas(), { ...DEPLOYMENT_OPTIONS, productImage: "registry.azurecr.io/canvas-product:latest" }), /digest-pinned/u);
  assert.throws(() => prepareCanvasDeployment(existingCanvas(), { ...DEPLOYMENT_OPTIONS, productImage: DEPLOYMENT_OPTIONS.productImage.replace("registry", "other") }), /existing registry/u);
  // Azure Container Apps caps revision names at 63 characters, including "<containerApp>--rollback-<revisionSuffix>".
  const maxApp = "a".repeat(20);
  const longSuffix = "r".repeat(33); // 20 + 2 + 9 + 33 = 64 > 63
  const exactSuffix = "r".repeat(32); // 20 + 2 + 9 + 32 = 63
  const sizedApp = existingCanvas();
  sizedApp.id = sizedApp.id.replace(/\/canvas$/u, `/${maxApp}`);
  sizedApp.name = maxApp;
  assert.throws(
    () => prepareCanvasDeployment(sizedApp, { ...DEPLOYMENT_OPTIONS, containerApp: maxApp, revisionSuffix: longSuffix }),
    /63-character limit/u,
  );
  assert.equal(
    prepareCanvasDeployment(sizedApp, { ...DEPLOYMENT_OPTIONS, containerApp: maxApp, revisionSuffix: exactSuffix }).rollback.properties.template.revisionSuffix,
    `rollback-${exactSuffix}`,
  );
  for (const modify of [
    (app) => { app.properties.configuration.activeRevisionsMode = "Multiple"; },
    (app) => { app.properties.template.containers[0].name = "unexpected"; },
    (app) => { app.properties.template.containers[0].env[0].value = "https://foreign.example.com"; },
    (app) => { app.properties.template.volumes[0].storageType = "EmptyDir"; },
    (app) => { app.properties.configuration.secrets[0].keyVaultUrl = undefined; },
    (app) => { app.properties.configuration.secrets[0].identity = "unassigned-identity"; },
    (app) => { app.properties.template.volumes[0].secrets.push({ secretRef: "unrelated", path: "github-copilot-client-secret" }); },
  ]) {
    const app = existingCanvas();
    modify(app);
    assert.throws(() => prepareCanvasDeployment(app, DEPLOYMENT_OPTIONS));
  }
});

test("validates explicit production deployment variables without selecting a fallback subscription or environment", () => {
  const env = {
    AZURE_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
    AZURE_TENANT_ID: "11111111-2222-3333-4444-555555555555",
    AZURE_SUBSCRIPTION_ID: "11111111-2222-3333-4444-555555555555",
    AZURE_RESOURCE_GROUP: "canvas_group",
    AZURE_CONTAINER_APP: "canvas",
    AZURE_CONTAINER_REGISTRY: "registry",
    COPILOT_CLIENT_ID: "public-client-id",
  };
  validateCanvasDeploymentEnvironment(env);
  validateCanvasDeploymentEnvironment({ ...env, GOOGLE_ACCESS_RESTRICTED: "true" });
  for (const policy of ["", "False", "yes"]) assert.throws(() => validateCanvasDeploymentEnvironment({ ...env, GOOGLE_ACCESS_RESTRICTED: policy }), /GOOGLE_ACCESS_RESTRICTED/u);
  for (const key of Object.keys(env)) assert.throws(() => validateCanvasDeploymentEnvironment({ ...env, [key]: "" }), new RegExp(key, "u"));
  assert.throws(() => validateCanvasDeploymentEnvironment({ ...env, AZURE_CLIENT_ID: "private-credential-value" }), (error) => !error.message.includes("private-credential-value"));
});

function deploymentRoutes() {
  return new Map([
    ["/", () => new Response(`<html><head><meta name="canvas-version" content="${DEPLOYMENT_OPTIONS.productVersion}"></head><body></body></html>`)],
    ["/health", () => Response.json({ status: "ok" })],
    ["/ready", () => Response.json({ status: "ready" })],
    ["/api/auth/config", () => Response.json({ googleEnabled: true, developmentAuth: false, accessRestricted: false })],
    ["/api/account/github-copilot", () => Response.json({ error: { code: "authentication_required" } }, { status: 401 })],
    ["/api/auth/github-copilot/callback", () => new Response(null, { status: 302, headers: { location: "/?copilotError=session_expired" } })],
  ]);
}

test("verifies the homepage version, health, Google configuration and protected Copilot endpoints without authenticating a user", async () => {
  const routes = deploymentRoutes();
  const checked = [];
  const options = { productVersion: DEPLOYMENT_OPTIONS.productVersion };
  const fetchImpl = async (url, options) => {
    checked.push(url.pathname);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers, undefined);
    return routes.get(url.pathname)();
  };
  await verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, options);
  assert.deepEqual(checked, [...routes.keys()]);
  routes.set("/api/auth/config", () => Response.json({ googleEnabled: true, developmentAuth: false, accessRestricted: true }));
  await assert.rejects(verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, options), /invalid \/api\/auth\/config/u);
  await verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, { ...options, googleAccessRestricted: true });
  routes.set("/api/auth/config", () => Response.json({ googleEnabled: true, developmentAuth: false, accessRestricted: false }));
  routes.set("/api/account/github-copilot", () => Response.json({}, { status: 404 }));
  await assert.rejects(verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, options), /HTTP 404/u);
});

test("rejects a missing or malformed expected product version before preparing or contacting a deployment", async () => {
  for (const productVersion of [undefined, "", "v1.2.3", "1.2", "01.2.3", "1.2.3-beta"]) {
    assert.throws(() => prepareCanvasDeployment(existingCanvas(), { ...DEPLOYMENT_OPTIONS, productVersion }), /PRODUCT_VERSION/u);
    let fetched = false;
    await assert.rejects(verifyCanvasDeploymentEndpoints("https://canvas.example.com", async () => { fetched = true; }, { productVersion }), /PRODUCT_VERSION/u);
    assert.equal(fetched, false);
  }
});

test("rejects a stale, missing, or ambiguous homepage version before accepting healthy API endpoints", async () => {
  for (const head of [
    '<meta name="canvas-version" content="1.2.2">',
    '<meta name="other-version" content="1.2.3">',
    '<meta name="canvas-version">',
    '<meta name="canvas-version" content="1.2.3"><meta name="canvas-version" content="1.2.3">',
  ]) {
    const routes = deploymentRoutes();
    routes.set("/", () => new Response(`<html><head>${head}</head><body></body></html>`));
    const checked = [];
    await assert.rejects(verifyCanvasDeploymentEndpoints("https://canvas.example.com", async (url) => {
      checked.push(url.pathname);
      return routes.get(url.pathname)();
    }, { productVersion: DEPLOYMENT_OPTIONS.productVersion }), /homepage product version; expected 1\.2\.3/u);
    assert.deepEqual(checked, ["/"]);
  }
});

test("accepts equivalent version meta attribute ordering and rejects unsuccessful homepage responses", async () => {
  const routes = deploymentRoutes();
  const fetchImpl = async (url) => routes.get(url.pathname)();
  const options = { productVersion: DEPLOYMENT_OPTIONS.productVersion };
  routes.set("/", () => new Response("<html><head><meta content='1.2.3' name='canvas-version' /></head></html>"));
  await verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, options);
  routes.set("/", () => new Response(null, { status: 503 }));
  await assert.rejects(verifyCanvasDeploymentEndpoints("https://canvas.example.com", fetchImpl, options), /for \/: HTTP 503/u);
});

test("deploys verified image inputs to the existing production app and keeps bootstrap deployment manual", () => {
  const workflow = workspaceFile(".github/workflows/deploy-canvas.yml");
  assert.match(workflow, /on:\s+workflow_run:/u);
  assert.match(workflow, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/u);
  assert.doesNotMatch(workflow, /\n\s+environment:/u);
  assert.doesNotMatch(workflow, /pull_request|deployment (?:group|sub) create|\.bicep|secrets\./u);
  assert.match(workflow, /id-token: write/u);
  assert.ok(workflow.includes("GOOGLE_ACCESS_RESTRICTED: ${{ vars.GOOGLE_ACCESS_RESTRICTED || 'false' }}"));
  assert.ok(workflow.includes("PRODUCT_IMAGE: ${{ steps.images.outputs.product_image }}"));
  assert.ok(workflow.includes("BROWSER_RUNNER_IMAGE: ${{ steps.images.outputs.browser_runner_image }}"));
  assert.match(workflow, /az containerapp secret set/u);
  for (const [command] of workflow.matchAll(/az (?:acr|containerapp|rest)\b[^\n]*/gu)) assert.match(command, /--subscription "\$AZURE_SUBSCRIPTION_ID"/u);
  assert.match(workflow, /Restore previous template on deployment failure/u);
  assert.doesNotMatch(workflow, /pnpm (?:install|verify)|docker (?:build|pull|run)|docker\/build-push-action/u);
  assert.match(workspaceFile("Dockerfile.browser-runner"), /apt-get install -y --no-install-recommends librsvg2-bin tini/u);
  assert.match(workspaceFile("Dockerfile.browser-runner"), /ENTRYPOINT \["\/usr\/bin\/tini", "--"\]/u);
  assert.doesNotMatch(workspaceFile(".github/workflows/deploy-azure.yml"), /\n {2}push:/u);
});

test("reads the rollback baseline with the same REST API version used for deployment and rollback", () => {
  const workflow = workspaceFile(".github/workflows/deploy-canvas.yml");
  const snapshot = workflow.slice(workflow.indexOf("      - name: Prepare existing app update"), workflow.indexOf("      - name: Add Copilot Key Vault reference"));
  assert.match(snapshot, /az rest --subscription "\$AZURE_SUBSCRIPTION_ID" --method get/u);
  assert.doesNotMatch(snapshot, /az containerapp show/u);
  const versions = [...workflow.matchAll(/https:\/\/management\.azure\.com\$\{resource_id\}\?api-version=([0-9-]+)/gu)].map((match) => match[1]);
  assert.deepEqual(versions, ["2024-03-01", "2024-03-01", "2024-03-01"]);
});

test("drains interactive generation before writes and rollback and always releases the lease", () => {
  const workflow = workspaceFile(".github/workflows/deploy-canvas.yml");
  const acquire = workflow.indexOf("node scripts/canvas_generation_drain.mjs drain");
  const secret = workflow.indexOf("az containerapp secret set");
  const confirm = workflow.indexOf("node scripts/canvas_generation_drain.mjs assert");
  const deploy = workflow.indexOf("      - name: Deploy both containers in one revision");
  assert.ok(acquire > 0 && acquire < secret && secret < confirm && confirm < deploy);
  const rollback = workflow.slice(workflow.indexOf("      - name: Drain generation before rollback"));
  assert.ok(rollback.indexOf("node scripts/canvas_generation_drain.mjs drain") < rollback.indexOf("az rest"));
  assert.ok(rollback.indexOf("node scripts/canvas_generation_drain.mjs assert") < rollback.indexOf("az rest"));
  assert.match(rollback, /if: \$\{\{ always\(\) && steps\.current\.outputs\.deploy == 'true' && steps\.generation-drain\.outcome/u);
  assert.match(rollback, /node scripts\/canvas_generation_drain\.mjs resume/u);
  assert.match(workflow, /bootstrap_generation_drain:[\s\S]*?default: false/u);
  assert.equal((workflow.match(/github\.event_name == 'workflow_dispatch' && inputs\.bootstrap_generation_drain/gu) ?? []).length, 2);
  const deploymentStep = workflow.slice(deploy, workflow.indexOf("      - name: Verify revision readiness"));
  assert.match(deploymentStep, /timeout-minutes: 2/u);
  const verification = workflow.slice(workflow.indexOf("      - name: Verify revision readiness"), workflow.indexOf("      - name: Record manual recovery requirement"));
  assert.match(verification, /timeout-minutes: 10/u);
  const rollbackApply = workflow.slice(workflow.indexOf("      - name: Restore previous template"), workflow.indexOf("      - name: Verify rollback readiness"));
  assert.match(rollbackApply, /timeout-minutes: 2/u);
  const rollbackVerify = workflow.slice(workflow.indexOf("      - name: Verify rollback readiness"), workflow.indexOf("      - name: Resume generation"));
  assert.match(rollbackVerify, /timeout-minutes: 10/u);
});
