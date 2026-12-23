# Canvas 主线质量审查：已解决问题

## 2026-12-22 至 12-23 · v1.4.115

从 `main` v1.4.73（`ecf02f02`）到 v1.4.115（`2d2b3f51`），**42 个修复 PR 均已合并**。其中 4 项 P1：切回画布会丢工作流草稿，切换工作流后可能暂停错误的调度，放置资源和新建原生作品返回较晚时可能抢走选区。后两项会让恢复或删除作用于错误的卡片。

[修复明细](#修复明细) · [性能复核](#性能复核) · [主线复测](#本轮主线复测) · [验收与复现](#本轮验收与复现) · [发布范围](#合并前失败与发布范围) · [未解决问题与验证边界](MAIN_QUALITY_REMAINING.zh-CN.md)

**主线验收：** 截至本轮代码版本，33 轮 E2E 中 29 次通过，4 次失败。四次均在同一提交不改断言、等待或重试策略，重新运行完整命令后通过。第 33 轮随 v1.4.115 的九阶段本地 CI 通过。第 13、25 轮的建连错误和第 19、29 轮的工作台加载错误仍需跟进，不计为已解决。

| 级别 | 本轮判定标准 | 已解决 |
| --- | --- | ---: |
| P0 | 大面积不可用或不可逆的严重数据损失 | 0 |
| P1 | 核心操作可能丢失输入或错误地修改、恢复、删除其他对象 | 4 |
| P2 | 可恢复的功能、交互、无障碍或性能问题，或会阻断交付、误导验收的问题 | 30 |
| P3 | 代码维护、文案、测量或故障诊断问题 | 8 |

逐项核对了 PR 回执、`main` 上的合并提交、父提交及紧随其后的版本来源。每次合并后更新主线；遇到其他问题阻断检查时，先独立修复阻断项，再把最新主线同步回原分支重验。每个 PR 最终均有 7 个成功检查（6 个任务和汇总 `verify`），共 **294 个**。仅发布时运行的 `release-source` 和汇总文档 PR 不计入。表内单项测试可能重叠，不能相加当作独立测试总数。

### 修复明细

按合并时间排序。提交列是 squash 提交，不是随后自动生成的版本提交；CI 链接指向各 PR 最后通过的那一轮。

| 级别 · PR | 影响与修复 | 验证证据 | 合并提交 · PR 检查 |
| --- | --- | --- | --- |
| P1 [#179](https://github.com/Xiejiayun/canvas/pull/179) | 切回画布会丢弃未保存的工作流。仅在有修改或上传时保留编辑器，隐藏期间停用快捷键和轮询；新建、切图、退出和登出时保护草稿。 | 在实际工作台中用受控接口切换、返回并保存；检查隐藏时 Delete / Esc 不误操作。相关 90 项通过。 | `fb438e5a` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/50997439291) |
| P1 [#180](https://github.com/Xiejiayun/canvas/pull/180) | 切到工作流 B 后，旧调度按钮仍可暂停 A。按项目和图隔离列表、表单、历史及在途请求。 | Chromium 和 Firefox 中复现切换后向 A 发暂停请求；修复后同一操作只读取 A、B 的列表。相关 91 项通过。 | `430b3c2e` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51003320019) |
| P2 [#182](https://github.com/Xiejiayun/canvas/pull/182) | 手动恢复或放弃后，旧的首页读取结果会让卡片重新出现。推进恢复记录前复核当前版本和编辑状态，忽略旧请求的错误。 | 在实际 App 与 IndexedDB 上延后受控响应，复现第 6 版已完成后第 4 版重新显示；回归通过，浏览器重复验证 2 次。 | `1893c851` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51009589736) |
| P1 [#181](https://github.com/Xiejiayun/canvas/pull/181) | 放置或分叉后的迟到刷新会抢走新选区，使恢复落在别的卡片上。完成时核对发起时的选择，拖放不强行聚焦。 | 延迟刷新期间重新选 B，原来会恢复新卡，修复后保留 B；也覆盖取消后重选。同步 #182 的主线后 151 项通过。 | `6f4a1fb7` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51012330581) |
| P2 [#183](https://github.com/Xiejiayun/canvas/pull/183) | 同图旧轮询可把已暂停状态改回运行中。操作使早先的轮询失效，结束后重启轮询。 | 双浏览器延后列表响应。原状态为「暂停→运行→暂停」，修复后全程保持暂停；相关 92 项通过。 | `bd2ec3e2` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51018127587) |
| P2 [#184](https://github.com/Xiejiayun/canvas/pull/184) | 短屏裁掉调度抽屉末端的操作。工具栏下改用单一滚动区并保留操作入口。 | 每个浏览器 4 个视口 × 3 种频率，滚动后末项可达从 2/12 提升到 12/12；Chromium 模拟触摸暂停从 0/3 到 3/3。 | `e4232f1a` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51022117605) |
| P2 [#185](https://github.com/Xiejiayun/canvas/pull/185) | 手机首次进入且未选块时没有运行历史、重试或取消入口。增加运行状态按钮，在恢复失败或运行启动时打开，关闭后归还焦点。 | 双浏览器各 4 个视口：重试可达从 1/4 到 4/4，取消从 3/12 到 12/12。390 px 下另用 PostgreSQL 和受控模型验证取消。 | `14cf6cc4` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51026968552) |
| P2 [#186](https://github.com/Xiejiayun/canvas/pull/186) | IndexedDB 打开失败、被关闭或版本改变后，提交恢复、原生草稿和缩略图可能一直不可读。统一连接失效、重开、释放和迟到成功处理。 | 在隔离 Chromium 测试来源清除存储，3 个库由 `InvalidStateError` 变为都可读；双浏览器再写再读通过。112 项及原生编辑集成通过。重连不恢复被清除的数据。 | `5931c5d6` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51031814234) |
| P2 [#187](https://github.com/Xiejiayun/canvas/pull/187) | 工作流目录读取失败被当作空列表，误导用户新建。区分加载、失败和真实空列表，读者也可以重试。 | 双浏览器、3 个视口下，连续失败后可重试从 0/18 到 18/18；最终 12 次显示既有图、6 次确认为空，均无创建请求。 | `55e370f0` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51035162749) |
| P2 [#188](https://github.com/Xiejiayun/canvas/pull/188) | 大草稿和图片逐字节展开阻塞主线程。复用带能力检测的转换函数，不支持原生方法时使用预分配或分段处理。 | 逐字节核对结果并拒绝 7 种非法输入；相关 82 项、两项 Electron 验证和本地图片集成通过。耗时见下表。 | `dae681e0` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51041273637) |
| P2 [#189](https://github.com/Xiejiayun/canvas/pull/189) | 分包样式下载失败后，重试会打开没有样式的页面。仅记录本次导入失败的样式，显式重试成功后才显示模块。 | 生产构建注入 503，768 px 下示例从错位的 602 px 恢复为正常网格（内容宽 718 px）。双浏览器单次、连续、两样式失败及重试中关闭共 24 次均恢复，输入未丢失。 | `d9abd9d4` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51044719690) |
| P2 [#190](https://github.com/Xiejiayun/canvas/pull/190) | 空场景上的工具挡住示例和模型导入按钮。空场景改为单列滚动，载入模型后恢复原布局。 | 9 个视口中，滚动后导入按钮可点击：Chromium 3/9 → 9/9，Firefox 5/9 → 9/9；反向滚动后视角控件中心命中各 22/63 → 63/63。覆盖 Tab 和文件选择器，另有 209 项单测通过。 | `c5548494` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51051809490) |
| P2 [#191](https://github.com/Xiejiayun/canvas/pull/191) | 工作台上方的版本操作、验收和 AI 表单挤没场景、海报编辑区。宿主内滚动，矮屏可直接定位到顶部、工具和画布底部。 | Chromium 11 个视口下，场景和海报视区为零的个数分别从 5、7 降到 0；5 个矮屏共 30 次模拟触摸跳转命中，核对键盘返回及 WebGL 缩放截图。相关浏览器测试 6 项通过。 | `1728c8cf` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51059182316) |
| P2 [#192](https://github.com/Xiejiayun/canvas/pull/192) | 窄屏下重做、聚焦、保存或添加菜单末项出界。工具栏自适应换行，紧凑布局保留全部操作。 | Chromium、Firefox 各覆盖 26 种尺寸 × 2 个文档版本 × 2 种保存布局。每浏览器 2,080 个按钮检查，边界裁切 27 → 0，中心不命中 20 → 0。另在 Chromium 中实际重做、聚焦并用 Esc 收起菜单。 | `79b0fef5` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51065986195) |
| P2 [#193](https://github.com/Xiejiayun/canvas/pull/193) | 矮屏测量面板只剩 26 px，取点还会挡住模型并丢焦。面板按剩余高度布局，取点时只保留顶部操作条，退出还焦。 | 16 种尺寸下，双浏览器单位控件命中各 10/16 → 16/16；Chromium 可进入取点的尺寸中，模型中心命中 6/10 → 16/16，直接 Esc 退出 0/10 → 16/16。核对 2.5 米输入和文档不变。 | `3362d0bf` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51071223991) |
| P2 [#194](https://github.com/Xiejiayun/canvas/pull/194) | 载入日光客厅逐字符解码 2.16 MB 归档，阻塞界面。改用已有的批量解码器，保留大小限制和兼容路径。 | Chromium / Firefox 解码中位数从 152 / 61 ms 降至 1.4 / 7 ms。210 项通过；产品宿主刷新后从 IndexedDB 恢复，再离线导出，121 节点、3 视角和 1 个模型与草稿一致，未调用远端资源接口。 | `80ef64cc` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51078125202) |
| P2 [#196](https://github.com/Xiejiayun/canvas/pull/196) | 机型已保存，画布选择框可能仍是旧值，导致验收偶发失败。改为限时等待指定机型，保留源文件、同尺寸机型、实际尺寸及重载检查。 | 延后画布更新 200 ms，旧断言读到 SE 3 而非 iPhone 16，新断言通过；保持旧值 15 秒仍在 5 秒时失败。原场景 3/3 通过，另有 38 项相关测试通过。 | `d5975319` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51087140439) |
| P2 [#195](https://github.com/Xiejiayun/canvas/pull/195) | 日光客厅分包加载失败时只显示技术错误，同页再点不会重新请求。提示改用桌面样例或先备份再联网刷新，不强制刷新，保留原始错误。 | 受控 503 后草稿和上传没有误写，编辑输入仍在；手动刷新才发起第二次请求。Chromium 载入、重开和离线导出比对通过；Firefox 仅验证界面。场景单测 213 项通过。 | `092ccc83` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51090754957) |
| P2 [#197](https://github.com/Xiejiayun/canvas/pull/197) | 多轮缩小截图时沿用上轮已取整的尺寸，导致合规的 HTML 验收结果被比例校验拒收。每轮改用原始视口和累计比例，保留校验及字节预算。 | Chromium 与 Firefox 横、竖屏各 9 帧，原始 PNG 一致。900 × 914 从 506 × 515 改为 506 × 514，四组全部由拒收转为通过；1024 × 1026 三个限额也都通过。 | `e17b666d` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51097563074) |
| P2 [#198](https://github.com/Xiejiayun/canvas/pull/198) | HTML 截图每缩小一档都要传回、解码同一原图。改为一次传入候选尺寸，复用位图和画布，返回首张合规图片并释放位图。宿主仍校验结果。 | Chromium / Firefox 每帧 333,333 字节预算下，传输 4 → 1 次，缩放中位数 1,019.5 / 689.1 → 129.5 / 164.7 ms；36 帧结果哈希一致。Electron、本地协议与 HTTP 验证通过，Linux 运行器 72 项全部通过。 | `4f5a2a32` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51102261547) |
| P2 [#199](https://github.com/Xiejiayun/canvas/pull/199) | 协作状态重复上报会挤占保存额度，离开画布后还可能重新显示在线。每个画布合并光标、视口、选区和活动状态，初次批处理 120 ms、连续批次相隔至少 750 ms。离开时取消排队，未放宽服务端限制。 | 单页 130 次移动：协作写入 133 → 32，最终坐标相同，移动期间 429 从 13 → 0，保存从 429 → 200。另做 40 次重开后 4 次写入均成功；3 次切换均无迟到更新。相关测试 399 项通过。 | `0990ff34` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51107794091) |
| P3 [#200](https://github.com/Xiejiayun/canvas/pull/200) | HTML 验收把辅助重挂浏览器子页面当作成功断言，导致同一套验收出现 24 到 30 项通过。将这些步骤单独写入 diagnostics 和 INFO。 | 4 次完整回放的功能项与旧记录逐项同序，均为 24 项通过；辅助步骤各 0、0、6、5 次。入口脚本 503 仍在 4 项通过后超时失败，退出码为 1。 | `1566f707` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51112802314) |
| P2 [#201](https://github.com/Xiejiayun/canvas/pull/201) | 从工作流返回画布时，等待新成员和任务列表期间，仍能跟随已离开的成员，且旧光标和运行标记会重现。离开时清空快照并取消上报，每次加入单独跟踪读取进度。 | 原浏览器测试在等待响应时查到 3 处旧界面；修复后为 0，两次受控回放确认首次轮询从第 29 版改为从 0 开始，随后正确显示新成员。132 项产品测试、7 项服务端测试通过。 | `406dd367` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51116843491) |
| P2 [#202](https://github.com/Xiejiayun/canvas/pull/202) | 发布准备在 GitHub 读取任务列表短暂返回 503 时退出，即使原 CI 稍后成功也不会继续。仅对明确的 502、503、504 读取失败退避 10、20 秒，继续观察同一轮 CI。 | 用真实工作流脚本配合受控命令回放，旧版失败；修后覆盖 11 种成功与失败路径。180 项 CI 测试、38 项版本测试通过。未重跑或绕过发布门禁。 | `bd72d5ed` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51121913376) |
| P2 [#203](https://github.com/Xiejiayun/canvas/pull/203) | 原任务读取失败时聊天和保留卡片重复报错，重试时还显示旧提示。改为只在对应卡片报告一次，重试时清除；独立存储错误仍全局提示。 | 受控断开连接后，540 px 与 390 px 下核对键盘恢复和新草稿。相关 100 项通过；真实 PostgreSQL 原生专项约 227 秒通过，两次请求复用一个任务、一次受控模型调用。不代表本机连接问题已解决。 | `c1001d93` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51127167784) |
| P2 [#204](https://github.com/Xiejiayun/canvas/pull/204) | 另一标签页推进提交后，原标签页卡片的操作已更新，但缓存错误会盖住新的进度或已保存结果。原任务和生成的临时错误只对产生它的记录版本生效。 | 真实 Chromium 和共享 IndexedDB、受控 HTTP：原任务新错误出现次数 0 → 1，已保存结果的旧错误 1 → 0。两个浏览器用例再次随 100 项相关测试通过，未重复创建，保留新草稿。 | `b4c8c1c6` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51131944789) |
| P2 [#205](https://github.com/Xiejiayun/canvas/pull/205) | 放弃本机记录或由其他标签页确认原生成后，画布仍保留空白失败卡和两处未确认提示。仅在完整读回后移除失效占位、相关选区和撤销目标，展示其余作品。 | 两种场景的旧提示均从 2 处降到 0，草稿保留，未自动改选或重复生成。模拟部分读回时保留原卡，恢复后能继续操作。画布、恢复、输入与存储相关 207 项通过。 | `7f125b8e` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51139125556) |
| P2 [#207](https://github.com/Xiejiayun/canvas/pull/207) | 放弃生成记录的验收只等侧栏消失就检查画布，可能在两次渲染之间误报。先确认画布上实际出现提示，再限时等到全页的未确认提示为零。 | Chromium / Firefox 各一次本地观察，两处清理相隔 8.8 / 43 ms。受控延迟画布更新 350 ms，原断言失败、修后通过；不移除则仍失败。未改产品行为，相关测试 127 项通过。 | `6c8374a6` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51153423857) |
| P2 [#206](https://github.com/Xiejiayun/canvas/pull/206) | 同一作品的连续聚焦指令按作品 ID 去重，平移后按 Enter 或双击标题无法回到中心。现在区分主动聚焦与普通重绘，重复指令也会生效。 | Chromium / Firefox 中平移 225 px 后分别用键盘和双击聚焦，中心偏移均回到 1 px 以内；单击不移动。原相关测试 154 项通过，同步 #207 后复验 161 项通过。 | `aeca7260` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51156606419) |
| P2 [#208](https://github.com/Xiejiayun/canvas/pull/208) | 查看保留的生成结果时仍选中首张，目标可能在视口外。按已确认的生成编号定位，重复打开保持缩放，折叠时定位分组。仅最后一次打开可聚焦，保留用户后续选择。 | 原浏览器断言仍为「原作品」而非第三张。修后 Chromium / Firefox 依次打开第 3、3、1、2 张，中心偏移均为 0 px；两种响应顺序、手动清空、折叠不展开和新草稿均核对。相关 208 项通过。 | `7502e173` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51163404448) |
| P3 [#209](https://github.com/Xiejiayun/canvas/pull/209) | HTML 回放白屏时，原报告无法区分脚本异常、入口请求中断与 HTTP 错误。新增脱敏的页面异常类别、入口标志、时间及状态或网络码，按请求去重，不重试。 | 注入三种错误前后均在原断言失败，截图相同，失败线索从各 0 条变为各 1 条：TypeError、503、net::ERR_FAILED。正常回放原 24 项通过；新增 Chromium 回归单独连续通过 3 次。没有认定原白屏根因。 | `acb8531e` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51169711518) |
| P1 [#210](https://github.com/Xiejiayun/canvas/pull/210) | 新建场景或海报时，迟到响应会抢走选区，Delete 指向新卡。按发起时的会话和选区身份，在画布刷新时判断是否聚焦。 | Chromium / Firefox 各 5 种场景：改选、清空和重选保留视口，删除目标从新卡变为所选卡（本地拦截）；未改选仍聚焦。相关 162 项及真实 PostgreSQL 原生专项通过。 | `c024937a` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51175777067) |
| P2 [#211](https://github.com/Xiejiayun/canvas/pull/211) | 双击聚焦后改选会同时高亮两张卡，清空后仍残留一圈。只给当前选区绘制边框与阴影，保留编辑、视口定位和键盘焦点。 | 浏览器回归先失败后通过。Chromium / Firefox 各在默认、减少动效下执行聚焦 A、选 B、清空、Enter 聚焦 B、选 A；高亮数量从 1/2/1/1/2 变为 1/1/0/1/1。相关 139 项通过。 | `0b862468` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51179820093) |
| P2 [#212](https://github.com/Xiejiayun/canvas/pull/212) | 重试加载会卸载按钮，失败后焦点丢失且提示不变。现在保留原按钮，等待时阻止重复操作，再次失败提示先保存再手动刷新。 | 两项回归先失败后通过。Chromium / Firefox × 桌面 / 窄屏 × 脚本 / 样式 503 共 8 组，焦点从正文回到重试按钮，草稿均保留。另用 Tab 验证焦点圈。样式第三次请求成功，脚本未重新请求。相关 71 项通过。 | `25126ed9` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51184752708) |
| P2 [#213](https://github.com/Xiejiayun/canvas/pull/213) | 删除画布提交时两按钮禁用，失败后焦点丢到正文，短横屏下操作按钮不可见。等待时聚焦对话框，失败后恢复到取消按钮，并给滚动区保留焦点圈空间。 | 三个尺寸的浏览器回归先失败后通过。Chromium / Firefox 各用桌面、窄屏和短横屏模拟延迟 503，6/6 恢复焦点，横屏可点击按钮从 0 个变为 2 个。等待时按 Enter、Esc 不重复提交或关闭。相关 67 项通过。 | `98dda131` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51189107925) |
| P3 [#214](https://github.com/Xiejiayun/canvas/pull/214) | 工作台加载失败时，验收报告漏掉被捕获的异常和没有 HTTP 响应的请求。仅在会话验收记录主框架同源脚本错误、工作台响应状态及异常类别，不保存原始地址或消息。 | 中断、503、200 后抛错在改动前后均触发原断言，六次截图与第 19 轮相同。新增记录分别为 net::ERR_FAILED、503、200，捕获均为 TypeError。正常会话 13 项通过；CDP 与性能相关 36 项通过。没有认定历史根因。 | `9836074a` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51193437947) |
| P3 [#215](https://github.com/Xiejiayun/canvas/pull/215) | 海报编辑器的 TSX 浏览器宿主漏检，两个编辑器有 26 个冗余 React 默认导入。补齐检查范围、启用局部未使用项检查，只改导入及 20 条适配哈希，原件不变。 | 51 份配置对目标文件从 1,403/1,404 到全覆盖。两个包严格检查从 26 条报错到 0，516 项单测及浏览器门禁通过，实际导出类型双向兼容。Chromium 宿主 20 轮，Firefox 保存重开通过，后者无 WebGL2。 | `1c812061` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51197798788) |
| P2 [#216](https://github.com/Xiejiayun/canvas/pull/216) | 预览失败时重试会卸载按钮、丢失键盘焦点，悬停还会显示原始模块地址。保留按钮和状态提示；恢复后只在仍有焦点时转到打开按钮，持续失败时提示先保存再刷新。 | 回归先失败后通过，相关 74 项通过。开发与构建模式、Chromium / Firefox 各测脚本失败、损坏位图和焦点移走，两轮 24/24 通过。损坏缓存可直接重建，失败的脚本需要手动刷新。 | `fb1a4e40` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51205471798) |
| P3 [#217](https://github.com/Xiejiayun/canvas/pull/217) | 原生作品卡片和版本历史显示「1 pages」等错误复数。按数量区分页、图层、对象、源文件和版本的单复数，历史对比按目标数量显示单位。 | 新增或加强的 4 项断言先失败后通过，共 65 项通过。Chromium / Firefox 开发与构建模式 12 种预览场景通过，4 处失败卡片都显示「1 page · 0 layers · v1」，24 个键盘停靠点无溢出。 | `98f6a42d` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51209902718) |
| P3 [#218](https://github.com/Xiejiayun/canvas/pull/218) | 海报编辑器声明打包把实际调用的页面可见性函数报为未使用。改为从核心包直接转导值和类型，保留运行时调用，仅更新一条适配哈希。 | 改前构建两次均告警，改后两次均无该告警。13 份产物（不含映射）中三份声明、CSS 和两份脚本逐字节一致，另外七份仅涉及分包引用、绑定别名和导出顺序。95 份原件和 8 种字体校验、303 项单测、六页导出及双浏览器宿主验证通过。 | `5346aedd` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51214081449) |
| P3 [#219](https://github.com/Xiejiayun/canvas/pull/219) | 恢复验收在重开中断任务时只报告页面超时，无法判断工作台加载在哪一步失败。将会话诊断接入恢复脚本，按浏览器页面分别记录，不改变重试、超时或断言。 | 改前和改后三类受控故障均在原处失败，六次截图都与第 29 轮一致。新记录区分网络错误、503 和 200 后抛错。正常恢复 8/8、会话 13/13 通过；另有 43 项自动检查通过。未认定偶发故障根因。 | `09849387` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51220250306) |
| P3 [#220](https://github.com/Xiejiayun/canvas/pull/220) | 工作台单页、单步进度仍显示「1 pages」「1 steps」等错误复数。让生成卡片、协作与分组、任务和工作流计数共用规则，保留入口草稿未完成语义。 | 8 项回归先失败，修复后 103 项及另 58 项通过。双浏览器验证 8 组生成和键盘交互、24 组工作流恢复或取消，无页面错误和横向溢出；分页生成另有 28 项通过。 | `f05a0234` · [CI](https://github.com/Xiejiayun/canvas/actions/runs/51224526874) |

### 性能复核

**草稿与图片（#188）。** 在同一台 Windows 主机上使用 8 MiB 合成草稿、2 MiB 合成图片字节和受控 IPC，预热 1 次、实测 10 次。表中为最近秩 P50，单位 ms；三列分别为「原实现 → 新实现 → 禁用原生方法后的兼容实现」。不含真实磁盘、编码图片内容或远端上传成本。兼容路径仍可能产生长任务。

| 浏览器 | 草稿写入 | 草稿读取 | 图片转 File |
| --- | ---: | ---: | ---: |
| Chromium 149 | 617.5 → 4 → 29 | 265.5 → 2 → 54.3 | 151.3 → 1.7 → 8.1 |
| Firefox 151 | 320 → 17 → 46 | 290 → 9 → 43 | 59 → 3 → 10 |

**日光客厅（#194）。** 以 `1915ac07` 为基线，在同一工作树改动前后测试 2,160,392 字节的原始 ZIP，校验归档、三套配色及导入资源。模块缓存预热 3 次、实测 20 次。下表是读出示例字节的 P50 / P95（ms），并不包含首次下载、导入或绘制。

| 浏览器 | 逐字符映射 | 批量解码 | 禁用原生方法 |
| --- | ---: | ---: | ---: |
| Chromium 149 | 152 / 162.2 | 1.4 / 1.7 | 24.3 / 24.7 |
| Firefox 151 | 61 / 78 | 7 / 9 | 32 / 40 |

另测 Chromium 149 的实际点击链路。生产构建的编辑器嵌入测试宿主，使用内存草稿而非产品 IndexedDB，1440 × 1000、SwiftShader、回环网络、未压缩 JS、开启跟踪。每组新建浏览器上下文冷开一次、复用缓存再开一次，共 5 组，取各阶段中位数。前两行从导航开始，后三行从点击「载入日光客厅」开始。首次绘制指 WebGL 绘制调用，下一帧指随后的 `requestAnimationFrame` 回调，两者均不代表屏幕呈现完成。

| 阶段（ms） | 冷开：改前 → 改后 | 暖开：改前 → 改后 |
| --- | ---: | ---: |
| 空场景首次绘制 / 下一帧 | 320.1 / 1,225.3 → 316.9 / 1,211.2 | 165.4 / 1,058.3 → 160.4 / 1,056.4 |
| 浏览器真实点击载入按钮 | 1,298.3 → 1,282.6 | 1,119.7 → 1,119.5 |
| 展示模式控件启用 | 473.3 → 313.2 | 434 → 262.4 |
| 示例首次绘制 / 下一帧 | 505.2 / 1,493.4 → 341.4 / 1,331.4 | 458.4 / 1,431.1 → 287 / 1,285.9 |
| 浏览器真实点击返回编辑 | 1,764.4 → 1,614.7 | 1,683.8 → 1,583.6 |

改后冷开，示例加载前的脚本与示例分包的 `transferSize` 分别为 1,429,876 和 2,880,855 字节，暖开均为 0；冷开示例请求用时 11.5 ms。跟踪中，按脚本归类的 `v8.compileModule` 事件分别合计 68 和 31 **微秒**；按点击前后分组的后台 `BackgroundCompileTask::Run` 分别合计 44.3 和 0.1 **毫秒**。这些是事件时长，不是完整解析耗时，不能相加代替墙钟时间。测量包含浏览器自动化等待，不能由按钮启用或解码耗时推算真实设备可交互时间。

**HTML 验收截图（#198）。** 基线 `0bde55b0`，用浏览器运行器的密集像素用例，在 Playwright 中复用同一张 1280 × 844 的真实截图；受控适配器调用共享检查器，预热一次后测五次。时间只累计每帧在缩放用 `evaluate` 中花费的时间，表中给出 P50（ms），不含截图、模型或 HTTP。字节是单帧缩放表达式的 UTF-8 总长，不是网络流量。

| 浏览器 | 单帧预算（字节） | 调用次数 | 表达式字节：改前 → 改后 | 时间：改前 → 改后 → 兼容路径 |
| --- | ---: | ---: | ---: | ---: |
| Chromium 149 | 888,888 | 2 → 1 | 5,125,486 → 2,563,484 | 512.0 → 125.5 → 133.0 |
| Chromium 149 | 333,333 | 4 → 1 | 10,250,972 → 2,563,484 | 1,019.5 → 129.5 → 135.9 |
| Firefox 151 | 888,888 | 2 → 1 | 5,849,886 → 2,925,684 | 380.4 → 158.2 → 180.9 |
| Firefox 151 | 333,333 | 4 → 1 | 11,699,772 → 2,925,684 | 689.1 → 164.7 → 176.3 |

原生与禁用 `Uint8Array.fromBase64` 的兼容路径都和基线逐帧核对尺寸、长度、SHA-256；8,000,000 字节不缩放，100,000 字节仍拒绝，短边已为 240 时不再缩小。另在 900 × 914 及其横屏方向分别点击 8 次，两个浏览器的 4 组初始帧和交互帧合计 36 张，原图及结果哈希均与修复前一致；单组调用次数为 18 → 9。该项不改变布局视口，也不改变前一项比例修复的取整策略。

### 本轮主线复测

以下仅计入从远端更新后，在独立干净工作树里执行的根脚本 `pnpm test:e2e`（含九阶段 CI 中的 `pnpm run test:e2e`）。失败轮次在失败处中止；单项脚本和 PR 检查不计入。耗时为本地墙钟秒数，日期和时间均为北京时间。

| 轮次 | `main` 版本 · 提交 | 结果与耗时 | 范围 |
| ---: | --- | --- | --- |
| 1 | 1.4.73 `ecf02f02` | 通过，约 728 秒 | 本轮起点 |
| 2 | 1.4.76 `77f91d5a` | 通过，约 823 秒 | 首页恢复顺序修复后 |
| 3 | 1.4.77 `536e3927` | 通过，约 650 秒 | 资源选区保护合并后 |
| 4 | 1.4.80 `31488e7f` | 通过，约 715 秒 | 调度状态和窄屏运行入口合并后 |
| 5 | 1.4.82 `0ca0dd68` | 通过，约 662 秒 | 本地存储重连和工作流读取重试合并后 |
| 6 | 1.4.84 `e35a61f1` | 通过，约 663 秒 | 草稿、图片转换优化和入口样式重试合并后 |
| 7 | 1.4.86 `4d210f89` | 通过，约 657 秒 | 空场景与原生编辑器短屏操作修复后 |
| 8 | 1.4.88 `1915ac07` | 通过，约 675 秒 | 工具栏与测量取点修复后 |
| 9 | 1.4.89 `f5cf0e28` | 通过，约 612 秒 | 客厅示例批量解码合并后 |
| 10 | 1.4.91 `dbf03731` | 通过，约 707 秒 | 机型验收与示例加载提示合并后 |
| 11 | 1.4.93 `fc26e15b` | 通过，约 741 秒 | HTML 截图比例和重复传输修复合并后 |
| 12 | 1.4.94 `42540997` | 通过，约 686 秒 | 协作请求合并和保存限流修复后 |
| 13 | 1.4.96 `550fb334` | **失败**，约 450 秒 | 原生海报原任务详情 GET 在 TCP 建连阶段失败，60 秒内未出现候选。见[剩余记录](MAIN_QUALITY_REMAINING.zh-CN.md)。 |
| 14 | 1.4.96 `550fb334` | 通过，约 634 秒 | 在同一提交重跑完整命令，没有放宽等待、跳过测试或自动重发。 |
| 15 | 1.4.99 `bc51fa25` | 通过，约 680 秒 | 原任务错误提示与跨标签页进度修复合并后。 |
| 16 | 1.4.100 `43973fc3` | 通过，约 663 秒 | 失效占位卡与画布视口清理合并后。 |
| 17 | 1.4.101 `0ff3f173` | 通过，约 654 秒 | 放弃记录的验收时序修复合并后。 |
| 18 | 1.4.103 `404f7bfa` | 通过，约 702 秒 | 重复聚焦与打开原结果的修复合并后。 |
| 19 | 1.4.104 `9b504272` | **失败**，约 181 秒 | 首页创建后显示「工作台暂时无法加载」，30 秒未看到生成占位卡。见[剩余记录](MAIN_QUALITY_REMAINING.zh-CN.md) R8。 |
| 20 | 1.4.104 `9b504272` | 通过，约 626 秒 | 同一提交原样完整重跑。强制中断服务后有回环代理断连，恢复与持久化断言通过。 |
| 21 | 1.4.105 `bea96740` | 通过，约 647 秒 | 新建场景和海报的选区保护合并后，原生编辑、恢复和 Electron 验收通过。 |
| 22 | 1.4.106 `9f6b96d4` | 通过，约 671 秒 | 清除历史聚焦高亮后；工作台会话、原生编辑、恢复、个人工作流与 Electron 验收通过。 |
| 23 | 1.4.107 `d6304368` | 通过，约 644 秒 | 模块重试提示与焦点修复后。工作台会话、原生编辑、恢复、个人工作流与 Electron 验收通过。 |
| 24 | 1.4.108 `6b28ded9` | 通过，约 652 秒 | 删除对话框焦点修复后。工作台会话、原生编辑、恢复、个人工作流与 Electron 验收通过。 |
| 25 | 1.4.109 `6a14e958` | **失败**，约 451 秒 | 会话验收 13 项通过。原生验收重启后，四张场景卡有预览，两张海报卡显示重试，60 秒未得到固定版本位图。见[剩余记录](MAIN_QUALITY_REMAINING.zh-CN.md) R7。 |
| 26 | 1.4.109 `6a14e958` | 通过，约 590 秒 | 同一提交原样完整重跑，固定版本预览、保存重开和 Electron 恢复均通过。另在进程外采集资源总数，不能反推上轮失败原因。 |
| 27 | 1.4.110 `f5e75bf7` | 通过，约 651 秒 | 编辑器导入清理和 TSX 宿主检查合并后，含原生预览、工作台恢复及 Electron；尚不含 #216。 |
| 28 | 1.4.111 `230299d0` | 通过，约 654 秒 | #216 合并后，固定版本位图、重启恢复、工作台会话和 Electron 验收通过。 |
| 29 | 1.4.112 `c313b074` | **失败**，约 266 秒 | 工作台会话验收 13 项已通过。中断恢复测试确认半成品已保存，首页出现中断任务；打开时显示「工作台暂时无法加载」，30 秒未看到页面。见[剩余记录](MAIN_QUALITY_REMAINING.zh-CN.md) R8。 |
| 30 | 1.4.112 `c313b074` | 通过，约 591 秒 | 同一提交原样完整重跑，恢复测试的 8 项检查全部通过，包含首页重开、保持已生成源码和断流后不重复生成。 |
| 31 | 1.4.113 `e2bb51cb` | 通过，约 655 秒 | #218 合并后，含编辑器浏览器测试、重启恢复、分页生成、固定版本预览和 Electron；本轮尚不含 #219 的恢复诊断。 |
| 32 | 1.4.114 `a3d8c249` | 通过，约 645 秒 | #219 合并后，恢复测试 8 项均通过。另核对初次、海报和场景三组加载记录，分别有 4、2、2 条确认记录。 |
| 33 | 1.4.115 `2d2b3f51` | 通过，约 602 秒 | #220 合并后的九阶段 CI，E2E 阶段 601.564 秒。会话 13 项、恢复 8 项、分页 28 项通过；原生固定版本预览和 Electron 重启恢复通过。重启相关回环代理记录见 R4。 |

### 本轮验收与复现

2026-12-23 10:21:47–11:04:31（北京时间），在干净的 `main` v1.4.115（`2d2b3f51a2306d52fdde25c5c6542c03cd79d49f`）上完成九阶段本地 CI，总耗时 2,563.870 秒。开始和结束的源码 SHA-256 均为 `1f8150c01c507a5393c00789574597c12d66b32a90fe823069395154a09de2df`。`ci:verify` 验证通过，并独立核对了 9 份日志的 SHA-256。

环境：Windows x64 10.0.26300，AMD EPYC 9V74（16 逻辑核），Node 26.13.0、pnpm 10.33.0、Python 3.12.16、隔离的 PostgreSQL 16.14。浏览器专项使用 Chromium 149 和独立安装的 Firefox 151；Firefox 无 WebGL2，不能据此验证 3D 绘制。测试使用受控身份和模型响应，真实运行产品服务、数据库、浏览器及 Electron。未验证线上 OAuth、实时模型质量、费用或实体移动设备。

| 范围 | 结果 |
| --- | --- |
| 冻结安装、版本、lint、类型、构建 | 均通过。构建保留大分包告警，见[剩余记录](MAIN_QUALITY_REMAINING.zh-CN.md) R3。 |
| 工作区测试 | 5,240 项通过：Node 2,047 项，Vitest 3,193 项（含产品 1,211 项）。按原有条件跳过 12 项：Linux Azure 包装脚本 1 项、依赖 Linux 的 Firefox 检查 10 项、Docker 1 项，未计入通过数。 |
| 独立 PostgreSQL 阶段 | 持久化 223 项、产品运行时 74 项均通过，共 297 项，无跳过。 |
| 渲染测量 | 500 对象的两组样本本轮均无超预算报告。百卡暖缓存另算。共享主机不替代专机验收，原始样本复算见[帧时间记录](MAIN_QUALITY_REMAINING.zh-CN.md#500-对象帧时间)。 |
| 浏览器与桌面 E2E | 第 33 轮通过。覆盖场景建模、画布会话、中断恢复、分页生成、原生编辑与导出、个人工作流、评审与本地图片，以及 Electron IPC、SQLite 和进程重启。 |
| 11:05–11:08 独立专项 | HTML 源码回放 24/24（`harness-preflight`，0 项辅助诊断），含 HTML、ZIP、图片、PDF 和重启恢复；Web/Mobile 原型与导出 182/182、编辑器 12/12。后两份报告均对应此提交，分别校验 246、27 张 PNG 的路径和哈希。 |
| 11:08–11:10 代码整洁检查 | 49 份主配置和 `poster-core` 的 `upstream`、`tests` 两份配置均通过 `--noEmit --noUnusedLocals --noUnusedParameters`。用 TypeScript 解析这些配置，应用及包的源码和测试目录、`scripts` 下的 1,405 个在库 TS/TSX 目标文件全部纳入，排除 `provenance` 原件。 |

在相同干净提交上按[本地 CI](LOCAL_CI.md)准备工具、浏览器与数据库，按[原型验证](WEB_MOBILE_PROTOTYPES.md#reproduce-verification)缓存离线构建依赖。顺序执行下列命令，勿并发运行同一工作树的 PostgreSQL 与 E2E。只复测 E2E 可运行 `pnpm test:e2e`。HTML 必须带 `--replay`；不带该选项的实时模式不属于本次验收。

```powershell
pnpm ci:local --output output/local-ci/receipt-1.4.115.json
pnpm ci:verify --receipt output/local-ci/receipt-1.4.115.json
pnpm exec tsx scripts/verify_html_apps.ts --replay
pnpm exec tsx scripts/verify_web_mobile_prototypes.ts
```

编辑器使用本地 Vite 和参考快照。可在一个终端启动 `pnpm --filter @societas/product exec vite --host 127.0.0.1 --port 5187 --strictPort`，另一个终端执行 `pnpm exec tsx scripts/verify_web_mobile_editor.ts http://127.0.0.1:5187`。未使用项检查对每份配置执行 `pnpm exec tsc -p <配置路径> --noEmit --noUnusedLocals --noUnusedParameters --pretty false`。

按[证据说明](EVIDENCE.md)，原始日志、截图、跟踪和本地回执留在被忽略的 `output/`，不作为可下载附件。上述结果只对应注明的提交与环境，不包含之后的汇总文档和自动版本提交。

### 合并前失败与发布范围

42 次合并分别生成 v1.4.74 至 v1.4.115。按准备提交核对发布 CI：39 次成功、2 次失败、1 次取消。38 个版本的自动部署均有双容器更新、修订就绪及 Copilot 路由验证成功的步骤。**v1.4.74、v1.4.75、v1.4.94 和 v1.4.103 未部署**，其中 v1.4.94 的 CI 成功但准备流程中断。没有手动发布、补发或回滚。

最后一个代码版本 v1.4.115 的[准备流程](https://github.com/Xiejiayun/canvas/actions/runs/51226649872)、[发布 CI](https://github.com/Xiejiayun/canvas/actions/runs/51226688687) 和[自动部署](https://github.com/Xiejiayun/canvas/actions/runs/51228609214)均成功。部署在北京时间 12 月 23 日 10:32:46 完成。以下保留早先的失败和处置记录。

- [#181 首轮](https://github.com/Xiejiayun/canvas/actions/runs/51006126138) 在首页恢复用例失败，与 [v1.4.75](https://github.com/Xiejiayun/canvas/actions/runs/51005002284) 的断言相同。先合并 #182，再把包含修复的最新 `main` 合回 #181，重新验证。资源工作台异常见 [v1.4.74](https://github.com/Xiejiayun/canvas/actions/runs/50999325968) 和 #181。两次均未用重跑替代产品修复。
- [#195 首轮](https://github.com/Xiejiayun/canvas/actions/runs/51082515637) 的设备选择断言读到旧机型。#196 先合并，再将主线合回 #195。[同步后第一次运行](https://github.com/Xiejiayun/canvas/actions/runs/51090754957/attempts/1) 的测试通过，但性能任务在 Ubuntu 字体下载阶段超时，未开始采样。仅在原提交上重跑该任务和依赖它的汇总检查，未改超时或跳过检查。
- [v1.4.94 的发布准备](https://github.com/Xiejiayun/canvas/actions/runs/51110784418/job/157830491388) 在北京时间 12 月 23 日 00:40:23 读取 GitHub 任务列表时收到 HTTP 503，中止等待；[对应的发布 CI](https://github.com/Xiejiayun/canvas/actions/runs/51110846416) 随后成功。该版本未触发部署，未手动补发。
- [#206 首轮](https://github.com/Xiejiayun/canvas/actions/runs/51143192008/attempts/1) 中，测试任务在工作区测试仍运行时达到 20 分钟上限。环境准备占 462 秒，其中系统依赖下载 54.7 MB 用了 438 秒。作为对照，#198–205 最终通过的测试任务中，同一步准备各用了 23–55 秒。取消前未查到失败断言，不能把未跑完的测试算作通过。只在原提交重跑测试任务及其汇总检查。
- [#206 第二轮](https://github.com/Xiejiayun/canvas/actions/runs/51143192008/attempts/2) 没有超时，产品测试中 1,199 项通过、1 项失败。放弃记录后，侧栏卡片已消失，画布还有 1 处未确认提示。先在独立的 [#207](https://github.com/Xiejiayun/canvas/pull/207) 修复验收时序，保留持续残留时的失败断言。把更新后的主线合回 #206，[重新运行的全部检查](https://github.com/Xiejiayun/canvas/actions/runs/51156606419) 通过后再合并。
- [v1.4.103 发布 CI](https://github.com/Xiejiayun/canvas/actions/runs/51166362677/job/158024739265) 的测试任务达到 20 分钟上限。准备阶段用时 723 秒，下载 54.7 MB 系统依赖用了 697 秒；工作区测试运行 487 秒后取消。取消前未发现失败断言，但本轮没有跑完。[发布准备](https://github.com/Xiejiayun/canvas/actions/runs/51166315135) 在等待该 CI 时失败，未触发部署。此前的 #208 PR 检查和同版本本地 E2E 均已通过，不能替代这次发布 CI。

上述受控复现可解释失败表现，不能据此还原托管机的精确调度顺序。PR 通过、合并、自动准备版本、发布检查及部署是不同事件。

---

## 历史记录：2026-12-20 至 12-21 · v1.4.72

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
