# Poster / Scene 原生资源发布与恢复

本说明补充 [本地发布流程](LOCAL_RELEASE.md)，适用于包含 migration 39–43 的
原生资源版本。沿用现有 `local_release plan / build / deploy`、本地 CI 和镜像验证，
不增加第二套发布入口。以下已验证事实来自 2026-10-30 的检查与隔离演练；
它们不代表已合入、已发布，或上线窗口的生产状态仍然相同。

## 已验证的来源与兼容边界

检查时生产应用为 `1.1.7`，健康与就绪正常。两张生产镜像 tag 指向的源码标识
`eae0e086e81e72c63b7822231c46427c69796cfa` 尚未在本地或 GitHub 仓库解析成功。
保留原始应用模板及两张不可变镜像 digest，不能只保存可变 tag。

从 Product 不可变镜像提取的 376 个文件均通过摘要核对；其中 314 个包源码文件
统一换行后，在已扫描提交中唯一完整匹配祖先提交
`3c03350605af17fb89255c72f05075c55c05db43`。生产 bundle 的 159 个显式服务端路由
在候选代码中均保留，实际生产 bundle 中 migration 1–38 的 checksum 与候选一致。
这些结果证明已检查子集的对应关系，不证明完整 App 源码、原始构建输入或原构建 SHA
已找回，也不替代行为回归。发布记录必须分别标明新版本的已验证提交与旧版本的来源缺口；
按 `LOCAL_RELEASE.md` 完成来源差异核对，不能靠提升版本号消除该缺口。

新增迁移分别涉及资源 fork 来源、重复 undo / redo 补偿、资源与草稿清单、
Poster / Scene 版本类型和持久化导出任务。旧二进制不理解新资源类型及
`restoreElements` / `redo` 等新数据。迁移通过和旧表数据保留，不等于旧二进制能安全
读取新版本产生的数据；关闭部分入口或换回旧镜像都不构成数据库恢复。

## 生产权限与恢复演练结果

生产连接使用 Supabase session pooler，数据库为 PostgreSQL 17.6。只读事务核实：

| 项目 | 检查结果及含义 |
| --- | --- |
| 执行角色 | `current_user` 与 `session_user` 均为 `canvas_app`；无 superuser、CREATEDB、CREATEROLE、INHERIT、REPLICATION、BYPASSRLS 权限 |
| 数据库权限 | 可 CONNECT，不具有 database CREATE，不能 SET ROLE 到数据库 owner `postgres`；不能假定可删除后重建 schema |
| schema 与对象 | `canvas` 及其中 85 张表、184 个索引、1 个序列、1 个函数均由 `canvas_app` 所有；该角色有 schema USAGE / CREATE |
| ACL | schema 显式 ACL 为 `{canvas_app=UC/canvas_app}`；关系与函数无显式 ACL。schema 的 ACL 与默认授权等效，因此 dump 没有 ACL 条目 |
| 依赖 | 未发现跨 schema 外键、引用 Canvas 表的外部视图或 publication 成员；额外检查中的默认值及 trigger 依赖均附着于 Canvas 表 |
| 可见性限制 | 没有 `pg_read_all_stats` 权限，7 个其他角色会话的详情不可见；动态 SQL、外部客户端及非限定名称引用不能靠 catalog 检查穷尽 |

活动采样中没有 Canvas 写锁持有者，也没有已分配 XID 的同角色事务；
generation 无 running 项，存在 1 个 interrupted 项，agent_task 存在 4 个 ready 项。
这些是时点计数，不是停写措施，也不能证明后台任务今后不会写入。

三轮演练均使用独立 loopback PostgreSQL 17，未运行应用 worker 或外部 provider：

1. 在生产只读一致快照中备份 `canvas` schema；克隆恢复后 85 张表的行数及
   内容 SHA256 全部一致，迁移 38→43 后旧表内容保持不变，迁移 ledger 按预期扩展。
   此首轮克隆使用了 `--no-owner --no-acl`，不能单独作为所有权恢复证据。
2. 在另一个隔离集群创建 `canvas_app NOLOGIN` 占位 owner，以本地管理员执行
   未剥离 owner / ACL 的完整恢复。85 张表摘要一致，owner 正确；schema 恢复为
   `nspacl=NULL`，有效权限与生产的显式默认等效 ACL 一致。随后以 `canvas_app`
   执行迁移成功，新对象仍由该角色所有。此步骤不是生产创建角色的操作要求。
3. 使用非超级用户登录会话 SET ROLE 到 `canvas_app`，确认 database CREATE=false，
   从迁移 43 的 92 张表原子恢复至迁移 38 的 85 张表。全部旧表摘要匹配，
   `canvas` namespace OID、owner 和显式 ACL 完全保持，7 张新增表被撤除。
   加入跨 schema 依赖视图后，`RESTRICT` 拒绝恢复，事务整体回滚且数据摘要不变。

演练集群已停止，临时含数据 SQL 已删除。表摘要验证不覆盖其他 schema、全局角色、
Supabase Auth / Storage、密钥、平台配置或已经发生的外部副作用。

## 正常升级前：取得新的恢复点

Scene 1.4.0 集成进一步支持嵌套 `content.version` 1–10，外层 Canvas `schemaVersion`
仍为 1。客户端写入能力新增 `sceneContentVersions`；未声明的旧客户端只允许写入
Scene content v1，新内容不会降级或静默丢弃。此变化不需要 SQL schema 迁移，但旧
二进制不能安全读取新增参数、草图、布尔、组件、装配、机构或空间数据，仍须遵循
下述恢复点和 `manual-data-recovery` 策略。

STL 导出绑定不可变保存版本，输出为毫米、Z 向上，附实际网格审计；相交、接触、
未闭合或不受支持的几何会明确拒绝，不能把成功生成 GLB 等同于可打印 STL。
AI 创建静态质量模型时，实际编译的 GLB 使用既有资源授权与清单存储；未提交的
私有上传沿用 24 小时有效期，断点 JSON 不包含资源字节或延长上传寿命。

正常升级不以全局停写为前提；继续遵循现有 generation drain 和发布流程。
一致快照备份可以在普通业务写入继续时取得。应避开并行 DDL / 其他发布，
并明确备份时刻之后的写入仍可能发生，恢复快照时必须单独处理这些写入。

1. 固定经完整 CI 验证的提交与版本，按 `LOCAL_RELEASE.md` 生成计划和已验证镜像。
   本次使用 `CANVAS_RELEASE_RECOVERY_POLICY=manual-data-recovery`，策略随计划和镜像
   证据绑定。保留原模板、原镜像 digest、候选 digest、验证回执及部署日志。
2. 在实际发布窗口、模板 PATCH 前取得新的备份。使用 PG17 客户端及已核实的 session
   连接、TLS CA 和目标数据库。凭据通过受保护的连接配置注入，不放入命令行、文档或日志。
   再核实角色、schema owner / ACL、对象清单、迁移 checksum 和跨 schema 依赖；
   发现与演练不一致时先调整并验证恢复方案。
3. 在持续保持的连接中执行 `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`，
   固定 UTC 与 `DateStyle=ISO, MDY`，用 `SELECT pg_export_snapshot()` 取得 snapshot。
   在该事务结束前，用另一个同库 session 执行以下命令模板，并在原事务中读取迁移
   ledger、表行数与排序后的逐行内容摘要。备份与摘要成功后才 COMMIT。

   ```text
   pg_dump --format=custom --schema=canvas --snapshot=<exported-snapshot> --file=<private-backup-path>
   pg_restore --list <private-backup-path>
   ```

   保留 owner / ACL，不添加 `--no-owner` 或 `--no-acl`。配置合理的锁等待与语句超时；
   失败的 dump 不能充当恢复点。序列状态也应记录并核对，不能把表内容摘要当成全部对象
   状态的证明。快照事务保持只覆盖备份和核对所需时间，不跨整个发布窗口长期持有。
4. 记录备份时间、范围、字节数、SHA256、PG 版本、迁移 ledger、对象 owner / ACL
   与摘要，验证 archive 可读，并在隔离 PG17 中验证恢复。将新备份及证据存入受保护位置；
   历史演练备份不能代替这份备份。`canvas` 内的 blob 表随该 schema 备份，外部存储及
   其他 schema 的恢复安排需另行核实，不能由此宣称整套 Supabase 已备份。
5. 执行计划绑定的部署，按现有流程检查 revision、镜像、版本、健康、就绪、认证配置
   及受保护路由；另行记录原生资源保存、重开、导出等关键路径的实际结果。
   成功发布不应执行下面的数据恢复步骤。

## 发布失败：先保留现场，优先向前修复

`manual-data-recovery` 下，只要尝试过模板 PATCH，后续任何失败或 PATCH 回包不确定
都会记录 `manual-recovery-required`。工具保留当前云端状态和本地证据，不自动降级
模板、不自动恢复数据库，也不自动 resume generation。worker 及启动恢复逻辑可能在
HTTP ready 之前已经执行，因此“没有成功请求”不能证明没有新写入。

generation lease 只有 15 分钟，且不阻止普通保存、上传、导出及后台任务；
保留 lease 不能作为持久维护模式。不要删除 deployment claim 或覆盖日志来强制重试。

先记录实际运行和接收流量的 revisions、镜像 digest、迁移 ledger、失败时间、任务状态
及备份后的写入。若需只读排查公网入口 404、5xx、版本或认证策略漂移，可先运行
`scripts/diagnose_production_entry.mjs`（只发 GET 请求、不写入生产状态，可选结果写入
`output/diagnostics/production-entry.json` 等 Git 忽略路径），不要直接修改 Azure 配置。
优先用经验证的向前修复保留新数据。若确需恢复快照：

1. 阻止新业务写请求，停止所有可写 Product revisions / replicas 及其 worker，
   并停止外部脚本、SDK 客户端和其他写入方；确认现有事务已结束、连接已释放。
   这一步是数据恢复的前提。仅切流量、暂停交互式生成或观察没有写锁均不充分。
   可用 `node scripts/verify_managed_recovery_plan.mjs --verify-pause <pause-evidence.json>`
   校验停写证据（拒绝仅依赖 15 分钟 `generationDrain` / `generation_drain` lease 的采样）。
2. 在恢复操作前，单独备份失败后的数据库状态和相关配置、任务及日志，保留原文件，
   不覆盖发布前备份。该副本用于对账和救回新数据；如果无法保护现场，先解决这一点。
3. 明确恢复点与失败状态之间的新增/修改数据，包括 worker、恢复逻辑和验证操作的写入。
   即使尚未开放业务，也必须核对系统写入；开放业务后不能承诺无损快照回退。
   对需要保留的变化制定可验证的数据对账或重放方案，并处理 webhook 等外部副作用。
   如仍需丢弃快照后的数据，应先向用户说明具体范围与影响，并取得明确的数据损失决策。
4. 用失败状态副本和选定恢复点复演以下流程，再执行经过核对的恢复。停止所有写入的措施
   必须覆盖数据库恢复与恢复后静态校验；随后受控重启兼容应用时，worker 可能先于 HTTP
   ready 恢复写入。将这一时刻明确记录为应用写入恢复点，健康检查完成前继续隔离用户入口
   和外部写入方，不能宣称应用已启动而全部写入仍被暂停。

## 保留 namespace 的对象级恢复

此流程对应已演练的对象集合，不是任意未来 schema 的通用重建脚本。
生产 `canvas_app` 已拥有 schema 和其中对象；使用该角色或已证实可 SET ROLE 到它的
受限会话操作，核实 `current_user='canvas_app'`、schema CREATE=true 及全部目标对象
owner。无需授予 database CREATE、超级用户权限或重新创建生产角色。
如果 owner、授权或对象类型变化，先在隔离环境验证；不要自动改 owner 或扩大权限。

1. 确认所有写入方已停止，失败状态副本已保存，选定备份的 SHA256、来源和恢复点正确。
   记录现有 namespace OID、owner、ACL 和注释。重新检查跨 schema 依赖，使用
   `pg_restore --list` 检查 archive 的 owner、ACL grantee 和全部对象类型。
2. 从 TOC 列表中仅排除 `SCHEMA - canvas`、`COMMENT - SCHEMA canvas` 及可能存在的
   `ACL - SCHEMA canvas`，保留现有 schema。实际演练备份只排除了前两项，ACL 项为零。
   可用 `node scripts/verify_managed_recovery_plan.mjs --filter-toc <raw-toc-list> --output <reviewed-toc-list>`
   自动校验对象类型并剔除这三项（遇到 `VIEW`、`MATERIALIZED VIEW`、`DOMAIN`、`TYPE`、
   `EXTENSION`、`EVENT TRIGGER`、`PUBLICATION`、`SUBSCRIPTION`、`FOREIGN TABLE`、
   `SERVER`、跨 schema DDL 或 `SET SESSION AUTHORIZATION` 时直接拒绝）。
   其他对象的 owner / ACL 条目保留；若旧备份 schema ACL 与现状不同，须单独审阅授权
   影响，不能默默套用。生成恢复 SQL 并确认没有 schema DDL 或会话身份切换：

   ```text
   pg_restore --use-list=<reviewed-toc-list> --file=<private-restore.sql> <verified-backup>
   ```

   PG17 生成文件的头部默认包含 `SET statement_timeout = 0`、`SET lock_timeout = 0`、
   `SET idle_in_transaction_session_timeout = 0` 和 `SET transaction_timeout = 0`，
   会覆盖前置设置。必须核对这四条各出现一次且位于已知头部，将它们改为当前事务的有限值，
   并检查文件后续没有额外 SET / RESET 或 `set_config` 放宽超时；未知头部应停止并审阅，
   不盲目替换。演练使用 `SET LOCAL`，statement / lock / idle-in-transaction /
   transaction timeout 分别为 60 / 5 / 60 / 120 秒，prelude 也设置相同值。
   可用 `node scripts/verify_managed_recovery_plan.mjs --rewrite-timeouts <private-restore.sql> --output <reviewed-restore.sql>`
   校验头部、改写为上述 `SET LOCAL` 值并扫描后续非法超时或角色切换语句。
   在提交前另行用 `current_setting` 核对四项实际值，避免只检查文件文本。
   客户端进程的 180 秒外层 deadline 是另一层保护，不能替代数据库内的有限超时。

3. 由 catalog 用 PostgreSQL `format('%I.%I', schema, name)` 等安全引用生成完整对象清单。
   本次对象仅有普通表、其索引/约束/触发器/行类型、独立序列和一个普通函数。
   如出现未纳入方案的视图、分区、域、枚举、扩展对象或额外依赖，应停止并修订方案。
   不手工拼接未引用标识符，不遗漏迁移新增的表。
4. 生成并审阅 prelude。以 `canvas_app` 执行，设置有限锁等待与语句超时，取得与迁移
   相同的事务级 advisory lock `4812665001`；对全部当前 Canvas 表一次性取得
   `ACCESS EXCLUSIVE MODE NOWAIT` 锁，再用一条包含全部表的 `DROP TABLE ... RESTRICT`
   删除表集合；随后按核实清单 `DROP SEQUENCE ... RESTRICT`、`DROP FUNCTION ... RESTRICT`。
   不使用 `DROP SCHEMA`、`CASCADE` 或共享数据库级清空。这个锁不阻止不配合的客户端
   新建其他对象，所以不能替代前面的所有写入方停止措施。
5. 用一次 psql 调用将 prelude 与恢复 SQL 放入同一个事务，禁止读取本地 psqlrc：

   ```text
   psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 --file=<reviewed-prelude.sql> --file=<private-restore.sql> --file=<verify-transaction-settings.sql>
   ```

   第三个文件执行超时与角色校验 SQL，任何不匹配用
   `RAISE EXCEPTION` 拒绝提交。SQL 文件本身不另行 COMMIT；命令失败或存在未处理依赖时
   整体回滚，保留日志并排查，
   不能改成 `CASCADE` 强行继续。演练已经验证外部依赖触发失败时原有数据保持。
6. 在恢复后且重新放行写入前核对：namespace OID / owner / ACL 未变化；对象 owner、
   序列状态、迁移 ledger 和 checksum 符合选定恢复点；每张表行数及内容摘要与该备份
   一致；应撤除的新对象没有残留。可用
   `node scripts/verify_managed_recovery_plan.mjs --verify-parity <before.json> <after.json>`
   自动比对迁移 ledger、表行数与排序摘要、序列状态及可选 namespace 元数据。
   对象内部 OID 会重建，外部缓存与动态引用要重新建立。
   然后启动与恢复后 schema / 数据匹配的已验证应用及 renderer，完成健康、认证与关键路径
   检查，再有序恢复写入；已发生的外部副作用需要单独对账。

恢复 SQL 含业务数据，应存于受保护的临时路径，完成后删除临时副本，保留正式备份和
验证证据。恢复命令参数中不包含连接 URL、密码或 token；不将数据行和原始敏感错误
粘贴进发布记录。

## 本次检查的历史证据

以下是 ignored output 中的相对路径，仅用于定位该次私有证据，不是仓库内保证存在的
文档依赖。新发布必须保存自己的证据，不能复用这些路径来宣称新版本已验证。

| 证据 | 相对路径 |
| --- | --- |
| 生产镜像文件摘要、源码子集比较 | `output/production-source-inspection/manifest.json`、`output/production-source-inspection/source-comparison.json` |
| 显式路由与迁移比较 | `output/production-source-inspection/surface-comparison.json`、`output/production-source-inspection/migration-comparison.json` |
| 一致快照与首轮迁移演练 | `output/production-recovery/2026-10-30T08-08-33-134Z/report.json` |
| 生产权限检查及保留 owner / ACL 的恢复 | `output/production-recovery/preflight-2026-10-30T08-30-23-021Z/report.json` |
| 跨 schema 依赖细查与活动采样 | `output/production-recovery/preflight-2026-10-30T08-30-23-021Z/dependency-detail.json` |
| 非超级用户的 namespace 保留恢复、有限数据库超时及 RESTRICT 失败保护 | `output/production-recovery/namespace-2026-10-30T08-44-46-773Z/report.json` |

历史备份为 4,933,596 字节，SHA256 为
`b5c9a567531f094e26465cbd28c1a9ddc171eb325d4d78c079f20abc1ec43975`。
该摘要识别历史备份，不授权对生产执行恢复，也不证明备份后的数据可以丢弃。
