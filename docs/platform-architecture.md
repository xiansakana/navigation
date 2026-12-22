# Navigation 平台整理与运维

保留单机多进程部署。Portal 管理身份、入口、业务 API 和代理；业务实现通过共享包复用，执行任务不依赖 QQ 通知进程是否运行。

## 模块接入

`portal/src/modules.js` 是内置模块目录，声明菜单、权限入口、API 归属、运行服务与可公开给资源管理员的任务统计。`module-api.js` 装配处理函数，`router.js` 从目录派生命名空间；博客保留原有逐方法的路由匹配，未知接口不进入代理。

新增模块时添加目录和处理器，仍须明确注册每项 RBAC 权限并在页面、API、数据所有权处执行。`modules.test.js` 校验目录、菜单、命名空间和派发是否一致。普通成员默认能力采用固定允许列表，新权限不会因同名前缀自动授权。

资源页区分“已注册”、任务状态和工作器心跳；进程在线不等于业务健康。共用 Portal 的模块不能单独归因 CPU/内存。远端知识库设备当前只显示在线数，不声称已采集远端资源。

## 运行与配置

- `portal`：Web、鉴权、业务 API、代理；`/healthz` 存活、`/readyz` 验证数据库可访问。
- `torn-monitor-worker`：扫货、帮派摧毁、帮派筛选、公司监听、压价助手；Portal经签名本机RPC转发前三类API，公司/压价沿用8791/8790。启停意图持久化、重启检查权限后恢复，手动停止保持停止；独立于Portal发布。部署与验收见 [工作器说明](torn-monitor-worker.md)。
- `portal-background`：博客视频恢复/处理、缩略图、媒体清理和资产历史。只有 `runtime.externalWorkers=true` 时从 Web 移出这些任务。
- `codex-worker`：执行持久化 Codex/Todo 队列；QQ 消息接收、回复投递保留在 `qq-bot`。停止通知进程不会停止 Web 任务执行。
- `shared/codex`：业务存储、CLI 客户端、执行、调度和状态；`shared/auth`：无 Portal 依赖的权限判断。旧 QQ 源码路径只保留兼容入口/渠道格式化。
- `data/codex.json`：私有执行配置，支持 `NAVIGATION_CODEX_CONFIG` 显式路径。
- `data/integrations.json`：私有行情/通知集成凭据，支持 `NAVIGATION_INTEGRATIONS_CONFIG`。日常运行不再从兄弟服务源码提取密钥。

后台执行器应只启动一份；不要直接把 PM2 实例数增加到多个。视频任务仍有进程内串行控制，尚未改造成支持多实例领取的通用分布式队列。

## 重构中的模块边界

- 直出页面和代理页面通过 `portal/src/page-shell.js` 注入同一组导航及数据空间脚本。每个文档内的导航、首页和博客复用用户信息及服务目录读请求，权限继续由服务端判定。
- 股票交易明细、筛选和编辑表单通过 `stock-manage/src/client/` 的 Vue + TypeScript 组件渲染。只有进入交易流程才加载组件。交易写入路由由 `stock-manage/src/trade-routes.js` 注册，沿用原来的权限检查、资金计算和数据归属。构建由股票服务部署脚本和 GitHub Actions 执行。
- 抄底操作记录独立管理筛选、分页及过期请求。资源管理将采样调度和页面渲染分开，关闭页面会终止未完成的采样。资源概览和进程、容器列表由 Vue + TypeScript 更新，视图包与首份采样并行加载。
- 股票量化与券商导入各自注册路由并维护对应存储入口。抄底成交登记、仓位与操作记录由成交模块注册，现有抄底资金权限和用户归属检查仍在请求路径中。
- 知识库浏览器 API 与工作器 API 分开注册，两者共用文档锁、分片和媒体读取约定。上传和导入的空间检查与数据写入落在同一 SQLite 事务里。角色服务从独立的权限目录读取内置权限定义。
- 知识库笔记列表与上传队列、资源概览、Torn Chain 监控/用户监控/帮派筛选/扫货列表、权限管理的用户角色菜单表与权限树、命理案例列表、博客标签筛选与信息流、记账账单列表通过 Vue 岛屿渲染。每个岛屿保留原有元素 ID、`data-*` 约定和父级事件委托，业务状态与请求仍由原脚本管理；博客编辑器、评论线程和记账编辑弹窗继续复用既有富文本与表单组件。组件由 `scripts/build-vue.mjs` 打包到 `portal/public/generated/`，记账账单视图单独打包为内联 Vue 的模块，便于测试夹具为每个窗口加载独立实例；Portal 部署时构建，页面脚本按需动态加载。
- 知识库、导入队列、记账和命理案例按 SQLite 连接初始化表结构和常用查询。经同一连接反复调用仍按当前请求用户读取数据库。记账计算余额时逐行读取所需列，明细列表独立维护日期分组和触摸手势。
- Codex CLI 的会话工作台仅在可见时查询列表和会话内容。切回时立即刷新，晚返回的响应按会话和筛选状态校验后再更新视图。
- Torn 帮派摧毁和扫货页面只在可见且当前轮询结束后发起定时查询。列表和历史未变化时保留原 DOM，帮派筛选和分页仍使用当前请求参数。
- 博客把信息流和媒体读取放在独立模块。每一页先按数据空间和可见性选中文章，再集中查询本页标签、媒体和评论数。

后续模块迁移以现有 URL、API、角色权限及数据归属为验收基线。优先统一重复的视图和请求逻辑，再按模块拆分业务及存储代码。每个模块需要分别检查游客、登录只读、编辑和数据空间场景，及窄屏、全宽和关键页面加载。单机继续使用 SQLite，跨机器部署或实际写入争用需要另行验证 PostgreSQL 迁移与恢复。

RBAC 快照新增 `revision`，更新采用比较版本的事务；缓存读取数据库版本并返回独立对象。冲突须刷新重试。现有 SQL 更新工具由触发器提升版本；新工具应调用 `saveRbacBlob`，禁止绕过协议整份覆盖。其他业务表保持既有迁移方式，后续迁移可逐域整理。

## 登录与代理

生产 `auth.sessionSecret` 必须独立随机、至少32字符，不能使用示例值或密码。登录仅验证数据库密码，禁用账号不能登录。Cookie 包括 HttpOnly、SameSite=Lax，生产设置 `auth.secureCookies=true`；本地 HTTP 开发需显式保持 false。密钥轮换会要求重新登录。

首次建立 SQLite 权限库前，在私有运行配置中设置独立的 `auth.password`。已有权限库继续使用数据库中的凭据。

登录失败按账号和来源限速并短期退避；内存桶有数量及过期限制。只有 `auth.trustedProxies` 列出的直接代理地址可提供转发 IP，默认不信任外部头。它是当前单实例保护，不是跨节点限流。

管理员可在「权限管理 → 登录安全」启用自己的 TOTP 两步验证。启用时请保存一次性恢复码，旧会话会立即失效。账号启用后，密码和 OAuth 登录都验证第二因素。恢复码仅保存校验值，验证器密钥以 AES-GCM 加密。可在首次启用前配置独立随机的 `auth.mfaSecret`，否则使用 `auth.sessionSecret` 派生保护密钥；已有两步验证时必须保留最初使用的密钥，可先将旧会话密钥迁入 `auth.mfaSecret` 后再轮换会话密钥。「安全审计」展示最近 100 条登录、第二因素验证、会话撤销和角色管理事件，需要单独查看权限。

浏览器写接口复用 `shared/http.js`，内部 Token 接口、OAuth 回调、本机直送握手保留各自协议。代理上传使用背压流式转发，仅发布站 loadPetals 小型 JSON 限量缓冲改写；响应现有改写限32MiB。透传响应保留 CSP，注入 HTML 的策略需要后续按上游分开治理；尚未声称全站 CSP 已落实。

请求日志仅记录随机请求 ID、方法、API 命名空间、状态和耗时，不记录查询参数、Cookie、Token、用户标识或正文。

## 115备份与恢复

执行 `node scripts/configure-backup115.mjs` 可从唯一已绑定的知识库115账号创建私有 `data/backup115.json`。多个账号时必须在此文件明确指定备份账号；备份独立目录为 `/115/Navigation-Backups`，不删除知识库对象。

执行 `bash scripts/backup-navigation-115.sh`：

1. 先重试以前失败留下的临时包；每包当次最多尝试三次，间隔15秒，继续复用已验证分片。成功后本轮结束，避免立即重复导出大库；仍失败则留包等待下次计划。
2. 以只读事务生成一致的 SQLite 逻辑导出并压缩。对于空间足够的小库，`backup-navigation.py` 默认在线备份 API 生成二进制快照；空间不足会预检拒绝。
3. 打包运行数据、本地知识库材料、配置；以 SHA256 清单校验文件。其他实际 SQLite 文件也使用在线快照，扩展名为 `.db` 的 JSON 按普通文件保存。
4. 使用 AES-256-GCM 流式加密，按16MiB分片上传115，最多同时处理两片。逐片完整下载比对大小和 SHA256，已验证分片可续传；最后写入恢复清单。
5. 校验成功才删除临时压缩包；保留上传收据，失败则留包重试。

115避免长期占用 ECS 容量，但逻辑导出、压缩和上传仍有临时磁盘、有限内存和 IO 开销。逻辑导出每万条检查余量，低于512MiB会停止。备份锁防止任务重叠。数据库快照是一致的；可变文件跨备份时间段采集，外部115视频和B2对象仍需保留原有存储，不能把此包称为所有外部对象的独立副本。

恢复密钥位于备份目录的 `.encryption-key`，当前生产 PostgreSQL 备份目录为 `/opt/backups/navigation/postgres`。密钥权限600，必须另存到可信异机。它不在115加密包中；遗失后无法解密。目录700，临时包和收据600，备份可能包含全部用户的私有数据。

在有足够磁盘的独立目录执行恢复演练。将 `receipt` 设为成功备份的 `.115.json` 回执路径。

```bash
# 下载过程只把密文写入指定文件，不输出存储管理令牌或签名 URL。
umask 077
node scripts/backup-115.mjs download "$receipt" > backup.enc
node scripts/backup-115.mjs decrypt backup.enc backup.tar.gz /secure/location/.encryption-key
```

生产 PostgreSQL 归档按 [PostgreSQL 备份与恢复](postgres-migration.md#postgresql-备份与恢复) 完成校验和事务恢复。旧 SQLite 归档使用 `python3.11 scripts/backup-navigation.py --verify backup.tar.gz`。脚本需要 Python 3.8+，ECS 默认的 `python3` 是 3.6。

`--verify` 完整校验归档内文件，恢复 SQLite 并执行 integrity_check/foreign_key_check；需要容纳解压数据库的磁盘。恢复与检查按需使用最多64MiB的 SQLite 页缓存，避免默认小缓存导致大库频繁重复读取；不会把整个数据库装入内存。正式恢复前停止所有写进程，保留现有数据，恢复到新目录核对业务后再切换，不自动覆盖运行中的数据库。

`bash scripts/install-navigation-backup.sh` 首次成功备份后安装每12小时任务。ECS 已切换到 PostgreSQL 时，安装脚本使用现有生产备份服务，目录为 `/opt/backups/navigation/postgres`，并将连接参数写入定时任务。已单独完成上传和恢复验证时，可传入 `--verified-receipt <备份目录>/<archive>.115.json` 复用12小时内的成功回执。云端暂不自动删除历史备份，定期检查网盘容量、收据、失败日志与异机恢复。日志失败写 syslog。尚未配置用户的外部告警投递。

### 思源独立异地备份

`scripts/backup-siyuan.sh` 每天 12:00 只生成并保留本地归档；`scripts/backup-siyuan-115.sh` 每天 13:30 错峰上传 115，`install-siyuan-backup-cron.sh` 同时安装这两条 cron。`scripts/backup-115.mjs` 以 `NAVIGATION_BACKUP_PROFILE=siyuan` 使用独立目录 `/115/Siyuan-Backups` 和归档名 `siyuan-workspace-*`，复用 AES-256-GCM、16MiB 分片、逐片 SHA256 校验与 pending 续传；回执记录 `profile`，`download "$receipt"` 自动选择对应目录，navigation 默认行为不变。

思源 profile 上传成功后**保留本地归档**（供分钟级快速回滚，导航 profile 仍删除本地包）；其解密密钥与回执位于 `/opt/backups/siyuan/.encryption-key` 和 `siyuan-workspace-*.tar.gz.115.json`，与导航备份的密钥相互独立，均须另存异机。只有在 115 出现 `state=verified` 的思源回执后，才调低 `SIYUAN_BACKUP_KEEP`（建议至少保留 2 份本地归档）。

## 首次切换与日常部署

运行部署脚本前先通过可信的软件源准备 Node.js、npm 和 PM2。生产脚本使用 `/opt/navigation-runtime` 中的 Node.js 22；独立部署脚本沿用已安装的 PM2。应用依赖通过各模块的 `package-lock.json` 安装。

首次切换必须先取得加密云备份并异机恢复验证，确认数据库管理员账号能用原密码登录；不得直接删除密码回退后再检查。

`migrate-platform-runtime.mjs` 支持默认只检查和 `--apply`。它拒绝在 Codex/媒体任务运行时切换，拒绝数据库密码与配置密码不一致，迁移私有配置且不打印凭据。`ecs-update.sh` 首次切换会备份并停止，避免把上传校验当作异机恢复演练；操作员完成异机恢复验证后执行迁移，再重跑部署。之后按 SHA 校验和选定服务更新，并启动独立执行器、校验资源权限与模块目录。不要中断正在进行的知识库外部工作器。

共享库改动影响 Portal、qq-bot、stock-manage 和 qqq-dip；部署包含这些使用方。执行器改动还需要更新 portal-background 和 codex-worker。

## 验证

根目录 `npm test` 自动发现五个服务和 shared 内的 `*.test.js`；每个服务的 npm test 使用同一入口，统一工作目录，避免漏登记测试文件。测试需 Node22（现有测试使用 node:sqlite），原生 better-sqlite3 ABI 必须匹配；生产应用仍可使用受支持的 Node20.19+。

```bash
npm test
python3 -m unittest discover -s scripts -p test_backup_navigation.py
python3 -m unittest discover -s portal/workers -p 'test_*.py'
```

GitHub Actions 安装各服务锁定依赖并执行这些检查。工作流提供测试结果，分支保护和“CI成功才能部署”的远程规则仍需单独配置，不能仅凭有工作流宣称已启用强制门禁。

生产环境已启用全局 PostgreSQL 引擎（`NAVIGATION_DATABASE_ENGINE=postgres`）：身份与 RBAC、命理（含知识库案例）、博客、资源、知识库、Torn 监控、QQ 登录监控、Codex 会话/待办/队列、量化存储、实盘组合、抄底资金、记账、`qqq-dip` 状态、Torn 公司监控状态和 QQ 机器人运行时状态均使用同一 `navigation` schema；SQLite 文件保留用于回滚。启停与回滚步骤见 [PostgreSQL 迁移](postgres-migration.md#生产启用现状)。
