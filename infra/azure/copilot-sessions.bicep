targetScope = 'resourceGroup'

@description('Explicit opt-in. The default deployment creates no resources and does not change Product.')
param enableCopilotSessions bool = false

@description('Explicit session pool region; use the existing Container Apps environment location, not the resource group location.')
param location string

@description('Session pool names use lowercase letters and digits only.')
param sessionPoolName string = 'canvascopilotsessions'
@description('Existing Container Apps environment in this resource group.')
param containerAppsEnvironmentName string = ''
@description('Existing ACR in this resource group.')
param containerRegistryName string = ''
@description('Existing user-assigned Product identity, never assigned to executable sessions.')
param productIdentityName string = ''
@description('Immutable ACR image reference built from Dockerfile.copilot-session, including @sha256:.')
param sessionImage string = ''
@minValue(1)
@maxValue(10)
param maxConcurrentSessions int = 2
@minValue(0)
@maxValue(2)
param readySessionInstances int = 0

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: containerAppsEnvironmentName
}
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: containerRegistryName
}
resource productIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: productIdentityName
}
resource imagePullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (enableCopilotSessions) {
  name: '${sessionPoolName}-pull'
  location: location
}
resource imagePullRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (enableCopilotSessions) {
  name: guid(registry.id, imagePullIdentity.id, 'AcrPull')
  scope: registry
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
    principalId: imagePullIdentity!.properties.principalId
    principalType: 'ServicePrincipal'
  }
}
resource sessionPool 'Microsoft.App/sessionPools@2026-01-01' = if (enableCopilotSessions) {
  name: sessionPoolName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${imagePullIdentity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    poolManagementType: 'Dynamic'
    containerType: 'CustomContainer'
    scaleConfiguration: { maxConcurrentSessions: maxConcurrentSessions, readySessionInstances: readySessionInstances }
    dynamicPoolConfiguration: {
      lifecycleConfiguration: { lifecycleType: 'Timed', cooldownPeriodInSeconds: 300 }
    }
    customContainerTemplate: {
      registryCredentials: { server: registry.properties.loginServer, identity: imagePullIdentity.id }
      containers: [{ name: 'supervisor', image: sessionImage, resources: { cpu: 1, memory: '2Gi' } }]
      ingress: { targetPort: 8080 }
    }
    sessionNetworkConfiguration: { status: 'EgressDisabled' }
    managedIdentitySettings: [{ identity: imagePullIdentity.id, lifecycle: 'None' }]
  }
  dependsOn: [imagePullRole]
}
resource sessionExecutorRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (enableCopilotSessions) {
  name: guid(sessionPool.id, productIdentity.id, 'SessionExecutor')
  scope: sessionPool
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0fb8eba5-a2bb-4abe-b1c1-49dfad359bb0')
    principalId: productIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

output sessionPoolEndpoint string = enableCopilotSessions ? sessionPool!.properties.poolManagementEndpoint : ''
output productManagedIdentityClientId string = enableCopilotSessions ? productIdentity.properties.clientId : ''
output enabled bool = enableCopilotSessions
