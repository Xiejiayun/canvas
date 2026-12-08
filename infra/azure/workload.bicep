targetScope = 'resourceGroup'

@description('Azure region used by the existing foundation.')
param location string = resourceGroup().location

@description('Lowercase resource prefix used by the foundation deployment.')
@minLength(3)
@maxLength(12)
param resourcePrefix string

@description('Environment suffix used by the foundation deployment.')
@allowed([
  'demo'
  'staging'
  'production'
])
param environmentName string = 'demo'

@description('Immutable Product image reference, including @sha256 digest.')
param productImage string

@description('Immutable Browser Runner image reference, including @sha256 digest.')
param browserRunnerImage string

@description('Immutable MCP image reference, including @sha256 digest.')
param mcpImage string

@description('Revision suffix shared by all containers in this release.')
@minLength(1)
@maxLength(32)
param revisionSuffix string

@description('Optional Product custom domain. Set together with customDomainCertificateId after DNS validation.')
param customDomain string = ''

@description('Existing Container Apps certificate or managed-certificate resource id used for the Product custom domain.')
param customDomainCertificateId string = ''

@description('Initial provider mode. Aerial requires its Key Vault secret and HTTPS endpoint.')
@allowed([
  'fake'
  'aerial'
])
param providerMode string = 'fake'

@description('Aerial/Copilot-compatible provider endpoint when providerMode is aerial.')
param aerialBaseUrl string = 'https://provider.invalid/v1'

@description('Optional image-generation model id. Empty preserves the provider default.')
@maxLength(160)
param imageModelId string = ''

@description('Product container CPU cores.')
@allowed([
  '0.25'
  '0.5'
  '0.75'
  '1'
  '1.25'
  '1.5'
  '1.75'
  '2'
])
param productCpu string = '1'

@description('Product container memory.')
@allowed([
  '0.5Gi'
  '1Gi'
  '2Gi'
  '4Gi'
])
param productMemory string = '2Gi'

@description('Browser Runner container CPU cores.')
@allowed([
  '0.5'
  '0.75'
  '1'
  '1.25'
  '1.5'
  '1.75'
  '2'
])
param browserRunnerCpu string = '1'

@description('Browser Runner container memory.')
@allowed([
  '1Gi'
  '2Gi'
  '4Gi'
])
param browserRunnerMemory string = '2Gi'

@description('Minimum Product replicas. Keep at one while PostgreSQL is the work queue.')
@minValue(1)
@maxValue(1)
param containerMinReplicas int = 1

@description('Maximum Product replicas. Keep at one until collaboration scaling is designed.')
@minValue(1)
@maxValue(1)
param containerMaxReplicas int = 1

@description('PostgreSQL administrator login.')
param postgresAdministratorLogin string = 'canvasadmin'

@description('PostgreSQL Flexible Server SKU.')
param postgresSkuName string = 'Standard_B1ms'

@description('PostgreSQL storage in GB.')
@minValue(32)
@maxValue(1024)
param postgresStorageGb int = 32

@description('PostgreSQL backup retention in days.')
@minValue(7)
@maxValue(35)
param postgresBackupRetentionDays int = 7

@description('PostgreSQL private DNS zone created by the foundation.')
param postgresPrivateDnsZoneName string = 'privatelink.postgres.database.azure.com'

@description('Key Vault secret containing the PostgreSQL administrator password.')
param postgresAdministratorPasswordSecretName string = 'postgres-admin-password'

@description('Key Vault secret containing the complete TLS DATABASE_URL.')
param databaseUrlSecretName string = 'postgres-connection-string'

@description('Key Vault secret containing the Google OAuth Web client id.')
param googleClientIdSecretName string = 'google-client-id'

@description('Key Vault secret containing the Google OAuth Web client secret.')
param googleClientSecretSecretName string = 'google-client-secret'

@description('Key Vault secret containing the exact comma-separated owner emails.')
param workspaceOwnerEmailsSecretName string = 'workspace-owner-emails'

@description('Require an exact Google email allowlist. False allows any verified Google account to sign in.')
param googleAccessRestricted bool = false

@description('Key Vault secret containing the exact comma-separated Google allowlist when googleAccessRestricted is true.')
param authAllowedEmailsSecretName string = 'auth-allowed-emails'

@description('Key Vault secret containing the webhook signing root key.')
param webhookSigningKeySecretName string = 'webhook-signing-root'

@description('Key Vault secret containing the 32-byte user model connection encryption key.')
param modelConnectionEncryptionKeySecretName string = 'model-connection-encryption-key'

@description('Key Vault secret containing the Product-to-Browser-Runner bearer token.')
param browserRunnerTokenSecretName string = 'browser-runner-token'

@description('Key Vault secret containing the Aerial provider credential when enabled.')
param aerialApiKeySecretName string = 'aerial-api-key'

@description('Optional GitHub Copilot OAuth client id. When non-empty, enables Copilot OAuth env/secret wiring.')
@maxLength(128)
param copilotClientId string = ''

@description('Key Vault secret containing the GitHub Copilot OAuth client secret when copilotClientId is non-empty.')
param copilotClientSecretName string = 'github-copilot-client-secret'

@description('Optional Azure Container Apps Dynamic Sessions pool management endpoint for Copilot shell tools.')
param copilotSessionPoolEndpoint string = ''

@description('Optional user-assigned managed identity client id used to acquire session pool tokens.')
param copilotManagedIdentityClientId string = ''

var normalizedPrefix = toLower(resourcePrefix)
var normalizedEnvironment = toLower(environmentName)
var keyVaultName = take('${normalizedPrefix}-kv-${normalizedEnvironment}', 24)
var tags = {
  project: 'canvas'
  environment: normalizedEnvironment
  managedBy: 'bicep'
}

func isSha256Digest(value string) bool => length(value) == 64 && empty(
  replace(
    replace(
      replace(
        replace(
          replace(
            replace(
              replace(
                replace(
                  replace(
                    replace(
                      replace(
                        replace(
                          replace(
                            replace(
                              replace(
                                replace(value, '0', ''),
                                '1',
                                ''
                              ),
                              '2',
                              ''
                            ),
                            '3',
                            ''
                          ),
                          '4',
                          ''
                        ),
                        '5',
                        ''
                      ),
                      '6',
                      ''
                    ),
                    '7',
                    ''
                  ),
                  '8',
                  ''
                ),
                '9',
                ''
              ),
              'a',
              ''
            ),
            'b',
            ''
          ),
          'c',
          ''
        ),
        'd',
        ''
      ),
      'e',
      ''
    ),
    'f',
    ''
  )
)

func isDigestPinnedImage(value string) bool => length(split(value, '@sha256:')) == 2 && !empty(first(split(value, '@sha256:'))) && isSha256Digest(last(split(value, '@sha256:')))

func isCustomDomainStateValid(domain string, certificateId string) bool => (empty(domain) && empty(certificateId)) || (!empty(domain) && contains(domain, '.') && !contains(domain, '://') && !contains(domain, '/') && !contains(domain, ':') && !contains(domain, ' ') && startsWith(toLower(certificateId), '/subscriptions/') && contains(toLower(certificateId), '/providers/microsoft.app/managedenvironments/') && (contains(toLower(certificateId), '/certificates/') || contains(toLower(certificateId), '/managedcertificates/')) && !endsWith(certificateId, '/'))

func isAerialBaseUrlValid(mode string, value string) bool => mode != 'aerial' || (startsWith(toLower(value), 'https://') && length(value) > 8 && !contains(toLower(value), 'provider.invalid') && !contains(value, ' '))

var validatedProductImage = isDigestPinnedImage(productImage) ? productImage : json(format('Invalid Product image digest reference: {0}', productImage))
var validatedBrowserRunnerImage = isDigestPinnedImage(browserRunnerImage) ? browserRunnerImage : json(format('Invalid Browser Runner image digest reference: {0}', browserRunnerImage))
var validatedMcpImage = isDigestPinnedImage(mcpImage) ? mcpImage : json(format('Invalid MCP image digest reference: {0}', mcpImage))
var customDomainStateIsValid = isCustomDomainStateValid(customDomain, customDomainCertificateId)
var validatedCustomDomain = customDomainStateIsValid ? customDomain : json(format('Invalid custom domain state: {0}', customDomain))
var validatedCustomDomainCertificateId = customDomainStateIsValid ? customDomainCertificateId : json(format('Invalid custom domain certificate resource id: {0}', customDomainCertificateId))
var validatedAerialBaseUrl = isAerialBaseUrlValid(providerMode, aerialBaseUrl) ? aerialBaseUrl : json(format('Invalid Aerial HTTPS endpoint: {0}', aerialBaseUrl))
var normalizedImageModelId = trim(imageModelId)

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: keyVaultName
}

module workload './modules/workload.bicep' = {
  name: 'canvas-workload-${revisionSuffix}'
  params: {
    location: location
    resourcePrefix: normalizedPrefix
    environmentName: normalizedEnvironment
    tags: tags
    productImage: validatedProductImage
    browserRunnerImage: validatedBrowserRunnerImage
    mcpImage: validatedMcpImage
    revisionSuffix: revisionSuffix
    customDomain: validatedCustomDomain
    customDomainCertificateId: validatedCustomDomainCertificateId
    providerMode: providerMode
    aerialBaseUrl: validatedAerialBaseUrl
    imageModelId: normalizedImageModelId
    productCpu: productCpu
    productMemory: productMemory
    browserRunnerCpu: browserRunnerCpu
    browserRunnerMemory: browserRunnerMemory
    containerMinReplicas: containerMinReplicas
    containerMaxReplicas: containerMaxReplicas
    postgresAdministratorLogin: postgresAdministratorLogin
    postgresAdministratorPassword: keyVault.getSecret(postgresAdministratorPasswordSecretName)
    postgresSkuName: postgresSkuName
    postgresStorageGb: postgresStorageGb
    postgresBackupRetentionDays: postgresBackupRetentionDays
    postgresPrivateDnsZoneName: postgresPrivateDnsZoneName
    databaseUrlSecretName: databaseUrlSecretName
    googleClientIdSecretName: googleClientIdSecretName
    googleClientSecretSecretName: googleClientSecretSecretName
    workspaceOwnerEmailsSecretName: workspaceOwnerEmailsSecretName
    googleAccessRestricted: googleAccessRestricted
    authAllowedEmailsSecretName: authAllowedEmailsSecretName
    webhookSigningKeySecretName: webhookSigningKeySecretName
    modelConnectionEncryptionKeySecretName: modelConnectionEncryptionKeySecretName
    browserRunnerTokenSecretName: browserRunnerTokenSecretName
    aerialApiKeySecretName: aerialApiKeySecretName
    copilotClientId: trim(copilotClientId)
    copilotClientSecretName: copilotClientSecretName
    copilotSessionPoolEndpoint: trim(copilotSessionPoolEndpoint)
    copilotManagedIdentityClientId: trim(copilotManagedIdentityClientId)
  }
}

output productContainerAppName string = workload.outputs.productContainerAppName
output productUrl string = workload.outputs.productUrl
output productRevisionName string = workload.outputs.productRevisionName
output mcpContainerAppName string = workload.outputs.mcpContainerAppName
output mcpUrl string = workload.outputs.mcpUrl
output mcpRevisionName string = workload.outputs.mcpRevisionName
output postgresServerName string = workload.outputs.postgresServerName
output postgresFqdn string = workload.outputs.postgresFqdn
