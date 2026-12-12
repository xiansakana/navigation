# navigation

个人自托管服务集合，以 Portal 为统一入口，将导航、记账、投资监控、知识库、命理与 Torn 游戏工具整合在单一登录与权限体系下。部署在 ECS 的 `/opt/navigation`，对外入口 [saoyu.fun](https://saoyu.fun)（Portal 直接监听 80）。

## 服务一览

| 服务 | 说明 | 入口 | 详细文档 |
|------|------|------|----------|
| `portal/` | 导航首页、登录与 RBAC、反向代理，内置博客／知识库／命理／记账等模块 | :80 | [平台架构](docs/platform-architecture.md) |
| `stock-manage/` | 美股／A 股持仓管理、行情与量化分析 | :5000 | [投资记账](docs/investment-bookkeeping.md) |
| `qqq-dip/` | QQQ 抄底监控与 QQ 提醒 | :5001 | [期权数据记录](docs/qqq-option-data-recording.md) |
| `qq-bot/` | QQ／邮件等渠道的统一配置与通知投递 | 内部服务 | — |
| `torn-toolbox-desktop/` | Torn 压价助手与公司监听（独立进程） | 独立进程 | [监控工作器](docs/torn-monitor-worker.md) |
| `shared/` | 共享数据库与持仓适配器；改动会影响多个服务 | — | [数据访问](docs/module-data-access.md) |
| `scripts/` | ECS 部署、迁移、备份与运维脚本 | — | [DEPLOY-ECS.md](./DEPLOY-ECS.md) |

## Portal 内置模块

- **首页博客**：时间线动态，富文本／Markdown 编辑、标签筛选、图片与视频上传到 B2 → [详细](docs/blog.md)
- **视频知识库**：上传视频自动生成 Markdown 学习笔记，支持转写回看、分类与标签 → [详细](docs/video-knowledge.md)
- **命理**：八字排盘、大运流年、个人案例库与知识库案例归集 → [详细](docs/mingli.md)
- **记账**：证券账户与记账账户联动、交割单导入 → [详细](docs/bookkeeping.md)
- **Torn 工具箱**：帮派摧毁监控、帮派筛选、用户监控、公司监听与扫货助手 → [详细](docs/torn-chain-monitor.md)
- **QQ Codex 移动入口** → [详细](docs/qq-codex.md)

Torn 浏览器用户脚本在独立仓库 [xiansakana-torn-scripts](https://github.com/xiansakana/xiansakana-torn-scripts)。

## 开发环境

- Node.js 22（测试需与 `better-sqlite3` 原生模块匹配；`stock-manage` 要求 ≥22.13）。
- 各服务为独立 npm 项目，没有仓库级构建；浏览器资源由 `scripts/build-vue.mjs` 构建。

```bash
npm test                    # 自动发现全部 Node 测试（根目录）
cd portal && npm test       # 单服务测试
cd portal && npm start      # 启动 Portal（prestart 自动构建视图）
```

## 文档地图

### 平台与运维

- [DEPLOY-ECS.md](./DEPLOY-ECS.md) — ECS 部署、校验与回滚流程
- [平台架构与运维](docs/platform-architecture.md) — 模块接入、执行器边界、115 加密备份与恢复
- [PostgreSQL 迁移](docs/postgres-migration.md) — 迁移方案与剩余模块
- [服务器资源监控](docs/resource-management.md) — CPU／存储／网络／PM2 指标
- [踩坑记录](docs/PITFALLS.md) — 排查过程中的坑与修复

### 权限与数据

- [模块授权和数据范围](docs/module-data-access.md)
- [游客模块浏览](docs/guest-module-browsing.md)
- [股票数据按用户隔离](docs/portfolio-user-isolation.md)

### 记账与投资

- [记账模块](docs/bookkeeping.md)
- [证券账户与记账账户联动](docs/investment-bookkeeping.md)
- [BBAE 订单导入](docs/bbae-import.md)
- [东方财富交割单导入](docs/eastmoney-import.md)
- [QQQ 期权记录方案](docs/qqq-option-data-recording.md)
- [行情连接与超时保护](docs/quote-network-recovery.md)

### Torn 工具箱

- [监控（帮派摧毁／帮派筛选／用户监控）](docs/torn-chain-monitor.md)
- [监控工作器](docs/torn-monitor-worker.md)
- [公司监听：申请与经营提醒](docs/torn-company-alerts.md)
- [帮派摧毁监控页：帮派筛选 Tab](docs/torn-faction-screener.md)
- [扫货助手](docs/torn-shopping.md)
- [用户监控 · 出院前提醒](docs/torn-users-monitor.md)

### 内置模块

- [首页博客](docs/blog.md)
- [视频知识库](docs/video-knowledge.md)
- [命理](docs/mingli.md)
- [QQ Codex 移动入口](docs/qq-codex.md)

## 部署

生产环境在 ECS `/opt/navigation`，Portal 直接监听 80；改动走 commit → push → `git pull --ff-only` → `ecs-update.sh`：

```bash
cd /opt/navigation
git status
git add <本次变更的文件>
git commit -m "描述"
git push origin main
revision=$(git rev-parse HEAD)
./scripts/ecs-update.sh --expected-sha "$revision" --only portal
```

`--only` 按实际受影响服务调整。提交前确认没有把配置、数据库、日志或运行时文件加入 Git；拉取或校验失败时停止并排查，不改用 SCP。详细流程见 [DEPLOY-ECS.md](./DEPLOY-ECS.md)。
