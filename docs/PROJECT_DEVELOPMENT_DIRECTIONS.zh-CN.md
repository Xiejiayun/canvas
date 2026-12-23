# Canvas 项目现状分析与潜在发展方向

> 分析基线：`societas-canvas` `v1.4.116`（提交 `0537e3c`）
> 分析范围：全仓库 4 个应用（`apps/product`、`apps/desktop`、`apps/browser-runner`、`apps/mcp`）、45 个内部包（`packages/*`）、核心架构与里程碑文档，以及 `v1.4.34`–`v1.4.116` 主线质量与性能复核记录。

---

## 1. 当前代码库基线与核心优势

经过多轮迭代，Canvas 已从早期的原型工具成长为一个工程严谨度极高的 **AI 原生多模态空间工作台（AI-native Spatial Workspace）**。

### 1.1 规模与工程底座

| 维度 | 现状指标 | 说明 |
| --- | --- | --- |
| 代码规模 | 892 个非测试 TS/TSX 文件，约 17.74 万行代码 | 4 个应用 + 45 个职责清晰的 Workspace 包 |
| 多端形态 | Web、Electron Desktop（Win/macOS）、Browser Runner、MCP / MCP Apps、TS/Python SDK | 共享核心 React 编辑器与作品契约 |
| 作品类型 | HTML App（Design / Prototype）、结构化 UI 原型、流程图、原生海报（Poster）、3D 场景（Scene v1–v10） | 通过 `@societas/editable-artifact-contracts` 统一挂载 |
| 数据一致性 | 44+ 增量 PostgreSQL 迁移 + 本地 SQLite（Schema 5） | 普遍采用不可变版本、CAS 乐观锁、幂等键与原子事务 |
| AI 编排与质检 | 9 节点 Agent 编排、Workflow DAG、视觉 PNG 检查与事实保真修复、断点续跑 | 强调“受控生成、可审计、可恢复、不伪造成功” |

### 1.2 核心护城河与近期质量/性能演进（`v1.4.34`–`v1.4.116`）

1. **真实可编辑的原生作品，而非一次性截图或黑盒页面**：支持 HTML 源码与内容双模编辑、Poster 独立字体/WASM 排版与多页矢量/PDF 导出、Scene 参数化草图/拉伸/旋转/布尔实体/GLB/STL 以及 Scene → Poster 固定来源渲染。
2. **极高的工程可靠性与安全边界**：不透明源 iframe 沙箱、资源 SHA-256 内容寻址与权限证明、生成检查点与中断恢复、可控浏览器（DNS 固定 + 代理出网隔离）。
3. **近期主线稳定性与性能大幅跃升**（详见[已解决问题](MAIN_QUALITY_RESOLVED.zh-CN.md)与[未解决问题与验证边界](MAIN_QUALITY_REMAINING.zh-CN.md)）：
   - **渲染与二进制链路提速**：100 卡混合画布暖缓存平移 P95 达到 **16.7–16.8 ms**（超过 33 ms 帧间隔为 0），草稿/图片 Base64 转换在 Chromium 上缩短至 4 ms / 2 ms，`living-room` 归档解码从 152 ms 降至 1.4 ms，HTML 验收截图缩放从 1019.5 ms 降至 129.5 ms，Presence 写入合并消除了 429 保存争用；
   - **交互韧性与诊断补强**：统一 IndexedDB 失效重连（`apps/product/src/client/local-database.ts`）、窄屏/矮屏（540px / 390px）全路径可达性修复、选区/恢复/焦点竞态消除，以及 HTML 回放白屏与工作台加载失败的脱敏诊断采集；
   - **托管 CI 与自动发布上线**：GitHub Actions PR 检查（6 项任务 + `verify`）与合入 `main` 后自动触发 `prepare-canvas-release.yml` → `deploy-canvas.yml` 的发布流水线已启用（见 [README 发布流程](../README.md#release-flow)）。
4. **前瞻性的 Agent 互操作能力**：`apps/mcp` 已实现 MCP Apps 工作台（`ui://societas-canvas/workbench-v1.html`）、免登录本地 SQLite 模式（22 工具）与远程项目模式（48 工具），天然具备融入外部 AI Agent 生态的条件。

---

## 2. 潜在项目发展方向全景

结合代码实现边界、未完成的里程碑（[产品里程碑](PRODUCT_MILESTONES.md)）、主线质量复核风险（[未解决问题与验证边界](MAIN_QUALITY_REMAINING.zh-CN.md)）与架构演进趋势，梳理出 **7 大潜在发展方向**：

```mermaid
flowchart TB
  Base["Canvas v1.4.116 工程底座<br/>多模态原生编辑 + 强一致持久化 + 高帧率画布 + MCP/多端"]

  Base --> D1["1. 产品化闭环与质量度量<br/>(M3/M6 真实用户验收 + 真机边界)"]
  Base --> D2["2. 多端同步与桌面平权<br/>(M5 双向云同步 + 公证分发)"]
  Base --> D3["3. 个人模型生态与多模态输入<br/>(BYOK 工作流全打通)"]
  Base --> D4["4. 交付物与运行时升级<br/>(前端编译 + 二进制源 + Office)"]
  Base --> D5["5. 实时协同与企业团队空间<br/>(WebSocket/CRDT + 审批 + SSO)"]
  Base --> D6["6. Agent 开放生态与插件化<br/>(MCP Apps 标品化 + 新作品扩展)"]
  Base --> D7["7. 架构解耦、前端韧性与发布效能<br/>(巨石拆分 + ESM/3D 韧性 + 路径门禁)"]
```

---

### 方向一：从“工程可用”跨越到“真实用户验收与产品化闭环”（M3 / M6）

**现状与代码证据**
- [PRODUCT_MILESTONES.md](PRODUCT_MILESTONES.md) 与 [PRODUCT_TASK_EVALUATION.md](PRODUCT_TASK_EVALUATION.md) 明确记录：M2b（原生视觉评审）、M2d（事实保真）和 20 个合成阶段用例目前仅通过了机制测试与受控 fixture 验证，`humanDecision` 尚无真实目标用户与 live 模型基准数据。
- [MAIN_QUALITY_REMAINING.zh-CN.md](MAIN_QUALITY_REMAINING.zh-CN.md) 指出当前仍存在**真实环境验证缺口**：真实手机触控/硬件图形、系统级输入法（IME）、读屏辅助技术，以及服务端发版后“长期停留的旧版浏览器标签页与新版客户端混写”尚未经过充分压测。
- 产品同时承载 App、Diagram、Poster、Scene、Workflow 五大体系，但新用户首屏仍缺少按角色组织的场景模板与渐进式能力披露，容易造成认知负担。

**发展举措**
1. **建立 Live 模型质量回归与三态评估看板**：定期对 4 条核心旅程 / 20 个阶段用例运行主流模型（GPT / Claude / Gemini / Copilot）评估，严格分离记录 `operable`（工程可运行）、`modelApproved`（模型自动审查）与 `humanDecision`（人类真实采纳）。
2. **聚焦主航道与任务模板库（Task Templates）**：围绕高频场景（如“PM 需求 → 交互提案 → 评审交付”、“活动简报 → 多页 Poster”、“产品规格 → 3D 展示 + 海报”、“竞品调研 → 表格/报告”）沉淀开箱即用的模板与清晰前置条件提示。
3. **真实设备与隐私合规价值度量（M6）**：补齐实体手机、系统输入法、读屏软件与跨版本混写浸泡测试；在产品内统计从提交需求到“标记可用”的端到端耗时、AI 自动修复轮次、人工编辑轮次与交付打开率，用真实采纳率驱动排期。

---

### 方向二：桌面端与云端双向同步、多端能力平权（M5）

**现状与代码证据**
- [apps/desktop/README.md](../apps/desktop/README.md) 与 [DESKTOP_WINDOWS.md](DESKTOP_WINDOWS.md) 明确指出：桌面端 SQLite 已有 `sync_outbox`，但云同步传输尚未实现，包含原生资源的变更带有 `requiresNativeArtifactTransport: true` 阻塞标记。
- Desktop 与 Web 存在明显能力断层：
  - 账号级云端生成尚不支持将生成的外部媒体资源（GLB/字体/图片）回传至桌面本地存储（见 [SCENE_1_4.md](SCENE_1_4.md)）；
  - HTML App 不可变版本历史评审、原生编辑器 AI 提交跨刷新恢复、原生 2-variants 多模型对比目前均为 Web-only；
  - Workflow、评论、成员协作、项目记忆在 Desktop 端处于能力门禁禁用状态。
- [DESKTOP_MAC.md](DESKTOP_MAC.md) 明确记录：macOS 构建仍使用 ad-hoc 签名（`identity: "-"`），未接入 Apple Developer ID 与公证（Notarization），Gatekeeper 会拦截普通用户安装。

**发展举措**
1. **落地增量双向云同步协议**：复用现有 `sync_outbox` + 不可变 revision + SHA-256 资源去重存储，实现 Web ↔ Desktop 的增量拉取/推送、离线编辑队列与显式冲突合并（复用 Candidate Diff 交互）。
2. **打通桌面端能力平权**：实现远程生成资源的受控下载与本地校验暂存；补齐桌面端 HTML 版本评审、原生 2-variants 与原生 AI 提交恢复；逐步将 MCP `--local` 与 Desktop 本地数据模型打通或支持导入导出。
3. **桌面分发生产化**：接入 Apple Developer ID 签名与公证、Windows Authenticode 代码签名，并集成增量自动更新机制，降低普通用户安装门槛。

---

### 方向三：个人模型生态（BYOK）全面打通与多模态输入扩展

**现状与代码证据**
- [GOOGLE_AUTH.md](GOOGLE_AUTH.md) 与 [README.md](../README.md) 显示：个人账号（OpenAI-compatible / GitHub Copilot）已支持交互式生成和 Workflow 的 Diagram / Prototype / List / Table，但 **Table Web 搜索、Research、Deep Research、Controlled Browser、AI Image 生成/编辑、Folder Synthesis** 仍对个人账号返回 `account_model_not_supported`。
- 原生 Poster 与 Scene 生成目前显式拒绝附带参考图片输入（`attached-image generation is currently rejected explicitly`），用户只能在生成后再进编辑器手工导图。
- 模型协议主要围绕 OpenAI Responses/Chat 与 GitHub Copilot，尚未提供多厂商原生协议与按阶段细粒度路由的成本控制。

**发展举措**
1. **补齐个人工作流适配器**：为 Research / Deep Research / Folder Synthesis / Controlled Browser / Image 块提供个人 BYOK 适配（允许用户配置自有搜索/视觉/图像模型密钥），让个人登录用户能够完整跑通 Workflow 能力。
2. **将多模态视觉输入扩展至 Poster 与 Scene**：
   - Poster 支持“版式参考图”与“直接嵌入上传照片”两种模式（复用 HTML App 成熟的 `Design reference` / `Use in App` 语义）；
   - Scene 支持参考产品照片/尺寸图生成初始参数化草图与材质配色方案。
3. **多模型策略路由与成本透明化**：支持 Anthropic / Google Gemini 原生适配；在界面中展示规划、生成、视觉审查、修复各阶段的 Token 消耗与模型选择，允许用户配置“经济模型出初稿 + 强推理模型做审查修复”的混合策略。

---

### 方向四：从“静态前端沙箱”迈向“可运行应用与专业办公交付物”

**现状与代码证据**
- [HTML_APPS.md](HTML_APPS.md) 明确边界：当前 HTML App 仅支持无需构建的原生 HTML/CSS/JS，不支持 React/JSX/TypeScript 编译与 npm 依赖，也无轻量数据持久化能力（所有业务交互均为内存演示，刷新即重置）。
- [SPINE_CAPABILITY_COMPLETION_PLAN.md](SPINE_CAPABILITY_COMPLETION_PLAN.md) 与 [PRODUCT_MILESTONES.md](PRODUCT_MILESTONES.md) 指出：
  - `ResearchSource` 文件导入目前仅支持 UTF-8 纯文本（Markdown / CSV / JSON），**PDF、DOCX、XLSX、PPTX、图片 OCR** 等真实办公文档尚不支持；
  - 可编辑 Office（PPTX / DOCX / XLSX）导出仍局限于旧版 node-UI 原型，尚未覆盖 HTML App、Poster 多页版式或 Deep Research 报告。

**发展举措**
1. **现代前端运行时与轻量部署闭环**：
   - 引入隔离编译层（如浏览器端 `esbuild-wasm` 或受控构建沙箱），支持 React + TypeScript + Tailwind 及常用无网络依赖 UI 组件库；
   - 提供可选的沙箱本地持久化存储 API（如作用域隔离的 Mock KV/SQLite），并支持一键导出到 GitHub 仓库或部署到 Vercel / Cloudflare Pages，补齐“从原型到轻应用”的最后一公里。
2. **二进制文档解析管道**：扩展 `ResearchSource` 与 `Folder Synthesis`，在安全隔离环境中支持 PDF、DOCX、XLSX、PPTX 文本/表格提取与图片 OCR，使真实业务需求文档可直接作为画布上下文。
3. **全链路专业办公交付物**：支持将 Deep Research 报告导出为带引用的 DOCX、将 Table 块导出为带公式的 XLSX、将多页 Poster 或展示型 App 导出为可编辑 PPTX，服务非研发角色的汇报与交付需求。

---

### 方向五：分布式实时协同与企业级团队工作空间

**现状与代码证据**
- `packages/product-runtime/src/project-presence-handler.ts` 显示：当前协作成员在线状态（Presence）基于单进程内存与 HTTP 长轮询（`MAX_WAIT_MS = 20_000`，`DEFAULT_SESSION_TTL_MS = 30_000`），多副本部署时无法跨实例共享。尽管 PR #199 通过客户端批处理/节流合并缓解了 429 写入额度争用，其单实例与 HTTP 轮询天花板依然存在。
- 当前多人并发依赖“保存时 CAS 乐观锁 + 冲突提示”，缺乏实时光标/选区推送与多人同时编辑同一画布的协同能力。
- 身份认证目前仅支持 Google OIDC，团队成员共享工作空间时仍需各自配置个人模型密钥，缺乏企业级统一身份与配额治理。

**发展举措**
1. **分布式实时协同基础设施**：引入 Redis Pub/Sub（或独立 WebSocket Realtime Gateway），将 Presence、评论更新、Workflow/Agent 运行事件从 HTTP 轮询升级为多实例一致的实时推送；在画布层逐步演进基于元素级锁或 CRDT（如 Yjs）的实时协同编辑。
2. **团队评审与外部交付工作流**：将现有的“个人版本验收（`app-user-review` / `native-user-review`）”升级为团队签核流，支持版本级评论锚点（绑定页面/3D 视角/坐标）、外部只读评审链接与客户反馈回收。
3. **企业级身份与资源治理**：扩展支持企业 SSO（Microsoft Entra ID / SAML / 通用 OIDC）、工作空间级共享模型密钥池（Team BYOK）、成员配额与消费看板、以及不可篡改的合规审计日志导出。

---

### 方向六：AI Agent 开放生态（MCP Apps 标品化 + 插件化 Artifact）

**现状与代码证据**
- [apps/mcp/README.md](../apps/mcp/README.md) 显示 Canvas 已具备完整的 MCP / MCP Apps 架构（支持 `2026-01-26` 桥接协议与 `2026-07-28` 协议发现、22 个本地工具、48 个项目工具），但目前仍需克隆整库并本地 `pnpm build:mcp` 构建，尚未发布为开箱即用的公共包。
- MCP Apps 工作台目前对 Poster 与 Scene 仅提供 JSON 编辑和渲染预览，未嵌入图形化交互或可视化批注回传能力。
- `@societas/editable-artifact-contracts` 已完成作品类型的抽象注册表，具备横向扩展新作品类型的架构基础。

**发展举措**
1. **打造“通用 AI Agent 的视觉与交互画布”**：将 `@societas/mcp`、`@societas/canvas-sdk`、`canvas-sdk-python` 发布至 npm / PyPI，提供 `npx @societas/mcp --local` 零构建接入体验，成为 Claude Desktop、Cursor、VS Code、Antigravity 等 Agent 宿主的默认可视化预览与交互测试画布。
2. **双向交互式 MCP Apps 工作台**：允许用户在 MCP Apps 画布上直接圈选元素、标注修改意见或切换断点，并将精确的 DOM 选择器/坐标/截图回传给外部 Agent，实现“外部 Agent 专注推理编码 + Canvas 专注沙箱渲染、自动化交互探测与版本管理”的强强联合。
3. **开放 Artifact 插件规范**：基于现有契约开放第三方/内部插件机制，未来可按需扩展 Slides 演示文稿、交互式 Data Dashboard、音视频分镜时间轴、或 2D CAD/电路图等垂直画布类型。

---

### 方向七：架构解耦、前端韧性与发布工程效能升级

**现状与代码证据**
- 对全库 892 个非测试 TS/TSX 文件的静态度量显示，多个核心模块已增长为 1,700–2,800+ 行的“巨石文件”，持续推高维护、评审与并行冲突成本：
  - `packages/product-runtime/src/postgres-runtime.ts`（2,838 行）
  - `packages/persistence-postgres/src/migrate.ts`（2,465 行，44+ 迁移集中于单文件）
  - `apps/product/src/client/App.tsx`（2,421 行）、`WorkspaceShell.tsx`（1,986 行）、`workspace-state.ts`（1,892 行）、`WorkflowStudio.tsx`（1,828 行）、`product-adapter.ts`（1,248 行）
  - `packages/product-runtime/src/workspace-handler.ts`（2,045 行）、`workflow-block-executor.ts`（1,722 行）、`copilot-prototype-generation-provider.ts`（1,275 行）
  - `apps/product/src/server/app.ts`（1,701 行）
- **前端分包体量与 ESM 加载韧性（[MAIN_QUALITY_REMAINING.zh-CN.md](MAIN_QUALITY_REMAINING.zh-CN.md) R3 / R6 / R8）**：
  - 静态数据模块（`ui-ux-pro-max-data.ts` 12,965 行、`html-design-icons-data.ts` 1,755 行）体量巨大；
  - 产品构建仍存在 3D 大分包告警（`three-vendor` 662.26 kB / gzip 168.99 kB，`living-room` 2,880.56 kB / gzip 2,103.31 kB），弱网与移动端冷启动待优化；
  - 浏览器对动态 ESM `import()` 失败会缓存 rejected Promise，导致分包遇到瞬时 503/断连（R6/R8）后无法在同页直接重试恢复，必须整页刷新；且滚动发版期间新旧版本静态分包兼容性尚未建立防线。
- **CI/CD 与发布效能瓶颈（R1 / R2 / R4 及 [README 发布流程](../README.md#release-flow)）**：
  - 每次合并 `main`（包括纯文档改动）均会触发 `prepare-canvas-release.yml` 递增版本号、重跑完整 CI 并触发 `deploy-canvas.yml` 生产发布，导致短周期内高频发版；
  - 托管 runner 在 500 对象性能门禁上存在跨轮波动（R1 要求专机 EPYC 7763 验收），偶发 Docker Hub 502 / Azure OIDC 登录异常 / 依赖下载超时（R2 / R4）。

**发展举措**
1. **核心巨石模块垂直拆分**：
   - 前端将 `App.tsx` / `WorkspaceShell.tsx` / `workspace-state.ts` 按域拆分（Home、Artifact Canvas、Workflow Studio、Model/Account Settings、Recovery）；
   - 后端将 `postgres-runtime.ts` 与 `apps/product/src/server/app.ts` 改为模块化路由/服务注册；将 `workflow-block-executor.ts` 拆分为按块类型注册的独立执行器；
   - 数据库将 `migrate.ts` 拆分为独立版本化 SQL 文件与校验清单（保留历史迁移 checksum 不变）。
2. **前端包体治理与分包加载韧性**：对超大静态数据与 3D 样例资产（`ui-ux-pro-max-data.ts`、`living-room`）做按需/远端资源外置与冷启动基准测量；为动态懒加载模块引入版本化 cache-busting 重试与版本漂移检测提示，消除 ESM 失败缓存卡死；补齐旧版浏览器标签页与新版服务端共存的兼容策略。
3. **精细化 CI/CD 门禁与专机性能验证**：引入基于路径过滤的文档/轻量变更策略与发布合并窗口（避免纯文档 PR 触发全量生产部署）；治理镜像拉取缓存与 OIDC 发布稳定性；在合同要求的专机环境（EPYC 7763）固化 500 对象性能硬门禁与 Linux Seccomp 沙箱 E2E 验证。

---

## 3. 分阶段演进路线图与优先级建议

遵循“**先验证真实用户价值，再补齐高频断层，最后做生态与规模化扩张**”的原则，建议按以下三个阶段推进：

| 阶段 | 优先级 | 重点方向 | 核心交付物 | 关键衡量指标 |
| --- | --- | --- | --- | --- |
| **近期（1–2 个月）**<br/>价值闭环与高频补齐 | **P0** | 方向一（M3/M6 真实评估）<br/>方向三（BYOK 工作流补齐）<br/>方向六（MCP 标品发布） | 1. 完成 20 用例首轮 Live 模型 + 目标用户试跑基线<br/>2. 上线场景模板库与价值埋点<br/>3. 个人账号支持 Research / Image / Folder Synthesis BYOK<br/>4. 发布 `@societas/mcp` 至 npm 实现 `npx` 零构建接入 | 真实用户任务采纳率（`accepted_*`）、首稿到交付耗时、个人工作流可用覆盖率、外部 Agent 接入数 |
| **中期（3–6 个月）**<br/>多端同步与交付升级 | **P1** | 方向二（Desktop 双向同步）<br/>方向四（二进制文档 + 现代前端）<br/>方向七（巨石拆分 + ESM/CI 治理） | 1. 打通 `sync_outbox` 原生资源云同步与 macOS 公证签名<br/>2. 支持 PDF/DOCX/XLSX 解析与 React/TS 沙箱编译<br/>3. 拆分 `App.tsx`、`postgres-runtime.ts`、`migrate.ts` 并优化 ESM 重试与 3D 冷启动<br/>4. 建立路径过滤发布策略与专机性能/Seccomp CI 门禁 | 跨端恢复成功率、Desktop 留存、文档导入成功率、无效发布与 CI 失败率下降 50%+ |
| **长期（6–12 个月）**<br/>团队协同与生态平台 | **P2** | 方向五（实时协同 + 企业版）<br/>方向六（插件化 Artifact）<br/>方向三（多模态 Poster/Scene） | 1. 分布式 WebSocket 实时协同与团队版本签核流<br/>2. 企业 SSO + Team BYOK 密钥池 + 审计日志<br/>3. Poster/Scene 接入视觉参考图生成<br/>4. 开放第三方 Artifact 插件接口（Slides/Dashboard 等） | 团队工作空间活跃数、多人并发冲突率、生态插件数量、商业化付费转化指标 |

---

## 4. 总结与关键决策建议

Canvas 目前最大的特点是**工程深度远超同类早期产品**——事务一致性、沙箱隔离、断点恢复、高帧率画布、多模态原生编辑器和 MCP 协议支持都已达到极高水准；下一阶段的核心挑战不再是“堆砌更多底层功能”，而是**将深厚的工程底座转化为用户可感知的端到端交付价值**：

1. **最快的增长杠杆**：依托已领先的 `apps/mcp`（MCP Apps），将 Canvas 包装为外部 Coding/AI Agent 的“即插即用视觉与交互画布”，低成本获取开发者与 AI 重度用户流量。
2. **最核心的产品护城河验证**：尽快基于 [PRODUCT_TASK_EVALUATION.md](PRODUCT_TASK_EVALUATION.md) 跑通真实用户与 Live 模型的端到端试点，用真实 `humanDecision` 数据校准后续投入方向。
3. **最紧迫的体验与工程短板**：优先打通个人 BYOK 工作流限制与 Desktop ↔ Web 双向同步，消除“功能已存在但当前账号/当前端用不了”的割裂感；同时治理前端动态分包加载韧性与纯文档触发全量发布的 CI 成本。
