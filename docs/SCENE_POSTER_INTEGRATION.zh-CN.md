# Scene、Poster 整合到 Canvas 的设计方案

日期：2026-10-30。状态：设计建议，尚未实现。

后续实施进度和更新后的基线见 [集成记录](ARTIFACT_INTEGRATION_STATUS.zh-CN.md)。

本方案基于三个本地仓库的代码、测试和设计资料进行静态分析，没有启动服务或重跑测试。Canvas 基线为 `3c03350`，分析开始时工作树干净；Scene 为 `a01b663`，含未提交文档和几何探针；Poster 为 `8627c60`，含大量已暂存的 M7 改动。涉及后两者的观察包含工作树内容，不等于对应提交或线上版本的能力。

## 1. 建议与目标

**由 Canvas 统一管理工作区、权限、版本、素材和 Agent；把 Poster 与 Scene 的文档核心、专用编辑器和领域工具接入为两种原生 Artifact。**

推荐先完成 Poster 的人工编辑闭环，再完成 Scene 的静态 3D 闭环，随后接入 AI、跨 Artifact 素材复用和 Workflow。两者共同需要的宿主适配和文档扩展基础只做一次；Scene 的 WebGL 服务端渲染可在 Poster 开发期间并行验证。

用户最终可以在同一张 Canvas 上摆放 App、Diagram、海报和 3D 场景，双击进入对应编辑器，沿用同一套保存、Keep、历史、分享、AI 候选接受与撤销体验。例如：导入产品 GLB → 调整材质和灯光 → 渲染主视觉 → 制作多尺寸海报 → 将海报或渲染图用于 App 页面。

本轮设计的验收目标是：原生内容可编辑、跨会话可恢复、局部 AI 修改可审查、输出有来源和版本。第一版范围不包含 CAD/STEP/约束求解、动画/视频编辑、通用插件市场、实时多人共同编辑同一文档内部对象，以及完整印前色彩管理。

## 2. 三个仓库的真实能力

| 系统 | 可利用的现有实现 | 应保留的边界 |
| --- | --- | --- |
| Canvas | React/React Flow 工作区；App/Diagram 原生文档；PostgreSQL 版本与 Board 操作；候选预览/应用；Agent、Workflow、SDK/MCP；Electron/SQLite | 当前主产品文档仅支持 `ui/html/diagram/blank`；基础契约中出现 `model3d/video` 不表示产品已支持它们 |
| Poster | 多页图层文档、文本/富文本/弧文、图片、形状、组合、贝塞尔、渐变、混合模式、字体、模板、文字排版与校验；React/Konva 编辑器；PNG/JPEG/SVG/PDF/原生 `.poster` | PDF 为 RGB，文字转曲；不支持的效果可能栅格化；没有 CMYK/ICC/PDF-X。AI 修图、共享品牌库、模板市场尚未实现 |
| Scene | 静态场景树、稳定节点 ID、局部 TRS、基本体、GLB、材质、灯光、视角；React/Three.js 编辑器；结构化 AI 工具；PNG/GLB/原生 ZIP | GLB 导入是受限静态子集，拒绝动画、蒙皮、morph、外部 URI 及全部 GLTF 扩展（包括压缩扩展）。CAD/STEP/装配/机构仿真仍是路线图与探针 |

Poster 的最新 v4 代码比 README 中的部分旧描述更完整，应以模型、操作与导出实现为准。其 M7 浏览器/移动端完整验收矩阵仍未完成，不能把历史通过数字当成当前集成基线的验证结果。

Scene 的 10 月 27 日生产记录包含模型 403 与 Host 编解码问题；当前 checkout 已有 view-client CBOR 补丁，但本次没有验证线上部署状态。这些记录用于识别接入风险，不用于判定当前服务仍然失败。

## 3. 整合方式选择

| 方式 | 成本与收益 | 建议 |
| --- | --- | --- |
| 外链或 iframe 嵌入完整产品 | 演示快，但会保留第二套身份、保存、版本、素材与 Agent；统一撤销和离线保存困难 | 仅适合短期对比演示 |
| 把海报图层、场景节点全部转换成 Board 元素 | 看似统一，但分页/字体排版/3D 层级、坐标、材质语义容易丢失，Board 负担显著增加 | 不采用 |
| 复用领域核心和编辑器，提供 Canvas 宿主适配器 | 能保留原生编辑能力，并复用 Canvas 产品基础；需要清理 UniDocs 耦合 | 推荐 |
| 把 Poster/Scene 整体作为远程后端服务 | 必须长期维护双版本链和数据同步，增加部署与认证边界 | 仅将必要的渲染工作作为后台任务 |

工程分发可在第一阶段采用固定提交的源码模块迁入 Canvas workspace，记录来源并保留许可；若两个原仓库仍需长期独立演进，再将稳定核心发布为内部版本包。不要依赖开发机绝对目录、浮动 Git 分支或把两个仓库的锁文件和部署脚本一起合并。Canvas 保留现有 pnpm 版本，新增依赖由 Canvas 锁文件管理；React 使用宿主单实例，字体/WASM 资源显式打包。

## 4. 目标架构与责任

```mermaid
flowchart TB
    UI[Canvas 工作区与 AI 面板] --> Board[Board 布局与 Artifact 卡片]
    Board --> Registry[内建 Artifact 注册表]
    Registry --> Existing[现有 App / Diagram]
    Registry --> Poster[Poster 专用编辑器]
    Registry --> Scene[Scene 专用编辑器]
    Poster --> Host[Canvas 编辑器宿主适配器]
    Scene --> Host
    Host --> API[Product API：权限、基版与操作校验]
    API --> Versions[不可变 Revision 与 Board 引用事务]
    API --> Agent[现有 Agent 与 Candidate 流程]
    API --> Assets[统一资产与来源记录]
    API --> Jobs[缩略图与导出任务]
    Versions --> DB[(PostgreSQL)]
    Assets --> Blob[(Canvas Blob 存储)]
    Jobs --> Renderers[Poster 渲染器 / Scene 渲染器]
    Host --> Desktop[桌面适配：SQLite 与本地资源库]
```

| 责任 | 归属 |
| --- | --- |
| 身份、项目权限、分享、配额、账户模型凭证 | Canvas |
| Artifact 身份、Revision、Keep/恢复、Board 位置和版本引用 | Canvas |
| AI 作业、取消/重试、候选、接受、审计 | Canvas |
| 上传、授权读取、素材保留、缩略图与导出产物 | Canvas |
| Poster 图层、页面、排版、字体、操作和格式校验 | Poster 领域核心 |
| Scene 场景树、空间变换、材质、灯光、GLB 校验和操作 | Scene 领域核心 |
| 领域视图、选择、工具栏、属性面板 | 各自编辑器，通过宿主端口访问 Canvas |

注册表是编译时确定的内建能力表，只需要提供 `validate/migrate/applyOperations/projectSelection/editor/preview/exportFormats` 等入口。服务端校验/操作实现和浏览器 UI 注册分开，避免后端引入 React/DOM，避免启动工作区时加载 Three.js、Konva 和所有字体。

建议按需要新增 `editable-artifact-contracts`、`poster-core`、`poster-editor`、`scene-core`、`scene-editor`。宿主接口和 Canvas 适配器初期可以位于这些模块及现有 Product 中，无需为每个函数建立一个包。

## 5. 文档与版本：接入已有运行链

### 5.1 不能只扩展 ArtifactKind

Canvas 目前存在两个相关层次：

- `packages/artifacts` 的媒体分类声明了 image/diagram/ui/video/model3d，但 `ArtifactRecipe` 实际只有 `ImageRecipe`。
- 主产品使用 `packages/prototype-artifacts` 的原生文档与不可变版本链；服务端、数据库和前端只接受 ui/html/diagram/blank。

**推荐扩展第二条已有运行链，不为 Poster/Scene 建第三套独立版本系统，也不把海报或场景塞进 ImageRecipe 的 metadata。**

新增一个组合契约层，接受现有 `PrototypeArtifactDocument` 和新增的 `PosterArtifactDocument`、`SceneArtifactDocument`。各领域包继续拥有自己的 schema/验证器，旧文档不需要批量重写。存储、候选、导出和产品入口逐步改用组合契约；旧包和现有 API 保留兼容入口。

建议新文档判别值为 `poster`、`scene`。新文档外层负责 Canvas 文档标识与 envelope schema，内层分别保留 Poster v4、Scene v1 的领域版本。不要用一个 schemaVersion 同时表示这三种版本。现有 `prototypeId` 通过明确的身份访问函数兼容，不要求一次性重命名旧文档字段。

`model3d` 仍可作为 GLB 等媒体分类和 Board 的既有展示元素；它与可编辑 `scene` 文档不是两份状态。映射由注册表显式定义：Poster 新增 `poster` Board 元素，Scene 复用 `model3d` Board 元素，并补齐其校验与渲染。GLB 导入创建一个包含模型节点的 Scene 文档。

### 5.2 Board 只引用文档

Board 元素只保存 `artifactId`、`artifactRevisionId`、外层 transform、显示宽高和预览参数。Poster 的页/图层和 Scene 的节点/材质保留在原生文档内。

三套坐标独立：Board 使用工作区二维坐标；Poster 使用页面坐标；Scene 使用既有米制、Y-up 和局部 TRS。移动 Board 卡片不改 Poster 图层或 Scene 世界坐标。

### 5.3 一次保存的边界

人工编辑在本地草稿中即时预览，拖动结束或明确的一组操作作为提交单位；不要每一帧都创建持久版本。提交携带基版 revision 和幂等键。服务端重新校验文档、权限、资源和修改范围，然后在同一事务内：

1. 写入不可变 Artifact Revision；
2. 执行 `replaceArtifactRevision` 或首次放置；
3. 更新 Board 引用、审计与可撤销记录。

现有 `PostgresPrototypeDraftSaveFacade` 已提供 revision 与 Board 操作同事务的边界，应扩展复用。资源先暂存，持久资源引用必须在 revision 与 Board 的同一事务内建立并受到 GC 保护；若实际存储保留标记需要异步更新，应在同事务写入可重试 outbox，GC 同时检查持久引用，不能依赖提交成功后的一次单独调用。

只回收没有正式版本、持久草稿、恢复包、候选或在途任务引用的临时资源。若编辑器草稿直接保存完整本地字节，应明确其独立保留与恢复责任，避免资源租约过期破坏未提交修改或撤销。缩略图是派生结果，渲染失败不会销毁已保存的原生内容。

第一版沿用 Artifact 基版乐观并发控制：基版变化时展示冲突，保留本地草稿并允许另存变体。Poster 的三方合并内核可以后续接入，合并结果仍须基于明确的 remote revision 再提交。两套系统都不是现成的 CRDT 内部协同编辑器，第一版不承诺节点级实时共同编辑。

编辑器内部撤销与全局 Board 撤销需区分焦点和提交边界：未提交修改走领域命令栈；已接受修改走 Canvas Revision/Board 操作，避免一次快捷键触发两条撤销链。

### 5.4 兼容与数据库变更

初期保留 `prototype_artifact` / `prototype_artifact_revision` 的表名，新增版本化 migration 扩展 kind CHECK，不修改历史 migration。对应用层用通用文档接口封装即可，表名整理可单独评估。

还要更新严格字段校验、Board 元素集合、资源 scope、候选 materializer、分享投影、历史恢复、复制和导出分派。现有产品读取层会拒绝未知 kind，部分服务端投影还会过滤非 ui/diagram 元素，不能假设已经发布的旧客户端天然支持兼容占位。

发布前先升级兼容读取层，能够保留未知内容并展示只读占位后，再开放新类型写入。更早的客户端通过服务端能力协商或最低版本门槛，拒绝打开或至少拒绝写入包含新类型的工作区并提示升级；本地桌面也需先部署兼容版本。回退到不识别新文档的旧程序不是可用的数据恢复方案。

## 6. 抽取 Poster/Scene 时的实际适配工作

两者都不是 Yjs 文档，主要领域结构是普通对象，适合复用操作与校验逻辑。但“纯 TypeScript”不代表没有 UniDocs 耦合。

| 耦合点 | 整合处理 |
| --- | --- |
| 正式快照中使用真正的 `SBlob` | 定义 Canvas 资源引用，包含受权资源标识、摘要、媒体类型和尺寸；以 codec 显式转换，不能把 Canvas hash 强转成 SBlob |
| SValue/CBOR 克隆、序列化和快照预算 | 将存储编码与预算策略从领域操作中抽出；保留领域复杂度限制；Canvas JSON/hash 与 UniDocs codec 分别适配 |
| `connectView`、`HostImplementation`、session | 提供读快照、保存草稿、提交版本、读写资源、下载、选择定位、dirty 状态和能力查询等宿主端口 |
| `storeBlob → commitVersion` | 映射到 Canvas 资源暂存与原子 revision/Board 提交，不能继续写 UniDocs 后再“同步”回来 |
| 独立 Operator、Cloudflare DO、Host webhook | 复用领域工具定义和执行逻辑；调度、认证、模型连接改用 Canvas 现有设施 |
| 原生文件 | `.poster` 和 Scene ZIP 作为互通格式；导入资源重新入库并建立映射，不复用原系统的私有读取能力 |

Poster 应一起带入文字布局引擎、HarfBuzz/WOFF2 WASM、字体摘要与缺字/溢出检查，编辑预览和 SVG/PDF 使用同一排版结果。v1–v3 文档通过已有迁移逻辑导入，保留原始文件和迁移记录；迁入 v4 会改变文字布局，必须预览并由用户明确应用，Agent 不自动确认迁移。

Scene 应带入变换数学、层级校验、GLB 校验、预算和选择定位；Three.js 对象只作渲染缓存。原生 ZIP 包含 manifest、scene JSON 和按摘要组织的 GLB；它适合迁移可编辑文档，但不携带整个 UniDocs 评论和版本历史。GLB 导出本身也不保留完整 Scene 编辑语义，需同时保留原生格式。

## 7. 产品交互与性能

- 新建入口增加“海报 / 平面设计”和“3D 场景”，可从空白、模板或原生文件开始。
- Board 默认显示缩略图、名称、类型和版本；双击进入工作区内的专用编辑区，沿用现有 App 编辑体验。
- Poster 左侧页面/图层，中间画布，右侧属性；Scene 左侧对象树，中间 3D 视口，右侧变换/材质/灯光。
- AI 面板接收选中的 page/layer/node，显示此次操作范围；退出编辑模式回到全局 Canvas。
- 未激活的 Scene 只显示静态预览；初期限制同时激活一个 WebGL 编辑器。离开后释放 renderer、纹理、模型和事件监听。
- 编辑模式捕获自身缩放、拖动与快捷键，避免 React Flow、Konva 与 Three.js 同时处理同一输入。只读模式同时在 UI 和服务端限制写入。

先继承来源项目的容量限制，随后用 Canvas 中的代表性文档测量再调整。Poster 当前包括 20 页、2,000 元素、8 层组合、单图 5 MiB、图像及字体历史资源合计 6 MiB；Scene 包括 500 节点、20 万三角形、单 GLB 8 MiB、总资产 12 MiB、4 盏灯/1 盏阴影灯。宿主编码预算与领域预算分开记录，不能简单移除原预算，也不要假设原限额已满足 Canvas 设备与服务端成本目标。

## 8. AI：复用领域工具，沿用 Canvas 候选流程

启动 Agent 前先完成文字/输入法编辑，等待在途保存并提交最新草稿，然后固定基版 revision 和选区。保存失败或冲突时阻止启动并保留草稿，避免 Agent 基于旧版本处理用户眼前的新内容。

推荐执行链：用户请求 + 选区 + 固定 revision → Canvas Agent → 领域工具生成操作 → schema/权限/锁/资源/范围校验 → 渲染候选并检查 → 用户接受 → 原子保存。

Poster 可复用 `read_document/get_templates/check_document/update_text/apply_operations/apply_template_pages` 等语义。Scene 可复用 `read_scene/read_nodes/create_scene_nodes/apply_scene_operations` 与生成草案编译器。模型输出结构化数据与操作，不输出任意编辑器脚本。

选区上下文统一包含 artifact/revision、对象 ID、范围、允许写集和引用素材。服务端校验真实写集：例如只修改选中的标题时不能顺带换整页模板；只改某个 3D 节点时，要防止共享材质修改影响未选中节点。资源必须来自已授权的素材引用，模型不能伪造 SBlob、文件路径或下载地址。

现有 candidate materializer 要求有 base revision。第一版的新建流程先创建合法空白 Poster/Scene 文档，再基于它生成候选；修改现有内容直接使用其基版。若以后要支持无基础版本的“创建候选”，需要显式扩展创建/放置的原子协议，不能假装现有 materializer 已支持。

新增领域适配器仍要接入当前模型能力检查。Canvas 个人连接现在主要支持 App/Diagram，不能因连接成功就显示所有媒体 AI 均可用。文本模型可以负责 Poster 排版与 Scene 基本体/已有 GLB 的组合；生成新的图片、纹理或真实三维网格需要另行接入相应供应商能力。

沿用现有 task/attempt、取消、幂等、checkpoint 和错误反馈。新增语义进度事件即可，不引入第二个可见 Agent 会话。服务端结构校验通过不等于视觉质量通过，候选需保留排版诊断或场景渲染证据；不可用的检查应明确标注。

## 9. 素材、导出、工作流与桌面

### 9.1 跨文档使用素材

引用一个固定的源 revision 和其派生资源。例如 Scene revision S12 + 指定视角 + 渲染参数生成 PNG，Poster revision P7 使用该 PNG；后续 Scene 改为 S13 时，P7 不会静默变化。用户选择“从新版本更新”或显式执行 Workflow，产生新候选和新 Poster revision。

来源记录应覆盖 source revision、asset hash、视角或页码、生成/导出参数、引擎/字体版本和授权信息。下游 revision 直接保留所需二进制资源引用，删除源卡片后仍可正确渲染。跨项目复制需通过授权导入/复制流程，不能只复制一个私有 blob ID。

示例 Workflow：`GLB 导入 → Scene 编辑 → 固定视角渲染 → Poster 版式 → 多尺寸变体 → Review → 导出`。不是所有步骤都需 AI。初期增加明确的 poster/scene block 和格式配置，继续使用既有 artifact-revision 上下文引用；不必先重做整个工作流系统。

### 9.2 导出与渲染

| 文档 | 交付格式 | 实现重点 |
| --- | --- | --- |
| Poster | PNG/JPEG、自包含 SVG、PDF、可编辑 `.poster` | 保留已有导出器和共同文字排版；PDF 的转曲/栅格化与 RGB 限制对用户可见 |
| Scene | PNG、GLB、原生 Scene ZIP | GLB 是几何/材质交付，原生 ZIP 保留场景结构；WebGL 与模型解析设独立资源上限 |

Browser Runner 现有 UI/Diagram 路由不是通用媒体渲染接口。可复用其进程隔离、鉴权、超时和输出校验，新增 Poster/Scene 的明确请求契约。Poster 的 DOM/Konva 渲染需要浏览器环境；Scene 的 Three.js/WebGL 需要先验证目标 Azure 容器中的实际渲染后端、显存/内存、并发与超时，再确定与现有 runner 同部署还是拆为独立 worker。

长时间渲染走现有作业管理边界，返回状态和授权下载引用；不要把大模型或导出文件塞进 MCP JSON/base64。渲染缓存键至少包含 revision 内容摘要、资产摘要、字体/引擎版本和输出参数。产物保存内容摘要与生成环境；对 3D 渲染做视觉容差验证，不承诺所有 GPU 环境下像素完全一致。

### 9.3 Desktop

Desktop 共用 React 编辑器，但 SQLite 目前保存整份 session JSON，不能因此把 GLB、纹理、字体内嵌进快照。增加本地内容寻址资源库，SQLite 保存引用、版本和引用关系；导入/导出负责打包资源，退出前的未保存修改按草稿规则恢复。

桌面离线编辑和联网 AI 分别声明能力；当前云同步尚未完成，不因新增编辑器而承诺 Web/Desktop 自动同步。先发布能够识别新容器版本并保留未知类型的桌面兼容版本；更早版本不得接收可写的新格式文件或新工作区。现有 Web 离线工作区不在本方案范围内。

## 10. Canvas 需要修改的具体位置

| 路径 | 工作 |
| --- | --- |
| `packages/prototype-artifacts` 与新增组合契约 | 保留现有文档兼容，增加 Poster/Scene 的分派、校验、迁移和身份读取 |
| `packages/board-schema`、`packages/operations` | Poster 元素、Scene/model3d 映射；创建/属性白名单、revision 替换、inverse、未知类型 |
| `packages/persistence-postgres` | 新 kind migration、store 校验、原子保存、候选 materializer、分享与资源引用 |
| `packages/blob-store-contracts` | source/derived scope 的受控扩展、大小/媒体类型、保留与 GC |
| `packages/product-runtime` | 新建/草稿/Keep/恢复/导出分派、生成与局部编辑适配、任务与能力检查 |
| `apps/product/src/client` | model、product-adapter、renderer 注册、入口、专用编辑、历史、缩略图、复制、选择与 AI 范围 |
| `packages/workflow-graph` 与 executor | 新 block/config、依赖上下文、输出格式、任务进度和重试 |
| `apps/browser-runner` | 新渲染契约或独立渲染 worker 连接、资源预算与输出校验 |
| `packages/canvas-sdk`、Python SDK、`apps/mcp` | 同步文档 kind、能力查询、导入导出引用和错误模型 |
| `apps/desktop` | 资源存储、local snapshot 迁移、能力开关、离线重开与打包 |

这里存在已知契约漂移，例如 TS SDK 的 artifact kind 目前还遗漏 html。扩展时应建立针对同一契约的服务端/SDK/MCP 验证，避免只在某一层追加枚举。

## 11. 分阶段实施与验收

| 阶段 | 交付范围 | 完成条件 |
| --- | --- | --- |
| P0：固定来源与契约 | 选择经过验证的 Scene/Poster 提交；列出必要工作树改动；明确许可与资产清单；组合文档契约、资源引用、宿主接口；Scene 渲染环境探针 | 在不接完整 UniDocs Host 的条件下，可加载样本、执行一组领域操作并导出原生内容；明确必须保留的依赖 |
| P1：Poster 人工闭环 | 空白/模板/原生文件导入、编辑器、资源上传、草稿、原子保存、Keep/历史/Undo、基础图片和原生格式导出；Web 与 Desktop 资源适配 | 修改第二页中文标题和图片，保存重开保持一致；旧 App/Diagram 回归通过；冲突不丢本地内容 |
| P2：Scene 人工闭环 | 基本体/受限 GLB、对象树/TRS、材质/灯光、保存/恢复、缩略图、PNG/GLB/ZIP | 导入真实 GLB 并修改保存；重开资源完整；未知/超预算文件明确失败；离开编辑器释放 WebGL 资源 |
| P3：AI 与跨 Artifact | 两种领域工具、选区约束、候选检查/接受/撤销、取消恢复、Scene 渲染图用于 Poster/App | AI 仅修改声明范围；旧基版被拒绝；一次 Apply 对应一次可撤销提交；重复请求不重复创建版本 |
| P4：完整工作流与打磨 | Poster SVG/PDF 一致性、多尺寸变体、Workflow、SDK/MCP、分享、受控合并、移动端与性能验收 | 跨文档链可按固定 revision 重放；导出重新打开正确；通过目标运行环境和浏览器矩阵 |

P1/P2 应交付可用的垂直功能，不要等所有 UI 和 AI 都做好后才接持久化。Poster 导出器现有实现可提前迁入，但只有完成 Canvas 环境的渲染验证后才开启对应格式。人力与工期需在 P0 的解耦和渲染探针之后估算，不把现成 UI 规模直接当作整合工作量。

每阶段按变更运行包级检查，合入前遵循 Canvas 的 `pnpm verify`、相关 PostgreSQL 集成测试和浏览器验收；纯方案文档不需要运行这些测试。本次没有执行实现阶段的检查。

关键集成用例：

1. 旧四类文档可读写，新类型在已升级兼容读取层的客户端显示只读占位；更早版本被阻止写入含新类型的工作区。
2. revision 与 Board pin 原子提交；失败、重复请求和同时保存不留下错误引用。
3. 原生导入→编辑→保存→重开→导出→重新导入，资源、字体和编辑语义保留。
4. 跨项目资源拒绝访问；只读账户不能借编辑器或 Agent 写入；锁和选区限制由服务端验证。
5. Candidate Apply、Undo、Redo、Keep、恢复、取消、进程退出后的任务恢复有集成覆盖。
6. Web 联网重开、Desktop 离线重开后可显示已有资源；历史版本仍能找到使用过的字体/GLB/图片。
7. 中文/双向文字/缺字/溢出、遮罩/渐变、GLB 材质与相机渲染有视觉对照；导出告知实际格式限制。
8. 多卡片场景验证懒加载、内存、输入响应与 WebGL 释放；记录测量环境与结果后再设定正式性能门槛。

## 12. 来源、许可证与代码依据

Poster 代码声明 MIT；字体有 SIL OFL，文字引擎有独立 notices，部分摄影有生成服务条款或 CC0 来源，不能把资源全部重标为 MIT。Scene 仓库目前未发现仓库 LICENSE 或 package license 声明，复制/分发前需明确内部授权范围。此事项不阻碍设计和本地验证，不能据此推断仓库无权使用。

接入时记录源提交、必要补丁、依赖版本、资源摘要与许可，保留上游测试作为迁移回归。
以下链接使用本仓库文件或固定源提交；未提交的调研资料仅记录其来源位置，不作为可发布源码证据。

| 事实 | 代码依据 |
| --- | --- |
| Canvas 原生文档与 revision | [prototype contracts](../packages/prototype-artifacts/src/contracts.ts) |
| 媒体分类预留与 ImageRecipe | [artifact contracts](../packages/artifacts/src/contracts.ts) |
| Board revision 引用 | [elements](../packages/board-schema/src/elements.ts)、[operations](../packages/board-schema/src/operations.ts) |
| 原子保存、候选与数据库限制 | [draft save facade](../packages/persistence-postgres/src/prototype-draft-save-facade.ts)、[candidate materializer](../packages/persistence-postgres/src/candidate-artifact-materializer.ts)、[migrations](../packages/persistence-postgres/src/migrate.ts) |
| 主产品 UI 与类型分派 | [model](../apps/product/src/client/model.ts)、[adapter](../apps/product/src/client/product-adapter.ts)、[InfiniteCanvas](../apps/product/src/client/InfiniteCanvas.tsx) |
| 资源与运行时 | [blob contracts](../packages/blob-store-contracts/src/contracts.ts)、[workspace handler](../packages/product-runtime/src/workspace-handler.ts)、[desktop store](../apps/desktop/src/main/local-session-store.ts) |
| Poster v4 与原子操作 | [model-v4](../packages/poster-core/src/upstream/model-v4.ts)、[operations-v4](../packages/poster-core/src/upstream/operations-v4.ts) |
| Poster 宿主、文字与预算耦合 | [固定提交 session](https://github.com/Xiejiayun/poster/blob/8627c60533f3f093eb3e5f4409a0fa9f902db9ac/packages/view-poster/src/session.ts)、[text layout](../packages/poster-core/src/upstream/text-layout/index.ts)、[snapshot budget](../packages/poster-core/src/upstream/snapshot-budget.ts) |
| Poster 工具、导出与成熟度 | [固定提交 agent](https://github.com/Xiejiayun/poster/blob/8627c60533f3f093eb3e5f4409a0fa9f902db9ac/packages/doctype-poster/src/agent.ts)、[feature matrix](https://github.com/Xiejiayun/poster/blob/8627c60533f3f093eb3e5f4409a0fa9f902db9ac/docs/canva-feature-matrix.md)、[optimization plan](https://github.com/Xiejiayun/poster/blob/8627c60533f3f093eb3e5f4409a0fa9f902db9ac/docs/optimization-plan.md) |
| Scene 模型、操作与资产限制 | [types](../packages/scene-core/src/types.ts)、[operations](../packages/scene-core/src/operations.ts)、[glb](../packages/scene-core/src/glb.ts) |
| Scene 编码、宿主与文件格式 | [document](../packages/scene-core/src/document.ts)、[固定提交 session](https://github.com/Digital-Artifact-MoE/scene/blob/a01b663a4083b8d2de67855de0c3e7cfb3182dc7/packages/view-scene/src/session.ts)、[archive](../packages/scene-core/src/archive.ts) |
| Scene Agent 与后续路线边界 | [固定提交 agent](https://github.com/Digital-Artifact-MoE/scene/blob/a01b663a4083b8d2de67855de0c3e7cfb3182dc7/packages/scene-operator/src/agent.ts)；调研时源工作树中的 `docs/prototype-roadmap-20261028.md`、`docs/production-20261027.md` 未提交，不纳入此次提取 |
