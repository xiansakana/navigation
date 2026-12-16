# ECS 部署（navigation 仓库）

本仓库为 ECS 服务栈（portal / qq-bot / torn-toolbox / stock-manage / qqq-dip）。Torn 浏览器脚本在 [xiansakana-torn-scripts](https://github.com/xiansakana/xiansakana-torn-scripts)。

在由 Nginx 终止 HTTPS 的生产主机上，`portal/config.json` 的 `server.host` 使用 `127.0.0.1`，`server.port` 与 Nginx 的回环上游一致。恢复旧配置后重新核对此项，并验证公网 HTTP 跳转和 HTTPS 登录。Portal 的明文后端端口仅供本机使用。

生产部署仓库 `/opt/navigation/.git` 由 root 管理，部署脚本将目录权限保持为 `0700`。只修复这项权限可运行 `./scripts/ecs-update.sh --expected-sha <提交> --only checkout-permissions`。Codex 工作器使用 `/var/lib/qq-codex/projects/navigation` 下的独立仓库。

Portal 记账使用 `/etc/navigation/portal-market/market.json` 中的 Finnhub、Massive 和 Alpaca 行情字段。部署 Portal 时配置 `navigation-portal-market-config.path`，股票配置变更时自动刷新。持仓取价的进程内缓存沿用原有更新方式，轮换密钥后按原流程重启 Portal。

首次部署 Cloudflare HTTPS 回源时，先安装受信任的源站证书和私钥，再运行 `scripts/enable-origin-https.sh`。可用 `NAVIGATION_ORIGIN_CERT`、`NAVIGATION_ORIGIN_KEY` 和 `NAVIGATION_ORIGIN_CA_FILE` 指定文件。脚本会核验证书链、主机名、私钥匹配和实际回源，已有虚拟主机配置会保留。Cloudflare 的实际加密模式需在控制面核对。[Cloudflare Origin CA](https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/)

将 `scripts/nginx-origin-default.conf` 安装为 `/etc/nginx/conf.d/00-navigation-reject-unknown-https.conf` 后，先运行 `nginx -t`，再重载 Nginx。默认 HTTPS 虚拟主机会拒绝未配置域名或缺少 SNI 的握手。它使用现有回源证书路径，证书迁移或替换路径时须同步更新。部署时核对三个站点域名均能正常访问，并用站点域名和 `curl --resolve` 分别验证 TLS 1.2 与 TLS 1.3。[Nginx TLS 虚拟主机](https://nginx.org/en/docs/http/ngx_http_ssl_module.html#ssl_reject_handshake)

使用 `./scripts/ecs-update.sh --expected-sha <提交> --only origin-peer-log` 安装或刷新源站连接分类日志。Nginx 根据地址改写前的 TCP 对端区分 Cloudflare、回环和直连。日志 `/var/log/nginx/navigation-origin-peers.log` 可用于核对收紧回源的影响，沿用 Nginx 的日志轮转策略。[Nginx Real IP](https://nginx.org/en/docs/http/ngx_http_realip_module.html)

使用 `./scripts/ecs-update.sh --expected-sha <提交> --only origin-log-redaction` 更新 Nginx 的主访问日志。日志记录请求方法、路径和来源站点，查询参数仍原样转发到业务服务。[Nginx 访问日志](https://nginx.org/en/docs/http/ngx_http_log_module.html)

使用 `./scripts/ecs-update.sh --expected-sha <提交> --only origin-peer-access` 启用源站访问限制。公网请求经 Cloudflare 转发，本机回环可继续用于健康检查。已有知识库工作器可直连读取指定任务的源文件，Portal 仍验证工作器凭据、任务所有者和租约。Cloudflare 官方网段发生变化时先更新源站连接分类配置，再部署访问限制。[Cloudflare 源站 IP 限制](https://developers.cloudflare.com/fundamentals/concepts/cloudflare-ip-addresses/)

Portal 登录按访客地址限流时，先从 Cloudflare 官方 `/client/v4/ips` 接口下载 IP 清单，再用 `scripts/render-cloudflare-real-ip.py` 从 stdin 生成 Nginx `http` 段的 include。用 `nginx -t` 验证后重载。Nginx 只接受 Cloudflare 网段的 `CF-Connecting-IP`，并向 Portal 转发单一的 `X-Forwarded-For $remote_addr`。核对现有虚拟主机和上传片段的转发配置后，在仅绑定回环的 Portal 中设置 `auth.trustedProxies` 为 `["127.0.0.1"]`，再重启 Portal。同步网段时先生成候选文件并验证，下载或验证失败时保留上一个已验证的 include。[Cloudflare IP 网段](https://developers.cloudflare.com/fundamentals/concepts/cloudflare-ip-addresses/) · [Nginx Real IP](https://nginx.org/en/docs/http/ngx_http_realip_module.html)

思源笔记和思源分享从固定上游版本构建镜像。使用 `--only siyuan,siyuan-share` 部署时会先构建或校验 Alpine 安全修补，再更新容器。

PicList 从 `piclist/pnpm-lock.yaml` 构建。升级前可运行 `bash piclist/deploy-ecs.sh --build-only` 构建候选镜像，再按正常流程部署 `--only piclist`。容器根文件系统为只读，上传暂存使用已有的数据卷及受限的 `/tmp`。

Portal 通过 `navigation-piclist-config.socket` 保存当前上传配置，并通过现有的 `navigation-piclist-control.socket` 重启 PicList。保存服务只写 PicList 配置所在的数据目录，保存请求串行处理。浏览器的保存和重启仍要求原编辑权限及同源请求。

AList 网盘模块已移除。部署 Portal 时会从 `portal/config.json` 清除旧服务入口，重启并验收 Portal 后停止并移除 `alist` 容器、未被其他容器使用的 AList 标记镜像和空的 AList Docker 网络，并删除 AList 专用的 `.env` 与 `tokens.env`。为避免误删用户文件，旧目录 `/opt/navigation/alist/data` 和 `/opt/navigation/alist/files` 会保留在 ECS，但不再被容器挂载或服务访问；确认不需要恢复后再单独清理。知识库的 115 归档由独立的回环 OpenList 服务提供，仍使用本机 `127.0.0.1:15244`。

PostgreSQL 的镜像定义在 `shared/db/postgres/compose.yml`。先用 `docker compose -f shared/db/postgres/compose.yml build postgres` 构建，再在数据库维护时段运行 `docker compose -f shared/db/postgres/compose.yml up -d --wait postgres`。维护前备份数据库，维护后确认各业务服务的就绪接口。连接槽位按多服务连接池预留 50 个（另有 3 个超级用户保留位）；修改 `max_connections` 需要重建容器，维护后核对 `show max_connections`、容器健康状态和 Portal 就绪接口。

使用 `--only postgres-backup-role` 为 115 备份配置 `navigation_backup` 的完整只读导出权限。该操作沿用已有的 libpq 服务和凭据。恢复到新实例后先安装该角色授权，再运行备份并核对上传回执。

NapCat 使用 `qq-bot/napcat/Dockerfile` 在固定的 QQ 镜像上安装 Ubuntu 安全更新。现有实例升级时保留 `/opt/napcat/config` 和 `/opt/napcat/ntqq`，并复查 QQ 在线状态和记账连接。管理界面可通过 SSH 隧道访问。

Torn 的五类后台监控统一运行于 `torn-monitor-worker`，迁移、启停恢复及回滚边界见 [Torn监控工作器](docs/torn-monitor-worker.md)。首次切换使用 `scripts/ecs-update.sh --expected-sha <SHA> --only torn-monitor-worker,portal`；后续只更新Portal页面时使用 `--only portal`，不会重启该监控进程。修改扫描实现时须包含 `torn-monitor-worker`。旧 `--only company` / `--only undercut` 在已迁移环境会更新统一worker。

**ECS 路径：** `/opt/navigation`

行情服务连接策略与验收说明见 [quote-network-recovery.md](docs/quote-network-recovery.md)。仅 stock-manage、qqq-dip 启用该策略，部署后核对启动日志、采集请求审计和监控完成时间。

ECS 部署通过各服务的回环端口检查 `GET /readyz`，覆盖 Portal、QQ 通知、Torn 工作器、股票管理和抄底监控。股票管理校验证券组合、记账和量化存储，抄底监控校验抄底状态、证券组合和记账存储。`GET /healthz` 或 `GET /api/health` 用于进程存活探测。

股票管理的美股盘后报价使用 Nasdaq，不要求额外配置。夜盘需在服务侧设置 `ALPACA_API_KEY_ID` 和 `ALPACA_API_SECRET_KEY`（也可写入未跟踪的 stock-manage/config.json 的 `alpacaApiKeyId`、`alpacaApiSecretKey`）。默认使用 Alpaca 免费计划的 `overnight` 延时成交；有实时 BOATS 行情权限时可设置 `ALPACA_OVERNIGHT_FEED=boats`。配置后重启 stock-manage。缺少凭据或当前夜盘无成交时，页面显示最近可取到的盘后价或普通报价，并提示夜盘暂无报价。

---

平台模块目录、独立执行器、115加密备份、认证迁移与恢复验证见 [平台架构与运维](docs/platform-architecture.md)。首次执行新版本更新脚本会先备份，再迁移运行配置。

## 一、本地开发（主流程）

在本地仓库编辑与测试。开始前检查并分类已有改动，只提交本次任务文件；交付时不得遗留本次任务的暂存或未提交修改。

```bash
git status --short
git diff --check
git add <本次变更的文件>
git commit -m "feat: 描述"
git rev-parse HEAD
```

## 二、推送并由 ECS 拉取部署

优先从本机把提交推送到 GitHub `origin/main`。若本机 GitHub TLS/SSH 不可用，可通过 SSH 将**提交对象**推到 ECS 的非检出分支 `refs/heads/codex-incoming`，然后由 ECS 推送 GitHub `main`；ECS 工作树仍需随后从 GitHub 拉取，不能直接改文件。中转前核对两端 Git 状态和快进关系；任何校验失败就停止。

```bash
# 本机：直连 GitHub 成功时仅需 git push origin main；失败时使用 ECS 中转
git push <ECS-SSH-Git-URL> HEAD:refs/heads/codex-incoming
# ECS：确认 codex-incoming 的 SHA 与本地一致，且 main 工作树干净
git push origin refs/heads/codex-incoming:refs/heads/main
cd /opt/navigation
./scripts/ecs-update.sh --expected-sha <本地提交SHA> --only portal
```

`config.json` 已在各服务 `.gitignore` 中，不会上传密钥。

---

## 三、ECS 首次部署

```bash
cd /opt
git clone git@github.com:xiansakana/navigation.git
cd navigation
```

按顺序配置并 `./deploy-ecs.sh`：`qq-bot` → `torn-toolbox-desktop` → `stock-manage` → `qqq-dip` → `portal`。

股票服务的 PDF 解析需要 Node.js 22.13 或更高版本。现有 ECS 可并行安装 Node 22，将其可执行文件置于 `/opt/navigation-runtime/node22/bin/node`，或通过 `STOCK_MANAGE_NODE` 指定绝对路径。股票部署脚本会校验版本，并用这个运行时安装、构建和启动股票服务。其他服务的 Node 运行时由各自的部署配置决定。

首次启用股票代理身份认证时，使用 `ecs-update.sh --expected-sha <提交> --only portal,stock-manage,qqq-dip` 一并更新三个服务。部署在主机上生成独立代理凭据，业务 API 继续通过 Portal 访问。服务的本机就绪探针保持原路径。

详见各目录内 `config.ecs.example.json`。

### 从旧仓库 xiansakana-torn-scripts 迁移

若 ECS 上已有 `/opt/xiansakana-torn-scripts`：

```bash
cd /opt/navigation   # 克隆完成后
bash scripts/migrate-ecs-from-torn-scripts.sh
```

---

## 四、日常更新

正常情况下在本机提交、推送，再让 ECS 拉取并部署：

```bash
cd /opt/navigation
./scripts/ecs-update.sh --expected-sha <本地提交SHA> --only portal
```

将 `portal` 换成实际受影响服务列表；共享代码变更应包含所有受影响服务。脚本会核对部署提交与传入的 SHA 一致。只有已提交的代码可以声明与生产一致。

标准路径 `/opt/navigation` 的定向 Portal 更新会启用 `navigation-resource-collector.socket`，并在重启 Portal 前验证 PM2 和 Docker 指标。资源管理走本机 Unix 套接字，采集进程仅返回既有监控数据。若采集暂时不可用，页面仍显示主机和模块数据，可用 `journalctl -u 'navigation-resource-collector@*'` 查询采集实例日志。

标准路径的 Portal 部署同时为博客的 FFmpeg 和 FFprobe 配置 `navigation-media` 系统账户。部署先用临时本地样例验证读文件、缩略图和转码，再重载 Portal 与后台进程。媒体子进程进入独立的网络命名空间，只收到二进制查找路径，不继承业务环境变量、Linux capabilities 或附加组。博客媒体原工作目录保持不变。

标准路径的 Portal 部署通过 `navigation-portal-codex-control.socket` 提供 Codex 模型、状态、额度、历史及默认模型设置。套接字仅向 root 和 `navigation-portal` 组开放。部署先用专用账号通过套接字完成就绪探测，再更新 Portal。登录状态和历史沿用现有 Codex 目录，默认模型保存继续校验配置版本。套接字通过固定操作访问 Codex，启动参数及登录目录由服务端决定。

Portal 的资源面板通过 `navigation-resource-collector.socket` 读取 PM2 和 Docker 指标。部署使用 `navigation-portal` 专用账号检查采集结果。该账号仅需连接采集套接字。

生产 PostgreSQL 环境中，标准 Portal 更新以 `navigation-portal` 启动主进程，只保留绑定低端口所需的 `CAP_NET_BIND_SERVICE`。切换前在回环临时端口用相同账号检查页面与 API，临时实例暂停领取队列任务。首次从 root 切换如果未通过生产验证，脚本恢复原进程身份。部署继续核对实际进程的 UID、GID 和 Linux capabilities。

用 `--only portal` 安装或恢复 Portal 的独立 PostgreSQL 角色 `navigation_portal`。该角色保留门户业务、权限配置、追加审计、记账联动及 Codex 网页会话所需权限。`meta` 仅开放旧版持仓归属和三个服务心跳。备份还原后先恢复业务表，再通过该更新入口重建授权。首次从共享角色切换时，若临时预检通过而生产验证失败，脚本恢复共享角色并返回失败。

用 `--only codex-worker` 安装或恢复 Codex 工作器的 PostgreSQL 角色，再重启工作器。它可领取及完成任务、调度待办、追加回执，并只能访问共享 `meta` 中自己的心跳和认证监控记录。重新部署 Portal 或 QQ Bot 时，工作器继续使用已配置的专用角色。

用 `--only qqq-dip` 安装或恢复抄底监控的独立 PostgreSQL 角色。监控沿用原账户，行级权限约束其读取和修改的账户数据。其他应用继续按各自角色和业务权限访问。

用 `--only stock-manage` 安装或恢复股票管理的独立 PostgreSQL 角色。该角色覆盖持仓、证券账户、基金、量化及记账联动。记账流水仅允许追加证券解绑估值，资产快照仅读取账户和日期以安排历史估值补查。

股票管理和抄底监控由各自的专用系统账号运行时，PM2 使用 `shared/navigation-market-node` 启用 Linux `NoNewPrivileges`，再启动指定的 Node.js 运行时。部署及 PM2 恢复验证会核对进程的 `NoNewPrivs` 状态。

生产主机已备好 `navigation-codex-worker` 账号和仓库部署密钥时，`--only codex-worker` 在任务队列空闲时将工作器及 Codex 管理套接字迁到该账号。切换从旧目录备份 SQLite 会话索引并保留原 Git 工作区副本。生产工作区路径、模型配置和会话 ID 沿用。运行账号的生效标记为 `/etc/navigation/codex-worker/account-enabled`，自动更新器用相同身份验证候选 CLI。

如需在 ECS 交互式执行：

```bash
cd /opt/navigation
./scripts/ecs-update.sh --expected-sha <已推送的提交哈希> --only portal
```

按需指定服务：

```bash
./scripts/ecs-update.sh --expected-sha <已推送的提交哈希> --only undercut
./scripts/ecs-update.sh --expected-sha <已推送的提交哈希> --only company,qq-bot,portal
```

若 push、pull、工作区检查或提交校验失败，停止部署并检查差异；不要自动改用 SCP、`--skip-pull`、`git reset` 或覆盖服务器文件。`scripts/ecs-deploy-from-local.ps1` 仅保留作经用户明确授权的紧急例外，不能保证 Git 提交一致性。

---

## 五、Deploy Key（ECS 推送 GitHub）

```bash
# ~/.ssh/config 见 xiansakana-torn-scripts 文档或旧 DEPLOY-ECS 第四节
cd /opt/navigation
git remote set-url origin git@github.com:xiansakana/navigation.git
```

Deploy Key 需加到 **navigation** 仓库（可与 torn-scripts 共用同一密钥，两个仓库都加 deploy key）。

---

## 六、添加非 Torn 服务

Chain 页“帮派筛选”Tab 只更新 `portal`；自动新增 `torn_faction_scans`、`torn_faction_rows`、`torn_faction_networth`，备份含三表并保护其中的 Key。新模块在个人数据策略目录注册，权限路径为 Torn 工具箱 → Chain 监控 → 帮派筛选。默认不启动扫描，Public Keys（最多 10 个）在该 Tab 单独保存，旧单 Key 自动兼容；按 Key 所属 Torn 账号与 Chain 共用限速队列，不同账号可分担查询。历史扫描倒序跳过不变区间，身份条件提前排除不可能命中的帮主；N 留空即全历史。无新增表或额外进程，备份仍需保护全部 Keys，详见[帮派筛选](docs/torn-faction-screener.md)。

Chain 监控是 Portal 内置的 Torn 工具箱子模块，入口 `/torn-toolbox/chain/`；通知管理集成更新 `portal,qq-bot`。首次访问自动建立按用户隔离的 `torn_chain_notifications` 表；备份包含该表并按凭据保护其中的 API Key。新增权限和操作说明见 [Chain 监控](docs/torn-chain-monitor.md)。部署后不自动启动扫描或打开通知开关。

Bonus hit 多选、被打玩家 profile 链接及 Leader 筛选同样更新 `portal,qq-bot`。配置和查询快照存入原有按用户隔离的 JSON，无需新表迁移；默认空选/全部，不增加 API 查询。只有用户保存配置并启动监控后才补查 report 和身份；开发及上线验证不得真实发送测试通知。

视频知识库随 Portal 部署，入口 `/knowledge/`，无新增公网端口。`scripts/sync-blog-upload-nginx.py` 同时维护其分片/工作器结果上传路由。Portal只接收文件和持久化队列；如需在ECS执行转写和总结，另行按 [工作器说明](docs/video-knowledge.md) 安装Python>=3.10、语音依赖和Codex CLI，使用该账号私有凭据启动 `knowledge-worker`。本机工作器也可处理同一站点任务。不要在常规Portal更新中自动安装模型或启动CPU密集任务；备份须额外包含 `portal/data/knowledge/` 的视频和截图。

B站链接导入随Portal进程运行，需现有FFmpeg（可设`KNOWLEDGE_IMPORT_FFMPEG`），不依赖yt-dlp或Python下载器。自动新增`knowledge_imports`表；备份该表和原有知识库数据。一次只下载所选单个分P，1GB/4小时上限，权限为`knowledge:import:edit`并需上传/生成笔记权限。下载完成后GPU处理和115归档并行；无须更新本机工作器。部署仍只更新`portal`。

视频分阶段并发自动新增 `knowledge_documents.processing_phase` 和 `knowledge_settings.pipeline_json`；无需重建队列。默认每台设备转写1路、总结2路，可在知识库处理设置中调整。Portal部署后，Windows工作器通过原有空闲自动更新取得新运行包；ECS工作器需使用 `python3 scripts/reload-knowledge-worker-when-idle.py --wait-and-restart` 单独空闲重载，不能直接中断活跃转写。新版服务兼容旧工作器（每台单任务），阶段交接仍保留原租约、原始材料和用户隔离。

上传队列随Portal部署，自动新增 `knowledge_upload_queue` 表与账号/状态索引；备份需包含该表。批量B站链接每批100条、等待/失败上限500条；后台导入循环只在账号活跃任务不足5个时提升下一条，不提高下载或转写并发。元数据解析使用两分钟租约，服务重启后可回收过期解析，处理权限再次核验。本地多文件排队在浏览器内存中进行，页面需保持打开。无需升级GPU工作器、改变代理或增加公网端口。

B站扫码与画质更新仍只部署`portal`，安装Node依赖qrcode并使用FFprobe核实实际宽高（可设`KNOWLEDGE_IMPORT_FFPROBE`）。新增`knowledge_bilibili_accounts`及导入表`settings_json/media_json`字段；首次绑定生成0600权限的`portal/data/knowledge-bilibili.key`（可设`KNOWLEDGE_BILIBILI_KEY_FILE`）。备份账号表时同时备份并单独保护该密钥；不得提交Git。新导入默认1080p严格模式，旧导入快照保留自动降级；网页登录后扫码确认即可，无需迁移浏览器Cookie或升级GPU工作器。

云盘上传随 Portal 部署，入口 `/cloud-upload/`，无新增表、进程或公网端口；账号绑定与目标文件夹快捷路径保存在现有 RBAC 快照的按用户偏好中，SQLite 与 PostgreSQL 均生效。网盘令牌以 AES-256-GCM 加密保存，首次使用生成0600权限的`portal/data/cloud-upload.key`（可设`CLOUD_UPLOAD_KEY_FILE`），备份权限库时需同时备份并单独保护该密钥，不得提交Git。本地上传先分4MB写入`portal/data/cloud-upload/`（可设`CLOUD_UPLOAD_DATA_DIR`），再后台串行上传网盘，完成后删除临时文件；该目录是传输状态不是长期资料。`scripts/sync-blog-upload-nginx.py` 同时维护`/api/cloud-upload/`的8MB分片上传路由。115 优先复用知识库已授权的115网关：读取`knowledge-storage.json`的`baseUrl`/`token`，通过同一回环OpenList上传到独立根目录`/115/Navigation-Uploads`（可设`cloudUpload.115.openlist.rootPath`或`CLOUD_UPLOAD_115_OPENLIST_ROOT`），不会复制OpenList保存的115刷新令牌，避免单次轮换导致知识库授权失效；目录浏览覆盖整个115网盘并可选择任意已有文件夹，知识库目录只读不可写；如需使用其他115账号，可在页面扫码（需`cloudUpload.115.clientId`或`CLOUD_UPLOAD_115_CLIENT_ID`）或填写刷新令牌。百度网盘同样支持复用OpenList：先在OpenList添加`BaiduNetdisk`存储并挂载到`/baidu`（刷新令牌可从`https://api.oplist.org/`获取；无开发者应用时选在线API或OOB方式，在线API需保持“使用在线API”勾选），再保持`cloudUpload.baidu.openlist.enabled=true`（默认）、`mountPath=/baidu`、`rootPath=/baidu/Navigation-Uploads`（可设`CLOUD_UPLOAD_BAIDU_OPENLIST_MOUNT`/`CLOUD_UPLOAD_BAIDU_OPENLIST_ROOT`）即可自动复用，无需在本模块配置百度AppKey；目录浏览覆盖整个百度网盘，未挂载时页面会提示而不会显示为已绑定。也可改用直连百度开放平台：配置`cloudUpload.baidu.appKey/secretKey`（或`CLOUD_UPLOAD_BAIDU_APP_KEY`/`CLOUD_UPLOAD_BAIDU_APP_SECRET`），回调地址默认`oob`。B站链接复用现有FFmpeg与知识库B站登录凭据，单条1GB/4小时上限。新权限`cloud-upload:*`默认不授予普通成员和游客，需在权限管理中分配。

在 `portal/config.json` 的 `services` 增加卡片；新服务放在本仓库根目录（与 `qq-bot` 平级），独立端口 + pm2，仅 portal :80 对外。

B站视频流域名默认按最小白名单放行（官方`bilivideo.*`、`hdslb.com`、`txlN.nexitech.cn`、`zzN.yirujs.com`），已知PCDN节点只改写为官方镜像。只有UPOS返回302到白名单外域名时才尝试自动放行：必须同时满足HTTPS且无凭据/端口、路径含`/upgcxcode/`、域名属于已知CDN家族（bilivideo/hdslb/nexitech/yirujs/szbdyd/mountaintoys/nexusedgeio/ahdohpiechei）、对该域名的Range探测返回200/206且带`x-upsig-version`。全部满足才加入运行时白名单并写入审计日志`portal/data/knowledge/bilibili-media-allowlist.log`（JSON行，0600，可设`BILIBILI_MEDIA_ALLOWLIST_LOG`覆盖；加目录0700），重启后按日志中`action=allow`的记录恢复；任一条件不满足继续拒绝并记录`action=reject`与原因。日志只追加主机、路径和探测特征，不含Cookie、查询参数或签名。该文件不属于长期资料，但排障时需要保留。

---

## 七、访问

```
http://<ECS公网IP>/
```

安全组只需放行 **80**；8790 / 8791 / 8787 / 6099 绑定 `127.0.0.1`。
# QQ 指令记账接收

更新 portal 和 qq-bot 的同一目标提交后，执行 `node scripts/configure-qq-bookkeeping.mjs` 配置私有运行时文件，保留已有 HTTP 发送接口，新增 Token 鉴权的 NapCat WebSocket3001、array 消息格式和 qq-bot 接收开关。脚本不会绑定任何用户或发送通知，原配置备份在 `qq-bot/data/bookkeeping/` 和 NapCat 配置目录。重启 NapCat 与 qq-bot 后检查本机8787 `/health` 的 `bookkeeping.connected=true` 及原 QQ 在线状态；3001 仅通过现有 Docker `127.0.0.1` 映射访问，不开放公网端口。Portal 内部记账端点仅允许本机与通知服务 Token。

## 记账资产历史与证券估值

Portal 每天北京时间 23:59 自动采集一次绑定证券账户用户的总资产；在当天 23:59 后启动会检查并补采尚未保存的当日快照。查看页面仅初始化历史反推基准，不写入或覆盖估值快照，当前资产仍读取最新估值。首次采集将切换日前的账单与余额调整反推曲线冻结到共享 SQLite 的 bookkeeping_asset_baselines；之后按采集时账户范围、现金及最新可用证券行情，将每日定时采集的完整 CNY 估值保存在 bookkeeping_asset_snapshots（均按 user_id 隔离）。无需额外任务或配置，部署 portal 即生效；SQLite 备份需包含这两张表。行情或汇率不完整时不写入部分估值，空缺日沿用上次观测并在页面说明；旧日期不使用新报价重算。切换日口径差额不认定为投资收益。


### QQ Codex 移动入口

新增入口时只部署 `portal,qq-bot`，并按 [QQ Codex](docs/qq-codex.md) 在服务器私有配置中绑定所有者、QQ与项目。代码开发使用 `/var/lib/qq-codex/projects/` 下的独立Git检出，生产 `/opt/navigation` 保持原有部署流程。`AGENTS.md` 随Git同步；不复制CLI会话或登录凭据到仓库。

Codex CLI 管理模块及QQ模型/强度设置也更新 `portal,qq-bot`，入口 `/codex-cli/`，无需新增进程或公网端口。两个服务必须使用同一服务器账号与 `CODEX_HOME`，复用qq-bot私有配置的CLI路径和代理；网页只读白名单字段，默认模型/强度通过官方App Server原子写入该服务器账号的Codex用户配置。备份此次涉及的 `qq_codex_*` 表及服务器私有Codex配置；不必为了此次迁移复制整个共享行情数据库。启动时自动新增QQ会话模型偏好表和任务运行设置字段；既有会话、群设置及附件保留。新模块权限由Portal注册，不向普通用户或游客自动开放。

会话工作台同样部署 `portal,qq-bot`。迁移自动新增 `codex_conversations`、`codex_job_progress` 以及任务 `origin`、`conversation_id` 字段；备份范围需包含这两张表（如已存在）和 `qq_codex_*`、`rbac_snapshot`。工作台仅导入当前用户在本应用中已有的 QQ 任务历史，不枚举服务器全部 CLI 会话。项目或群授权撤销后立即停止展示与续接，执行中也会重新校验权限。网页与 QQ 共用串行队列，但网页任务不写 QQ 回执，也不覆盖 QQ 当前会话。QQ 开关关闭时，已授权的网页执行仍可运行；Codex 总开关会同时暂停两个入口。

工作台支持新建、续聊、模型/强度选择、查看执行记录、停止、重命名和归档；消息、任务状态及进度存入共享 SQLite，页面每3秒读取最新状态，关闭页面不终止后台任务。发送请求使用唯一请求标识避免网络重试重复执行。`codex-cli:sessions:view/create/manage`、`codex-cli:messages:send`、`codex-cli:tasks:stop` 分别控制相关界面与 API，执行仍需私有项目授权及 `qq-codex:execute`。前端模型选择仅作用于本次发送，不改服务器或 QQ 默认配置。

Todo 待办更新 `portal,qq-bot`，新增 `codex_todos` 表及任务 `todo_id`、`failure_kind` 字段；迁移前备份此表（如已有）、`qq_codex_*`、`codex_conversations`、`codex_job_progress`、`rbac_snapshot`，无需备份整个行情数据库。Todo 数据按 Portal 用户归属，权限为 `codex-cli:todos:view/edit/run/order/stop`；自动执行还需该用户已配置项目和会话查看、新建、发送权限。保存自动待办即授权后续执行，未勾选则仅保存为暂停状态；请求标识防止网络重试重复建立自动任务。

调度由 qq-bot 内部队列工作器处理，关闭浏览器不影响运行。手动任务优先，共享项目仍全局串行；Todo 按用户设置的顺序执行。普通 Codex 额度耗尽或额度信息不可用时不提交 CLI 任务，在服务器给出的重置时间附近复核实际余额（1—5分钟间隔）；不自动切换 Reserve 模型、消费重置积分或购买额度。明确额度错误且可安全续接时等待后恢复原会话；一般失败及服务重启中断不自动重做，并阻止该用户后续待办，需手动重试或暂停并跳过。暂停、删除、排序、编辑和关联会话均校验所有权；执行期间持续检查账号、项目、群聊和自动执行权限。只改模型默认设置不会改已进入队列的运行快照。
