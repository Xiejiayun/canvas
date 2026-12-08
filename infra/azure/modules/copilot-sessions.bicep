targetScope = 'resourceGroup'

param location string
param sessionPoolName string
param containerAppsEnvironmentName string
param containerRegistryName string
param productIdentityName string
param sessionImage string
@minValue(1)
@maxValue(10)
param maxConcurrentSessions int
@minValue(0)
@maxValue(2)
param readySessionInstances int

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: containerAppsEnvironmentName
}
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: containerRegistryName
}
resource productIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: productIdentityName
}
resource imagePullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${sessionPoolName}-pull'
  location: location
}
resource imagePullRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, imagePullIdentity.id, 'AcrPull')
  scope: registry
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
    principalId: imagePullIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}
resource sessionPool 'Microsoft.App/sessionPools@2026-01-01' = {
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
resource sessionExecutorRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(sessionPool.id, productIdentity.id, 'SessionExecutor')
  scope: sessionPool
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0fb8eba5-a2bb-4abe-b1c1-49dfad359bb0')
    principalId: productIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

output sessionPoolEndpoint string = sessionPool.properties.poolManagementEndpoint
output productManagedIdentityClientId string = productIdentity.properties.clientId
