# React Flow 原生内容集成记录

更新：2026-10-30。整体状态：实现中，尚未合入或发布。

目标为 [统一画布设计](REACT_FLOW_ARTIFACT_HOST.zh-CN.md) 与
[Poster / Scene 整合方案](SCENE_POSTER_INTEGRATION.zh-CN.md) 的完整工程实现。
原交互示意不作为产品能力或上线验收证据。

用户进一步确认 [多资源、多版本工作台](RESOURCE_WORKBENCH.zh-CN.md) 方向：
可插拔文档类型、统一项目资源库，以及同一资源的多个不可变版本同时展示。
保存默认只更新目标 placement；现有按 artifactId 更新所有实例的路径必须在开放此能力前改造。

## 基线与范围

- Canvas 实现基线：`94952ee`，版本 `1.1.8`。设计调研时的 `3c03350`
  已被更新；实现以当前保留的 API 为准，不恢复已经清理的旧包装包。
- Poster 核心固定来源：`8627c60533f3f093eb3e5f4409a0fa9f902db9ac`。
  不纳入源工作树中未提交的 M7 改动。
- Scene 核心固定来源：`a01b663a4083b8d2de67855de0c3e7cfb3182dc7`。
- 用户已授权阶段验证后合入 main；完整功能通过最终 E2E 和发布检查后部署生产。
- 两个源仓库保持只读；来源、适配差异、字体、WASM 和素材许可随包保留。

## 交付阶段

| 阶段 | 交付内容 | 当前状态 |
| --- | --- | --- |
| 1 | 原生核心、统一契约、注册表、兼容性与能力门禁 | 实现和交叉评审中；未启用新类型创建 |
| 2 | 统一 ArtifactNode、placement 身份、App / Diagram 迁移 | 待实现 |
| 3 | 原位编辑宿主、会话、输入和视口恢复 | 待实现 |
| 4 | 原子版本 / Board pin / 资源持久化、幂等、撤销、Desktop 资源库 | 待实现 |
| 5 | Poster 编辑、资源、原生导入导出完整闭环 | 待实现 |
| 6 | Scene 编辑、GLB、材质 / 灯光 / 视角与导出完整闭环 | 待实现 |
| 7 | AI 候选、实际写集、Scene → Poster 固定来源引用 | 待实现 |
| 8 | Workflow / SDK / 分享、性能、最终 E2E 与生产验证 | 待实现 |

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

当前阶段性检查：资源契约 10 项、统一文档契约 8 项通过。
Scene 经评审修复后 115 项通过。Poster 的 ESLint、typecheck/build 和 579 项测试通过，
来源校验覆盖 230 个文件，14 处兼容调整均有可重放记录。
能力门禁定向测试 runtime 47 项、HTTP app 279 项通过；仍仅覆盖请求预检，
尚未获得事务锁内并发保护。
既有本地 CI / release / Linux verifier 编排测试 102 项通过。
三个独立、无旧产物的 workspace 子集已复现 Docker 安装/构建/deploy 顺序并通过，
Product 的实际部署目录含 Poster JS、声明、WASM、字体，部署入口导入检查通过。
这是 Windows / Node 24.19 的构建证据，尚未执行 Alpine/Linux 镜像构建。
仓库 ESLint 与文档链接检查（177 条、65 文件）通过。
尚未完成本次集成的仓库完整门禁、真实数据库
集成、产品浏览器 E2E、性能测量或生产部署。

合入与发布前遵循 [本地 CI](LOCAL_CI.md) 与 [本地发布](LOCAL_RELEASE.md)：
干净已提交 HEAD 的 `ci:local` 和 `ci:verify` 生成完整证据，merge 或任何源码变更
后重新运行。新 Artifact E2E 须接入根 `test:e2e`，不能只在单独脚本中通过。

## 发布事实与尚待核对项

`94952ee` 已将 GitHub 应用 CI 与既有应用发布工作流停用，阶段 merge 不自动上线。
沿用现有显式 `local_release plan / build / deploy`，不新增重复的发布门禁。

只读检查时生产版本为 `1.1.7`，健康和就绪检查正常；当前两张镜像 tag 对应
`eae0e086e81e72c63b7822231c46427c69796cfa`。该 SHA 暂未在本地 / GitHub 仓库
解析成功，须追溯原发布证据并核对源码差异后再上线。
生产数据库的实际备份 / 恢复证据尚待核实；基础设施模板的默认备份配置不能替代
现有数据库的事实。涉及数据库迁移的最终发布须满足现有 runbook 的恢复要求。
