targetScope = 'resourceGroup'

param location string
@minLength(3)
@maxLength(12)
param resourcePrefix string
@minLength(4)
@maxLength(10)
param environmentName string
param tags object
param productImage string
param browserRunnerImage string
param mcpImage string
param revisionSuffix string
param customDomain string
param customDomainCertificateId string
param providerMode string
param aerialBaseUrl string
param imageModelId string
param productCpu string
param productMemory string
param browserRunnerCpu string
param browserRunnerMemory string
param containerMinReplicas int
param containerMaxReplicas int
param postgresAdministratorLogin string
@secure()
param postgresAdministratorPassword string
param postgresSkuName string
param postgresStorageGb int
param postgresBackupRetentionDays int
param postgresPrivateDnsZoneName string
param databaseUrlSecretName string
param googleClientIdSecretName string
param googleClientSecretSecretName string
param workspaceOwnerEmailsSecretName string
param googleAccessRestricted bool
param authAllowedEmailsSecretName string
param webhookSigningKeySecretName string
param modelConnectionEncryptionKeySecretName string
param browserRunnerTokenSecretName string
param aerialApiKeySecretName string
param copilotClientId string = ''
param copilotClientSecretName string = 'github-copilot-client-secret'
param copilotSessionPoolEndpoint string = ''
param copilotManagedIdentityClientId string = ''

var compactName = toLower('${resourcePrefix}${environmentName}')
var containerRegistryName = take('${compactName}acr', 50)
var keyVaultName = take('${resourcePrefix}-kv-${environmentName}', 24)
var vnetName = '${resourcePrefix}-vnet-${environmentName}'
var containerAppsEnvironmentName = '${resourcePrefix}-cae-${environmentName}'
var runtimeIdentityName = '${resourcePrefix}-runtime-${environmentName}'
var postgresServerName = '${resourcePrefix}-pg-${environmentName}'
var productContainerAppName = '${resourcePrefix}-app-${environmentName}'
var mcpContainerAppName = '${resourcePrefix}-mcp-${environmentName}'

resource containerRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: containerRegistryName
}

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: keyVaultName
}

resource virtualNetwork 'Microsoft.Network/virtualNetworks@2024-05-01' existing = {
  name: vnetName
}

resource postgresSubnet 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' existing = {
  parent: virtualNetwork
  name: 'postgres'
}

resource postgresPrivateDnsZone 'Microsoft.Network/privateDnsZones@2024-06-01' existing = {
  name: postgresPrivateDnsZoneName
}

resource containerAppsEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: containerAppsEnvironmentName
}

resource runtimeIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: runtimeIdentityName
}

resource postgresServer 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName
  location: location
  tags: tags
  sku: {
    name: postgresSkuName
    tier: 'Burstable'
  }
  properties: {
    administratorLogin: postgresAdministratorLogin
    administratorLoginPassword: postgresAdministratorPassword
    authConfig: {
      activeDirectoryAuth: 'Disabled'
      passwordAuth: 'Enabled'
    }
    backup: {
      backupRetentionDays: postgresBackupRetentionDays
      geoRedundantBackup: 'Disabled'
    }
    createMode: 'Default'
    highAvailability: {
      mode: 'Disabled'
    }
    network: {
      delegatedSubnetResourceId: postgresSubnet.id
      privateDnsZoneArmResourceId: postgresPrivateDnsZone.id
      publicNetworkAccess: 'Disabled'
    }
    storage: {
      autoGrow: 'Enabled'
      storageSizeGB: postgresStorageGb
    }
    version: '16'
  }
}

resource canvasDatabase 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgresServer
  name: 'canvas'
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

var keyVaultSecretBaseUrl = '${keyVault.properties.vaultUri}secrets/'
var productHost = empty(customDomain)
  ? '${productContainerAppName}.${containerAppsEnvironment.properties.defaultDomain}'
  : toLower(customDomain)
var productBaseUrl = 'https://${productHost}'
var mcpHost = '${mcpContainerAppName}.${containerAppsEnvironment.properties.defaultDomain}'
var productSecretReferences = concat([
  {
    name: 'database-url'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${databaseUrlSecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'google-client-id'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${googleClientIdSecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'google-client-secret'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${googleClientSecretSecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'workspace-owner-emails'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${workspaceOwnerEmailsSecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'webhook-signing-root'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${webhookSigningKeySecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'model-connection-encryption-key'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${modelConnectionEncryptionKeySecretName}'
    identity: runtimeIdentity.id
  }
  {
    name: 'browser-runner-token'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${browserRunnerTokenSecretName}'
    identity: runtimeIdentity.id
  }
], googleAccessRestricted ? [
  {
    name: 'auth-allowed-emails'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${authAllowedEmailsSecretName}'
    identity: runtimeIdentity.id
  }
] : [], providerMode == 'aerial' ? [
  {
    name: 'aerial-api-key'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${aerialApiKeySecretName}'
    identity: runtimeIdentity.id
  }
] : [], empty(copilotClientId) ? [] : [
  {
    name: 'github-copilot-client-secret'
    keyVaultUrl: '${keyVaultSecretBaseUrl}${copilotClientSecretName}'
    identity: runtimeIdentity.id
  }
])
var productSecretFiles = concat([
  {
    secretRef: 'webhook-signing-root'
    path: 'webhook-signing-key'
  }
  {
    secretRef: 'model-connection-encryption-key'
    path: 'model-connection-encryption-key'
  }
  {
    secretRef: 'browser-runner-token'
    path: 'browser-runner-token'
  }
  {
    secretRef: 'google-client-secret'
    path: 'google-client-secret'
  }
], providerMode == 'aerial' ? [
  {
    secretRef: 'aerial-api-key'
    path: 'aerial-api-key'
  }
] : [], empty(copilotClientId) ? [] : [
  {
    secretRef: 'github-copilot-client-secret'
    path: 'github-copilot-client-secret'
  }
])
var productEnvironment = concat([
  {
    name: 'NODE_ENV'
    value: 'production'
  }
  {
    name: 'HOST'
    value: '0.0.0.0'
  }
  {
    name: 'PORT'
    value: '3000'
  }
  {
    name: 'PRODUCT_PUBLIC_ORIGIN'
    value: productBaseUrl
  }
  {
    name: 'HTTP_TRUST_PROXY_HOPS'
    value: '1'
  }
  {
    name: 'HTTP_HEADERS_TIMEOUT_MS'
    value: '15000'
  }
  {
    name: 'HTTP_REQUEST_TIMEOUT_MS'
    value: '330000'
  }
  {
    name: 'HTTP_HANDLER_EXECUTION_TIMEOUT_MS'
    value: '300000'
  }
  {
    name: 'HTTP_KEEP_ALIVE_TIMEOUT_MS'
    value: '5000'
  }
  {
    name: 'HTTP_MAX_HEADERS_COUNT'
    value: '64'
  }
  {
    name: 'HTTP_MAX_REQUESTS_PER_SOCKET'
    value: '100'
  }
  {
    name: 'HTTP_RATE_LIMIT_WINDOW_MS'
    value: '60000'
  }
  {
    name: 'HTTP_RATE_LIMIT_AUTH_MAX'
    value: '30'
  }
  {
    name: 'HTTP_RATE_LIMIT_READ_MAX'
    value: '600'
  }
  {
    name: 'HTTP_RATE_LIMIT_WRITE_MAX'
    value: '120'
  }
  {
    name: 'HTTP_RATE_LIMIT_MAX_ENTRIES'
    value: '10000'
  }
  {
    name: 'DATABASE_URL'
    secretRef: 'database-url'
  }
  {
    name: 'DEV_AUTH_ENABLED'
    value: 'false'
  }
  {
    name: 'GOOGLE_CLIENT_ID'
    secretRef: 'google-client-id'
  }
  {
    name: 'GOOGLE_CLIENT_SECRET_FILE'
    value: '/mnt/product-secrets/google-client-secret'
  }
  {
    name: 'GOOGLE_REDIRECT_URI'
    value: '${productBaseUrl}/api/auth/google/callback'
  }
  {
    name: 'AUTH_COOKIE_SECURE'
    value: 'true'
  }
  {
    name: 'WORKSPACE_OWNER_EMAILS'
    secretRef: 'workspace-owner-emails'
  }
  {
    name: 'WEBHOOK_SIGNING_KEY_FILE'
    value: '/mnt/product-secrets/webhook-signing-key'
  }
  {
    name: 'MODEL_CONNECTION_ENCRYPTION_KEY_FILE'
    value: '/mnt/product-secrets/model-connection-encryption-key'
  }
  {
    name: 'BROWSER_RUNNER_URL'
    value: 'http://127.0.0.1:3200'
  }
  {
    name: 'BROWSER_RUNNER_TOKEN_FILE'
    value: '/mnt/product-secrets/browser-runner-token'
  }
  {
    name: 'BROWSER_RUNNER_TIMEOUT_MS'
    value: '300000'
  }
  {
    name: 'WORKFLOW_SCHEDULE_POLL_MS'
    value: '1000'
  }
  {
    name: 'PROVIDER_MODE'
    value: providerMode
  }
], googleAccessRestricted ? [
  {
    name: 'AUTH_ALLOWED_EMAILS'
    secretRef: 'auth-allowed-emails'
  }
] : [], empty(imageModelId) ? [] : [
  {
    name: 'IMAGE_MODEL_ID'
    value: imageModelId
  }
], providerMode == 'aerial' ? [
  {
    name: 'AERIAL_BASE_URL'
    value: aerialBaseUrl
  }
  {
    name: 'AERIAL_API_KEY_FILE'
    value: '/mnt/product-secrets/aerial-api-key'
  }
] : [], empty(copilotClientId) ? [] : [
  {
    name: 'GITHUB_COPILOT_CLIENT_ID'
    value: copilotClientId
  }
  {
    name: 'GITHUB_COPILOT_CLIENT_SECRET_FILE'
    value: '/mnt/product-secrets/github-copilot-client-secret'
  }
  {
    name: 'GITHUB_COPILOT_REDIRECT_URI'
    value: '${productBaseUrl}/api/auth/github-copilot/callback'
  }
], empty(copilotSessionPoolEndpoint) ? [] : [
  {
    name: 'CANVAS_COPILOT_SESSION_POOL_ENDPOINT'
    value: copilotSessionPoolEndpoint
  }
], empty(copilotManagedIdentityClientId) ? [] : [
  {
    name: 'CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID'
    value: copilotManagedIdentityClientId
  }
])

resource productContainerApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: productContainerAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${runtimeIdentity.id}': {}
    }
  }
  properties: {
    environmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        allowInsecure: false
        customDomains: empty(customDomain) ? [] : [
          {
            name: toLower(customDomain)
            bindingType: 'SniEnabled'
            certificateId: customDomainCertificateId
          }
        ]
        external: true
        targetPort: 3000
        transport: 'auto'
      }
      registries: [
        {
          server: containerRegistry.properties.loginServer
          identity: runtimeIdentity.id
        }
      ]
      secrets: productSecretReferences
    }
    template: {
      revisionSuffix: revisionSuffix
      containers: [
        {
          name: 'product'
          image: productImage
          env: productEnvironment
          resources: {
            cpu: json(productCpu)
            memory: productMemory
          }
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/health'
                port: 3000
                scheme: 'HTTP'
              }
              initialDelaySeconds: 3
              periodSeconds: 5
              timeoutSeconds: 3
              failureThreshold: 30
            }
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3000
                scheme: 'HTTP'
              }
              initialDelaySeconds: 30
              periodSeconds: 15
              timeoutSeconds: 3
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 3000
                scheme: 'HTTP'
              }
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 6
            }
          ]
          volumeMounts: [
            {
              volumeName: 'product-secrets'
              mountPath: '/mnt/product-secrets'
            }
          ]
        }
        {
          name: 'browser-runner'
          image: browserRunnerImage
          env: [
            {
              name: 'NODE_ENV'
              value: 'production'
            }
            {
              name: 'HOST'
              value: '0.0.0.0'
            }
            {
              name: 'PORT'
              value: '3200'
            }
            {
              name: 'BROWSER_RUNNER_TOKEN_FILE'
              value: '/mnt/runner-secrets/browser-runner-token'
            }
            {
              name: 'BROWSER_RUNNER_ALLOW_PRIVATE_NETWORK'
              value: 'false'
            }
            {
              name: 'BROWSER_RUNNER_MAX_SESSIONS'
              value: '4'
            }
            {
              name: 'BROWSER_RUNNER_MAX_RENDERS'
              value: '2'
            }
            {
              name: 'HOME'
              value: '/tmp/browser-runner-home'
            }
            {
              name: 'XDG_CACHE_HOME'
              value: '/tmp/browser-runner-cache'
            }
          ]
          resources: {
            cpu: json(browserRunnerCpu)
            memory: browserRunnerMemory
          }
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/health'
                port: 3200
                scheme: 'HTTP'
              }
              initialDelaySeconds: 5
              periodSeconds: 5
              timeoutSeconds: 3
              failureThreshold: 30
            }
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3200
                scheme: 'HTTP'
              }
              initialDelaySeconds: 30
              periodSeconds: 15
              timeoutSeconds: 3
              failureThreshold: 3
            }
          ]
          volumeMounts: [
            {
              volumeName: 'runner-secrets'
              mountPath: '/mnt/runner-secrets'
            }
            {
              volumeName: 'runner-tmp'
              mountPath: '/tmp'
            }
          ]
        }
      ]
      scale: {
        minReplicas: containerMinReplicas
        maxReplicas: containerMaxReplicas
      }
      volumes: [
        {
          name: 'product-secrets'
          storageType: 'Secret'
          secrets: productSecretFiles
        }
        {
          name: 'runner-secrets'
          storageType: 'Secret'
          secrets: [
            {
              secretRef: 'browser-runner-token'
              path: 'browser-runner-token'
            }
          ]
        }
        {
          name: 'runner-tmp'
          storageType: 'EmptyDir'
        }
      ]
    }
    workloadProfileName: 'Consumption'
  }
  dependsOn: [
    canvasDatabase
  ]
}

resource mcpContainerApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: mcpContainerAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${runtimeIdentity.id}': {}
    }
  }
  properties: {
    environmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Multiple'
      ingress: {
        allowInsecure: false
        external: true
        targetPort: 3100
        traffic: [
          {
            latestRevision: true
            weight: 100
          }
        ]
        transport: 'http'
      }
      registries: [
        {
          server: containerRegistry.properties.loginServer
          identity: runtimeIdentity.id
        }
      ]
    }
    template: {
      revisionSuffix: revisionSuffix
      containers: [
        {
          name: 'mcp'
          image: mcpImage
          env: [
            {
              name: 'NODE_ENV'
              value: 'production'
            }
            {
              name: 'HOST'
              value: '0.0.0.0'
            }
            {
              name: 'PORT'
              value: '3100'
            }
            {
              name: 'CANVAS_BASE_URL'
              value: productBaseUrl
            }
            {
              name: 'MCP_ALLOWED_HOSTS'
              value: mcpHost
            }
            {
              name: 'MCP_ALLOWED_ORIGINS'
              value: productBaseUrl
            }
          ]
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/health'
                port: 3100
                scheme: 'HTTP'
                httpHeaders: [
                  {
                    name: 'Host'
                    value: mcpHost
                  }
                ]
              }
              initialDelaySeconds: 2
              periodSeconds: 5
              timeoutSeconds: 3
              failureThreshold: 20
            }
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3100
                scheme: 'HTTP'
                httpHeaders: [
                  {
                    name: 'Host'
                    value: mcpHost
                  }
                ]
              }
              initialDelaySeconds: 20
              periodSeconds: 15
              timeoutSeconds: 3
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 3100
                scheme: 'HTTP'
                httpHeaders: [
                  {
                    name: 'Host'
                    value: mcpHost
                  }
                ]
              }
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 6
            }
          ]
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 1
      }
    }
    workloadProfileName: 'Consumption'
  }
}

output productContainerAppName string = productContainerApp.name
output productUrl string = productBaseUrl
output productRevisionName string = '${productContainerApp.name}--${revisionSuffix}'
output mcpContainerAppName string = mcpContainerApp.name
output mcpUrl string = 'https://${mcpContainerApp.properties.configuration.ingress.fqdn}'
output mcpRevisionName string = '${mcpContainerApp.name}--${revisionSuffix}'
output postgresServerName string = postgresServer.name
output postgresFqdn string = postgresServer.properties.fullyQualifiedDomainName
