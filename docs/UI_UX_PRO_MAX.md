# UI UX Pro Max 离线设计参考

Canvas 的 native HTML App 生成现在可检索 UI UX Pro Max 的风格、配色、字体搭配、产品建议和页面构图参考。用户明确的风格、参考图及项目要求优先；编辑已有 App 时保留既有视觉方向。资料提供选择依据，最终设计仍由当前产品内容和用户任务决定。

## 来源与版权

- 上游：[nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)
- 固定版本：`d8ce090f82580c68f5471cc6dd3f56faf9a37afb`，获取日期 2026-09-15。
- 版权：`Copyright (c) 2024 Next Level Builder`，MIT License。
- 原始文件与完整许可位于 `packages/product-runtime/assets/ui-ux-pro-max/`；`SOURCE.json` 记录各文件的上游路径、版本、字节数和 SHA-256。
- 快照包含 88 条风格记录（50 条 active、29 条 supplemental、9 条 deprecated）、192 条配色记录、74 条字体搭配记录、192 条产品建议、192 条设计推理记录和 34 条落地页结构记录。常规推荐只使用 active 风格；明确请求可选 supplemental，旧名按上游关系重定向到风格或页面结构。

原始 CSV 保留上游字段，生成脚本只读取本地快照。没有运行上游 Python 工具、安装上游插件或加入运行时联网依赖。

## 生成与编辑

Responses/Chat 在规划阶段获得风格索引和与请求相关的离线资料，完成设计 brief 后，再按所选视觉方向、受众和主任务提供实现参考。共享生成提示也提供请求相关资料。Desktop 本地模型复用相同 provider；账号模式沿用服务端生成路径。

Copilot 工作区在 `app/` 外提供 `design-catalog.txt` 和 `ui-ux-pro-max-LICENSE.txt`。模型可用已有 `grep/view` 检索，无需 shell。`plan_canvas_design` 成功后，所选 brief 对应的资料写入 `design-context.md`，并随工具结果返回。检索资料不成为可见页面内容，也不整库复制到 App。

用户可以直接描述风格，例如“深色玻璃质感音乐应用”“新粗野主义活动页面”“高密度专业数据工具”。资料中的字体名称、Google Fonts 地址和 Tailwind 配置是设计参考；它们不会自动安装字体或组件。输出仍需使用现有可用资源或合法嵌入资源，满足 native HTML/CSS/JavaScript 的离线要求。

本地检索使用加权词语匹配及常见中文风格、行业词映射，并非语义向量检索或完整中文翻译。没有匹配时不套用固定主题：规划模型仍可从全部 active 风格索引选择，Copilot 也可检索完整参考文件。传给模型的字体条目去掉了 Google Fonts URL、CSS Import 和 Tailwind Config；每次提示只选择少量相关资料。

对于窄文本或内容编辑，保留已有 CSS 和交互；不会因为启用资料库而自动添加整套新主题。旧 App 没有此版权文件时，普通编辑不凭空新增它，避免把版权元数据变化误当作用户要求的有效编辑。

## 导出与验证

通过上述 AI 路径新建的 native HTML App 由宿主将完整上游版权许可写入 `canvas-assets/ui-ux-pro-max-LICENSE.txt`，即使页面没有引用字体或图标也会保留。该文件属于 canonical source，计入 64 文件、2 MiB 的总预算，随保存、历史、HTML 下载和 source ZIP 一起走。编辑时，即使模型省略或显式改写该文件，宿主仍恢复既有许可原文，再检查是否有有效内容变化。版权无需占用页面中的可见空间。

检查快照与生成结果：

```powershell
node scripts/generate_ui_ux_pro_max_catalog.mjs --check
pnpm --filter @societas/product-runtime exec tsx --test test/ui-ux-pro-max.test.ts test/ui-ux-pro-max-integration.test.ts
```

集成测试覆盖两种模型协议的规划和实现输入、Copilot 工作区实物、无素材 App 的版权及 HTML/ZIP 交付、编辑中的版权保留和无效编辑拒绝、diagram 与旧节点 UI 的范围隔离。测试使用模型协议夹具；实际风格多样性和成品质量仍需真实模型生成及桌面/手机渲染检查。

真实生成与渲染验证脚本为 `scripts/verify_ui_ux_pro_max_live.ts`。它通过真实 Copilot provider 生成同一活动清单的瑞士排版和新粗野主义页面，在 1270px 与 390px 检查内容、溢出、资源和版权，保存原始设计 brief、工具返回、源文件及截图至 `output/ui-ux-pro-max/live/`。脚本的 DOM 检查不等于视觉审美通过；截图需另行审阅。该验证不涵盖生产部署、数据库或完整产品 UI 流程。
