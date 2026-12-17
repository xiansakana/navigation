# Torn 工具箱按用户隔离改造方案

## 目标

Torn 工具箱统一按当前登录用户隔离数据：默认只能看到/操作自己的 watcher 与配置；
管理员可通过「模块与数据范围」把某用户（或团队空间）的数据授权给另一账号。
已有 5 个 Portal 原生模块已经满足，本次改造针对两个代理服务。

## 现状：两套体系

- **Portal 原生（已隔离）**：`torn-users`、`torn-shopping`、`torn-company-alerts`、
  `torn-factions`、`torn-chain`。数据在 Postgres，表主键含 `user_id`；API 用
  `session.userId` + `resolveDataAccess(..., 'self')`；access-policy kind = `personal`。
- **代理服务（未隔离）**：`torn-undercut`（压价助手，127.0.0.1:8790）、
  `torn-company`（公司监听，127.0.0.1:8791），上游是 `torn-monitor-worker` 内嵌的
  `torn-toolbox-desktop/src/server-undercut.js` 与 `server-company.js`。
  配置在全局 JSON（`config.undercut.json` / `config.company.json`）的 `watchers[]`，
  SSE 全局广播，监控进程是单实例遍历全部 watcher。
  Portal 代理当前会 `stripPortalIdentity`，不向这两个上游传身份。
  access-policy kind = `instance`（共享服务）。

## 决策

1. **一人一组 watcher**：watcher 属于某个 `ownerId`（Portal 用户 ID）。
   watcher 自带 Torn API Key，不共享。用户只能通过自己的 watcher 查数据。
2. **数据范围**：`torn-undercut`、`torn-company` 保持 `instance` kind（保住独立上游实例
   `instance:` 绑定能力），但标记为 owner-aware：默认 scope `self`，并额外允许
   `user:` / `team:` grant。`torn-toolbox` 仅作为菜单 hub，不承载数据，保持普通 instance。
3. **身份传递**：Portal 代理对这两个服务注入 `x-portal-user-id`（= dataAccess.ownerId）、
   `x-portal-username`、`x-portal-permissions`（base64url），复用 stock-manage/qqq-dip 的既有机制。
4. **ownerId 持久化**：把 `ownerId` 写进 watcher 对象，与现有 `id/label/apiKey/...` 一起存在上游
   JSON 配置中；不改变存储引擎，降低风险。历史 watcher 统一归 `usr_admin`。
5. **SSE 隔离**：`createSseBroadcaster` 支持按 ownerId 订阅；事件只推给 owner 相同的连接。
6. **监控进程**：单实例继续扫描全部 watcher（API Key 各自独立），但 API 读取、SSE 都按
   ownerId 过滤；这样不破坏已有扫描调度，隔离发生在"可见性与操作面"。
   注意：扫描引擎的全局 start/stop 仍是全局控制（单实例），普通用户若没有自己的 watcher
   则不能触发；用户级停启用通过其自身 watcher 的 `enabled` 字段完成，不是引擎级 stop。

## 迁移

- 现有 undercut 的 `default`（xiansakana）、company 的 3 个 watcher
  （xiansakana / kirired / muyui）在首次加载时补 `ownerId: 'usr_admin'`。
- 普通登录用户初次进入时看到空列表，需要自行新增 watcher 并填自己的 Torn API Key。
- 管理员如需把历史 watcher 交给某用户，通过数据范围 `user:` 授权，或在配置文件中改 ownerId。

## 改动清单

- `portal/src/access-policy.js`：native 列表加入两项 + titles；测试。
- `portal/src/server.js`：代理身份注入白名单加入两项；测试。
- `torn-toolbox-desktop/src/watchers.js`：`mask*/merge*/normalize*` 保留 ownerId。
- `torn-toolbox-desktop/src/server-common.js`：SSE 支持 ownerId 房间。
- `torn-toolbox-desktop/src/server-undercut.js`、`server-company.js`：按 ownerId 读写 watcher、
  校验 watcher 归属、SSE 订阅隔离；start/stop 只影响本人 watcher。
- 迁移脚本（一次性）：为现有 watcher 补 ownerId。

## 风险与回退

- 监控进程同时持有所有 API Key 是既有事实；本方案不改变扫描范围，只隔离可见性与操作。
- 上游配置是 JSON 文件，多进程写入需靠 ownerId 维度合并，避免覆盖他人 watcher。
- 回退：撤销 server.js 身份注入与 access-policy 的 personal 变更，上游保留 ownerId 字段（向后兼容）。

## 验证

- 单元测试：access-policy kind、代理身份头、watcher ownerId 过滤、SSE 房间隔离。
- 部署后浏览器验证：admin 可见历史 watcher；普通登录用户默认空列表；
  被授权用户可见授权账号的数据；SSE 不串台。
