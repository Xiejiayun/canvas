targetScope = 'resourceGroup'

@description('Existing Container Apps environment in this resource group. Enable its azure-monitor logs destination separately with az containerapp env update.')
param containerAppsEnvironmentName string

@description('Use the existing Container Apps environment region, which can differ from the resource group region.')
param location string

@description('Dedicated Log Analytics workspace for this environment.')
param logAnalyticsWorkspaceName string = 'canvas-law-production'

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: containerAppsEnvironmentName
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsWorkspaceName
  location: location
  tags: {
    project: 'canvas'
    managedBy: 'bicep'
  }
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: {
      dailyQuotaGb: json('0.2')
    }
    features: {
      enableLogAccessUsingOnlyResourcePermissions: true
    }
    publicNetworkAccessForIngestion: 'Enabled'
    publicNetworkAccessForQuery: 'Enabled'
  }
}

resource diagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'canvas-console-and-system'
  scope: environment
  properties: {
    workspaceId: logs.id
    logs: [
      {
        category: 'ContainerAppConsoleLogs'
        enabled: true
      }
      {
        category: 'ContainerAppSystemLogs'
        enabled: true
      }
    ]
  }
}

output logAnalyticsWorkspaceId string = logs.id
output logAnalyticsCustomerId string = logs.properties.customerId
output diagnosticSettingId string = diagnostics.id
