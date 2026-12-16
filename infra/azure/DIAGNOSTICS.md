# Historical Container Apps logs

`canvas-diagnostics.bicep` adds console and system log retention to an existing
Container Apps environment. It creates a dedicated Log Analytics workspace and
one environment diagnostic setting. The environment is an `existing` Bicep
resource; its application configuration, networking, and scale are not redeployed.

The workspace retains logs for 30 days and uses a 0.2 GB daily ingestion cap. The
cap can stop collection until the next reset, and is not a strict billing limit.
Review the workspace's **Usage and estimated costs** if logs stop arriving. Logs
start after activation; earlier log stream output cannot be recovered.

## Enable collection

Use explicitly selected subscription, resource group, environment name, and
environment region. Replace the placeholders below with your deployment values:

```powershell
$subscriptionId = '<subscription-id>'
$resourceGroupName = '<resource-group>'
$environmentName = '<container-app-env>'
$location = '<azure-region>'
$workspaceName = '<log-analytics-workspace>'

az bicep build --file infra/azure/canvas-diagnostics.bicep --stdout | Out-Null
az deployment group what-if `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --template-file infra/azure/canvas-diagnostics.bicep `
  --parameters containerAppsEnvironmentName=$environmentName location=$location logAnalyticsWorkspaceName=$workspaceName
```

Review that the proposed changes are restricted to this workspace and diagnostic
setting. For an environment with a different log destination or existing
diagnostic settings, inspect them before changing the route so existing log
consumers remain accounted for. Then enable the supported Azure Monitor route and
deploy the diagnostic setting:

```powershell
az containerapp env update `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --name $environmentName --logs-destination azure-monitor --output none

az deployment group create `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --name canvas-diagnostics `
  --template-file infra/azure/canvas-diagnostics.bicep `
  --parameters containerAppsEnvironmentName=$environmentName location=$location logAnalyticsWorkspaceName=$workspaceName
```

This route uses Azure Monitor diagnostic settings and does not require reading or
copying Log Analytics shared keys. It collects the environment's container
stdout/stderr and platform lifecycle messages. Application generation diagnostics
must remain sanitized at emission: never log prompts, model output, credentials,
raw request bodies, or provider exception text. HTTP ingress logs are not enabled
by this template.

## Query and verify

Open the Log Analytics workspace's **Logs** view, or use the CLI. With Azure
Monitor as destination, the Container App's own **Logs** view may be disabled.
Allow several minutes for ongoing ingestion. For a new diagnostic setting,
[Azure documents up to 90 minutes](https://learn.microsoft.com/azure/azure-monitor/platform/diagnostic-settings)
before the first records arrive and the tables are created. Azure can expose
either legacy custom tables (`_CL` / `_s` suffixes) or resource-specific tables;
the queries normalize both schemas.

```powershell
$workspaceId = az monitor log-analytics workspace show `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --workspace-name $workspaceName --query customerId --output tsv

$query = @'
union isfuzzy=true ContainerAppConsoleLogs, ContainerAppConsoleLogs_CL
| where TimeGenerated > ago(1h)
| extend AppName=coalesce(column_ifexists('ContainerAppName', ''), column_ifexists('ContainerAppName_s', '')),
    Revision=coalesce(column_ifexists('RevisionName', ''), column_ifexists('RevisionName_s', '')),
    Container=coalesce(column_ifexists('ContainerName', ''), column_ifexists('ContainerName_s', ''))
| where AppName == 'canvas'
| summarize Records=count(), LastSeen=max(TimeGenerated) by Revision, Container
'@
$oneLineQuery = $query -replace '\r?\n', ' '
az monitor log-analytics query --subscription $subscriptionId --workspace $workspaceId --analytics-query $oneLineQuery
```

On Windows, `az.cmd` can truncate multiline arguments and strip embedded double
quotes. Use single-quoted KQL literals and flatten newlines as above. For a KQL
file, set `$oneLineQuery = (Get-Content -Raw -LiteralPath '<query.kql>') -replace
'\r?\n', ' '` before passing it to `--analytics-query`.

To investigate a generation incident, select its UTC interval (Beijing time is
UTC+8), parse the structured application log, and filter by its request or
generation ID. Project only the diagnostic fields needed for the incident.

```kusto
union isfuzzy=true ContainerAppConsoleLogs, ContainerAppConsoleLogs_CL
| where TimeGenerated > ago(1h)
| extend AppName=coalesce(column_ifexists('ContainerAppName', ''), column_ifexists('ContainerAppName_s', '')),
    Revision=coalesce(column_ifexists('RevisionName', ''), column_ifexists('RevisionName_s', '')),
    Container=coalesce(column_ifexists('ContainerName', ''), column_ifexists('ContainerName_s', '')),
    Message=coalesce(column_ifexists('Log', ''), column_ifexists('Log_s', ''))
| where AppName == 'canvas'
| extend diagnostic = parse_json(Message)
| where tostring(diagnostic.event) startswith 'generation.'
| project TimeGenerated, Revision, Container,
    Event=tostring(diagnostic.event), RequestId=tostring(diagnostic.requestId),
    DiagnosticId=tostring(diagnostic.diagnosticId), Outcome=tostring(diagnostic.outcome),
    FailureCode=tostring(diagnostic.failureCode), Stage=tostring(diagnostic.stage),
    ErrorCategory=tostring(diagnostic.errorCategory), Operation=tostring(diagnostic.operation),
    ProviderErrorCode=tostring(diagnostic.providerErrorCode), ValidationCode=tostring(diagnostic.validationCode),
    StatusCode=toint(diagnostic.statusCode), Provider=tostring(diagnostic.provider),
    Model=tostring(diagnostic.model), TaskKind=tostring(diagnostic.taskKind),
    Attempt=toint(diagnostic.attempt), HttpStatus=toint(diagnostic.httpStatus),
    StepIndex=toint(diagnostic.stepIndex), ElapsedMs=tolong(diagnostic.elapsedMs),
    ProviderElapsedMs=tolong(diagnostic.providerElapsedMs), TimeoutMs=tolong(diagnostic.timeoutMs)
| order by TimeGenerated asc
```

`StepIndex` is one-based. `ElapsedMs` covers the entire HTTP generation request;
`ProviderElapsedMs` measures the provider's reported execution interval. A
streaming HTTP 200 alone does not establish generation success: inspect the
`generation.finished` event's `Outcome` and `FailureCode`.
`generation.detached` means a durable generation lost its HTTP observer but
continues under its lease. Correlate the later `generation.finished` by
`DiagnosticId`; a prematurely closed stream alone is not a cancellation.

Copilot failures retain a fixed `errorCategory` (for example `authentication`,
`authorization`, `quota`, `rate_limit`, `context_limit`, `transport`, `validation`,
or `unknown`) and an `operation` identifying token lookup, client startup,
session creation/send, a session error event, runtime ping, native submission or
validation, or cleanup. `stage` still identifies the generation phase, and
`model`, elapsed time and the configured timeout remain available for native
Scene/Poster calls. `httpStatus` is the upstream HTTP status when the SDK supplies
it, distinct from the Product response's `statusCode`.

Only documented quota/rate-limit codes and a fixed set of network codes enter
`providerErrorCode`; unknown strings are omitted. An idle native session without
a submitted artifact returns `generation_artifact_missing`. A rejected native
submission returns `generation_artifact_invalid` with `validationCode` equal to
`invalid_envelope`, `invalid_operations_json`, or `invalid_operations`, and its
one-based submission `attempt`. The SDK may consume a tool failure and become
idle; the host retains that validation reason until a corrected submission succeeds.

These fields pass through the existing sanitized failure detail and structured
`generation.finished` log. SDK debug logs remain disabled. Raw exception text,
stacks, prompts, model output, object IDs, URLs, credentials and upstream request
IDs are not recorded. Classification reads structured fields only, never guesses
from an error message. An unknown provider error remains `unknown`; add explicit
allowlist entries and redaction tests when supporting a new SDK error code.
Historical failures cannot recover fields that were discarded before this change.

For container crashes and platform changes:

```kusto
union isfuzzy=true ContainerAppSystemLogs, ContainerAppSystemLogs_CL
| where TimeGenerated > ago(1h)
| extend AppName=coalesce(column_ifexists('ContainerAppName', ''), column_ifexists('ContainerAppName_s', '')),
    Revision=coalesce(column_ifexists('RevisionName', ''), column_ifexists('RevisionName_s', '')),
    Message=coalesce(column_ifexists('Log', ''), column_ifexists('Log_s', ''))
| where AppName == 'canvas'
| project TimeGenerated, Revision, Message
| order by TimeGenerated asc
```

Verify a recent record arrives after activation, not just that the resources
exist. Retention and ingestion status can be checked with:

```powershell
az monitor log-analytics workspace show `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --workspace-name $workspaceName `
  --query '{retentionInDays:retentionInDays,workspaceCapping:workspaceCapping}'
```

## Stop collection

If collection needs to be disabled, restore the environment's recorded previous
logs destination. For this production environment the previous destination was
disabled:

```powershell
az containerapp env update `
  --subscription $subscriptionId --resource-group $resourceGroupName `
  --name $environmentName --logs-destination none --output none
```

Existing workspace records remain available for the retention window. Disabling
collection does not delete the workspace or alter the application revision.

References: [Container Apps logging options](https://learn.microsoft.com/azure/container-apps/log-options)
and [Log Analytics queries](https://learn.microsoft.com/azure/container-apps/log-monitoring).
