# React Flow 原生内容集成记录

更新：2026-10-30。核心实现提交为 `98d3789`，后续修正及交付状态见 [PR #50](https://github.com/Xiejiayun/canvas/pull/50)。

以下阶段记录保留各轮验证时的状态。最终整库检查、合入与生产发布分别以 PR 记录和绑定确切提交的回执为准；
定向测试或阶段通过不代表最终整库门禁或发布已通过。

目标为 [统一画布设计](REACT_FLOW_ARTIFACT_HOST.zh-CN.md) 与
[Poster / Scene 整合方案](SCENE_POSTER_INTEGRATION.zh-CN.md) 的完整工程实现。
原交互示意不作为产品能力或上线验收证据。

用户进一步确认 [多资源、多版本工作台](RESOURCE_WORKBENCH.zh-CN.md) 方向：
可插拔文档类型、统一项目资源库，以及同一资源的多个不可变版本同时展示。
保存默认只更新目标 placement；原按 artifactId 更新所有实例的路径已改为显式 placement 目标。

## 基线与范围

- Canvas 实现基线：`94952ee`，版本 `1.1.8`。设计调研时的 `3c03350`
  已被更新；实现以当前保留的 API 为准，不恢复已经清理的旧包装包。
- Poster 核心固定来源：`8627c60533f3f093eb3e5f4409a0fa9f902db9ac`。
  不纳入源工作树中未提交的 M7 改动。
- Scene 核心固定来源：`a01b663a4083b8d2de67855de0c3e7cfb3182dc7`。
- 用户已授权阶段验证后合入 main；完整功能通过最终 E2E 和发布检查后部署生产。
- 两个源仓库保持只读；来源、适配差异、字体、WASM 和素材许可随包保留。

## 交付阶段

| 阶段 | 交付内容 | 阶段验证记录 |
| --- | --- | --- |
| 1 | 原生核心、统一契约、注册表、兼容性与能力门禁 | 已提交 `02d8c4e`；完整门禁在 E2E 启动处失败；集成树已修复脚本 ESM 作用域，尚未合入 |
| 2 | 统一 ArtifactNode、placement 身份、App / Diagram 迁移 | 已实现；资源库 Place / Fork / Pin / Remove 与历史面板已通过浏览器验证 |
| 3 | 原位编辑宿主、会话、输入和视口恢复 | 单一激活编辑器、IndexedDB / Desktop ZIP 草稿、冲突保留与真实 App 重启链已验证 |
| 4 | 原子版本 / Board pin / 资源持久化、幂等、撤销、Desktop 资源库 | Web 真实 PostgreSQL 与 Electron 离线保存、退出、完整进程重启均通过 |
| 5 | Poster 编辑、资源、原生导入导出完整闭环 | 编译包、字体 / WASM / 中文与编辑器全部导出通过；真实 App 页面修改保存通过 |
| 6 | Scene 编辑、GLB、材质 / 灯光 / 视角与导出完整闭环 | 真实 App 上传 GLB、保存、独立版本、运行时重启通过；20 轮开关后 WebGL 上下文均已释放 |
| 7 | AI 候选、实际写集、Scene → Poster 固定来源引用 | 真实模型 HTTP fixture → 候选 → Apply / Undo / Redo / 重启通过；Web / Desktop 转换已验证，竞态回归通过 |
| 8 | Workflow / SDK / 分享、性能、最终 E2E 与生产验证 | 服务端导出与 Workflow 已实现，真实 renderer / PG 与 8 格式导出 E2E 通过；100卡性能已测，最终整库门禁与发布未完成 |

## 当前基础决策

`@societas/editable-artifact-contracts` 组合既有四种文档和 Poster / Scene，
不放宽旧 `validatePrototypeArtifactDocument` 的写入契约。两种新文档仍使用
`prototypeId` 作为存储边界字段，以保留版本链身份；宿主区分 placement、artifact
和 revision。未知 kind / 未来 schema 保存原始 JSON 并只读，不进入可写文档联合。

`ArtifactResourceRef` 位于既有 `blob-store-contracts` 包，仅含类型标记、原始
字节 SHA-256、媒体类型和长度。引用不授予读取权限；宿主仍须验证项目、版本清单
和实际字节。新内容不保存 SBlob 对象、下载 URL 或令牌。

Poster 的原领域源码通过正式构建的 JS / 声明边界被消费，沿用上游 strict
编译配置；新增 Canvas facade 另按 Canvas 的 strict / noUncheckedIndexedAccess
检查。构建、根 typecheck / test / dev 必须显式准备构建产物；仅有 manifest 的 Docker
依赖缓存阶段不能依赖源文件生命周期脚本。根与包安装期 `prepare` 已移除，改用显式构建入口。
Product 在部署前重新同步已编译的 workspace 包，避免 injected 副本仍缺少 dist。
根 workspace 对 `build` 启用 pnpm 的 injected dependency 同步，保证编译产物到达消费者。
真实 `.pnpm` 注入副本验证了该配置：仅执行 `artifacts:prepare`，无需再次安装，
六个 JS / 声明产物与源码构建输出摘要一致；消费者 ESM 测试与类型检查通过。
两个提取包以精确 `.gitattributes` 规则保留有来源记录的文件字节；独立 Git clone
已验证 `core.autocrlf=true/input/false` 均不改变受保护字节或放宽原始哈希检查。
上游许可证和少量原始源码自带的空白保留原样；暂存差异的空白诊断仅限受保护来源文件，
不通过改写这些文件使来源摘要失效。

兼容预检必须读取服务端完整 Board，不使用会过滤未知类型的 UI / Diagram 投影。
HTTP 声明只证明客户端自报支持的版本，不能替代权限验证。启用新类型写入之前，
还须在锁定 Board 的事务内重新检查能力并覆盖保存、生成提交、候选 Apply、
Keep / Discard / Restore、目标画布删除及影响多个画布的 Context 更新。
仅 HTTP / handler 预检不构成并发一致性保证。

## 验证记录

基础阶段检查记录：资源契约 10 项、统一文档契约 8 项通过。
Scene 经评审修复后 115 项通过。Poster 的 ESLint、typecheck/build 和 579 项测试通过，
来源校验覆盖 230 个文件，14 处兼容调整均有可重放记录。
基础提交的能力门禁定向测试 runtime 47 项、HTTP app 279 项通过。
后续工作树已对显式 placement 保存、旧协议写入和历史补偿增加事务锁内重查。
基础提交仍关闭原生写入；集成工作树已新增独立原生入口与资源证明，旧四类写协议仍保持封闭。
既有本地 CI / release / Linux verifier 编排测试 102 项通过。
三个独立、无旧产物的 workspace 子集已复现 Docker 安装/构建/deploy 顺序并通过，
Product 的实际部署目录含 Poster JS、声明、WASM、字体，部署入口导入检查通过。
这是 Windows / Node 24.19 的构建证据，尚未执行 Alpine/Linux 镜像构建。
仓库 ESLint 与文档链接检查（177 条、65 文件）通过。
该阶段尚未完成仓库完整门禁、全部产品浏览器 E2E 或生产部署；后续 E2E 与性能证据见下方。

后续阶段的定向证据（历史记录；相关实现已包含在 `98d3789`，不等同于完整 CI 证据）：

- 前端身份与保存回归 40 文件 / 394 项通过；真实 Chromium 验证重复内部节点 ID
  不串选区，同一 HTML 资源三处摆放只保存目标卡片；产品类型检查通过。
- placement 契约 10 项、runtime 51 项、真实 PostgreSQL placement / artifact
  10 项及 runtime 2 项通过；历史版本 fork、head / placement CAS、重试幂等与跨 Board
  删除保护已有真实事务验证。
- Board 操作 71 项、BoardService 17 项、lineage store 10 项、projection 11 项通过；
  历史 / lineage PostgreSQL 18 项和 runtime 重启链路 1 项通过。
  create → undo → restart → redo → undo 保留资源与版本，HTTP app 287 项通过。
- Poster 编辑器已有 293 项基础测试及新增离线图片草稿回归通过；真实 Chromium
  验证中文 / IME、多页编辑、保存重开、草稿恢复、字体和图片，并导出 `.poster`、
  PNG、JPEG、SVG 与六页 PDF。其独立 fixture 不构成产品编辑器宿主已集成的证据。
- 项目资源库 API 已支持无 placement 资源发现、版本游标和可访问 Board 的引用摘要；
  当时真实 PostgreSQL 与前端联调仍在收尾；后续完成情况见下方集成实现记录。

完整门禁首次遇到 Node 26 不支持既有测试开关，已保留失败记录并使用 Node 24.19。
第二次遇到浏览器 load 超时，保留失败日志后重新完整执行；第三次已通过全部
738 项 Product 测试、86 项 Desktop 测试、生产构建、持久化 PG 192 项、runtime PG 27 项
及 renderer hosted-report。最后 E2E 启动遇到 ESM-only 依赖从 CommonJS 加载的问题。
失败 receipt 保留为 `output/local-ci/receipt-native-esm-failed.json`；集成树新增
`scripts/package.json` 明确 ESM 并调整两个脚本的目录定位，既有 Canvas sessions E2E 已通过。
尚未有本次基础提交的完整通过 receipt，不能用定向通过替代整个门禁。

集成实现的定向证据（2026-10-30；不代替最终整库门禁）：

- 旧版 artifact / placement 真实 PostgreSQL 17 项通过；原生 create / save / keepPrevious /
  fork / restore / admission / replay / rollback / concurrency（NAM01–03）3 项通过。
  Board history 7 项加原生 NAM04 共 8 项通过，撤销保留不可变版本与资源。
- 原生 runtime、resource、library、legacy placement 的真实 PostgreSQL 4 项通过；
  包括成员分享固定 pin、viewer 只读、资源证明范围、撤销分享与移除成员后的拒绝。
  `/api/v1` 与浏览器路由保持同一请求体上限和二进制响应，HTTP app 299 项通过。
- Poster editor 16 suites / 298 项、Scene editor 4 suites / 42 项通过；
  两者均使用实际 compiled dist 完成独立浏览器 smoke。Poster 包括六页 PDF，
  Scene 包括真实 WebGL / GLB 草稿恢复。独立 fixture 仍不等于 Product E2E。
- Desktop 112 项、类型检查、lint、main / preload build 通过；SQLite 关闭后重开能
  恢复真实 GLB 草稿并提交不可变版本。含原生资源的快照不会被旧云同步路径误标为已同步。
  Electron renderer → preload → main、打包 WASM、上传字体、离线 GLB 草稿、正式保存、
  两次完整进程重启，以及 Scene → Poster 固定来源 / PNG 持久化均通过。
- TS SDK 6 项、Python SDK 5 项、MCP 15 项与相应类型 / 构建检查通过；MCP 共 24 tools。
  新增资源目录、版本读取、显式 mutation 和 Board history；后续 P4 新增了服务端
  Poster / Scene 导出，证据及边界见下方。
- Node 字体准入复用真实 HarfBuzz / WOFF2 模块，固定摘要检查，逐次释放用户字体和原生内存；
  实际上传字体 round-trip、伪造字体元数据拒绝与失败后再次准入通过。
- Workflow `native-edit` 固定 Board / placement / artifact / revision；允许保存未配置草稿，
  执行前要求目标和指令，支持 document / page / selection。工作流包 27 项通过，
  真实浏览器目标配置通过；后端候选和 executor 已通过真实 PostgreSQL，包括跨 Board 目标、
  提交回包丢失后只执行一次模型调用 / 版本、过期租约及取消竞态回滚。

- 真实 App → HTTP → PostgreSQL 原生 E2E 已验证双 placement 独立版本、保存并保留旧版、
  精确 GLB 字节、浏览器 ZIP 草稿恢复、服务器重启、历史只读 / Fork 和全局 Undo / Redo。
  新增 Scene → Poster、真实 loopback 模型 HTTP → 候选 Preview / Apply，以及 TS SDK
  读取版本 / PNG；该轮扩展脚本完整通过。后续服务端导出链也已通过真实 HTTP E2E。
  身份和模型响应为受控 fixture；没有模拟产品 API、版本事务或素材存储，不代表 live OAuth / 模型推理通过。
- NAM01–05 原生事务五项通过，新增来源真实性准入：相机、视角、source contentHash、
  PNG 尺寸 / 摘要须匹配；拒绝跨项目来源且没有部分写入。来源 head 更新及移除卡片不改变旧海报。
  记录的是客户端渲染来源，不是服务端对 PNG 像素的证明。
- 前端 50 文件 / 444 项和 Host 浏览器验证通过；固定 revision PNG 缓存按用户 / 项目隔离，
  共享同版本预览并暂停后台渲染以让激活编辑器使用 GPU。Web 缓存文案不宣称完整离线工作区。
- Chromium 实测 20 轮 Scene 打开 / 绘制 / 关闭后活动 WebGL context 每次为零，
  540×850 编辑保存后只读重开通过。Firefox Windows 二进制启动因系统 side-by-side
  配置失败，尚未进入页面，不能据此宣称 Firefox 兼容通过。

P4 服务端原生导出已接入：固定 revision、资源清单与参数摘要，持久任务、租约与权限重查，
受控 browser renderer、Node 原生包导出、认证下载，以及 Web / Workflow / TS 与 Python SDK。
契约 22 项、协议 10 项、Workflow 28 项、TS SDK 7 项和 Python SDK 6 项通过。
原生导出真实 PostgreSQL 生命周期与 Workflow Edit → Review → Export 通过；六种浏览器格式
在实际编译服务中带上传字体与 GLB 通过。Linux sandbox 仍须由 packaged gate 验证。
根 E2E 已通过 8 种格式、历史固定版本、SDK、Web 下载及进程重启；实际导出图像已目检。
该轮发现并修复缺失的 HTTP 路由注册；HTTP app 314 项通过。独立审查修复 Workflow
默认视角、Poster 固定页尺寸校验以及 Workflow 取消后的后台任务发布边界。

Web 导出恢复新增按账号 / 项目 / 资源 / revision 隔离的有限期回执，刷新、关闭重开、
StrictMode 与账号切换共 9 项定向测试通过；存储拒绝可见报错，404 须显式按原幂等键重试。
真实 App → HTTP → PostgreSQL → Runner E2E 再次完整通过，刷新后找回同一个导出任务和
下载地址，服务进程重启后保持任务与下载。整库 lint、递归 typecheck、CI 编排 144 项及
文档链接检查通过；后续发布恢复策略新增测试 40 项通过，尚不构成干净提交的完整 CI receipt。
重启后的新浏览器上下文还验证了当前 Scene、历史 Scene 与 Poster 的实际固定版本 PNG
完成加载，非激活卡片没有保留 canvas；截图在对应位图加载后采集。

Linux 实际镜像诊断发现 Chromium 无法启用所需 sandbox；Firefox headless 无法创建
WebGL2。使用镜像既有 Xvfb、headed Firefox 和 Mesa llvmpipe 的隔离探针已成功加载
固定 HTTPS ESM / WASM 并读回预期像素，保持 content sandbox level 6。正式 Firefox
native 引擎已通过六种视觉格式、上传字体 / GLB、有序 PDF、跨进程及双并发 PNG 摘要、
启动取消和 Firefox / Xvfb 进程清理。Firefox 的非图像 `deBG` 调试块含进程相关数据，
输出层仅删除该块，保留 IHDR、IDAT、色彩信息及其原字节；逐像素比较已确认图像一致。
这些诊断使用既有镜像内的编译产物，不代替新镜像发布验证。
该 ACR worker 内核 5.4 没有 `Seccomp_filters`，不构成完整沙箱门禁通过；正式发布仍须
在兼容内核的 Linux 环境对最终镜像执行完整检查。目前没有已确认可用的 Docker 验证环境，
现有 VM 的安装方案仅已准备，未执行；用户暂不授权修改该验证机。

100 卡混合 Canvas 本机采样：25 App iframe / 25 Diagram / 25 Poster / 25 Scene，
缩放后虚拟化为 42 卡；卡片态 0 canvas / 0 WebGL，50张 PNG。全100卡处于视口的三次
平移约 51.70–52.83 RAF fps，p95/p99 33.4ms，拖动约59.52 fps、p95/p99 16.8ms。
平移仍有 long task；不宣称稳定60 fps。使用真实 InfiniteCanvas 和受控预热预览，
不代表完整 Shell 冷启动、物理移动设备或跨机器性能。

## 持久化历史的实现边界

新端口为 `GET /api/projects/:projectId/board-history?boardId=...` 与
`POST /api/projects/:projectId/board-history/undo|redo?boardId=...`。
请求含业务幂等键、原事务 ID 与预期最新补偿事务 ID；服务端从持久快照计算逆操作，
不接受客户端提供的逆操作。列表仅返回当前操作者自己的原始事务，每页 50 条。
实际执行仍重新验证权限、完整 Board 能力、placement 冲突与涉及的资源。

撤销只改变 Board 实例的布局或 pin，不回退资源 head、不删除不可变 revision。
移除保存元素墓碑版本；恢复需匹配墓碑并递增元素版本，保留原作者与树顺序。
无墓碑的旧删除记录可能不可恢复；`setBoardContext` 与任意可选字段的逆操作
尚不属于支持范围，不能把有限历史能力称为通用 JSON 撤销。

PostgreSQL migration 39 保存资源 fork 来源，migration 40 允许同一原事务保留多轮
undo / redo 补偿角色，41 增加原生资源 / 草稿清单，42 接入 Poster / Scene 版本类型，
43 增加持久化原生导出任务。
修改通过新增迁移完成，不改写已发布迁移。
旧二进制不理解 `restoreElements` / `redo` 与重复补偿；关闭新写入口可以保留读取，
回退旧应用不能充当数据库恢复方案。

合入与发布前遵循 [本地 CI](LOCAL_CI.md) 与 [本地发布](LOCAL_RELEASE.md)：
干净已提交 HEAD 的 `ci:local` 和 `ci:verify` 生成完整证据，merge 或任何源码变更
后重新运行。新 Artifact E2E 须接入根 `test:e2e`，不能只在单独脚本中通过。

## 发布事实与尚待核对项

以下是当时的发布记录：`94952ee` 阶段曾停用 GitHub 应用 CI 与既有应用发布工作流，
采用显式 `local_release plan / build / deploy`。这不是当前的触发规则。
按[当前发布流程](../README.md#release-flow)，合入 `main` 可能触发自动部署；
准备本地发布前应先核对该提交的工作流和线上版本。

只读检查时生产版本为 `1.1.7`，健康和就绪检查正常；当前两张镜像 tag 对应
`eae0e086e81e72c63b7822231c46427c69796cfa`。该 SHA 暂未在本地 / GitHub 仓库
解析成功。已从不可变生产镜像提取376文件并核对全部摘要；其中314个包源码统一换行后
唯一匹配祖先提交 `3c03350605af17fb89255c72f05075c55c05db43`。旧159个显式服务端路由
全部保留，生产实际bundle中的迁移1–38与当前checksum一致。App完整源码与原构建SHA仍
未证实，不把子集匹配等同于找回原提交。原镜像digest作为恢复工件保留。

生产数据库实际为 Supabase session pooler / PostgreSQL17.6。已完成只读一致快照备份，
范围为canvas schema，备份未剥离owner/ACL；在独立loopback PostgreSQL17恢复时
略去owner/ACL，因此不宣称已验证生产角色与授权恢复。
85张表逐表行数与内容SHA256全部一致，克隆库迁移38→43通过，原数据摘要与旧迁移保持。
演练未启动应用worker或外部provider，生产没有写入。证据保存在ignored output的
`production-recovery/2026-10-30T08-08-33-134Z/report.json`。此时点备份不代替上线窗口
的新备份，也不包含Supabase管理的auth等其他schema；数据库恢复需停写并按应用schema恢复。

现有generation drain仅暂停交互式生成，普通保存和后台任务仍可能写入。正式数据库恢复前
必须停止全部应用写入、确认角色/跨schema依赖和恢复权限，不能把generation drain当作
数据库停写证明；生产维护切换与恢复步骤须在发布窗口前完成核对。

本次发布使用新增的默认 `manual-data-recovery` 策略，随计划和镜像证据绑定。
尝试 template PATCH 后出现任何失败均保留现场、记录 `manual-recovery-required`，
不自动换回不理解新数据的旧镜像，也不自动 resume generation。该策略不是持久停写；
15 分钟 generation lease 会过期，人工恢复必须另行停止全部 writer 并核对备份后新增数据。
已测试 endpoint 失败、PATCH 回包丢失、策略变更、正常成功和 PATCH 前失败的行为。

后续保留 owner / ACL 的独立恢复及无 database CREATE 权限的 namespace 保留恢复均通过：
85 表内容摘要一致，恢复至迁移38时 schema OID / owner / 显式 ACL 保持，额外跨 schema
依赖会触发 RESTRICT 并完整回滚。实际生产控制端口只读 GET 已核实 protocol1、未处于
drain、采样时 activeGenerations=0；没有修改 lease，采样不代替上线时再次 drain。
具体边界与步骤见 [原生资源发布与恢复](NATIVE_ARTIFACT_RELEASE.md)。
