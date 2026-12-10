# Navigation PostgreSQL 迁移

## 数据导入演练

`scripts/rehearse-postgres.py` 从 SQLite 只读事务读取同一时点的数据，流式写入 PostgreSQL 17 的新 `navigation_rehearsal_*` schema。它保留整数、浮点数、文本、BLOB、NULL、SQLite 行号和自增高水位，并按行号复读 PostgreSQL 数据，核对逐表行数和内容摘要。任何一步失败会回滚整个 schema。重复使用已有 schema 会报错。

使用独立数据库和可创建 schema 的演练账号，连接信息通过 libpq 服务配置提供：

```bash
python -m pip install 'psycopg[binary]==3.3.9'
PGSERVICE=navigation-rehearsal python scripts/rehearse-postgres.py \
  --sqlite /path/to/navigation.db --schema navigation_rehearsal_trial1
```

演练表的 `_sqlite_rowid` 保留旧数据的排序依据，`sqlite_sequence` 保留自增高水位，`_sqlite_schema` 保存原始表、索引和触发器定义。演练报告只输出汇总数量，目标数据库包含完整业务数据，应按生产数据控制访问。

## 生产目标库

`shared/db/postgres/compose.yml` 运行持久化 PostgreSQL 17，监听 ECS 本机 `127.0.0.1:5432`。启动前在服务器的 `/opt/navigation-postgres/postgres-password` 保存随机数据库管理员密码，文件权限为 600。使用 `docker compose -f shared/db/postgres/compose.yml up -d` 启动。数据库连接经过 SSH 隧道或服务器本机，使用 SCRAM 密码认证。

以迁移账号连接目标 PostgreSQL 时，执行：

```bash
PGSERVICE=navigation-target python scripts/rehearse-postgres.py \
  --baseline --sqlite /path/to/navigation.db --schema navigation
```

`--baseline` 应用版本化 DDL，保留业务主键、约束、索引及 RBAC 版本触发器。目标库按实际记录和 SQLite 的自增高水位初始化 PostgreSQL 序列。迁入后逐表核对行数及内容。目标 schema 必须为空且由导入命令创建，表名、列名或类型漂移会导致整个事务回滚。

从生产在线快照初始化的目标库可用于兼容性和 Navicat 只读验证；快照时间之后的生产写入仍进入 SQLite。正式切换使用停写后得到的快照，并按 [应用切换条件](#应用切换条件) 验收。

## 应用读写适配

Portal 的命理个人案例已接入异步 PostgreSQL 查询和事务。独立验证环境可通过 `NAVIGATION_MINGLI_POSTGRES_URL` 验证命理个人案例、分类和问真导入。排盘在应用内计算，知识库案例使用知识库的 PostgreSQL 存储。

GitHub Actions 使用 PostgreSQL 17 验证 Portal HTTP、OAuth 撤权和并发权限更新、知识库与 Torn 工作器、记账、证券组合、抄底状态和 Codex 任务。测试覆盖访客拒绝、不同账号的数据隔离、事务回滚、队列领取及重启恢复。

隔离环境的 Portal 和 `portal-background` 同时设置 `NAVIGATION_BLOG_POSTGRES_URL`，可验证博客、评论、旧媒体记录、视频分片和媒体清理共用同一数据库。对象存储和临时视频文件继续沿用既有路径。视频编码与清理维持单个后台工作进程的部署方式。

资源管理通过 `NAVIGATION_RESOURCES_POSTGRES_URL` 验证模块计数和任务状态，响应只包含聚合指标。同一个 Portal 进程中接到相同数据库的模块复用连接池。

隔离环境通过 `NAVIGATION_TORN_POSTGRES_URL` 验证 Torn 用户监控、扫货助手、帮派摧毁监控、帮派筛选、公司提醒、压价监控的断点、通知设置和提醒去重，以及工作器心跳和启停意图。独立公司管理的既有文件型状态由公司工作器保存。

`NAVIGATION_QQ_MONITOR_POSTGRES_URL` 用于隔离验证 QQ 登录监控、重启冷却记录、Codex 登录告警去重和工作器心跳。Codex PostgreSQL 仓库已覆盖会话 API、任务进度、Web 与 QQ 入队、并发领取、队列上限、执行中断以及结果和回执原子写入；Portal、qq-bot 与 Codex 工作器现已统一使用这套存储，待办、设置、运行时偏好、附件与出站队列同样落在 `codex_*` / `qq_codex_*` 表。

股票服务通过 `NAVIGATION_QUANT_POSTGRES_URL` 验证量化设置、模拟盘和回测记录的读写。量化状态使用同一账号行锁串行更新，行情请求在事务外完成。生产的实盘组合、记账关联和抄底资金使用同一个 PostgreSQL 目标库。

知识库的 PostgreSQL 仓库已覆盖设备、租约、上传、导入、115 归档队列、笔记读写、版本恢复和公开浏览。隔离测试涵盖容量并发、分片重传、下载任务接管、编辑版本冲突、跨账号访问、公开投影字段和工作器从配对到发布笔记的 HTTP 路径。批量导入队列、生产 HTTP、调度和 115 归档工作器通过 `NAVIGATION_KNOWLEDGE_POSTGRES_URL` 与文档、租约和扫码账号共用同一数据库；隔离测试同时覆盖批量队列领取、容量回退、失败重试与删除，以及 Portal 就绪检查。未配置该变量时知识库继续使用 SQLite。

隔离环境可用 `NAVIGATION_RBAC_POSTGRES_URL` 为 Portal 选择 PostgreSQL 身份源。密码与 OAuth 登录、角色和数据策略管理、数据空间、以及 Portal 访问审计使用这一来源。真实 Portal 集成测试覆盖密码登录、撤权、已有会话和跨用户范围访问。QQ Codex 命令、任务执行与回执，以及已经适配的 Torn 监控也读取这个身份源。迁移文件包含数据库版本标记，Portal 在已配置的数据库不可用或版本不匹配时报告未就绪。SQLite 数据库入口拒绝全站 PostgreSQL 配置，防止切换时静默写入 SQLite。

## PostgreSQL 备份与恢复

在备份机器安装与 PostgreSQL 服务端同版本的 `pg_dump`、`pg_restore` 和 `psql`。全站切换后，为现有 115 备份任务配置 `NAVIGATION_DATABASE_ENGINE=postgres` 和 `NAVIGATION_POSTGRES_BACKUP_SERVICE`，由 libpq 服务配置提供连接。用 `--only postgres-backup-role` 将 `navigation_backup` 限定为读取 `navigation` 下的表和序列，赋予完整导出行级隔离数据所需的 `BYPASSRLS`。备份账号无写权限和角色成员。数据库使用事务一致的 `pg_dump` 自定义格式，备份任务继续用既有加密和上传验证流程。

生产服务各自使用独立的 PostgreSQL 角色。主机的 `/etc/navigation/postgres.env` 提供数据库地址和名称，各生产入口在连接前装载自身凭据。Codex CLI 定时更新使用 Codex 工作器角色，部署验收和 PM2 迁移检查使用 Portal 角色。初始化、恢复和结构迁移使用 PostgreSQL 管理连接。备份归档省略 ACL，恢复后先运行各服务的角色安装步骤，再启动消费者。

完成迁移后应将旧共享角色 `navigation_app` 设为 `NOLOGIN`。核对无活动连接、所有服务的保存配置和定时任务已切换，并通过生产验收后再执行。`--only postgres-app-role` 会重新启用旧角色，仅用于仍使用共享配置的旧环境或显式回滚。

确认没有管理员客户端会话后，可定向执行 `--only postgres-admin-rotate` 轮换管理员口令。脚本通过容器内的本地管理连接更新数据库口令，同时原位更新只读挂载的宿主机凭据文件，验证新口令有效、旧口令被拒绝。任一验证失败会尝试恢复原口令。轮换前保留的旧运行环境文件只用于审计，不能再用作应用连接配置。

从 115 下载并解密归档后，在独立 PostgreSQL 17 集群预先建好一个空的 `navigation_restore_*` 数据库，并配置只指向该恢复库的管理员 libpq 服务。归档保留行级策略及其角色引用。恢复前执行以下命令，预建策略依赖的角色；脚本创建的角色禁止登录且无表权限。

```bash
psql "service=SERVICE" -X -v ON_ERROR_STOP=1 --single-transaction \
  -f shared/db/postgres/restore-policy-roles.sql
python3.11 scripts/backup-navigation.py --verify ARCHIVE --restore-postgres-service SERVICE
```

恢复使用单一事务。若要将恢复库正式投入使用，按部署配置应用 `portal-permissions.sql`、`portal-background-permissions.sql`、`codex-worker-permissions.sql`、`torn-worker-permissions.sql`、`qq-bot-permissions.sql`、`knowledge-storage-permissions.sql`、`stock-manage-permissions.sql`、`qqq-dip-permissions.sql` 和 `backup-permissions.sql`。分别配置各服务的专用登录凭据，核对角色 ACL、行级策略、备份连接及旧共享角色禁用状态，再启动消费者。2026-11-27 的实测从 115 下载了全部 55 个加密分片，解密后与上传前的归档逐字节一致，独立恢复库共恢复 89 张业务表。

## 生产启用现状

生产 `navigation` 数据库已按 `001-initial.sql` 初始化并完成 SQLite 基线导入（85 张表、1,823,116 行，逐表行数与内容校验通过）。以下模块通过模块级连接变量接入同一数据库：

| 变量 | 使用进程 |
| --- | --- |
| `NAVIGATION_RBAC_POSTGRES_URL` | portal、portal-background、codex-worker、qq-bot、torn-monitor-worker |
| `NAVIGATION_MINGLI_POSTGRES_URL` / `NAVIGATION_BLOG_POSTGRES_URL` / `NAVIGATION_RESOURCES_POSTGRES_URL` / `NAVIGATION_KNOWLEDGE_POSTGRES_URL` | portal、portal-background、codex-worker |
| `NAVIGATION_TORN_POSTGRES_URL` / `NAVIGATION_TORN_USERS_POSTGRES_URL` | portal、torn-monitor-worker |
| `NAVIGATION_QQ_MONITOR_POSTGRES_URL` | qq-bot |
| `NAVIGATION_QUANT_POSTGRES_URL` | stock-manage |

`knowledge-storage-worker` 在生产使用独立的 `navigation_knowledge_storage` 数据库角色及 `navigation-knowledge-storage` 系统账号。首次切换先执行 `--only portal`，由 Portal 安装私有知识目录的 ACL 并以允许归档账号读取的权限发布原片。再执行 `--only knowledge-storage-worker`，生成专用连接并校验系统账号与数据库角色后切换服务。该角色仅可处理归档队列、读取归档所需的文档元数据和完成已授权的删除，无法读取笔记正文或直接删除文档。记账、实盘组合、抄底资金和 `qqq-dip` 已于 2026-11-27 完成迁移并切换到 PostgreSQL。

同日完成剩余运行时状态迁移：Codex 会话/待办/队列/附件通过 `NAVIGATION_QQ_MONITOR_POSTGRES_URL` 接入；`torn_company_monitor_state` 与 `qq_bot_state` 由 `003-runtime-state.sql` 创建；命理知识库案例改为读取 `knowledge` 库的 `mingli_knowledge_cases`；Portal 后台心跳与 `/readyz` 不再依赖 SQLite。

2026-11-27 已在全部 PM2 进程启用全局引擎：

```bash
NAVIGATION_DATABASE_ENGINE=postgres
NAVIGATION_POSTGRES_URL=postgresql://…/navigation
NAVIGATION_POSTGRES_DATABASE=navigation
```

同时保留全部模块级 `NAVIGATION_*_POSTGRES_URL`（值与统一连接一致）。SQLite 文件和 `config.json` 原样保留用于回滚；未迁移的独立外部服务（SiYuan、PicList、NapCat 等）不受此变量影响。

四个模块使用以下模块级变量：

| 变量 | 覆盖范围 | 使用进程 |
| --- | --- | --- |
| `NAVIGATION_PORTFOLIO_POSTGRES_URL` | 实盘组合、投资账户、基金持仓、行情快照、抄底资金预留 | portal、stock-manage、qqq-dip |
| `NAVIGATION_BOOKKEEPING_POSTGRES_URL` | 记账账本、分类分组、资产历史、汇率历史、证券价格历史、记账 QQ | portal、stock-manage |
| `NAVIGATION_QQQ_DIP_POSTGRES_URL` | `qqq_dip_state` 单行状态文档 | qqq-dip |

抄底资金在组合写入事务内维护，必须随 `NAVIGATION_PORTFOLIO_POSTGRES_URL` 一起切换，不单独配置变量。

`qqq_dip_state`、`torn_company_monitor_state`、`qq_bot_state` 属于 PostgreSQL 专有表，分别由 `002-qqq-dip-state.sql`、`003-runtime-state.sql` 幂等创建，并在 `navigation_schema_migrations` 记录对应版本。生产就绪检查要求 `003-runtime-state`。恢复早于 002、003 版本标记的归档后，在开放流量前执行这两份 SQL。SQLite 基线导入只比对 SQLite 快照中真实存在的表。执行方式：

```bash
docker exec -i navigation-postgres-postgres-1 psql -X -v ON_ERROR_STOP=1 --single-transaction -U navigation_db_admin -d navigation \
  < shared/db/postgres/002-qqq-dip-state.sql
docker exec -i navigation-postgres-postgres-1 psql -X -v ON_ERROR_STOP=1 --single-transaction -U navigation_db_admin -d navigation \
  < shared/db/postgres/003-runtime-state.sql
```

旧兼容表 `blog_images`、`torn_chain_monitors`、`torn_chain_observations` 由 `004-drop-legacy-tables.sql` 一次性删除。该脚本不增加 `navigation_schema_migrations` 版本，滚动部署期间就绪检查仍以 `003-runtime-state` 为准。删除前用 `pg_dump -Fc -t navigation.<表名>` 单独备份这三张表；执行后确认旧表引用已从业务代码清除。

实际切换顺序：先部署代码（不设置变量）并确认 SQLite 正常；备份 `data/navigation.db` 与 `data/qqq-dip.json`（快照时间 `20261127095008`）；执行 002；portal、portal-background、stock-manage、qqq-dip 同批设置组合变量并重启；上述进程再加上记账变量并重启；最后为 qqq-dip 设置状态变量并重启。每批切换后检查 `/readyz`、`/api/health` 和页面数据，最后 `pm2 save`。

部署 Gemini 模型冷却功能前，使用知识库数据库的表所有者执行一次 `shared/db/postgres/knowledge-gemini-cooldowns.sql`。此脚本只创建知识库冷却状态表，可重复执行。表使用同一知识库数据库的业务角色和备份权限。

切换完成后验证：

- `scripts/test-portfolio-postgres.mjs`、`scripts/test-bookkeeping-postgres.mjs`、`scripts/test-qqq-dip-postgres.mjs` 在 ECS 上使用临时数据库（`navigation_test_*`）全部通过，覆盖组合写入、账户绑定、抄底预留、记账退款、导入去重、资产历史、汇率/证券价格、QQ 状态与 qqq-dip 重启恢复。
- 浏览器实测记账新增/删除 0.01 账单后余额恢复；股票新增/删除 1 股 QQQ 交易后现金与交易数恢复；抄底监控现金、档位、仓位、操作记录正常。
- 切换后 SQLite 中 `bookkeeping_entries` 仍为 3,731 条、`portfolio_users.updated_at` 停留在切换前、`qqq-dip.json` 不再更新，证明已迁数据不再写 SQLite。
- 用切换前保留的 SQLite 快照在独立数据库重演导入，约 49 秒完成 85 张表、1,823,116 行的逐表行数及内容摘要校验。与 115 恢复库按主键核对，旧记录均可查到。差异来自切换后新增的审计和 QQ 事件，以及运行状态、时间戳和自动汇率更新。

回滚时删除对应进程的上述变量并执行 `pm2 restart <进程> --update-env`，随后 `pm2 save`；systemd 工作器回到 SQLite 前需要移除 `knowledge-storage-worker.service.d/` 下的数据库 drop-in，重载 systemd 再重启。SQLite 数据文件和 `config.json` 在切换过程中保持原样，删除变量即可回到 SQLite 读写。全局引擎回滚需要同时删除 `NAVIGATION_DATABASE_ENGINE`、`NAVIGATION_POSTGRES_URL`、`NAVIGATION_POSTGRES_DATABASE` 与模块级变量，再重启全部进程。切换后写入 PostgreSQL 的新数据不会自动回流 SQLite，回滚前需人工核对。切换前的 SQLite 一致性快照位于 `data/navigation.db.bak-20261127095008`（qqq-dip JSON 同目录同名 `.bak-20261127095008` 若存在）。

## 应用切换条件

运行时需要 PostgreSQL 连接池，以及将 Portal、后台队列、股票、抄底和 QQ 业务改为异步数据库读写。

生产模式使用 `NAVIGATION_DATABASE_ENGINE=postgres`、`NAVIGATION_POSTGRES_URL` 和 `NAVIGATION_POSTGRES_DATABASE`。服务共用同一个目标库，连接检查核对数据库名称和 schema 版本，并验证应用角色具有读写业务表及使用序列的权限。历史模块连接变量继续用于隔离演练。生产开启前需清除与统一连接不一致的模块配置，并完成所有服务的 SQLite 禁用运行验证。

- 明确每处 `rowid` 排序和游标的业务顺序，给迁入和新增记录分配连续可比较的键。将 SQLite 序列值用于初始化 PostgreSQL 自增序列。
- 将 RBAC 版本更新、账务事务、上传配额和任务领取迁移到 PostgreSQL 的事务与锁机制。对并发读取、写入、回滚和跨用户数据隔离做 PostgreSQL 集成测试。
- 建立 PostgreSQL 备份并验证实际恢复，更新 ECS 服务的启动与健康检查。单独保留 SQLite 一致性备份以支持正式切换前回退。
- 上述检查通过后，在停写窗口导入最终快照并验证记录数、归属和关键业务行为，再切换应用连接。恢复生产写入后，回退前需处理 PostgreSQL 中新增的写入。

维护窗口开始前，确认源站 HTTPS 已由 `scripts/sync-blog-upload-nginx.py` 安装维护开关。创建 `/run/navigation/maintenance` 并确认公网 HTTPS 返回 503，再停止所有业务写入。维护期间从 ECS 本机访问 Portal 的回环端口执行就绪和业务验收。允许业务恢复写入后移除标记，通过公网验证首页、登录及核心 API。

## Navicat 生产只读连接

生产 PostgreSQL 仅监听 ECS 的回环地址。通过 ECS SSH 隧道连接数据库主机 `127.0.0.1`、端口 `5432`，数据库名 `navigation`，用户名 `navigation_reader`。使用既有只读连接密码。该账户可以读取 `navigation.navigation_schema_migrations` 和全站共享的 `navigation.bookkeeping_fx_history`，默认以只读事务连接。私人账务、登录和权限数据仍由业务接口按账户授权。
