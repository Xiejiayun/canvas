# Cloudflare 域名绑定 Azure Container Apps：完整配置与排查指南

> 配置完成及状态复核日期：2026-09-13。本文记录 Canvas 从 Azure 默认网址切换到自有域名的实际过程，同时提供可复用的操作步骤。
>
> 最终网站入口：**[https://canvas.jeremyxie.com](https://canvas.jeremyxie.com)**。
>
> 图片是根据实际配置绘制的示意图，不是控制台截图。示例不包含登录凭据、数据库连接串、OAuth Client Secret、API Token 或证书私钥。订阅、租户、账户标识及 DNS 验证值采用占位符。

## 阅读导航

- [1. 最终结构：三个平台各负责什么](#architecture)
- [2. 关键配置从哪里来](#values)
- [3. 操作前准备与 Azure 目标确认](#prepare)
- [4. 在 Cloudflare 添加两条 DNS 记录](#dns)
- [5. 验证 DNS 已经生效](#dns-check)
- [6. 在 Google 登记新回调地址](#google)
- [7. 在 Azure 添加域名和免费 HTTPS 证书](#certificate)
- [8. 同步 Canvas 的公开地址并等待新版本就绪](#runtime)
- [9. 分层验收：DNS、HTTPS、应用、登录与保存](#verification)
- [10. 本次实际执行记录与验证边界](#record)
- [11. 后续部署、续期与回退](#maintenance)
- [12. 常见问题与根域名变体](#troubleshooting)
- [13. 敏感信息处理与参考资料](#references)

<a id="architecture"></a>

## 1. 最终结构：三个平台各负责什么

这次网站使用 **Azure Container Apps**。域名由 **Cloudflare DNS** 管理，网站登录使用 **Google OAuth / OpenID Connect**。

![Cloudflare DNS、Azure HTTPS 入口与 Google 登录的关系](images/custom-domain/01-architecture.png)

| 平台 | 本次负责的内容 | 配置成功的标志 |
| --- | --- | --- |
| Cloudflare | 将 `canvas.jeremyxie.com` 解析到 Azure 应用；发布 TXT 所有权验证记录 | 公共 DNS 返回正确的 CNAME 和 TXT |
| Azure Container Apps | 识别自定义主机名；签发并绑定托管证书；承载 Canvas | 域名为 `SniEnabled`、证书为 `Succeeded`，HTTPS 请求成功 |
| Google Cloud | 允许登录结果返回新的 Canvas 回调地址 | 不再出现 `redirect_uri_mismatch`，可以进入正常登录流程 |
| Canvas 应用配置 | 指定网站的公开来源及登录回调地址 | 两个 URL 配置一致，新 revision 健康，登录请求带上新回调 |

本次选择 **Cloudflare DNS only（灰云）+ Azure 免费托管证书**。浏览器通过 DNS 找到 Azure 后，HTTPS 流量直接进入 Azure；Cloudflare 不代理这条网站流量。

Azure 免费托管证书要求子域名的 CNAME **直接指向应用生成的默认域名**，签发和后续续期都需要满足这个条件。这里的“灰云”是整个方案的一部分，而不是只在首次验证时临时关闭代理。

服务端处理顺序如下：

```mermaid
sequenceDiagram
    participant U as 用户浏览器
    participant D as Cloudflare DNS
    participant A as Azure HTTPS 入口
    participant C as Canvas
    participant G as Google 登录
    U->>D: 查询 canvas.jeremyxie.com
    D-->>U: CNAME 指向 Azure 应用默认域名
    U->>A: HTTPS 请求，主机名为 canvas.jeremyxie.com
    A->>C: 转发到 Product 容器的 3000 端口
    C-->>U: 返回页面
    U->>C: 发起 Google 登录
    C-->>U: 302，携带新域名的 redirect_uri
    U->>G: 登录并授权
    G-->>U: 返回新域名的 callback
    U->>C: 提交回调参数
    C-->>U: 建立 Canvas 会话
```

本次 Browser Runner 是 Product 应用内的 sidecar，由应用通过内部地址访问，不需要为它添加公网 DNS。

<a id="values"></a>

## 2. 关键配置从哪里来

### 2.1 本次用到的配置清单

| 配置 | 本次值或占位符 | 正确来源 | 用途 |
| --- | --- | --- | --- |
| DNS zone | `jeremyxie.com` | Cloudflare 已启用的域名 | 两条 DNS 记录所属的区域 |
| 网站完整域名 | `canvas.jeremyxie.com` | 用户选择 | Azure 绑定名及网站入口 |
| CNAME 的 Name | `canvas` | 完整域名去掉 zone 后的子域名部分 | Cloudflare 主机记录 |
| Azure 默认 FQDN | `canvas.greenplant-7265efc7.japaneast.azurecontainerapps.io` | **目标 Container App** 的 Application URL 或 CLI 的 `ingress.fqdn` | CNAME 的 Target |
| TXT 的 Name | `asuid.canvas` | Azure 的子域名验证规则：`asuid.` + 子域名 | Cloudflare 验证记录名 |
| TXT 的 Content | `<domain-verification-id>` | **同一个 Container App** 的 `properties.customDomainVerificationId` | 验证该主机名的绑定 |
| Azure subscription | `<subscription-id>` | 目标应用 Overview 或资源链接 | 保证 CLI 操作正确的订阅 |
| Azure resource group | `jiaxie_group` | 目标应用 Overview 或资源链接 | 限定应用所在资源组 |
| Container App 名称 | `canvas` | 目标应用 Overview | Azure 操作目标 |
| Container Apps Environment | `canvas-env` | 目标应用的 Environment 链接或 `managedEnvironmentId` | 托管证书所在的环境 |
| Product 容器名 | `product` | Container App 的 Containers 页面或模板查询 | 精确更新网站进程的环境变量 |
| 托管证书资源 ID | `<managed-certificate-resource-id>` | 证书签发后，读取域名绑定的 `certificateId` | 已签发证书与域名的关联 |
| Google OAuth client | 现有的 **Web application** client | Google Cloud 的 Clients 页面；与网站当前使用的 client 对应 | 添加允许的回调地址 |
| `PRODUCT_PUBLIC_ORIGIN` | `https://canvas.jeremyxie.com` | 由最终网站入口确定 | 生产环境的公开 Origin 和写请求来源校验 |
| `GOOGLE_REDIRECT_URI` | 见下方独立代码块 | 网站入口 + 固定回调路径 | 应用发给 Google 的 `redirect_uri` |

最终回调地址是下面这一整行，复制时不要附带中文说明、引号、逗号或分号：

```text
https://canvas.jeremyxie.com/api/auth/google/callback
```

### 2.2 几类名称和 ID 的区别

- **FQDN** 是主机名，例如 `canvas.…azurecontainerapps.io`。CNAME 只填主机名，不填 `https://`、端口或路径。
- **Origin** 是协议、主机名及可选端口的组合。本次是 `https://canvas.jeremyxie.com`，没有业务路径。
- **Redirect URI** 是完整回调 URL，必须包含 `/api/auth/google/callback`。
- **Azure ARM resource ID** 是以 `/subscriptions/` 开头的资源路径；证书绑定需要它，不是证书下载地址。
- **TXT 域名验证值** 用于域名所有权验证，不是 Cloudflare API Token，也不是 Google Client Secret。
- **Container App** 是应用资源；**Container Apps Environment** 是承载应用及托管证书的环境资源。两者的名字不同。

仅凭应用名或默认 FQDN 的文字不能可靠推断订阅、资源组或环境。尤其不要把 Azure CLI 当前默认订阅当成目标订阅：这次最初的 CLI 默认订阅并不是网站所在的订阅，最终通过用户提供的 Azure 资源链接确定了目标。

### 2.3 哪些值可以公开，哪些不写入文档

网站域名和 Azure 默认 FQDN 是公开访问入口，可以记录。订阅 ID、资源 ID、DNS 验证值通常不是登录密钥，但本文仍对这些账户关联值使用占位符；执行时从目标资源读取，不把对话中的真实值永久硬编码进仓库。

真正的 secret 包括 OAuth Client Secret、Cloudflare API Token、Azure 凭据、数据库密码或连接串、私钥，以及会话 Cookie、访问令牌和刷新令牌。它们不应出现在文档、图片、命令输出示例或 Git 提交中。

<a id="prepare"></a>

## 3. 操作前准备与 Azure 目标确认

### 3.1 准备条件

1. Cloudflare 中该 zone 已处于正常启用状态，权威 DNS 已指向 Cloudflare。
2. 已有可以正常访问的 Azure Container App 默认网址。
3. 有修改目标应用域名、证书及容器配置的 Azure 权限。
4. 可以编辑网站正在使用的 Google **Web application** OAuth client。
5. CLI 示例使用 **PowerShell 7 + Azure CLI**。本次核对的 Azure CLI 版本为 `2.85.0`。

本文是现有应用的域名迁移流程。若应用本身还未部署，先按 [Azure 部署说明](../infra/azure/README.md) 完成部署并验证默认网址。

### 3.2 从 Azure Portal 确定操作对象

在 [Azure Portal](https://portal.azure.com) 打开目标 **Container App → Overview**，记录：

- Subscription；
- Resource group；
- Container App 名称；
- Application URL；
- Container Apps Environment。

资源链接中的结构也能帮助定位，但无需把包含真实账户标识的完整链接写入公开文档：

```text
/subscriptions/<subscription-id>
/resourceGroups/<resource-group>
/providers/Microsoft.App/containerApps/<app-name>
```

本次实际应用是 `jiaxie_group` 中的 `canvas`，环境是 `canvas-env`。

### 3.3 在 PowerShell 中设置非密钥参数

下面各代码块使用同一 PowerShell 会话中的变量。`<subscription-id>` 必须替换为目标资源的实际订阅 ID。

```powershell
$subscriptionId = '<subscription-id>'
$resourceGroup = 'jiaxie_group'
$appName = 'canvas'
$environmentName = 'canvas-env'
$containerName = 'product'
$domain = 'canvas.jeremyxie.com'
$newOrigin = "https://$domain"
$newRedirectUri = "$newOrigin/api/auth/google/callback"
```

如果 Azure CLI 尚未登录，先由资源所有者完成正常的 `az login`。多租户环境可以使用 `az login --tenant <tenant-id-or-domain>` 登录正确租户。

后续 Azure 命令均显式传入 `--subscription` 和 `--resource-group`，避免依赖本机默认订阅。

### 3.4 只读取需要的元数据

```powershell
$appJson = az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query '{name:name,fqdn:properties.configuration.ingress.fqdn,verificationId:properties.customDomainVerificationId,environmentId:properties.managedEnvironmentId,external:properties.configuration.ingress.external,targetPort:properties.configuration.ingress.targetPort,revisionMode:properties.configuration.activeRevisionsMode,customDomains:properties.configuration.ingress.customDomains}' `
  --output json
if ($LASTEXITCODE -ne 0) { throw '无法读取目标 Container App。' }

$appInfo = $appJson | ConvertFrom-Json
$appInfo
```

核对以下内容：

| 项目 | 本次实际结果 |
| --- | --- |
| `name` | `canvas` |
| `fqdn` | 上表中的 Azure 默认 FQDN |
| `environmentId` | 末尾为 `/managedEnvironments/canvas-env`，大小写以 Azure 返回值为准 |
| `external` | `true` |
| `targetPort` | `3000` |
| `revisionMode` | **`Single`** |

此时可以保存两个后续需要的值：

```powershell
$defaultFqdn = $appInfo.fqdn
$domainVerificationId = $appInfo.verificationId
```

Portal 中还应检查 **Networking → Ingress**：HTTP ingress 已启用、允许外部访问、Target port 为 `3000`。本次应用已经符合要求，没有为了绑定域名重新开放其他端口。

<a id="dns"></a>

## 4. 在 Cloudflare 添加两条 DNS 记录

打开 [Cloudflare Dashboard](https://dash.cloudflare.com)，选择 `jeremyxie.com`，进入：

**DNS → Records → Add record**

![Cloudflare 两条 DNS 记录的字段填写示意](images/custom-domain/02-cloudflare-dns.png)

### 4.1 CNAME：告诉 DNS 网站在哪里

| Cloudflare 字段 | 填写内容 |
| --- | --- |
| Type | `CNAME` |
| Name | `canvas` |
| Target | 从 `$defaultFqdn` 取得的 Azure 应用默认 FQDN |
| Proxy status | **DNS only，灰色云朵** |
| TTL | `Auto`；也可按平台支持情况选择 `300` 秒 |

本次 CNAME Target：

```text
canvas.greenplant-7265efc7.japaneast.azurecontainerapps.io
```

保存前确认：

- Target 没有 `https://`、`/` 路径或端口。
- Target 是 **Product 应用**的 FQDN，不是 Azure Portal 的网址。
- `canvas` 下没有互相冲突的 A、AAAA 或另一条 CNAME。若已有记录，先确认它的用途及切换影响。
- Proxy status 保持 **DNS only**，不要在证书签发后改回橙云。
- 如果 Cloudflare 曾配置“对所有 CNAME 做 flattening”，应检查该记录是否仍对外返回实际 CNAME；这里以公共 DNS 查询结果为准。

### 4.2 TXT：让 Azure 验证这个主机名

再次点击 **Add record**：

| Cloudflare 字段 | 填写内容 |
| --- | --- |
| Type | `TXT` |
| Name | `asuid.canvas` |
| Content | 从 `$domainVerificationId` 取得的原始验证值 |
| TTL | `Auto` |

点击 **Save**。内容只复制 Azure 返回的验证值，不把 `<domain-verification-id>` 这个占位符原样填进去。

本次使用子域名，所以 TXT 的完整名称是：

```text
asuid.canvas.jeremyxie.com
```

TXT 不承载网站访问流量，没有橙云／灰云代理开关。建议保留这条记录，供后续验证及运维使用。

### 4.3 为什么不用 Cloudflare 的 SSL/TLS 开关来完成这一步

DNS only 模式下，请求直接到 Azure。用户浏览器看到的证书来自 Azure 的域名绑定；Cloudflare 的代理 SSL/TLS 模式不会替 Azure 完成源站证书签发。

如果将来需要 Cloudflare 代理、WAF 或 CDN，应单独设计并验证源站证书及续期方案，同时复核应用的代理跳数。本次流程不包含这次架构变更。

<a id="dns-check"></a>

## 5. 验证 DNS 已经生效

DNS 面板保存成功，只说明服务商收到了配置。还需要确认公共解析结果。

```powershell
Resolve-DnsName $domain -Type CNAME -Server 1.1.1.1
Resolve-DnsName "asuid.$domain" -Type TXT -Server 1.1.1.1
```

应看到：

| 查询 | 预期结果 |
| --- | --- |
| `canvas.jeremyxie.com` 的 CNAME | 指向 `$defaultFqdn` |
| `asuid.canvas.jeremyxie.com` 的 TXT | 等于 `$domainVerificationId` |

对 TXT 的比较要考虑 DNS 工具可能把一个 TXT 值显示为多个字符串片段；比较前将片段连接起来。

如果公共解析还不正确，可以查询权威 DNS，判断是尚未正确保存还是缓存未过期：

```powershell
Resolve-DnsName jeremyxie.com -Type NS -Server 1.1.1.1
```

从结果中选一个 Cloudflare nameserver，然后把它作为 `Resolve-DnsName -Server` 的值再次检查 CNAME 和 TXT。权威 DNS 正确、递归解析器暂时不同，通常意味着仍需等待缓存刷新。

如果返回的是 Cloudflare 代理 IP、查不到 CNAME，检查代理及 flattening 设置。不要把一次 `NXDOMAIN` 当成最终失败；应结合记录名称、权威解析和 TTL 判断。

<a id="google"></a>

## 6. 在 Google 登记新回调地址

这一步可以在 Azure 证书签发期间进行，但必须在切换应用公开地址之前完成。

![Google 回调地址与 Azure 两项 URL 配置必须对应](images/custom-domain/03-google-azure-urls.png)

### 6.1 找到网站实际使用的 OAuth client

打开 [Google Cloud Console 的 Clients 页面](https://console.cloud.google.com/auth/clients)，选择正确项目：

**Google Auth Platform → Clients → 当前 Web application client**

旧版导航也可能显示为：

**APIs & Services → Credentials → OAuth 2.0 Client IDs**

应编辑网站正在使用的现有 **Web application** client。它与桌面应用使用的 Desktop client 是不同配置对象。

若项目有多个 client，可在受控的本地调试过程中查看网站 `/api/auth/google/start` 重定向参数中的公开 `client_id`，与控制台匹配。不要把整个 OAuth 重定向 URL 复制进文档或日志，因为其中还带有临时 state、nonce 等参数。

### 6.2 在 Authorized redirect URIs 中增加这一行

```text
https://canvas.jeremyxie.com/api/auth/google/callback
```

点击保存，并保留原 Azure 默认域名的回调地址，供迁移期及回退使用。

注意以下精确匹配要求：

- 协议必须是 `https`。
- 主机名必须是 `canvas.jeremyxie.com`。
- 路径必须是 `/api/auth/google/callback`。
- 本次没有末尾额外的 `/`，没有查询参数、fragment、空格或中文标点。
- 必须登记在 **Authorized redirect URIs** 字段；仅登记 JavaScript origins 不会完成回调授权。

**回调地址是登录流程的返回入口，不是让用户直接打开的登录首页。** 日常访问应打开网站首页，再点击 Google 登录。

### 6.3 本次为什么要先做 Google 校验

最初用新回调地址进行未登录预检时，Google 明确返回：

```text
redirect_uri_mismatch
```

配置生效后，同一网站 client 的新回调请求进入 Google 正常登录页，未再出现该错误。随后才更新 Azure 的应用 URL 配置。

这类预检能够发现明显的 client／redirect 配置错误，但**进入 Google 登录页不等于已经完成真实账号登录**。账号授权、Canvas 会话及实际保存仍需按第 9 节验证。

改域名不需要生成新的 Client Secret。现有凭据仍由原来的秘密管理方式提供，不应为了本文步骤而重新导出。

<a id="certificate"></a>

## 7. 在 Azure 添加域名和免费 HTTPS 证书

先确认第 5 节的 DNS 结果正确。下面 CLI 路径是本次实际使用的方式；Portal 路径作为等价的手动操作说明。

### 7.1 先查看有没有已经完成的绑定

```powershell
az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query 'properties.configuration.ingress.customDomains' `
  --output json
```

如果目标域名已经是 `SniEnabled`、已有有效 `certificateId` 且 HTTPS 正常，就跳过重复添加和签发。本文的变更命令用于首次配置或需要修复的迁移，不应在已完成的环境中无差别重跑。

### 7.2 首次添加 hostname

```powershell
az containerapp hostname add `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --hostname $domain `
  --output none
if ($LASTEXITCODE -ne 0) { throw '添加自定义主机名失败。' }
```

此时看到 `bindingType: Disabled`、`certificateId: null` 是可能的中间状态：主机名已记录，但还没有完成 TLS 绑定。

### 7.3 申请托管证书并绑定

```powershell
az containerapp hostname bind `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --environment $environmentName `
  --hostname $domain `
  --validation-method CNAME `
  --output none
if ($LASTEXITCODE -ne 0) { throw '证书申请或域名绑定失败，请查看返回的错误。' }
```

未传入自有证书或 thumbprint 时，该命令会寻找或创建适用的托管证书，再将证书绑定到 hostname。本次使用 `CNAME` 验证，因为目标是子域名。

Azure CLI 在本次申请时提示：证书签发可能需要最长约 **20 分钟**。申请过程可能显示 `Pending`；等待期间不要反复创建同名申请或随意删改 DNS。

### 7.4 观察证书及绑定状态

```powershell
az containerapp env certificate list `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $environmentName `
  --query '[].{name:name,type:type,subjectName:properties.subjectName,state:properties.provisioningState,validation:properties.domainControlValidation}' `
  --output json
```

成功后再读取目标 hostname 的绑定：

```powershell
az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query "properties.configuration.ingress.customDomains[?name=='$domain']" `
  --output json
```

应满足：

| 对象 | 完成状态 |
| --- | --- |
| Managed certificate | `subjectName` 等于目标域名，`provisioningState` 为 `Succeeded` |
| Custom domain | `name` 等于目标域名，`bindingType` 为 `SniEnabled` |
| Certificate ID | 非空，指向该 Container Apps Environment 下的证书资源 |
| 公网请求 | 正常校验证书的 HTTPS 请求成功 |

证书的自动生成名称不是需要提前准备的输入，不要猜测其名称后缀。读取 Azure 实际返回的 ID：

```powershell
$certificateId = az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query "properties.configuration.ingress.customDomains[?name=='$domain'].certificateId | [0]" `
  --output tsv
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($certificateId)) {
    throw '尚未取得有效的证书资源 ID。'
}
```

ID 的结构类似：

```text
/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.App/managedEnvironments/<environment-name>/managedCertificates/<certificate-name>
```

### 7.5 如果使用 Azure Portal

1. 打开目标 Container App。
2. 进入 **Networking → Custom domains → Add custom domain**。
3. TLS/SSL certificate 选择 **Managed certificate**。
4. Domain 填 `canvas.jeremyxie.com`。
5. Hostname record type 选择 **CNAME**。
6. 按页面显示值核对 Cloudflare 的两条记录。
7. 点击 **Validate → Add**。
8. 等待页面显示 **Secured**，再进行 HTTPS 验证。

若前面已经用 CLI 完成了绑定，这里只查看状态，不再重复创建。

<a id="runtime"></a>

## 8. 同步 Canvas 的公开地址并等待新版本就绪

### 8.1 为什么绑定域名后还需要更新应用

Azure 的域名绑定只解决入口和证书。Canvas 自身仍需要知道它的公开地址。

本项目有两个相关约束：

1. `PRODUCT_PUBLIC_ORIGIN` 必须与 `GOOGLE_REDIRECT_URI` 的 origin 一致；不一致会导致配置校验失败。
2. 生产环境的浏览器 Cookie 写请求校验 `Origin`；从新域名发起操作而应用仍配置旧 origin，可能返回 `403 origin_not_allowed`。

因此要一次同步修改两个值，并且先确认 Google 已接受新回调。

### 8.2 保存当前两项 URL，供回退使用

只查询公开 URL，不导出全部环境变量或 secrets：

```powershell
$oldUrlsJson = az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query "properties.template.containers[?name=='$containerName'].env[] | [?name=='PRODUCT_PUBLIC_ORIGIN' || name=='GOOGLE_REDIRECT_URI']" `
  --output json
if ($LASTEXITCODE -ne 0) { throw '读取现有 URL 配置失败。' }

$oldUrls = $oldUrlsJson | ConvertFrom-Json
$oldOrigin = ($oldUrls | Where-Object name -eq 'PRODUCT_PUBLIC_ORIGIN').value
$oldRedirectUri = ($oldUrls | Where-Object name -eq 'GOOGLE_REDIRECT_URI').value
if ([string]::IsNullOrWhiteSpace($oldOrigin) -or [string]::IsNullOrWhiteSpace($oldRedirectUri)) {
    throw '没有取得完整的原 URL 配置，请先核实配置来源。'
}
```

如果两项已经等于目标值、当前 revision 健康且实际登录请求使用新回调，就跳过更新。

### 8.3 精确更新 Product 容器

本次实际资源使用 **Single revision** 模式。以下命令更新这个现有应用，不重建基础设施：

```powershell
$revisionSuffix = 'domain-' + (Get-Date -Format 'yyyyMMdd-HHmmss')

az containerapp update `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --container-name $containerName `
  --revision-suffix $revisionSuffix `
  --set-env-vars "PRODUCT_PUBLIC_ORIGIN=$newOrigin" "GOOGLE_REDIRECT_URI=$newRedirectUri" `
  --output none
if ($LASTEXITCODE -ne 0) { throw '应用 URL 配置更新失败。' }
```

几个参数的意义：

| 参数 | 作用 |
| --- | --- |
| `--container-name product` | 更新网站容器，避免把配置写到 Browser Runner |
| `--set-env-vars` | 新增或覆盖指定变量，保留其余变量 |
| 同时传两项 URL | 保证配置校验及 OAuth 地址一致 |
| 唯一 `--revision-suffix` | 让本次更新产生可识别的新 revision |

不要改用 `--replace-env-vars`，它会移除没有包含在本次输入中的其他环境变量。每次真正执行新更新时，应使用未占用的 revision suffix。

### 8.4 等待新版本真正承接流量

```powershell
$revisionName = "$appName--$revisionSuffix"

az containerapp revision show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --revision $revisionName `
  --query '{name:name,active:properties.active,health:properties.healthState,running:properties.runningState,provisioning:properties.provisioningState,replicas:properties.replicas}' `
  --output json

az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query '{latestRevision:properties.latestRevisionName,latestReadyRevision:properties.latestReadyRevisionName,traffic:properties.configuration.ingress.traffic}' `
  --output json
```

`az containerapp update` 返回成功时，新的 revision 可能还在 `Activating`，`latestReadyRevisionName` 仍指向旧版本。此时旧回调暂时继续出现在公网响应中，不应立刻判定更新失败。

本次的完成标志是：

- 新 revision 为 `Healthy`；
- `latestReadyRevisionName` 已等于新 revision；
- `latestRevision: true` 的流量权重为 `100`；
- 公网登录入口实际使用了新回调。

本例曾显示 `RunningAtMaxScale`，同时 `healthState=Healthy`、副本数为 `1`。运行状态应结合该应用的伸缩配置及健康状态判断，不把这个字符串单独当成失败。

<a id="verification"></a>

## 9. 分层验收：DNS、HTTPS、应用、登录与保存

### 9.1 网站及公开探针

下列请求使用系统正常的 TLS 证书校验，不使用跳过证书检查的选项：

```powershell
Invoke-WebRequest $newOrigin -UseBasicParsing -TimeoutSec 30
Invoke-RestMethod "$newOrigin/health" -TimeoutSec 30
Invoke-RestMethod "$newOrigin/ready" -TimeoutSec 30
Invoke-RestMethod "$newOrigin/api/auth/config" -TimeoutSec 30
```

预期结果：

| 路径 | 预期 |
| --- | --- |
| `/` | `200`，Canvas 页面 |
| `/health` | `200`，`{"status":"ok"}` |
| `/ready` | `200`，`{"status":"ready"}` |
| `/api/auth/config` | `googleEnabled=true`、`developmentAuth=false`、`accessRestricted=true` |

`/ready` 在启动期可能暂时返回 `503`。需要确认新版本稳定就绪，而不只是入口返回了任意 HTML。

### 9.2 检查登录请求实际使用的回调

下面的脚本只输出 HTTP 状态、Google 主机名和回调 URI，不输出 Cookie、state、nonce 或完整 Location：

```powershell
$handler = [System.Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$client = [System.Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(30)

try {
    $response = $client.GetAsync("$newOrigin/api/auth/google/start").GetAwaiter().GetResult()
    $location = $response.Headers.Location
    if ([int]$response.StatusCode -ne 302 -or $null -eq $location) {
        throw '登录入口没有返回预期的重定向。'
    }
    $pair = $location.Query.TrimStart('?') -split '&' |
        Where-Object { $_ -like 'redirect_uri=*' } |
        Select-Object -First 1
    if ([string]::IsNullOrWhiteSpace($pair)) {
        throw '重定向中缺少 redirect_uri。'
    }
    $actualRedirect = [Uri]::UnescapeDataString($pair.Substring('redirect_uri='.Length))

    [pscustomobject]@{
        Status = [int]$response.StatusCode
        ProviderHost = $location.Host
        RedirectUri = $actualRedirect
    }
    if ($location.Host -ne 'accounts.google.com' -or $actualRedirect -ne $newRedirectUri) {
        throw 'Google 登录入口或回调 URI 不符合预期。'
    }
}
finally {
    $client.Dispose()
    $handler.Dispose()
}
```

还应通过正常浏览器登录流程确认 Google 不再返回 `redirect_uri_mismatch`。不要手动把带有一次性授权 code 的回调地址复制到另一个浏览器或共享给别人。

### 9.3 HTTP 自动升级到 HTTPS

在浏览器访问 HTTP 地址，应自动转到 HTTPS。本次验证结果为：

```text
http://canvas.jeremyxie.com/
→ 301
→ https://canvas.jeremyxie.com/
```

### 9.4 用户会话与保存验收

最后由实际用户完成：

1. 从 **[网站首页](https://canvas.jeremyxie.com)** 开始，不直接打开 callback 路径。
2. 重新进行 Google 登录。
3. 确认返回的浏览器地址属于 `canvas.jeremyxie.com`。
4. 打开一个有权限的 Canvas，完成一次合法修改并保存。
5. 刷新页面，确认修改仍然存在。
6. 如需验证会话退出，执行一次正常退出并再次登录。

浏览器不会把旧 Azure 域名的 host-only Cookie 自动迁移到新域名。从旧网址开始登录、却返回新网址，会产生跨主机的登录状态问题；切换后应统一从新入口发起登录。

<a id="record"></a>

## 10. 本次实际执行记录与验证边界

下面是这次配置的事实记录。具体 revision 和证书状态是 **2026-09-13 的快照**，未来部署后应重新查询。

| 阶段 | 本次实际操作／观察 |
| --- | --- |
| 确认服务 | 从仓库配置找到默认网址线索，再用用户提供的 Azure 资源链接确认准确订阅、资源组及应用 |
| 选择域名 | 用户确认使用 `canvas.jeremyxie.com` |
| 取得 DNS 值 | 从同一个 `canvas` 应用读取默认 FQDN 和 `customDomainVerificationId` |
| 发布 DNS | 浏览器控制工具无法操作页面，最终由用户在 Cloudflare 保存两条记录 |
| DNS 复核 | 公共解析返回正确 CNAME 和 TXT；CNAME 直接指向 Azure 默认 FQDN |
| Azure 主机名 | 通过 CLI 添加 hostname，中间状态为 `Disabled` |
| HTTPS 证书 | 通过 CLI 申请托管证书，经历 `Pending → Succeeded` |
| 域名绑定 | 最终为 `SniEnabled`，关联真实的 managed certificate ID |
| Google 校验 | 新回调最初明确报 `redirect_uri_mismatch`；后续预检进入正常登录页 |
| 应用配置 | 同步更新 Product 的 `PRODUCT_PUBLIC_ORIGIN` 与 `GOOGLE_REDIRECT_URI` |
| 新版本 | `canvas--domain-20260913` 健康，`latestReadyRevisionName` 指向该版本，承接最新版本的 `100%` 流量 |
| HTTPS 验证 | 首页、`/health`、`/ready` 和 `/api/auth/config` 均通过 |
| 重定向验证 | Google 登录入口使用新 callback；HTTP 请求 `301` 到 HTTPS |

### 已验证与未代验的边界

本次已验证 DNS、证书、Azure 绑定、实际运行配置、流量切换、公开探针和 Google 登录跳转。

未代用户完成真实 Google 账号授权、会话登录及业务保存。Google 预检进入登录页，不能替代第 9.4 节的真实用户验收；本文也不将控制台配置截图或自动化工具点击当成业务验收证据。

本次没有更换 Product 镜像或 Browser Runner 镜像，没有改数据库、Google Client Secret、访问名单或代理跳数。

<a id="maintenance"></a>

## 11. 后续部署、续期与回退

### 11.1 持续保留 DNS only 和直接 CNAME

Azure 管理证书的自动续期依赖验证条件持续成立：

- CNAME 继续直接指向该应用默认 FQDN；
- Cloudflare 记录保持 DNS only；
- 应用 HTTP ingress 满足 Azure 托管证书要求，DigiCert 的验证访问未被阻断；
- 若域名配置了 CAA，允许 DigiCert 签发。

如果根域名存在 CAA 限制而不允许 DigiCert，按 Azure 官方要求增加允许项：

```text
0 issue "digicert.com"
```

在 Cloudflare 的 CAA 表单中，对应 Flags `0`、Tag `issue`、CA domain `digicert.com`。没有 CAA 限制时，不需要仅为本次绑定额外创建限制策略。

### 11.2 当前实例与仓库 Bicep 不能混为一谈

| 事项 | 本次实际运行实例 | 仓库 Azure Bicep / Workflow |
| --- | --- | --- |
| Product 资源名 | `canvas` | 通常按 `<prefix>-app-<environment>` 生成 |
| Revision 模式 | `Single` | 模板配置为 `Multiple` |
| 本次实施方式 | 定向操作已有实例的 hostname、证书和两项 URL | 声明式部署基础设施及工作负载 |
| 是否可以直接照抄整个部署 | 本次未这样做 | 必须先核对资源映射及 `what-if` |

如果以后确实使用仓库模板管理**同一个目标部署**，需要持续传入这两个配对参数：

| Bicep 参数 | GitHub Deploy Azure 输入 | 内容 |
| --- | --- | --- |
| `customDomain` | `custom_domain` | `canvas.jeremyxie.com` |
| `customDomainCertificateId` | `custom_domain_certificate_id` | 从 Azure 查询的完整证书资源 ID |

模板不负责创建 DNS 或首次签发证书。两项参数必须成对提供；在模板所管理的目标应用上，留空会使 `customDomains` 变为空数组，从而移除声明式绑定。

模板还会同步 Product 的 URL，以及其 MCP 工作负载使用的 `CANVAS_BASE_URL` 和 `MCP_ALLOWED_ORIGINS`。这是模板部署契约，不表示本次为一个未确认存在的 MCP 应用创建了域名或改了配置。

如果线上使用手动或其他部署脚本，应把已确认的域名绑定和 URL 配置纳入**实际使用的部署来源**，避免后续部署覆盖。先核对资源 ID，不以资源命名相似作为可重部署的依据。

仓库的 `CANVAS_ACCOUNT_ORIGIN` 还用于桌面应用构建时嵌入账号服务地址，参见 [Windows 桌面说明](DESKTOP_WINDOWS.md) 和 [macOS 桌面说明](DESKTOP_MAC.md)。它与线上 Product 的环境变量是两个配置位置；本次域名操作没有修改该构建变量或重新发布桌面安装包。

### 11.3 如需回退应用公开地址

前提：第 8.2 节已取得可信的 `$oldOrigin` 和 `$oldRedirectUri`，且 Google 仍允许旧回调。

```powershell
if ([string]::IsNullOrWhiteSpace($oldOrigin) -or [string]::IsNullOrWhiteSpace($oldRedirectUri)) {
    throw '缺少原 URL，不能执行回退。'
}
$rollbackSuffix = 'domain-rollback-' + (Get-Date -Format 'yyyyMMdd-HHmmss')

az containerapp update `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --container-name $containerName `
  --revision-suffix $rollbackSuffix `
  --set-env-vars "PRODUCT_PUBLIC_ORIGIN=$oldOrigin" "GOOGLE_REDIRECT_URI=$oldRedirectUri" `
  --output none
if ($LASTEXITCODE -ne 0) { throw '应用 URL 回退失败。' }

$rollbackRevisionName = "$appName--$rollbackSuffix"
az containerapp revision show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --revision $rollbackRevisionName `
  --query '{name:name,active:properties.active,health:properties.healthState,running:properties.runningState}' `
  --output json

az containerapp show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $appName `
  --query '{latestReadyRevision:properties.latestReadyRevisionName,traffic:properties.configuration.ingress.traffic}' `
  --output json
```

等待这里查询的 **`$rollbackRevisionName`** 变为健康，且 `latestReadyRevisionName` 指向它，再从旧 origin 重新登录验证。不要使用前进部署的 `$revisionSuffix` 来检查回退结果。对于这个 Single 模式实例，回退会创建一个携带原 URL 配置的新 revision。

此回退只恢复应用 URL，不自动删除 Cloudflare 记录或 Azure 证书，也不回退数据库。本次没有数据库变更。保留仍有效的域名和证书有助于后续再次切换。

<a id="troubleshooting"></a>

## 12. 常见问题与根域名变体

### 12.1 按现象定位

| 现象 | 优先检查 | 处理方向 |
| --- | --- | --- |
| CLI 找不到 `canvas`，但网站正常 | 订阅和资源组是否正确 | 从目标 Azure 资源链接定位；显式传 `--subscription` |
| `NXDOMAIN` | zone、Name、保存结果、缓存 | 子域名填 `canvas`；TXT 填 `asuid.canvas`；查询权威 DNS |
| CNAME 查询返回代理 IP | 橙云或 CNAME flattening | 保持 DNS only，检查是否仍对外返回直接 CNAME |
| Azure 域名验证失败 | CNAME 是否指向正确应用；TXT 是否来自同一个应用 | 重新读取该应用的 FQDN 和验证值进行比较 |
| 证书长时间 Pending 或签发失败 | 直接 CNAME、CAA、DigiCert 可达性、Azure 返回错误 | 保留已有申请并查状态；修正原因后再操作 |
| 证书存在但 HTTPS 仍失败 | hostname 是否为 `SniEnabled`，certificateId 是否正确 | 检查绑定和正常 TLS 请求，不能只看证书列表 |
| `redirect_uri_mismatch` | Google client 和回调精确匹配 | 在现有 Web client 的 Authorized redirect URIs 中增加新地址 |
| `invalid_client` | 网站实际发送的 client ID 是否有效 | 核对现有 Web client，不把问题归因于 DNS |
| 地址出现 `%EF%BC%8C`、中文说明或引号 | 复制时把标点或说明并入了 URL | 重新复制第 6.2 节独立代码块；日常访问网站首页 |
| 直接打开 callback 报错 | 缺少正常登录过程产生的 state/code | 从首页点击 Google 登录，不直接访问 callback |
| 域名能打开但保存返回 `403 origin_not_allowed` | `PRODUCT_PUBLIC_ORIGIN` 是否已切换 | 同步两项 URL，再检查新 revision 和实际请求 origin |
| 配置已改，Google 跳转仍带旧回调 | 新 revision 是否已 ready 并承接流量 | 对照 `latestRevisionName`、`latestReadyRevisionName` 及公网实际响应 |
| Google 返回后会话不成立 | 是否从旧 host 开始却回到新 host | 从新域名重新发起登录，避免复用旧的登录尝试 |
| 后续部署后绑定消失 | 部署模板或脚本是否覆盖了配置 | 在实际部署来源中保存域名与证书 ID；复核模板参数 |
| 浏览器自动化无法读取页面 | 工具连接／URL 校验错误 | 使用已授权的正常控制台操作；Azure 可用 CLI 继续；用公开 DNS 和 HTTP 验证结果 |

最后一种情况只是本次实施中遇到的工具限制，不说明 Cloudflare 账号未登录，也不需要通过复制会话 Cookie 或降低安全设置来解决。

### 12.2 如果以后要绑定根域名

本次已经完成的是 `canvas.jeremyxie.com`。如果以后改为根域名 `jeremyxie.com`，Azure 托管证书的 DNS 方案不同：

| 字段 | 子域名：本次方案 | 根域名：另一种方案 |
| --- | --- | --- |
| 网站记录类型 | CNAME | A |
| 网站记录 Name | `canvas` | `@` |
| 网站记录内容 | Container App 默认 FQDN | Container Apps Environment 的 `properties.staticIp` |
| TXT Name | `asuid.canvas` | `asuid` |
| CLI 验证方法 | `CNAME` | `HTTP` |

环境 IP 可通过下面的只读查询取得：

```powershell
az containerapp env show `
  --subscription $subscriptionId `
  --resource-group $resourceGroup `
  --name $environmentName `
  --query properties.staticIp `
  --output tsv
```

根域名方案仍需独立绑定 hostname、配置证书、登记对应 Google 回调并同步应用 origin。不要仅新增根域名的 DNS，就认为登录和保存会自动支持两个 origin。

<a id="references"></a>

## 13. 敏感信息处理与参考资料

### 13.1 文档与操作输出的边界

本文保留公开域名、资源名称、变量名和可执行的查询方法；以下内容不应写入 Git：

- Cloudflare API Token 或浏览器会话；
- Google Client Secret、访问令牌、刷新令牌及 OAuth 一次性 code；
- Azure 登录令牌、服务主体秘密和证书私钥；
- 数据库连接串、密码、应用秘密；
- 未脱敏的控制台截图、完整认证请求／响应转储。

参数来源不清楚时，优先查询特定的非秘密字段。不要为获取一个 FQDN 而导出全部应用配置、Key Vault secret 或 OAuth 配置文件。

本文使用了三张配置示意图来解释字段对应关系，因此没有把账户邮箱、账户 ID、客户端凭据或控制台侧栏中的其他信息带入图片。

### 13.2 官方资料

- [Azure：Custom domain names and free managed certificates](https://learn.microsoft.com/en-us/azure/container-apps/custom-domains-managed-certificates)
- [Azure CLI：containerapp hostname](https://learn.microsoft.com/en-us/cli/azure/containerapp/hostname)
- [Azure CLI：containerapp env certificate](https://learn.microsoft.com/en-us/cli/azure/containerapp/env/certificate)
- [Cloudflare：Create and manage DNS records](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/)
- [Cloudflare：CNAME flattening](https://developers.cloudflare.com/dns/cname-flattening/)
- [Google：OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)

### 13.3 本仓库的配置依据

- [Google 登录配置与端点](GOOGLE_AUTH.md)
- [Azure 部署、自定义域名和回退说明](../infra/azure/README.md)
- [Bicep 工作负载参数](../infra/azure/workload.bicep)
- [Bicep 域名绑定及运行时 URL](../infra/azure/modules/workload.bicep)
- [Deploy Azure 的域名输入](../.github/workflows/deploy-azure.yml)
- [运行时 URL 和 origin 一致性校验](../packages/product-runtime/src/config.ts)
- [生产请求的 Origin 校验](../apps/product/src/server/app.ts)
- [Google 登录路由与会话处理](../apps/product/src/server/google-auth.ts)
- [仓库部署探针检查脚本](../scripts/verify_azure_deployment.mjs)

仓库中的 `verify_azure_deployment.mjs` 同时要求 Product 和 MCP URL，适用于相应的完整部署验证。本次现有实例的公开检查按第 9 节逐项完成，没有为了运行该脚本而虚构一个 MCP 地址。
