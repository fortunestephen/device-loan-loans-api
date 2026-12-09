// Infrastructure for one environment (test or prod) of the Campus Device Loan System.
// Deployed by the GitHub Actions pipeline into rg-deviceloan-<env>:
//   az deployment group create -g rg-deviceloan-test -f infra/main.bicep -p env=test ...

@allowed(['test', 'prod'])
param env string

// Set explicitly: the Azure for Students policy only allows denmarkeast, austriaeast,
// italynorth, switzerlandnorth and polandcentral, and a resource group's own region
// can be different from the regions its resources are allowed in.
@allowed(['switzerlandnorth', 'italynorth', 'polandcentral', 'austriaeast', 'denmarkeast'])
param location string = 'switzerlandnorth'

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

var suffix = take(uniqueString(resourceGroup().id), 5)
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

resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: 'asp-deviceloan-${env}'
  location: location
  tags: tags
  sku: { name: 'Y1', tier: 'Dynamic' } // Consumption: scales out automatically, pay per execution
  properties: {}
}

var storageConnection = 'DefaultEndpointsProtocol=https;AccountName=${funcStorage.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${funcStorage.listKeys().keys[0].value}'

var commonSettings = [
  { name: 'AzureWebJobsStorage', value: storageConnection }
  { name: 'WEBSITE_CONTENTAZUREFILECONNECTIONSTRING', value: storageConnection }
  { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
  { name: 'FUNCTIONS_WORKER_RUNTIME', value: 'node' }
  { name: 'WEBSITE_NODE_DEFAULT_VERSION', value: '~22' }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsights.properties.ConnectionString }
]

resource loansApp 'Microsoft.Web/sites@2023-12-01' = {
  name: 'func-deviceloan-loans-${env}-${suffix}'
  location: location
  tags: tags
  kind: 'functionapp'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      cors: { allowedOrigins: [webOrigin, 'http://localhost:5173'] }
      appSettings: concat(commonSettings, [
        { name: 'WEBSITE_CONTENTSHARE', value: 'loans-${env}' }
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

resource notifyApp 'Microsoft.Web/sites@2023-12-01' = {
  name: 'func-deviceloan-notify-${env}-${suffix}'
  location: location
  tags: tags
  kind: 'functionapp'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: concat(commonSettings, [
        { name: 'WEBSITE_CONTENTSHARE', value: 'notify-${env}' }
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
