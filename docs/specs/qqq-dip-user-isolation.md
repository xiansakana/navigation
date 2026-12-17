# 抄底监控（qqq-dip）按用户隔离改造方案

## 目标

抄底监控从"原账户独占"改为按当前登录用户隔离：原账户（当前 `usr_admin`）的数据原样保留为 admin 的数据；其他登录用户从零开始，各自拥有独立的配置、轮次、提醒、动作与仓位。显式数据授权仍可让一个用户查看/操作另一用户的数据。

## 现状

- `qqq_dip_state` 单文档，`id='default'`，约 93KB，包含 cash/round/settings/notify/quotes/lots/actions。
- `qqq-dip/src/postgres-store.js` 在进程启动时 `createPostgresStore(config, db)` 建一个**单例**，把 state 缓存在闭包 `data` 里；所有 update 都读写 `id='default'`。
- `qqq-dip/src/server.js` 有硬校验：非 `portfolioBackend.defaultUserId()` 的请求一律 403（"该抄底监控属于原账户"）。
- 持仓底层（portfolio）已经按 user_id 分桶：`dip_cash_funds`、`fund_holdings`、`portfolio_users` 都以 `user_id` 为键；当前生产只有 `usr_admin` 一个 portfolio 用户。
- Portal 已把 qqq-dip 纳入身份注入白名单（`x-portal-user-id` = dataAccess.ownerId），且 stock/qqq 走 portfolio proxy key 校验。
- access-policy 目前把 qqq-dip 归类为普通 `instance`（共享服务），默认 scope `service`。

## 决策

1. **原账户 → admin**：把 `qqq_dip_state` 的 `id='default'` 行迁移为 `id='usr_admin'`；portfolio 侧本来就是 `usr_admin`，无需动。
2. **state 按用户分桶**：`qqq_dip_state.id` 语义从 'default' 改为 Portal 用户 ID。新用户首次访问时按 `emptyData` 建自己的行。
3. **store 按用户缓存**：`createPostgresStore` 内部 `data` 从单例改为 `Map<userId, data>`；所有 get/set 通过 `asyncUserId()`（优先显式 userId，其次 `currentPortfolioUserId()`，最后 default）取当前用户。写入时也用同一 userId 定位行，事务锁该行。
4. **去掉原账户 403**：`server.js` 那段"非原账户即 403"删除，因为隔离改由按用户 state + portfolio 自身 user_id 完成。保留 portfolio proxy key 与权限头校验（仍要求从 Portal 进入）。
5. **数据范围**：access-policy 把 `qqq-dip` 加入 owner-aware instances（与 torn-undercut/company 同款），默认 `self`，支持 `user:`/`team:` grant 与独立实例绑定。
6. **通知**：`notify.qq.token` 仍可用 config 中的 canonical token 覆盖，保持现状；每个用户各自保存自己的 notify 配置。

## 迁移

- 一次性脚本 `scripts/migrate-qqq-dip-owner.mjs`：把 `qqq_dip_state` 中 `id='default'` 改为 `id='usr_admin'`（若已存在 admin 行则合并/跳过），并写迁移标记。
- 需要 qqq-dip 数据库角色的 UPDATE/INSERT 权限（已具备，服务当前能写 `id='default'`）。
- 新用户无行时，读路径自动 `INSERT ... id=新用户, data=emptyData`。

## 改动清单

- `shared/db/postgres/005-qqq-dip-owner-state.sql`（可选：仅文档化，实际 id 是自由文本无需改表结构）。
- `qqq-dip/src/postgres-store.js`：按用户分桶读写 + Map 缓存 + 迁移首行。
- `qqq-dip/src/server.js`：删除原账户 403；保留身份与权限校验。
- `portal/src/access-policy.js`：ownerAwareInstances 加 `qqq-dip`；测试。
- `scripts/migrate-qqq-dip-owner.mjs`：迁移 default → usr_admin。
- `scripts/ecs-update.sh`：在 qqq-dip 部署前调用迁移。

## 风险与回退

- 93KB 状态文档整体迁移，仅改主键，不改内容。
- 单例改 Map 涉及所有读写路径，必须逐项测试（cash/round/settings/notify/quotes/lots/actions/markFired/markExecuted）。
- 回退：恢复 `id='default'` 行、恢复 server 的 403、从 ownerAwareInstances 移除 qqq-dip。
- 部署前先跑全量 qqq-dip 测试；部署后用两个不同 owner 的 curl 验证 state 隔离。

## 验证

- 单测：两个 userId 的 state 互不干扰；原账户数据迁移后仍完整；新用户得到 emptyData。
- 生产验证：admin 见原状态；另一个用户见空状态；无身份头仍 401；伪造权限头仍拒绝。
