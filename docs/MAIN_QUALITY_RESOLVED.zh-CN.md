# Canvas 主线质量审查：已解决问题

2026-12-20 至 2026-12-21（北京时间） · [未解决问题与验证边界](MAIN_QUALITY_REMAINING.zh-CN.md) · [证据说明](EVIDENCE.md)

从 `main` 的 v1.4.35（`56496b15`）到 v1.4.72（`648e12db`），共合并 **37 个独立修复 PR**。最严重的五项涉及撤销、编辑输入、误删选区和提交恢复。最后一轮主线 E2E、HTML 回放、Web/Mobile 导出和编辑器复测均通过。历史失败及后续处理见文末；这不是对后续提交的验收结论。

| 级别 | 本次判定标准 | 已解决 |
| --- | --- | ---: |
| P0 | 大面积不可用或不可逆的严重数据损失 | 0 |
| P1 | 核心操作无法恢复、用户输入可能丢失、误删或失去唯一恢复入口 | 5 |
| P2 | 可恢复的功能、交互、无障碍或性能问题，以及会阻断交付或误导验收的问题 | 28 |
| P3 | 可维护性、工具一致性和测量准确性问题 | 4 |

每项从当时最新的 `origin/main` 开始，独立验证并 squash 合并，再更新基线。表中为 **合并提交**，不是后续自动准备版本的提交。逐项核对了提交在 `648e12db` 的历史中，且每个 PR 最终有 7 项成功检查（6 个任务和汇总 `verify`，共 259 项）；仅发布时运行的 `release-source` 不计入。文档汇总 PR 不计入这 37 项。

## P1 · 编辑与恢复

| PR · 合并提交 · 检查 | 用户看到的问题 | 修复与验证 |
| --- | --- | --- |
| [#141](https://github.com/Xiejiayun/canvas/pull/141) `7775f320` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50623993364) | 同一事务内先创建再编辑，无法重做；先改子项再删父框架，无法撤销。 | 按事务最终状态和精确删除版本校验，保留后续修改的冲突保护。两条路径均先复现；116 项测试、PostgreSQL 合同和分支 E2E 通过。 |
| [#142](https://github.com/Xiejiayun/canvas/pull/142) `73eab183` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50626155867) | 已保存海报和 3D 场景的纯文字编辑会清掉实际没发送的图片和固定引用。 | 统一校验按钮、回车和表单提交，保留草稿并提示改用画布范围。Chromium 复现后验证纯文本和带引用路径，55 项通过。 |
| [#143](https://github.com/Xiejiayun/canvas/pull/143) `cec5b888` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50628212464) | 编辑器已处理按键或输入法正在组字时，退格键仍会删除画布选区。 | 排除已消费事件、组字、键码 229 及可编辑子元素。Chromium 四类合成事件均保留选区，23 项测试通过；未代替实体输入法验收。 |
| [#175](https://github.com/Xiejiayun/canvas/pull/175) `6304cf3b` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50705177159) | 旧标签页点「放弃」能删除另一个标签页刚保存的新版草稿和回执。 | 在同一 IndexedDB 读写事务内比对所见版本再删除，冲突则刷新并提示。双连接和双标签从误删第 2 版变为保留；跨标签验证 4 轮，恢复套件 26 项通过。 |
| [#176](https://github.com/Xiejiayun/canvas/pull/176) `31be6f80` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50708580959) | 同一画布中另一项同提示词任务会让未确认提交被误标为完成，首页恢复卡消失。 | 目录计数只触发核对；项目、画布及原请求或已知生成 ID 唯一匹配才收起卡片。重叠刷新、手动重试和无关任务回归通过，产品套件 1,179 项通过。 |

## P2 · 首页、画布与持久化

| PR · 合并提交 · 检查 | 问题 | 修复与验证 |
| --- | --- | --- |
| [#144](https://github.com/Xiejiayun/canvas/pull/144) `4885f7a4` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50631220587) | 首页类型筛选读取无关画布，错误和重试也波及筛选外项目。 | 先缩小候选集，再读类型和报告失败。9 个画布的夹具中，无关读取从 5 次降至 0；Chromium、Firefox 两种宽度复测。 |
| [#145](https://github.com/Xiejiayun/canvas/pull/145) `d5ecabcc` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50632992641) | 目录刷新后，旧请求晚返回，标题与封面版本不同。 | 进行中及完成的预览均按画布范围和版本隔离。阻塞旧读取时新封面已显示，旧响应不能覆盖它；166 项通过。 |
| [#146](https://github.com/Xiejiayun/canvas/pull/146) `3d0bc75c` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50634938608) | 另一窗口更新画布后，目录已刷新，重新打开仍是旧内容。 | 按目录更新时间重新核对，保护本地编辑、生成和导航。正常刷新、503 后重试及真实数据库会话通过，相关测试 234 项。 |
| [#148](https://github.com/Xiejiayun/canvas/pull/148) `8af14de3` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50638415977) | React 严格模式回放副作用时提前关闭共享缩略图存储，误报缓存错误并重复渲染。 | 区分回放和真正卸载。真实首页浏览器场景的误报从 2 次变为 0，68 项通过。 |
| [#149](https://github.com/Xiejiayun/canvas/pull/149) `b937eaf1` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50640535235) | 没有 WebGL2 时提示重选模型，且错误条和编辑器均显示「关闭」。 | 仅在缺少本地模型数据或远程读取失败且可编辑时提供恢复，单列「关闭错误提示」。Firefox 验证编辑、保存和重开；Chromium 软件 WebGL2 验证 20 次开关。 |
| [#150](https://github.com/Xiejiayun/canvas/pull/150) `81256a4c` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50642444995) | 缓存 PNG 无法解码时没有重试入口，队列还会重复释放 URL。 | 处理图片解码失败并统一释放。Chromium 和真实 IndexedDB 中，一次重试恢复共享该版本的两张卡片；37 项通过。 |
| [#151](https://github.com/Xiejiayun/canvas/pull/151) `848558a0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50644750926) | 超过 64 张卡片时仍在使用的封面 URL 被淘汰，出现空白。 | 仅淘汰未使用的 URL。70 张挂载卡片成功解码数从 64 变为 70，解除引用后缓存缩回 64，最终释放 70 个不同 URL。 |
| [#152](https://github.com/Xiejiayun/canvas/pull/152) `5026c6bb` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50646708151) | 多标签页各自记录配额，持久化预览越过 100 张或 64 MiB 上限。 | 在同一 IndexedDB 事务中更新共享索引、图片和淘汰结果。双页分别从 112 张降至 100 张、72 MiB 降至 64 MiB；116 次并发写后保留 100 张。 |
| [#169](https://github.com/Xiejiayun/canvas/pull/169) `5f9d9cd0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50687846374) | 首次撤销时若从未打开历史或资源抽屉，历史提示出现在画布外，挤占 62 px 高度。 | 提示和样式随画布加载。复核 1600×1000、320×568 截图、键盘从旧版分叉和 HTML 回放，210 项相关测试通过。 |
| [#171](https://github.com/Xiejiayun/canvas/pull/171) `54bd5f7a` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50693853215) | 短屏首次体验和离线示例中，开始或结束跑步后看不到状态反馈。 | 就近滚动使反馈可见，保留操作焦点。8 个视口的 16 次状态转换、Enter 和空格操作均通过。 |
| [#172](https://github.com/Xiejiayun/canvas/pull/172) `a6031854` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50696902561) | 断开进度流后，一次工作区读取同时返回「已完成」和 0 个对应作品。 | 授权后只对工作区 GET 使用 PostgreSQL 可重复读只读事务。读途中并发提交时只见完整旧快照，刷新见完整新快照；29 项合同、24 次单连接池并发读、8 次恢复和完整 E2E 通过。 |
| [#177](https://github.com/Xiejiayun/canvas/pull/177) `0588375a` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50710900749) | 继续原提交时，查询回执遇到 503 或已知生成 ID 暂缺，仍会再发生成请求。 | 读失败不等于查空；已知生成回执只查不发。503 场景的 POST 总数从 2 降至 1；查空且无回执时仍可按原身份重试。87 项相关、1,182 项产品测试通过。未据请求数推断推理次数。 |

## P2 · 原型交互与导出

| PR · 合并提交 · 检查 | 问题 | 修复与验证 |
| --- | --- | --- |
| [#154](https://github.com/Xiejiayun/canvas/pull/154) `bcf8ccdb` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50652514266) | 4 个 React ZIP 解压后选到 pnpm 12.21.0，与锁文件配置不符。 | 导出项目声明 `pnpm@10.33.0` 并写明离线缓存前提。在 4 个新目录验证冻结安装、构建和交互，整体检查从 178/182 到 182/182。 |
| [#155](https://github.com/Xiejiayun/canvas/pull/155) `4d096a89` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50654724397) | 安全区 CSS 少一个右花括号，动态视口、减动画、打印和嵌入样式误入条件块。 | 补齐规则边界并用 PostCSS 验证独立顶级规则。4 个导出构建无相应 CSS 警告，182 项通过。 |
| [#157](https://github.com/Xiejiayun/canvas/pull/157) `e169ab75` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50659052358) | 从长列表进入详情时保留旧滚动量，标题高出视口 472–578 px。 | 切页对齐原型自己的窗口和滚动区，不移动宿主；后退恢复触发控件。修复前 48/48 异常，修复后 4 个视口 50/50 次内容顶部为 0。 |
| [#159](https://github.com/Xiejiayun/canvas/pull/159) `92f4ef2b` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50664981657) | 本地模拟提交的 450 ms 等待中切页，旧结果会跳走、报错或锁住新页面。 | 导航、重置和销毁时取消旧计时器并清除忙碌和反馈状态。浏览器控时验证成功、失败、返回再提交。 |
| [#160](https://github.com/Xiejiayun/canvas/pull/160) `3efa2d1d` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50666779964) | 模拟提交等待中可清空必填项，随后仍显示提交成功。 | 暂时锁定影响校验的字段和条件操作，保留导航、重置和失败重试。Web、Mobile 控时回归均先失败后通过。 |
| [#161](https://github.com/Xiejiayun/canvas/pull/161) `add475a2` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50668482120) | 不同页面复用节点 ID 时，校验错误会串页或被别页清除。 | 错误状态按具体字段对象隔离。未提交页不再出现假错误，102 项原型和 13 项交付测试通过。 |
| [#162](https://github.com/Xiejiayun/canvas/pull/162) `be0f3687` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50670292754) | 更正输入后错误虽隐藏，辅助技术仍可读到旧提示。 | 清除过期文本但保留帮助信息。检查 Chromium 无障碍树中的输入和下拉框，未将其算作真人读屏验收。 |
| [#166](https://github.com/Xiejiayun/canvas/pull/166) `c702be36` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50679087766) | 手机预览中的页面选择器跟不上内部导航，切页丢输入，切换 Fit 回到首页。 | 预览和父窗口双向同步已声明的页面 ID。选页沿用当前表单并保留键盘焦点；换框重建时从当前页启动，下载文件不参与通信。6 个视口、12 项编辑器及 182 项原型检查通过。 |

## P2 · 验收与发布可靠性

下列项目修复的是验收过程、依赖或说明，不代表产品运行时发生了同名故障。

| PR · 合并提交 · 检查 | 问题 | 修复与验证 |
| --- | --- | --- |
| [#147](https://github.com/Xiejiayun/canvas/pull/147) `733e88ad` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50636731913) | 404 路由提示测试依赖 1 ms 真实时钟，导致 [v1.4.40 主线 CI 失败](https://github.com/Xiejiayun/canvas/actions/runs/50634022545)。 | 使用原有可注入时钟，保留次数、提示和真实本地重试断言。300 次中 6 次异常变为 300/300 通过。 |
| [#153](https://github.com/Xiejiayun/canvas/pull/153) `d50c65d1` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50648894711) | 文档对自动部署、回滚和本地验收给出矛盾指引。 | 对照真实工作流和运行记录校正 6 份说明：主线准备版本、精确 SHA 校验、条件部署、默认人工恢复。检查 230 个链接；未改工作流。 |
| [#156](https://github.com/Xiejiayun/canvas/pull/156) `a17492d0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50656811731) | 编辑器验收错误等待首页，未验证预览及下载 HTML 从当前编辑页启动。 | 先核对选中页的标签，再切回首页核对标题并返回，保留焦点和网络断言。连续 3 轮各 12/12。 |
| [#158](https://github.com/Xiejiayun/canvas/pull/158) `be84d38c` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50662733971) | 资源重做测试在客户端版本尚未追平、仍只读时拖动。 | 等版本一致和目标 B 可拖动后使用真实鼠标，检查写入确实指向 B。注入 0–550 ms 延迟，3/6 变为 6/6；另有 46 项通过。 |
| [#163](https://github.com/Xiejiayun/canvas/pull/163) `6796f0a5` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50672286639) | 点击只落在 iframe 时，列表的同名标题也可能让详情检查通过。 | 先指向并点击实际按钮，再要求详情一级标题。转场从 39/50 到 100/100，完整编辑器连续 3 轮各 12/12。 |
| [#164](https://github.com/Xiejiayun/canvas/pull/164) `16a66ce0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50674230367) | 冻结安装后，根目录 7 个实时验证入口找不到 SDK，另有一处类型引用。 | 在根开发依赖声明已使用的 `@github/copilot-sdk` 1.0.13，离线冻结安装、导入和 176 项 CI 工具测试通过。没有调用模型。 |
| [#168](https://github.com/Xiejiayun/canvas/pull/168) `f99426e0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50684001705) | HTML 验收在首页等待旧请求超时，也沿用过时的 Keep、编辑和历史版本语义。 | 对齐目录加载、内联编辑及画布所选版本与作品头的区别。新增显式 `--replay`，真实浏览器和数据库连续 3 轮通过创建、编辑、导出、重启与恢复。 |
| [#174](https://github.com/Xiejiayun/canvas/pull/174) `1ec88b31` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50702812421) | 恢复夹具的单次 503 可被后台刷新先消耗，使手动重试的错误断言超时。 | 只对原画布持续模拟读失败直到出现错误，确认后台和手动两次读取，仍禁止重复提交。独立 4 轮和组合套件 26 项通过。 |

## P3 · 可维护性与测量

| PR · 合并提交 · 检查 | 问题 | 修复与验证 |
| --- | --- | --- |
| [#165](https://github.com/Xiejiayun/canvas/pull/165) `53f188d0` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50676527954) | 17 个脚本依赖其他包的 Playwright 安装目录，类型解析不稳定。 | 改用根依赖 1.61.1 的标准导入。编辑器和原型脚本原有 7、12 条严格类型诊断均清零，12/12、182/182 通过。 |
| [#167](https://github.com/Xiejiayun/canvas/pull/167) `609cb695` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50680690581) | 完整 Chromium 和无头 shell 的 CDP 起始文档不一致。 | 明确使用 `about:blank`，保留双实例隔离和关闭断言。48 次均为空白文档，完整 Chromium 8 项、默认性能测试 33 项通过。 |
| [#170](https://github.com/Xiejiayun/canvas/pull/170) `64a5d76f` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50691856511) | 根类型检查漏掉验收脚本，13 个文件有 68 条严格诊断。 | 将 54 个脚本文件纳入检查，保留 49 个工作区包，明确数据库、DOM 和响应类型并复用已绑定 CDP 页面。诊断清零，分支 E2E 及 HTML 回放通过。 |
| [#173](https://github.com/Xiejiayun/canvas/pull/173) `ca278229` [CI](https://github.com/Xiejiayun/canvas/actions/runs/50699193950) | 百卡测量中 33.3 ms 未计慢帧，整数分位边界多取一位。 | 按最近秩计算分位，按原始帧间隔严格大于 33 ms 计数，保留原始间隔及来源哈希。35 项测试、分支 1,407 个间隔独立复算通过。这是统计修复，不是产品加速。 |

## 八轮主线 E2E

这里只统计更新到对应主线提交后的本地 `pnpm test:e2e`，不把分支复测、单个脚本或 GitHub Actions 的部分合同当成完整 E2E。时间单位为秒。带「九阶段」的轮次还跑了完整的 `pnpm ci:local` 和 `pnpm ci:verify`。

| 轮次 | 版本 · 主线提交 | 本地结果 | 同一版本的托管记录 |
| ---: | --- | --- | --- |
| 1 | 1.4.38 `767e538f` | 通过 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50629401562) · [部署成功](https://github.com/Xiejiayun/canvas/actions/runs/50630340468) |
| 2 | 1.4.48 `25f2a8ea` | 通过，636.307；九阶段通过 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50650121356) · [部署成功](https://github.com/Xiejiayun/canvas/actions/runs/50651599562) |
| 3 | 1.4.60 `b16bb07e` | 通过，约 700 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50677583176) · [部署成功](https://github.com/Xiejiayun/canvas/actions/runs/50679041733) |
| 4 | 1.4.61 `0bd41b5d` | 通过，约 647；另跑 HTML 脚本超时，见 #168 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50680235669) · [部署成功](https://github.com/Xiejiayun/canvas/actions/runs/50681779302) |
| 5 | 1.4.65 `98e2faed` | **失败**，约 258；断流恢复断言 `0 !== 1`，见 #172 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50693136945) · [被新版本替代，未部署](https://github.com/Xiejiayun/canvas/actions/runs/50694357871) |
| 6 | 1.4.67 `80e5b0d3` | 通过，约 646；原断言未放宽，HTML 回放通过 | [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50698295124) · [部署成功](https://github.com/Xiejiayun/canvas/actions/runs/50699692518) |
| 7 | 1.4.68 `14a24928` | 通过，628.489；九阶段及 HTML 回放通过 | [CI 失败](https://github.com/Xiejiayun/canvas/actions/runs/50700258032/job/156447325965) · [准备终止，未部署](https://github.com/Xiejiayun/canvas/actions/runs/50700229685)，见 #174 |
| 8 | 1.4.72 `648e12db` | 通过，587.380；九阶段及独立复测通过 | [准备](https://github.com/Xiejiayun/canvas/actions/runs/50712610378) · [CI 通过](https://github.com/Xiejiayun/canvas/actions/runs/50712635887) · [部署和就绪检查成功](https://github.com/Xiejiayun/canvas/actions/runs/50713766785) |

## v1.4.72 验证范围与复现

- 2026-12-21 10:13:49–10:55:13，独立工作树开始和结束均干净。提交 `648e12db5732ff0b35b2376c89e559d276e4e7de`，源码 SHA-256 `08a11cfa50b106ffa4cd20084ac9a1d048fee0325e6fefeecfcccc33ccb27d5c`。回执验证通过，另核对了 9 份阶段日志的 SHA-256。
- Windows x64 10.0.26300，Node 26.13.0，pnpm 10.33.0，Python 3.12.16，隔离的真实 PostgreSQL 16.14。9 个阶段共 2,484.434 秒：冻结安装、版本、lint、类型、测试、构建、数据库、渲染测量、E2E。
- `pnpm test` 通过 5,201 项（Node 2,041、Vitest 3,160，含产品 1,182）；既有 12 项跳过（Linux Azure 包装脚本 1、平台或浏览器限定 10、Docker 1），未记为通过。独立 PostgreSQL 阶段 297 项通过、无跳过。渲染测量仅是共享主机报告，详见[性能观察](MAIN_QUALITY_REMAINING.zh-CN.md)。
- E2E 覆盖场景建模、画布会话、断流恢复、多页生成、原生编辑及导出历史、评审、个人工作流与图片，以及 Electron IPC、SQLite 和进程重启。浏览器、持久化与进程真实运行；身份和模型使用本地受控夹具。
- 10:55–10:59 独立复测：HTML `--replay` 24/24 个核心检查（`harness-preflight`，含 HTML、ZIP、PNG、PDF 和重启恢复）；Web/Mobile 原型及导出 182/182；编辑器 12/12。回放不等同于实时模型验收。
- 另用生产构建的本地预览和匿名 HTTP 夹具，检查 Chromium 149、Firefox 151 各 320×568、390×844、844×390、1440×900。8/8 组合无横向溢出；核对搜索和菜单、Escape 返回焦点、示例键盘操作、状态可见和草稿保留。检查截图及请求，未观察到意外外网请求、业务写入或脚本异常。

在对应的干净提交上，按[本地 CI](LOCAL_CI.md)准备浏览器、Python 和隔离数据库，按[原型验证](WEB_MOBILE_PROTOTYPES.md#reproduce-verification)确保离线依赖已缓存。下列命令按顺序运行，`ci:local` 已含 E2E；只复跑 E2E 时使用 `pnpm test:e2e`。

```powershell
pnpm ci:local --output output/local-ci/receipt-1.4.72.json
pnpm ci:verify --receipt output/local-ci/receipt-1.4.72.json
pnpm exec tsx scripts/verify_html_apps.ts --replay
pnpm exec tsx scripts/verify_web_mobile_prototypes.ts
```

编辑器单独启动 `pnpm --filter @societas/product exec vite --host 127.0.0.1 --port 5187 --strictPort`，另一个终端运行 `pnpm exec tsx scripts/verify_web_mobile_editor.ts http://127.0.0.1:5187`。HTML 脚本省略 `--replay` 会进入实时模式，不属于以上复现范围。

本地 `output/` 下的回执、原始日志、截图和导出物未作为可下载附件发布。表内链接指向实际 PR 和托管运行；托管 CI、本地回执和自动部署是三类独立证据。这里记录已有自动工作流的结果，不是手动发布或回滚授权。
