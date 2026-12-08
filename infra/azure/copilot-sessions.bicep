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

module sessions './modules/copilot-sessions.bicep' = if (enableCopilotSessions) {
  name: 'canvas-copilot-sessions-${sessionPoolName}'
  params: {
    location: location
    sessionPoolName: sessionPoolName
    containerAppsEnvironmentName: containerAppsEnvironmentName
    containerRegistryName: containerRegistryName
    productIdentityName: productIdentityName
    sessionImage: sessionImage
    maxConcurrentSessions: maxConcurrentSessions
    readySessionInstances: readySessionInstances
  }
}

output sessionPoolEndpoint string = enableCopilotSessions ? sessions!.outputs.sessionPoolEndpoint : ''
output productManagedIdentityClientId string = enableCopilotSessions ? sessions!.outputs.productManagedIdentityClientId : ''
output enabled bool = enableCopilotSessions
