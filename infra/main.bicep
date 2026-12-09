// Infrastructure for one environment (test or prod) of the Campus Device Loan System.
// Deployed by the GitHub Actions pipeline into rg-deviceloan-<env>:
//   az deployment group create -g rg-deviceloan-test -f infra/main.bicep -p env=test ...

@allowed(['test', 'prod'])
param env string

// Set explicitly: the Azure for Students policy only allows denmarkeast, austriaeast,
// italynorth, switzerlandnorth and polandcentral, and a resource group's own region
// can be different from the regions its resources are allowed in.
@allowed(['switzerlandnorth', 'italynorth', 'polandcentral', 'austriaeast', 'denmarkeast'])
param location string = 'italynorth' // Switzerland North and Austria East had no Cosmos DB capacity in Dec 2026

param auth0Domain string
param auth0Audience string = 'https://deviceloan-api'

@description('Object (principal) ID of the GitHub deploy identity. It gets data access so the pipeline can seed Cosmos DB.')
param deployPrincipalId string

@description('Off until the Notification Service is built; until then the Loans Service only logs events.')
param enableEvents bool = false

@description('Mailtrap SMTP settings for the Notification Service.')
param smtpHost string = 'sandbox.smtp.mailtrap.io'
param smtpUser string = ''
@secure()
param smtpPassword string = ''

@description('Email address that receives alerts.')
param alertEmail string = ''

var suffix = take(uniqueString(resourceGroup().id, location), 5)
var tags = { app: 'deviceloan', env: env }

// ---------------------------------------------------------------- Monitoring

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-deviceloan-${env}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-deviceloan-${env}'
  location: location
  kind: 'web'
  tags: tags
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
  }
}

// ---------------------------------------------------------------- Storage

// Platform storage for both Function Apps (not an application container).
resource funcStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stdeviceloanfn${env}${suffix}'
  location: location
  tags: tags
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false // apps use managed identity, so keys are turned off
  }
}

// Hosts the Loans App as a static website (enabled by the web pipeline).
resource webStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stdeviceloanweb${env}${suffix}'
  location: location
  tags: tags
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

var webUrl = webStorage.properties.primaryEndpoints.web
var webOrigin = replace(webUrl, '.net/', '.net') // CORS origins have no trailing slash

// ---------------------------------------------------------------- Cosmos DB

resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = {
  name: 'cosmos-deviceloan-${env}-${suffix}'
  location: location
  tags: tags
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    capabilities: [{ name: 'EnableServerless' }]
    consistencyPolicy: { defaultConsistencyLevel: 'Session' }
    locations: [{ locationName: location, failoverPriority: 0 }]
    disableLocalAuth: true // no keys: only Entra ID identities with a data role can read or write
    minimalTlsVersion: 'Tls12'
  }
}

resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-05-15' = {
  parent: cosmos
  name: 'loans'
  properties: { resource: { id: 'loans' } }
}

var containers = [
  { name: 'deviceModels', key: '/id' }
  { name: 'devices', key: '/modelId' }
  { name: 'loans', key: '/id' }
  { name: 'subscriptions', key: '/modelId' }
]

resource cosmosContainers 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = [
  for c in containers: {
    parent: database
    name: c.name
    properties: {
      resource: {
        id: c.name
        partitionKey: { paths: [c.key], kind: 'Hash' }
      }
    }
  }
]

// Built-in "Cosmos DB Built-in Data Contributor" role
var cosmosDataContributor = '${cosmos.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'

resource cosmosRoleLoans 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = {
  parent: cosmos
  name: guid(cosmos.id, loansApp.id, 'data-contributor')
  properties: {
    roleDefinitionId: cosmosDataContributor
    principalId: loansApp.identity.principalId
    scope: cosmos.id
  }
}

resource cosmosRoleDeploy 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = {
  parent: cosmos
  name: guid(cosmos.id, deployPrincipalId, 'data-contributor')
  properties: {
    roleDefinitionId: cosmosDataContributor
    principalId: deployPrincipalId
    scope: cosmos.id
  }
}

// ---------------------------------------------------------------- Service Bus

resource serviceBus 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' = {
  name: 'sb-deviceloan-${env}-${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic', tier: 'Basic' }
  properties: {
    disableLocalAuth: true // managed identity only
    minimumTlsVersion: '1.2'
  }
}

resource queue 'Microsoft.ServiceBus/namespaces/queues@2022-10-01-preview' = {
  parent: serviceBus
  name: 'loan-events'
  properties: {
    maxDeliveryCount: 5 // after 5 failed attempts the message goes to the dead-letter queue
    lockDuration: 'PT1M'
    defaultMessageTimeToLive: 'P7D'
  }
}

var sbDataSender = '69a216fc-b8fb-44d8-bc22-1f3c2cd27a39'
var sbDataReceiver = '4f6d3b9b-027b-4f4c-9142-0e5a2a2247e0'

resource sendRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: queue
  name: guid(queue.id, loansApp.id, sbDataSender)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', sbDataSender)
    principalId: loansApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource receiveRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: queue
  name: guid(queue.id, notifyApp.id, sbDataReceiver)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', sbDataReceiver)
    principalId: notifyApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---------------------------------------------------------------- Function Apps
// Flex Consumption plan (Linux, serverless). Azure for Students has no quota for the
// older Consumption (Y1) plan, but does for Flex Consumption. Each Flex plan holds one app.
// No storage keys: each app reads its code package and host storage with its managed identity.

var storageBlobDataOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
var storageQueueDataContributor = '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
var storageTableDataContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: funcStorage
  name: 'default'
}

resource loansPackages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'app-package-loans'
}

resource notifyPackages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'app-package-notify'
}

resource loansPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'asp-deviceloan-loans-${env}'
  location: location
  tags: tags
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

resource notifyPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'asp-deviceloan-notify-${env}'
  location: location
  tags: tags
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

var hostSettings = [
  { name: 'AzureWebJobsStorage__accountName', value: funcStorage.name }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsights.properties.ConnectionString }
]

// 512 MB instances use 0.25 cores each, so 20 instances stay well inside the
// 15-core Flex quota that student subscriptions get per region.
var scale = { maximumInstanceCount: 20, instanceMemoryMB: 512 }
var runtime = { name: 'node', version: '22' }

resource loansApp 'Microsoft.Web/sites@2024-04-01' = {
  name: 'func-deviceloan-loans-${env}-${suffix}'
  location: location
  tags: tags
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: loansPlan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${funcStorage.properties.primaryEndpoints.blob}${loansPackages.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: scale
      runtime: runtime
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      cors: { allowedOrigins: [webOrigin, 'http://localhost:5173'] }
      appSettings: concat(hostSettings, [
        { name: 'COSMOS_ENDPOINT', value: cosmos.properties.documentEndpoint }
        { name: 'COSMOS_DATABASE', value: 'loans' }
        { name: 'SERVICEBUS_NAMESPACE', value: enableEvents ? serviceBus.name : '' }
        { name: 'SERVICEBUS_QUEUE', value: queue.name }
        { name: 'AUTH0_DOMAIN', value: auth0Domain }
        { name: 'AUTH0_AUDIENCE', value: auth0Audience }
        { name: 'LOAN_DAYS', value: '2' }
      ])
    }
  }
}

resource notifyApp 'Microsoft.Web/sites@2024-04-01' = {
  name: 'func-deviceloan-notify-${env}-${suffix}'
  location: location
  tags: tags
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: notifyPlan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${funcStorage.properties.primaryEndpoints.blob}${notifyPackages.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: scale
      runtime: runtime
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: concat(hostSettings, [
        // Identity-based connection: the trigger signs in with the app's managed identity
        { name: 'ServiceBusConnection__fullyQualifiedNamespace', value: '${serviceBus.name}.servicebus.windows.net' }
        { name: 'SERVICEBUS_QUEUE', value: queue.name }
        { name: 'SMTP_HOST', value: smtpHost }
        { name: 'SMTP_PORT', value: '2525' }
        { name: 'SMTP_USER', value: smtpUser }
        { name: 'SMTP_PASSWORD', value: smtpPassword }
        { name: 'MAIL_FROM', value: 'Campus Device Loans <loans@deviceloan.test>' }
      ])
    }
  }
}

// Give both apps data access to their platform storage account.
var storageRoles = [storageBlobDataOwner, storageQueueDataContributor, storageTableDataContributor]

resource loansStorageRoles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in storageRoles: {
    scope: funcStorage
    name: guid(funcStorage.id, loansApp.id, role)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
      principalId: loansApp.identity.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource notifyStorageRoles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in storageRoles: {
    scope: funcStorage
    name: guid(funcStorage.id, notifyApp.id, role)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
      principalId: notifyApp.identity.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

// ---------------------------------------------------------------- Alert

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = if (!empty(alertEmail)) {
  name: 'ag-deviceloan-${env}'
  location: 'global'
  tags: tags
  properties: {
    groupShortName: 'loans-${env}'
    enabled: true
    emailReceivers: [{ name: 'owner', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

resource failedRequestsAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = if (!empty(alertEmail)) {
  name: 'alert-deviceloan-${env}-failed-requests'
  location: 'global'
  tags: tags
  properties: {
    description: 'More than 5 failed API requests in 5 minutes'
    severity: 2
    enabled: true
    scopes: [appInsights.id]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          name: 'failed'
          criterionType: 'StaticThresholdCriterion'
          metricNamespace: 'microsoft.insights/components'
          metricName: 'requests/failed'
          operator: 'GreaterThan'
          threshold: 5
          timeAggregation: 'Count'
        }
      ]
    }
    actions: [{ actionGroupId: actionGroup.id }]
  }
}

// ---------------------------------------------------------------- Outputs (used by the pipelines)

output loansFunctionName string = loansApp.name
output notifyFunctionName string = notifyApp.name
output loansApiUrl string = 'https://${loansApp.properties.defaultHostName}/api'
output cosmosEndpoint string = cosmos.properties.documentEndpoint
output webStorageName string = webStorage.name
output webUrl string = webUrl
