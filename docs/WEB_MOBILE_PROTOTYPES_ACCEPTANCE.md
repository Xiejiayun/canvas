# Web / Mobile 原型实施验收

> 历史验收记录：下文列出的本地 output 附件未提交到仓库，干净检出中不可用。
> 路径仅保留作为原验收的溯源信息，不是可下载附件，也不证明当前版本已通过。
> 当前复现入口见 [验证说明](WEB_MOBILE_PROTOTYPES.md#reproduce-verification)，
> 新证据的保存方式见 [证据管理](EVIDENCE.md)。

验收日期：2026-09-13。已完成用户批准的 Web / Mobile 浏览器原型方案，覆盖生成合约、编辑、预览、交互、导出和设计检查。结论限于本文列出的实现与验证范围；完整 WCAG 符合性、A26 Ready、真实模型生成质量和原生 App 不在已验证结论中。

以下初次验收记录对应原型实现提交 `5e791ed` 的源码；创建 PR 时与 main 的集成验证另记于文末。初次编辑器证据已从 `editor/` 原样归档到 `editor-before-main/`，读取归档 JSON 中的截图路径时使用这一目录映射。

## 交付位置与版本

| 项目 | 实际值 |
| --- | --- |
| Worktree | `C:\workspace\canvas-web-mobile-prototypes` |
| 分支 | `user/jiaxie/web-mobile-prototypes` |
| 开始实施时拉取的 main 基线 | `7e69b92445a836c9fe405889abe594b90ff70aff` |
| 验收时提交状态 | 实现保留在此 worktree，当时尚未 commit、push 或合并；后续提交与 PR 状态以 Git 记录为准 |
| 本地预览 | `http://127.0.0.1:5187/`，需对应开发服务器运行 |
| 设计与计划 | [已批准设计](superpowers/specs/2026-09-13-web-mobile-prototypes-design.md)、[实施计划](superpowers/plans/2026-09-13-web-mobile-prototypes.md) |
| 使用说明 | [Web / Mobile prototypes](WEB_MOBILE_PROTOTYPES.md) |

开始时使用 `git pull --ff-only origin main` 同步基线并建立独立 worktree；原工作目录内的其他任务不属于本次修改。开发期间其他任务继续推进了远端 main，因此此处的基线表示本任务实际采用的版本，不表示交付时的最新远端提交。未进行额外 rebase。

验收时实现尚未提交，因此当时的 Git HEAD 不能单独标识已验证源码。两套浏览器证据均记录逐文件 SHA-256、运行前后的源码摘要、实际视口和截图。最终核对见 completion-audit.json (historical local path: `output/web-mobile-prototypes/completion-audit.json`)。证据目录被 Git 忽略，保留在本地 worktree；分享分支时需另外交付这些证据。

## 需求到验证的对应关系

| 需求 / 阶段 | 已交付行为 | 验证与结论 |
| --- | --- | --- |
| 规范控制整体流程 | 需求原文、受众、主要任务、假设、视觉方向、平台、设计变量与必需流程随原型保留；生成、检查、有限修复复用既有调用链 | 设计说明列出官方来源和规则边界；provider、context、quality 测试通过 |
| 第一批：呈现与导航 | 文本样式正确传到画布、Preview 与导出；按钮和输入采用原生控件；导航、返回与焦点恢复可操作 | 编辑器、独立 HTML、sandbox、React 实际浏览器验证通过 |
| 第二批：最小体验合约 | schema v1 增加可选 `experience.version = 1`、标签、输入属性、声明式操作、条件显示与页面状态；引用、归属和无环结构受验证 | Artifact 33 项测试通过；客户端序列化、保存/重启和旧文档兼容均有回归证据 |
| 第二批：完整任务与恢复 | 原生表单控件与本地跨页校验、无效字段定位、提交中、失败与重试；返回保留输入；过滤清除不清空任务备注 | 预约流程及工作事项三条独立流程通过完整操作验证，第二/第三任务结果与字段不串用 |
| 第三批：真正响应式 | 根据节点树进行流式布局、换行和内容增高；固定画板保留坐标以及明确的 fit/actual-size | 32 个参考页面分别在 320、390、1440、1920 CSS px 检查 DOM 与截图；200% 文本、横屏和缩短视口检查通过 |
| 第三批：设计系统接通 | 实际 project-scoped PostgreSQL revision 查询提供有界 token 投影；原型保存所用 revision 和解析值；无资源时明确使用本地变量 | PC08 实际数据库查询与项目隔离通过；不存在第二份 canonical store |
| 生成与局部编辑 | OpenAI-compatible 和 Copilot 共用 strict schema、设计 recipe、验证及最多两轮修复；局部编辑保留体验字段 | 两个 provider、semantic edit 和 schema 静态兼容检查通过；未进行真实模型推理 |
| 编辑与审查入口 | 首页两种情景各含 Web/Mobile；Design review 展示 brief、流程、变量与问题；支持字段、标签、文本和样式编辑 | 实际编辑器 12 项通过；文字/标签编辑后 Preview 和下载 HTML 重新打开一致 |
| 旧客户端与持久化 | Draft save/Keep 的 `uiExperienceVersion: 1` 标记保护扩展字段；旧客户端不能静默抹掉新语义；只修改位置的旧调用仍兼容 | 服务端与客户端回归通过；带标签/样式但无 experience 的旧画板也受保护 |
| 导出与交付 | Preview、HTML、React 复用一个浏览器运行时；React ZIP 可独立安装构建；图片/PDF 使用无脚本打印渲染 | 四份 React ZIP 实际解压、离线安装、构建并执行流程；四份 PNG 和四份 PDF 生成及打印/交互节点布局比对通过 |
| 隔离与真实状态 | 声明式本地模拟不执行任意生成脚本；保留 CSP 和 sandbox；浏览器本地样例显示 LOCAL；Preview Escape 消息检查来源 | sandbox 与输入安全回归通过；编辑器网络检查无模型或业务写请求、无外部资源请求、无运行时错误 |

生成器每页节点上限由 18 调整为 64，依据是参考 Web 工作队列实际需要 46 个节点。响应式内容高度允许到 8,000 authored pixels，默认设备视口独立保存；固定画板限制保留。原始需求继续支持既有 API 的 20,000 字符、prototypeId 的 320 字符；派生引用最大 512 字符。

PNG/PDF 沿用现有导出预算：最多 12 页，authored width 240–4,032、height 240–4,096 pixels，实际渲染后每页每个维度不超过 4,096 pixels，并受总像素与 HTML 体积限制。超过这些预算的长页面应使用 HTML/React；本次没有扩大图片/PDF 预算。约束位于 [ui-deliverable.ts](../packages/product-runtime/src/ui-deliverable.ts) 与 [browser renderer](../apps/browser-runner/src/ui-renderer.ts)。

## 初次验收测试结果

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm verify` | exit 0；lint、typecheck、test、build 全部通过；Node 1,072 + Vitest 477 = **1,549 项测试** | 审计摘要 (historical local path: `output/web-mobile-prototypes/verify-audit.json`)、完整日志 (historical local path: `output/web-mobile-prototypes/pnpm-verify.log`) |
| 独立预览 / 导出矩阵 | **182/182 通过**；246 张截图；Chrome `149.0.7827.55` | evidence.json (historical local path: `output/web-mobile-prototypes/evidence.json`) |
| 实际编辑器矩阵 | **12/12 通过**；27 张独立截图；首页四种入口在 1440/390 宽度、编辑、真实 iframe、Escape 焦点恢复、HTML 下载重开 | 归档 editor/evidence.json (historical local path: `output/web-mobile-prototypes/editor-before-main/evidence.json`) |
| PostgreSQL store | 182 个不同用例均有通过证据，来自完整初跑与失败用例修复后的定向重跑；详见下文 | PostgreSQL 审计 (historical local path: `output/web-mobile-prototypes/postgres-validation-audit.json`) |
| PostgreSQL runtime | 全套 **8/8 通过**；最终 6/10 页参考样例另外完成 **1/1** 认证创建、修改、重启回读复测 | runtime 日志 (historical local path: `output/web-mobile-prototypes/pnpm-runtime-postgres.log`)、最终参考样例日志 (historical local path: `output/web-mobile-prototypes/postgres-reference-final.log`) |
| Structured Outputs | 27 个封闭对象、166 个属性、7 层对象/数组嵌套；全部字段 required，可选值 nullable；文档限制静态检查通过 | schema-compatibility.json (historical local path: `output/web-mobile-prototypes/schema-compatibility.json`) |

最终 `pnpm verify` 于 `2026-09-13T12:08:05.503Z` 完成，其日志 SHA-256 为 `28e0eb07dccce62f87e48e9fd864e97c5316ce7aa5c2641a926df512b74fd2d4`。该完整运行包含最终生产代码。之后仅整理验收文档和浏览器测试截图命名；未改变生产行为。

独立浏览器最终运行时间为 `12:17:50.600Z–12:21:01.178Z`，源码摘要为 `907a5f0abfc6bf6d71a2a590dcf528776d1204d31060c07a33feedf757fe5e9a`。编辑器最终运行时间为 `12:15:18.097Z–12:15:48.906Z`，源码摘要为 `7ac0847912be4e7d63f6da06af07a4287f95a9cdeef18aaeda829a03a8050913`。两套源码清单、273 张独立截图、HTML/React 产物与测试日志均在完成审计中逐一核对，未发现磁盘内容与证据哈希不一致。早期截图文件名碰撞已经在测试脚本中修复，最终两套矩阵重新运行通过。

### PostgreSQL 结果的准确口径

原始 `pnpm test:postgres` **exit 1**：store 182 项中通过 179 项，3 项旧断言仍要求 migration 32，但本任务 main 基线已包含 migration 33。修复的是测试断言，未改变生产迁移逻辑：AL06 比较回滚前后的完整 ledger；fresh migration 和并发迁移断言覆盖实际 v33 表与 sequence。

这 3 项随后在真实 PostgreSQL 中分别通过，PC08 设计资源查询亦完成重测。完整 store 初跑之后其生产代码没有改变，所以 182 个不同用例均有通过记录；**没有把整条 `pnpm test:postgres` 重新运行到 exit 0**。runtime 阶段单独完整运行到 exit 0，最终参考样例变更后又执行了保存/重启回读测试。

测试使用已有 Docker 中的 `postgres:16.14-alpine3.24` 临时 Testcontainers 数据库，没有操作用户应用数据库。已有 runtime composition 只持有一个 board read model，混用不同配置 board 的历史事件可导致 relay projection 拒绝；本次没有修改 outbox 设计，新增参考样例测试使用隔离数据库。

## 原型与浏览器验收范围

服务预约在 Web 和 Mobile 各有 6 页，覆盖发现服务、详情、日期/时段、联系信息、结果和无可用时段。工作事项在每端各有 10 页，覆盖工作队列与三项任务各自的详情、操作和结果：发布清单、可访问性检查、支持交接。

浏览器矩阵执行下列检查，而不只拍摄成功页：

- Preview、导出 HTML、allow-scripts sandbox 和真正构建后的 React 中完成任务，验证无效输入、提交中、失败、重试及成功。
- 三个工作事项分别产生对应结果，独立保存备注与字段；搜索/状态过滤后返回仍保留条件，清除过滤保留表单内容。
- 页面以 320、390、1440、1920 CSS px 宽度检查可见内容、真实边界、裁切、目标尺寸、标签与适用的计算对比度；另检 200% 文本、横屏、缩短视口、安全区域和键盘操作。
- 编辑器四种首页入口无需模型即可打开，Design review 可查看，真实 iframe Preview 可用 Escape 关闭并恢复焦点。编辑后的标题和字段标签在下载 HTML 重开后仍保留。
- 四份 React ZIP 从新目录解压，以 `pnpm --ignore-workspace install --offline --frozen-lockfile` 安装，再 `pnpm build` 并通过浏览器执行；没有依赖 Canvas workspace 才能运行的导出代码。
- PNG/PDF 实际渲染并检查文件特征及节点几何，与同一版本交互页面核对。打印导出保留视觉，不携带可执行交互脚本。

### 视觉复核与修复记录

主执行者与独立 agent 对当前渲染截图进行了视觉复核，并结合 DOM/交互证据修复了具体问题：

| 问题 | 最终行为 / 证据 |
| --- | --- |
| 工作事项共用错误的详情或结果 | 三张卡各有独立动作与页面；最终 React 结果显示正确的 accessibility review 和 `Support owner: Mina Chen` |
| 窄屏放大文字时 review 下拉框越界 | 320 宽、200% 文本时工具栏换行且控件保留在视口内 |
| 编辑器输入与按钮呈现混淆、字号丢失 | 使用对应控件表现并保留 typography；字段标签的编辑与导出一致 |
| 浅色主题审查面板对比不足 | 复核并调整相关前景/背景，实际面板截图可读 |
| Preview 弹窗位置与键盘退出 | 对齐视口，使用原生 dialog；iframe Escape 关闭并恢复原按钮焦点 |
| 本地示例被标为 SAVED | 显示 LOCAL，并提供下载以保留独立 HTML |

代表性截图：Web 工作队列 (historical local path: `output/web-mobile-prototypes/screenshots/work-items-web-react-export-entry-1440x900.png`)、Mobile 预约 Preview (historical local path: `output/web-mobile-prototypes/editor-before-main/Service-booking-Mobile-390-preview.png`)、Web 支持交接结果 (historical local path: `output/web-mobile-prototypes/screenshots/work-items-web-react-export-handoff-submitted-1440x900.png`)。这是 agent 视觉复核和已执行规则的无阻断结论，不代表用户评审、辅助技术人工评测或真实用户研究已完成。

## 可直接使用的产物

从首页 **Service booking** / **Work items** 的 Web 或 Mobile 入口打开示例；使用 **Design review** 查看设计约束，**Preview** 操作任务，**Download interactive HTML** 下载当前编辑版本。启动命令和重现命令见 [使用说明](WEB_MOBILE_PROTOTYPES.md)。

| 情景 | HTML | React ZIP | 图片 / PDF |
| --- | --- | --- | --- |
| 预约 Web | 打开 (historical local path: `output/web-mobile-prototypes/artifacts/booking-web-export.html`) | 下载 (historical local path: `output/web-mobile-prototypes/artifacts/booking-web-react.zip`) | PNG (historical local path: `output/web-mobile-prototypes/artifacts/booking-web.png`) / PDF (historical local path: `output/web-mobile-prototypes/artifacts/booking-web.pdf`) |
| 预约 Mobile | 打开 (historical local path: `output/web-mobile-prototypes/artifacts/booking-mobile-export.html`) | 下载 (historical local path: `output/web-mobile-prototypes/artifacts/booking-mobile-react.zip`) | PNG (historical local path: `output/web-mobile-prototypes/artifacts/booking-mobile.png`) / PDF (historical local path: `output/web-mobile-prototypes/artifacts/booking-mobile.pdf`) |
| 工作事项 Web | 打开 (historical local path: `output/web-mobile-prototypes/artifacts/work-items-web-export.html`) | 下载 (historical local path: `output/web-mobile-prototypes/artifacts/work-items-web-react.zip`) | PNG (historical local path: `output/web-mobile-prototypes/artifacts/work-items-web.png`) / PDF (historical local path: `output/web-mobile-prototypes/artifacts/work-items-web.pdf`) |
| 工作事项 Mobile | 打开 (historical local path: `output/web-mobile-prototypes/artifacts/work-items-mobile-export.html`) | 下载 (historical local path: `output/web-mobile-prototypes/artifacts/work-items-mobile-react.zip`) | PNG (historical local path: `output/web-mobile-prototypes/artifacts/work-items-mobile.png`) / PDF (historical local path: `output/web-mobile-prototypes/artifacts/work-items-mobile.pdf`) |

实际编辑后下载的预约 HTML (historical local path: `output/web-mobile-prototypes/editor-before-main/edited-service-booking.html`) 包含测试编辑后的标题与标签。正式生成仍使用用户配置的模型；显式 `referenceScenario: "booking" | "work-items"` 可通过已有认证与持久化路径创建参考原型，不调用模型。

## 规范与结论边界

采用 WCAG 2.2 AA 作为 Web 检查基线，ARIA APG 约束键盘和焦点，Apple HIG 与 Android/Material 约束相应平台设计，GOV.UK 方法组织任务与风险验证。来源和 2026-09-13 核验记录在设计文档中。WCAG AA 的目标尺寸规则为 24 CSS px 并有例外；本项目移动 Web 目标为 44 CSS px，不能等同于 Apple pt 或 Android dp。

- Mobile 交付目标是 **mobile-web 浏览器原型**；没有 iOS/Android 安装包、原生设备或软键盘实机验证。缩短浏览器视口只是模拟占位影响。
- 没有执行真实 OpenAI/Copilot 推理。已验证调用合约、模拟响应、解析、质量门槛、修复和语义编辑；不能以参考样例代表任意用户需求的模型生成质量。
- strict response 的约 13,200–20,307 tokens 是 JSON 字符数除以四的估算，非 tokenizer 或实际费用。Canvas 没有新增输出 token 上限，服务/模型自身上限仍适用。见 体积测量 (historical local path: `output/web-mobile-prototypes/generation-response-bounds.json`)。
- 200% 文本由 root font 放大模拟；320 CSS px 是 1280 px 在 400% zoom 下的等效重排宽度，未操作浏览器原生缩放菜单。计算对比度覆盖示例的实色样式。
- 加载/空/错误情景页通过审查工具显式选择；真实表单控件执行本地 pending/error/success。暂停 450 ms 本地计时器仅用于拍摄提交中状态，之后恢复并验证失败与重试。
- 已检查的标签、焦点、键盘、重排和对比度不等于完整 WCAG 2.2 AA 认证；屏幕阅读器、真实用户研究、人工产品验收和 A26 Ready 另行评估。
- 本地模拟不会创建真实预约、发送邮件或执行业务系统写入；未解析的图片资源明确呈现为占位内容。

以上未验证项目均保留为明确边界，没有算入通过数。本次浏览器原型实施的五项计划任务已获得对应证据，没有遗留的已知范围内阻断项。

## 创建 PR 时与 main 的集成验证

用户随后要求创建目标为 `main` 的 PR。原型实现提交为 `5e791ed`，并合入 main `1a745ea` 的 Copilot planning/search 更新。客户端请求适配、服务端创建流程和 Copilot 测试的三处冲突已解决，同时保留参考原型、体验语义、计划/搜索、进度回传与取消行为。

集成后的完整 `pnpm verify` exit 0：lint、typecheck、1,584 项测试（Node 1,083 + Vitest 501）与全部构建通过。日志为 pr-pnpm-verify.log (historical local path: `output/web-mobile-prototypes/pr-pnpm-verify.log`)，SHA-256 为 `bb120bd5e2604dd22758c7f5d416c06a59adf2cd4ee3bae473760c42691d665b`。另有 83 项 runtime 定向回归及 真实 PostgreSQL 参考创建/编辑/重启复验 (historical local path: `output/web-mobile-prototypes/merge-main-reference-postgres.log`) 1/1 通过。

独立预览/导出矩阵记录的 16 个源码文件与集成后源码全部一致，因此保留 182/182 的结果。实际编辑器矩阵针对集成后的客户端重新执行，12/12 通过，27 张独立截图，源码摘要为 `3cc599570df22f352ca01be2ac8e19b39e4bf4f66487764cc2ea7b10d9061967`；结果记录在 当前 editor/evidence.json (historical local path: `output/web-mobile-prototypes/editor/evidence.json`)。初次验收的 37 个编辑器证据文件完整保留在 `editor-before-main/`，没有覆盖历史证据。
