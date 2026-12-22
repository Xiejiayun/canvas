# React Flow 统一画布与 Artifact 宿主设计

日期：2026-10-30。状态：工程提案，尚未实现或完成性能验证。

后续实施进度和验证结果见 [集成记录](ARTIFACT_INTEGRATION_STATUS.zh-CN.md)。
下文保留提案与演示交付时的事实，不代表当前功能已完成。

最新补充：[多资源、多版本工作台](RESOURCE_WORKBENCH.zh-CN.md)。该文进一步明确
统一资源库、可插拔类型、独立 placement 和多个版本并排的产品与事务语义。

本文细化 [Scene、Poster 整合方案](SCENE_POSTER_INTEGRATION.zh-CN.md)，明确未来内容如何进入同一 React Flow 画布。
依据为当前 Canvas 源码与前述方案；文中的新目录、接口、展示效果和指标都是建议，不代表生产现状。

## 1. 核心决策与预期效果

**React Flow 统一承载工作区的摆放、分组、选中、导航和引用连线；每种 Artifact 保留自己的原生文档、渲染器和编辑工具。**

用户看到一张连续画布：App、Diagram、Poster、Scene 使用一致的标题栏、版本、状态、操作菜单和候选入口。
单击选中卡片；双击或按 Enter 后，画布聚焦该位置并原位展开编辑；退出时回到进入前的视口和选中对象。
Poster 的页面/图层面板、Scene 的对象树/材质面板在同一个工作区中出现，不另开产品、不跳转页面。
AI 候选以原稿与候选的并列或叠加视图呈现；接受后只生成一次可撤销的内容提交。
后续增加视频、音频或文档类型时，新增领域定义与编辑器适配，复用同一外壳及保存流程。

| 用户动作 | 画布上的效果 | 持久化影响 |
| --- | --- | --- |
| 拖动标题栏 | 整张卡片移动，内容不变 | 一个 Board 布局操作 |
| 双击海报 | 在原位置放大，出现页/图层与属性面板 | 无；仅改变当前用户视图 |
| 拖动海报文字或 3D 物体 | 只修改编辑器内部对象 | 一个领域操作组，随后保存新 revision |
| 预览 App 或旋转只读 Scene | 在画布内体验内容 | 不写入正式文档 |
| 接受 AI 候选 | 原位置展示新版本，版本号更新 | 原子写 revision 与 Board pin |
| 将 Scene 渲染图用于 Poster | 展示有来源的素材关系 | 固定源 revision 和产物引用 |

第一版仍排除任意外部插件、完整 3D DCC、节点级多人实时共同编辑和 Web 离线工作区。

## 2. 当前实现与必须保留的基础

`InfiniteCanvas.tsx` 已使用 `@xyflow/react`，不是从其他画布框架迁移到 React Flow。
当前 `PrototypeNodeComponent` 在同一个分支中渲染 App、Diagram、Blank；`nodeTypes` 还有 frame/comment/presence。
已有标题栏 `dragHandle`、内部对象拖动预览、焦点 `fitBounds`、节点测量保留、评论与在线状态，优先保留这些行为。
`onNodesChange` 目前修改本地 Flow 状态；`onNodeDragStop` 再派发业务动作。这个“交互预览与正式提交分开”的方向继续沿用。
当前产品模型、读取适配器、历史与服务端投影仍多处硬编码 Prototype 类型，需要成套改造，不能只追加 React Flow nodeTypes。

需要纠正一个已有假设：当前 Flow node id 使用 prototype.id；新宿主应使用稳定的 Board element/placement id。
同一 Artifact 可以在不同位置引用不同 revision；选中、移动和评论定位的是 placement，内容编辑定位的是 artifact/revision。
迁移时保留旧 ID 映射，不能改变数据库里的既有 Artifact 身份或误绑评论。

## 3. 数据分层与单一事实来源

```mermaid
flowchart LR
  Canonical[Board 元素与固定 Revision] --> Projection[Board → Flow 投影]
  Projection --> RF[React Flow 节点与交互]
  RF --> Intent[布局或领域命令]
  Intent --> Gate[权限 / 基版 / schema 校验]
  Gate --> Commit[Revision + Board + 资源引用事务]
  Commit --> Canonical
  Revision[原生 Artifact 文档] --> Editor[懒加载专用编辑器]
  Editor --> Intent
```

| 层 | 保存什么 | 不保存什么 |
| --- | --- | --- |
| BoardDocument | placement、artifact/revision 引用、外层 transform、显示尺寸、分组 | Poster 图层、Scene 节点、React Flow 内部对象 |
| ArtifactRevision | 类型化原生文档、基版、摘要、资源引用、来源 | 组件实例、DOM、Three.js 对象、临时下载 URL |
| DraftSession | 基础 revision、领域操作组、未提交修改、恢复信息 | 另一套正式版本链 |
| Workspace UI | 当前模式、选区、视口、面板、临时展开尺寸 | 可被其他用户误认作正式内容的编辑结果 |
| Flow projection | node/edge、测量、拖动预览、可见性 | 唯一持久文档或后端 API 请求体 |

禁止直接把 `ReactFlowInstance.toObject()` 作为正式 Board 快照保存。
`NodeChange`/`EdgeChange` 必须先转换成明确的业务意图；measure/select/focus 等变化不能进入版本历史。
领域内容用组合契约接入现有不可变版本链：旧 `ui/html/diagram/blank` 原样兼容，新增 `poster/scene`。
Poster 对应新增 poster Board 元素；Scene 对应现有 model3d 元素的明确映射，补齐产品投影与渲染。
注册表必须验证 `document.kind ↔ boardElement.type`；不能依据任意客户端字符串决定领域执行器。

## 4. ArtifactDefinition 与内建注册表

分成服务端安全的核心定义和浏览器 UI 定义。核心定义不能导入 React、DOM、Konva 或 Three.js。
以下是接口形状，具体领域类型从各自包导出；旧类型通过适配器接入，不立即重命名所有 prototype 字段。

```ts
type ArtifactKind = keyof DocumentByKind;
type ArtifactCommand<K extends ArtifactKind> = {
  [P in K]: { kind: P; command: CommandByKind[P] }
}[K];
interface ArtifactDefinition<K extends ArtifactKind> {
  kind: K;
  envelopeVersion: number;
  boardElementType: BoardArtifactElement["type"];
  validate(value: unknown): DocumentByKind[K];
  migrate(value: unknown): MigrationResult<K>;
  apply(document: DocumentByKind[K], commands: ArtifactCommand<K>[]): ApplyResult<K>;
  projectSelection(document: DocumentByKind[K], selection: SelectionByKind[K]): SelectionContext;
  collectResourceRefs(document: DocumentByKind[K]): ResourceRef[];
  exportFormats: readonly string[];
}
interface ArtifactUiDefinition<K extends ArtifactKind> {
  kind: K;
  label: string;
  defaultCardSize: { width: number; height: number };
  loadEditor(): Promise<{ default: ArtifactEditorComponent<K> }>;
  loadPreview(): Promise<{ default: ArtifactPreviewComponent<K> }>;
  getFocusBounds(document: DocumentByKind[K]): Rect;
}
```

`DocumentByKind`、`CommandByKind`、`SelectionByKind` 是同一个 kind 索引的映射类型，防止把 Scene 命令送给 Poster。
选区也使用判别联合，并携带固定内容版本；不能继续用所有类型共享的 `nodeIds: string[]` 猜测对象含义。

```ts
type EditorSelection =
  | { scope: "board"; placementIds: string[] }
  | { scope: "artifact"; placementId: string; artifactId: string; revisionId: string;
      target:
        | { kind: "poster"; pageId: string; layerIds: string[] }
        | { kind: "scene"; nodeIds: string[]; cameraId?: string }
        | LegacyAppOrDiagramSelection;
    };
```

选择材质或相机不自动获得修改所有引用节点的权限；服务端按具体命令计算写集，并与请求 scope 对照。
kind 集合由构建确定；服务端和浏览器使用同一份描述清单，但各自显式导入执行实现，不根据远程路径动态加载模块。
定义包声明支持能力；运行时再结合权限、Web/Desktop、模型连接和渲染服务可用性求交集。
能力至少区分 read/edit/generate/selectionEdit/export；“文本模型可用”不意味着图片或网格生成可用。
Unknown 使用独立保留封装：原始 kind/schema/payload、身份和安全预览元数据；不能借 unknown 绕过写入校验。

## 5. 统一节点外壳与编辑器宿主

React Flow 只注册一个内容节点 `artifact`，frame/comment/presence 保持独立；内容类型由节点 data 中的 kind 决定。
`ArtifactNode` 负责标题、版本、状态、锁、协作者、缩略图、选中边框、引用端口和操作菜单。
领域编辑器负责文档内部对象、工具栏、属性、命中测试和领域诊断，不直接调用全局 reducer 或 Product HTTP。
node data 放稳定的 placement/ref/显示摘要与窄接口；完整文档和高频编辑状态由 Artifact session 按 ID 订阅。
同一 revision 的多处卡片共享不可变文档缓存和缩略图，不能各自持有可写副本。

宿主端口建议集中在 `ArtifactHostContext`：

- `readRevision`、`openDraft`、`commitCommandGroup`、`saveDraft`：读取与提交内容。
- `resolveResource`、`stageResource`、`retainDraftResources`：授权资源与未提交草稿保留。
- `setSelection`、`focusObject`、`reportDiagnostics`：选区、定位和校验反馈。
- `requestExport`、`proposeCandidate`、`applyCandidate`：沿用宿主作业和候选边界。
- `capabilities`、`readOnly`、`onDirtyChange`、`requestExit`：能力、只读与退出流程。

编辑器使用 `React.lazy`/Suspense、错误边界与可取消资源加载；失败显示重试和原生文件下载，不清空文档。
Poster/Scene 模块只在进入编辑或交互预览时加载；总览直接使用已生成的图片/轻量 SVG。
离开编辑后释放领域实例、事件监听、Object URL、GPU 资源；持久草稿与未完成保存由宿主管理，不随组件卸载丢失。

## 6. 交互状态机

模式与运行状态分开：模式决定输入归属；loading/dirty/saving/conflict/failed 是独立状态，不增加大量模式组合。

| 模式 | 可用操作 | 进入与退出 |
| --- | --- | --- |
| overview | 平移、缩放、浏览轻量预览 | 初始状态；空白处取消选择 |
| selected | 移动卡片、菜单、引用、进入编辑 | 单击卡片；双击/Enter 进入 editing |
| editing | 领域选区、命令、局部 AI、保存 | 保留进入视口；退出后回 selected |
| preview | App 交互或只读 Scene 视角 | 明确预览按钮；Esc 返回原模式 |
| candidate | 比较、检查、接受、拒绝 | 固定 base/candidate revision；接受成功后回 selected/editing |

`InteractionState` 使用判别联合，并记录 `activePlacementId`、`artifactId`、`baseRevisionId` 与返回视口。
最多一个交互编辑器取得输入所有权；候选比较可有两个静态预览，但不能同时激活两个 Scene WebGL 编辑器。
进入 candidate 前先固定当前基版；dirty 草稿须保存成可恢复版本或显式保留为分支，不能无提示覆盖。
接受候选时再次检查基版，冲突保留候选与草稿；用户确认“重新基于当前版本生成”后产生新的候选。
Esc 先取消未结束的工具/拖动，再关闭候选或预览，最后退出编辑；文本输入的 Escape 由编辑器明确声明是否已处理。
切换卡片或退出编辑不等于丢弃修改；正在保存时可等待或后台保留草稿，失败必须显示且能恢复。

## 7. 原位展开：保持画布空间与编辑可用性

默认路径是“保存当前视口 → 聚焦所选节点 → 在该位置展开编辑区”，不导航到另一个 route。
优先复用 `fitReadableBounds`/`canvas-viewport`，把右侧属性和 AI 面板占用计入可用视口。
对于小卡片或 Frame 内卡片，在画布根容器增加 `ArtifactEditorLayer`，按所选 placement 的屏幕锚点展开。
该层位于 React Flow 变换容器之外、工作区范围之内，保留周围画布背景、类型标题和“返回画布”入口。
只挂载一份真实编辑器；原 Flow 节点保持占位和引用端口，内部预览在编辑期间隐藏或显示状态缩略图。
这样可避免父 Frame 的 `extent`/裁剪限制以及 CSS 缩放导致文字、指针坐标和 WebGL backing store 不一致。
展开动画与临时尺寸属于 UI 状态，不回写 Board 宽高、不挤开其他节点、不触发重新自动排版。
窗口缩放或面板变化重新计算编辑区，但不反复 fitView；进入时聚焦一次，用户手动平移之后不自动抢回视口。
海报和场景编辑器至少保留 480 px 高度。窗口较矮或上方操作区展开时，在宿主内上下滚动即可往返编辑区和保存、关闭按钮，背景画布不跟随滚动。窗口高度不超过 560 px 时，可用固定的「顶部操作」「编辑工具」「画布底部」按钮跳转，不必在画布上滑动。
退出恢复进入前视口与选中项；若原位置已由他人改变，定位到最新 placement 并提示，不能写回旧坐标。
在空间足够时可将轻量 Diagram 编辑器保留在节点体内；输入和提交协议仍走相同宿主。

## 8. 输入、坐标与命令边界

| 区域/输入 | 处理者 | 必须避免 |
| --- | --- | --- |
| 卡片标题拖动 | React Flow → Board move | 同时拖动文档内部节点 |
| 卡片菜单/按钮 | ArtifactNode，标记 nodrag | 点击按钮启动卡片拖动 |
| 编辑器正文 | 领域编辑器，nodrag/nopan/nowheel | 滚轮同时缩放 Board 与 Scene/Poster |
| 画布空白处 | React Flow | 被不可见编辑器拦截 |
| 输入框/contentEditable/IME | 当前输入控件 | Delete、Space、Undo 冒泡为全局命令 |
| 引用端口拖线 | 宿主引用命令 | 自动触发 Workflow 执行 |

保留 `dragHandle: '.artifact-chrome'`；编辑期间卡片默认不可拖动，需要退出或使用明确的“移动卡片”操作。
`nodrag/nopan/nowheel` 只负责 Flow 行为；编辑器还需管理 pointer capture、事件传播、触控与浏览器默认行为。
全局快捷键路由按焦点令牌处理：输入控件 → 当前领域工具 → Artifact 编辑会话 → Board；每个事件最多命中一次。
只在实际处理成功时 preventDefault；跨 HTML sandbox 的输入需用受限消息协议，不能直接读取生成页面 DOM。
Board 屏幕坐标通过 `screenToFlowPosition` 转换；Frame 子节点的 parent-relative 坐标需由单一投影函数处理。
Poster 编辑坐标另有页面缩放矩阵；Scene 使用 viewport rect、相机投影和 raycast；禁止直接套用当前 `/ zoom.current` 公式。
外层 Board 旋转/缩放与内部文档分离；第一版可对编辑中的外层旋转限制交互，但必须保留旧数据并说明显示策略。
渲染尺寸、Board 卡片尺寸、Poster 页面尺寸、Scene 相机与 WebGL pixel ratio 分别定义，不互相覆盖。

领域命令是类型化、可校验的操作组，例如 Poster 的改文字/调图层与 Scene 的改 TRS/材质。
命令组携带 artifactId、expectedRevisionId、idempotencyKey、selectionScope、允许写集和资源引用。
每一帧只更新局部预览；pointerup、文字提交或一次菜单动作结束命令组，服务器重做 schema/权限/锁/写集校验。
编辑器不能直接提交任意 JSON Patch；共享材质等间接影响也必须计入真实写集。

## 9. 保存、候选、撤销与资源

复用前方案的 revision＋Board pin＋资源引用事务，不另造 React Flow 保存协议。
布局变化提交 Board command；内容变化生成新 revision 并提交 replaceArtifactRevision；两类操作可以形成明确事务组。
同一 Artifact 多处引用时，默认只更新正在编辑的 placement pin；“更新其他引用”必须作为显式操作。
Artifact head 与 placement pin 的规则需统一：编辑历史 pin 时先创建变体/新 Artifact，不能绕过当前 head 的 CAS。
`expectedRevisionId` 加幂等键防止覆盖与重复提交；本地 editSequence 防止较早响应覆盖较新的未保存修改。
候选仍是非正式状态；首次 AI 新建先保存合法空文档作为 base，再进入既有 candidate materializer。
一次 Apply 生成一个内容事务与一条用户可见 Undo 记录，不能把内部几十个图层操作拆成几十次全局撤销。
未提交操作由领域命令栈撤销；已接受操作由 Canvas 的版本/Board lineage 撤销，不同时执行两套 undo。
这是待接通的产品链路：当前 WorkspaceShell 派发本地 undo，workspace-state 恢复快照再排队保存，ProductAdapter 尚无持久化 undo/redo 端口。
需要让 Apply 返回并记录 transactionId，通过适配器调用已接受事务的撤销/重做 API；按输入焦点隔离未提交草稿栈，并验收 Apply → Undo → Redo 的版本与资源引用一致性。
撤销和恢复产生合法新状态，不删除历史 revision；draft/候选引用的字体、GLB、图片同样纳入保留与恢复。
Blob 引用与 revision 在同一事务建立；异步 retention 通过事务 outbox 推进，GC 检查持久引用和在途租约。
可下载 URL 是短期授权结果；文档保留资源 ID/hash/媒体类型，不保存 bearer URL、SBlob 私有读取能力或内联大二进制。
Web 验收联网保存重开；Desktop 增加本地内容寻址库并验收离线重开，不承诺尚未实现的跨端自动同步。

## 10. 引用线与 Workflow 分开建模

React Flow 的 visual edge 不自动拥有业务语义，更不等于执行依赖。
新增可持久化的 `ArtifactRelation`：relationId、source/target placement、关系种类和标签。普通 reference 可不固定版本；derived-from 与实际素材使用必须固定 source artifact/revision、输出资源 ID/hash 及生成参数，保证来源可追溯、可重放。
第一版只开放 reference/derived-from；引用源删除时保留来源元数据和下游资源，不级联删除下游文档。
关系通过受权的专用命令创建/删除并进入 Board 历史；端点、同项目边界与已有引用重复规则由服务端校验。
它是新增契约，当前 Board 尚无此通用关系表；不能仅把 `edges` 数组保存在前端。
Workflow 继续使用 `workflow-graph` 的 block、port、run 状态与 executor；只有显式“创建工作流”才建立执行图。
两种视图可共享节点视觉外壳，但不共享未经转换的 edge payload，画布连线不得隐式运行模型或覆盖产物。

## 11. 具体改造目录与迁移策略

| 位置 | 精确改造点 |
| --- | --- |
| `InfiniteCanvas.tsx` | 拆出 PrototypeNodeComponent；baseNodes 改为 placement 投影；稳定 nodeTypes；焦点/拖动接宿主 |
| `react-flow-adapter.ts` | 保留测量、拖动帧调度；新增 projectBoardNodes/projectRelations/flowChangeToIntent；拒绝临时测量回写 |
| `canvas-viewport.ts` | 以 registry focusBounds 取代类型分支；统一 parent-relative/absolute 转换与编辑面板 insets |
| `model.ts` | 分离 ArtifactView、BoardPlacement、RevisionRef；旧 Prototype 通过适配函数渐进迁移 |
| `workspace-state.ts` | 新增 interaction 与领域 selection；保留 editSequence/草稿错误；重构 record/updatePrototype，隔离内容与布局历史 |
| `product-adapter.ts` | 替换本地 ArtifactDocument union；revision/history/prototypeFromRevision/artifactDocument 改为组合契约与双向 codec |
| `App.tsx` | 草稿保存 effect 接通用队列；保留过期响应保护；入口、模型能力、候选与退出恢复交给宿主 |
| `WorkspaceShell.tsx` | 属性/工具栏按 active editor 插槽渲染；保留全局 AI、历史与分享边界 |
| `packages/product-runtime` | workspace placement/组织/restore 等 ui/diagram 白名单统一分派；扩展生成、选区、导出与关系命令 |
| `packages/persistence-postgres` | kind migration、基版 CAS、原子保存、候选、资源引用和关系持久化 |

建议新目录如下；先迁现有 App/Diagram 证明宿主可用，再迁新编辑器，避免只服务新类型的第二套框架。

```text
apps/product/src/client/artifacts/
  registry.ts                 # 轻量元数据与动态 import
  ArtifactNode.tsx            # 所有内容的统一外壳
  ArtifactEditorLayer.tsx     # 同画布原位展开
  ArtifactHostProvider.tsx    # 会话、输入所有权与宿主端口
  interaction-state.ts        # 模式与转移规则
  board-projection.ts         # canonical → React Flow
  adapters/                   # legacy-app、diagram、poster、scene
packages/editable-artifact-contracts/ # 组合契约与核心定义
packages/poster-core/         # 文档、操作、布局、校验、导出
packages/poster-editor/       # React/Konva 与宿主适配
packages/scene-core/          # 文档、操作、数学、GLB 校验
packages/scene-editor/        # React/Three.js 与宿主适配
```

这是内建模块目录，不是第三方插件市场；代码来源、固定版本、许可与 WASM/字体打包沿用前方案。

## 12. 兼容、展示与性能目标

先发布能保留 unknown envelope 的读取层与 capability/version 协商，再开放新类型写入。
更早客户端当前会拒绝或过滤未知类型，必须拒绝其写入含新类型的工作区并提示升级；不能假设旧版会自动只读占位。
服务端投影、Desktop snapshot、复制/导出均须保留原始未知 payload；未知文档不能调用编辑、AI 或领域写命令。
升级使用新增 migration；关闭功能开关后仍能读/导出已经创建的文档，不能用回退旧二进制充当数据恢复。

建议总览低缩放用缩略图，中缩放显示名称/版本/必要细节，高缩放或选中后加载清晰预览；只有主动编辑才挂载完整编辑器。
阈值需在实际卡片尺寸、设备 DPR 和字体可读性上测试，不直接以一个固定 zoom 数值决定所有内容的展示。
保持无关节点 data/props 稳定，按 ID 订阅；避免为一个 Scene 相机变化重建所有 Flow nodes。
现有 `onlyRenderVisibleElements={!editorActive}` 不能直接变为“任何编辑时渲染全画布”；编辑 session 独立于可见节点生命周期。

| 建议验收指标，尚未测量 | 验证方式 |
| --- | --- |
| 桌面 100 张混合缩略图卡片平移接近 60 fps，交互 p95 < 100 ms | 固定设备/浏览器、可重复轨迹、记录 long tasks 与帧时间 |
| 常见文档暖缓存进入编辑 p95 < 1 秒 | 分开记录 chunk、资源、布局/解码、首个可交互帧 |
| 同时最多 1 个活动 Scene WebGL 编辑器 | 统计 context/renderer，连续进出 20 次检查可恢复释放 |
| 修改 1 张卡片不重绘所有其他卡片 | React profiler 与节点 render 计数 |
| 导出与编辑预览在声明容差内一致 | 中文文字、字体、渐变、材质、相机等固定样本对照 |

大文档冷启动、不同 GPU 和移动设备分别建立基线；未达标先定位加载、布局或渲染成本，不降低文档校验。

## 13. 按 8 个 PR 交付

| PR | 修改点 | 验收条件 |
| --- | --- | --- |
| 1：契约与兼容入口 | 组合 Document/Command/Selection；核心/前端 registry；unknown 与能力协商；旧类型 adapter | 旧四类原样往返；未知内容无丢失；不支持客户端无法写新类型 |
| 2：统一 ArtifactNode | 抽外壳；placement id；board-projection；迁 App/Diagram；保留 frame/comment/presence | 拖动、分组、评论、书签、选择、fit、历史回归；measure 不触发保存 |
| 3：原位编辑宿主 | 状态机、EditorLayer、懒加载、输入路由、typed selection、视口恢复 | 全部模式转移；IME/滚轮/拖动/快捷键不串线；退出不丢草稿；只挂载一个编辑器 |
| 4：通用持久化垂直链 | 新 kind migration；CAS/幂等；资源引用/GC；通用 save/restore/candidate；transactionId 与持久化 undo/redo 端口；Desktop 资源库 | revision/Board/资源原子；并发冲突保留草稿；过期响应不覆盖；Apply → Undo → Redo 与草稿栈隔离 |
| 5：Poster 人工闭环 | 核心迁移/字体 WASM/导入；宿主编辑；图片/原生导出；启用 poster 开关 | 多页中文文字与图片编辑→保存→重开→导出；旧类型回归；字体资源完整 |
| 6：Scene 人工闭环 | 核心/GLB/Three.js；宿主选择与相机；渲染任务；PNG/GLB/ZIP；启用 scene 开关 | 静态 GLB/TRS/材质/灯光可保存恢复；超预算拒绝；原位编辑输入正确；GPU 释放 |
| 7：AI 与跨 Artifact 引用 | 领域工具/真实写集；候选比较；来源与产物引用；关系命令和 Flow edges | 一次 Apply 一次 Undo；基版过期拒绝；Scene 图可用于 Poster；连线不执行任务 |
| 8：Workflow 与发布验收 | poster/scene blocks；SDK/Python/MCP；导出格式/分享；性能与浏览器矩阵 | 固定 revision 链可重放；权限一致；Web 联网/桌面离线重开；指标实测并记录限制 |

PR 1–3 在现有 App/Diagram 上验证新宿主，不开放尚无可靠存储的新类型；PR 4 提供 PR 5/6 的上线前置条件。
Scene 容器 WebGL 探针和来源代码解耦可提前并行，实际功能合入遵守上述依赖；每个 PR 保持可运行、可回退的功能开关。
对应包运行 typecheck/测试，改交互必须执行浏览器验收，改存储必须运行 PostgreSQL 集成测试；合入前遵循仓库完整检查。
本文件只是方案，没有执行这些实现检查；交互示意也不能代替真实 React Flow、编辑器和持久化集成验收。

## 14. 本次交互演示与验证范围

本次同时提供独立的可交互演示，使用真实 React Flow 节点、连线与视口，展示 Poster、Scene、App 和简报位于同一画布的操作方式。
Poster 的文字/配色、Scene 的角度/光照、固定视图引用及 AI 候选均为本地演示；没有接入 Poster/Konva 核心、Scene/Three.js、真实模型调用或 Canvas 后端。
演示状态保留使用宿主交互状态接口，不等同于生产保存、服务端版本链或 Desktop 离线存储。

已用 Chromium 检查平移/缩放、标题栏移动、原位编辑、内部拖动不移动卡片、候选接受/放弃与撤销重做、固定视图隔离、关联线、新增节点撤销、Escape 路由；检查中发现的问题已修复并复查。
同时检查桌面、375px/320px 窄屏与深色外观；320px 视口无页面横向溢出，主要画布按钮满足 44px 触控尺寸，最终检查未捕获页面脚本错误。
这些结果仅证明演示交互可运行。生产工程尚未改动，也未运行仓库实现测试、PostgreSQL 集成测试或前述性能基准。
