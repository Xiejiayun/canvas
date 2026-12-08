targetScope = 'subscription'

@description('Azure region shared by all Demo resources.')
param location string

@description('Lowercase resource prefix. Use only letters and numbers so globally scoped names remain valid.')
@minLength(3)
@maxLength(12)
param resourcePrefix string

@description('Environment suffix, for example demo or staging.')
@allowed([
  'demo'
  'staging'
  'production'
])
param environmentName string = 'demo'

@description('Owner tag applied to every provisioned resource.')
param ownerTag string

@description('Monthly Azure budget in USD.')
@minValue(1)
@maxValue(1000)
param monthlyBudgetUsd int = 75

@description('Email recipients for Azure Cost Management notifications.')
param budgetAlertEmails array

@description('Stable budget start date in yyyy-MM-01 format. Keep fixed across redeployments so Azure Cost Management does not reject startDate mutations; pass empty string to skip deploying the budget module.')
param budgetStartDate string = '2026-01-01'

@description('Budget end date in UTC.')
param budgetEndDate string = '2035-12-31'

@description('Private network address space.')
param vnetAddressPrefix string = '10.40.0.0/24'

@description('Dedicated Container Apps infrastructure subnet.')
param containerAppsSubnetPrefix string = '10.40.0.0/26'

@description('Dedicated delegated PostgreSQL subnet.')
param postgresSubnetPrefix string = '10.40.0.64/28'

@description('Private DNS zone used by PostgreSQL Flexible Server.')
param postgresPrivateDnsZoneName string = 'privatelink.postgres.database.azure.com'

@description('Storage account SKU.')
@allowed([
  'Standard_LRS'
  'Standard_GRS'
])
param storageSkuName string = 'Standard_LRS'

@description('Log Analytics daily ingestion cap in GB.')
@minValue(1)
@maxValue(10)
param logDailyCapGb int = 1

@description('Log Analytics retention in days.')
@minValue(30)
@maxValue(730)
param logRetentionDays int = 30

var normalizedPrefix = toLower(resourcePrefix)
var normalizedEnvironment = toLower(environmentName)
var resourceGroupName = '${normalizedPrefix}-rg-${normalizedEnvironment}'
var commonTags = {
  project: 'canvas'
  environment: normalizedEnvironment
  owner: ownerTag
  costCenter: 'personal'
  managedBy: 'bicep'
}

resource resourceGroup 'Microsoft.Resources/resourceGroups@2024-11-01' = {
  name: resourceGroupName
  location: location
  tags: commonTags
}

module foundation './modules/foundation.bicep' = {
  name: 'canvas-foundation-${normalizedEnvironment}'
  scope: resourceGroup
  params: {
    location: location
    resourcePrefix: normalizedPrefix
    environmentName: normalizedEnvironment
    tags: commonTags
    vnetAddressPrefix: vnetAddressPrefix
    containerAppsSubnetPrefix: containerAppsSubnetPrefix
    postgresSubnetPrefix: postgresSubnetPrefix
    postgresPrivateDnsZoneName: postgresPrivateDnsZoneName
    storageSkuName: storageSkuName
    logDailyCapGb: logDailyCapGb
    logRetentionDays: logRetentionDays
  }
}

module budget './modules/budget.bicep' = if (!empty(budgetStartDate)) {
  name: 'canvas-budget-${normalizedEnvironment}'
  scope: resourceGroup
  params: {
    budgetName: '${normalizedPrefix}-${normalizedEnvironment}-monthly'
    amountUsd: monthlyBudgetUsd
    startDate: budgetStartDate
    endDate: budgetEndDate
    alertEmails: budgetAlertEmails
  }
}

output resourceGroupName string = resourceGroup.name
output containerRegistryName string = foundation.outputs.containerRegistryName
output keyVaultName string = foundation.outputs.keyVaultName
output storageAccountName string = foundation.outputs.storageAccountName
output containerAppsEnvironmentName string = foundation.outputs.containerAppsEnvironmentName
output containerAppsDefaultDomain string = foundation.outputs.containerAppsDefaultDomain
output runtimeIdentityName string = foundation.outputs.runtimeIdentityName
output postgresServerName string = '${normalizedPrefix}-pg-${normalizedEnvironment}'
