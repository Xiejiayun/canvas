# Poster 编辑器下一阶段接入清单

状态：实施计划，尚未提取或接入编辑器。领域基线固定为
`8627c60533f3f093eb3e5f4409a0fa9f902db9ac`。核心原始文件、字体、WASM 和摄影资源
已由本包维护；编辑器需要独立的来源清单及适配补丁记录。原仓库暂存的 M7 改动
不在该基线内，不能随手复制工作树来补齐交互。

## 1. 保留组件和原编辑语义

新建 `poster-editor`，依赖本包公开编译入口及 `text-layout`，由 Canvas 按需加载。
React 使用 Canvas 的单实例；Konva 和字体引擎只在海报需要展示或编辑时加载。

| 原文件组 | 接入处理 |
| --- | --- |
| `editor.tsx`、`poster-canvas.tsx`、`interactive.ts`、`geometry.ts` | 保留页面、图层、选择、变换和绘制语义；将编辑区域、工具和属性面板暴露给 Canvas 宿主布局 |
| `rich-text-edit-session.ts`、`bezier-edit-session.ts`、对应对话框 | 保留本地编辑事务、IME、选择区和一次完成一次撤销的行为 |
| `render.ts`、`render-v4.ts`、`paint-render.ts`、`v4-text-resources.ts` | 保留真实渲染；从本包资源清单加载同一套字体和 WASM，不以替代字体填补失败 |
| `vector-export.ts`、`pdf-*`、`svg-*`、导出面板 | 保留预算、取消、资源所有权和导出流程；下载动作交给 Canvas |
| 模板、资源、字体、批量创建、组件和尺寸调整组件 | 保留原操作和预览确认；资源读写改用 Canvas 授权端口 |
| `session.ts`、`draft-codec.ts`、`preview-transaction.ts` | 提取会话状态机、undo/redo、串行草稿、恢复和过期预览检测；逐个替换持久化边界 |
| `view.tsx`、`agent-handoff.ts`、`merge-host.ts`、`pdf-host-download.ts` | 不挂载第二套 UniDocs View/Host；将定位、Agent、合并提交和下载映射到 Canvas |

原 `view.tsx` 自己创建 React root 并执行 UniDocs `ViewImplementation` 生命周期。
Canvas 应以普通 React 组件拥有编辑器生命周期；卸载或切换 Artifact 时需要取消
导出、释放 Konva、撤销对象 URL 和字体/WASM 资源，并使旧的异步结果失效。

## 2. 先替换会话端口，再接 UI

原 `PosterSession` 直接使用 `HostImplementation` 的 `readBlob/storeBlob`、
`loadDraft/saveDraft`、`commitVersion`，并把基版保存为数字 `baseVersionIdx`。
Canvas 已有 `artifactId/revisionId/placementId`，不能用伪造序号掩盖差异。

| 会话行为 | Canvas 端口职责和验收 |
| --- | --- |
| 打开内容 | `hydratePosterContent` 读取当前不可变 Revision，资源读取由服务端绑定项目和版本授权 |
| 草稿保存/恢复 | 独立于正式 Revision 保存；保存场景、所需原始资源、undo/redo 和恢复状态；切换、断网和冲突时不丢原始字节 |
| 正式提交 | 捕获当前草稿，`materializePosterContent` 暂存资源，再以明确的 `revisionId` 做 CAS；服务端在一个事务中新增 Revision 并更新 Board 引用 |
| 冲突 | 保留本地草稿；加载新基版并展示差异。只有权限和基版重验通过才能接受原合并核给出的建议 |
| 定位 | 使用 `ArtifactSelection` 的 `kind: poster`、`pageId/layerIds`，同时携带 Artifact、Placement 和 Revision 身份 |
| Agent 准备 | 先结束本地文字事务并成功提交最新草稿，再固定 Agent 基版；IME 尚未结束、提交失败或基版改变都阻止启动 |
| 导出/下载 | 绑定捕获的 Revision 或明确的草稿快照；切换后旧结果不得冒充当前内容；下载保留文件名、类型、取消和失败反馈 |

服务端复核资源引用和操作实际写集；前端传入 hash 或选区不构成访问授权。
资源保留覆盖正式版本、草稿、候选、撤销历史和恢复记录。上传成功不表示保存成功。
第一轮复用乐观并发和显式冲突处理，不宣称同一海报内部的实时多人协作。

## 3. 在同一张 React Flow Canvas 上编辑

海报在 Board 中仍是一个 Artifact Placement。单击选择并显示海报属性，双击进入
原位编辑；外层 Board 继续拥有位置、尺寸、连接和画布导航，内层拥有页面、图层、
框选、变换和文字输入。不要把每个海报图层转换成 React Flow 节点。

进入编辑态时，把指针、滚轮和快捷键按焦点路由至内层，明确禁用相应的 Board
拖动/缩放行为。Esc 在可退出状态下回到 Board；IME、未完成本地编辑事务或保存
中的退出必须按现有草稿保护策略处理。右侧属性区域切换到海报上下文。

内层 undo/redo 与 Board undo 分开：编辑焦点内撤销图层操作；退出后 Board 撤销
Placement/Revision 引用。正式提交作为边界，不能一次 Ctrl+Z 同时修改两个历史。
缩略图从同一版原始场景和真实资源生成，并带 Revision 标识防止显示旧图。

## 4. 分批验收

1. **渲染与资源**：在 Canvas 预览真实六页模板；确认中英文、富文本、弧文、渐变、
   路径和上传字体。缺字体/图片必须显示错误。核对字体/WASM 清单与字节哈希。
2. **人工编辑闭环**：模板→第二页中文编辑→更换图片/字体→内层撤销→保存→刷新
   恢复，验证多页关系、资源字节和 Board 引用。测试只读、断网、配额和并发基版。
3. **导出与迁移**：PNG/JPEG/SVG/PDF/`.poster` 实际打开并检查内容和页数；文字转曲、
   RGB 与效果栅格化限制如实显示。v1–v3 保留原稿，预览迁移后的排版并明确应用，
   Agent 不替用户确认升级。
4. **Agent 候选**：基版和选区固定后生成候选；检查只改约定图层、未提交直接拒绝、
   过期候选不可覆盖、新资源可恢复。接受候选后走同一事务提交，不另建版本服务。
5. **恢复与生命周期**：编辑时切换 Artifact/项目、关页重开、导出取消、资源读取中
   撤权；保留原始草稿，阻止陈旧异步回调写回，检查内存和对象 URL 是否释放。

已有 21 个核心测试文件、579 项测试通过，不替代以上浏览器、宿主、视觉和导出
集成验收。完整生产发布还需要 Canvas 的数据库/权限集成、全仓检查、关键用户
路径 E2E、部署健康标准及恢复方案，由宿主实施阶段完成。
