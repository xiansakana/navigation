# 抄底监控（qqq-dip）按用户隔离改造方案

## 目标

抄底监控从"原账户独占"改为按当前登录用户隔离：原账户（`usr_admin`）数据原样保留为 admin 的数据；其他登录用户从零开始，各自拥有独立的状态、持仓、资金与提醒。管理员可用数据范围 `user:`/`team:` 授权他人查看。

## 现状（根因）

1. 应用层：`qqq_dip_state` 单文档 `id='default'`；`postgres-store.js` 启动时建单例并把 state 缓存在闭包；`server.js` 有硬校验，非原账户一律 403。
2. 数据库层：`navigation_qqq_dip` 角色被 RLS restrictive policy 锁定到单一所有者——所有表 `user_id = qqq_dip_owner()`（= `usr_admin`），`qqq_dip_state` 更是 `id='default'`，且只授 `UPDATE(data,updated_at)`，连 id/user_id 都不能改。上次只改应用层时迁移脚本报 `permission denied for table qqq_dip_state`。
3. 身份链路：Portal 已注入 `x-portal-user-id`(=dataAccess.ownerId)+proxy key；`createPortfolioIdentityMiddleware` 用 AsyncLocalStorage 把 userId 传给下游。

## 设计：对齐 stock-manage 的多用户模型

股票管理服务（`navigation_stock_manage`）已在同一个 portfolio 表族上支持多用户：角色对共享表有 broad `SELECT`，隔离靠应用层 SQL 全部带 `user_id` 参数。qqq-dip 走同样的路子：

1. **RLS 放宽**：把 qqq-dip 相关表的 restrictive policy `qqq_dip_owner_scope` 从 `user_id = qqq_dip_owner()` / `id='default'` 改为 `true`（由 `market_runtime_access` PUBLIC policy 提供基础可见性），即**移除单账户 RLS 限制**。隔离改由应用层保证（所有查询都带当前 `user_id`，中间件已校验身份）。
2. **列授权补足**：`qqq_dip_state` 增加 `UPDATE(id)` 以允许迁移改主键；保留无 DELETE/TRUNCATE/REFERENCES 的最小权限。
3. **state 分桶**：`qqq_dip_state.id` 从 'default' 改为 Portal 用户 ID；`createPostgresStore` 的 `data` 从单例改为 `Map<userId,data>`，读写按 `currentPortfolioUserId()`（无上下文回退默认 owner）定位；新用户首次访问自动建行。
4. **去掉 403**：删除"非原账户即 403"，保留 proxy key + 权限头校验。
5. **数据范围**：access-policy 把 `qqq-dip` 加入 owner-aware instances（默认 `self`，支持 `user:`/`team:` grant 与独立实例绑定）。
6. **迁移**：`default` 行改 `id='usr_admin'`（DBA 权限），保留全部状态数据。

## 安全性说明

- 身份边界在 Portal 代理层：无 proxy key / 无权限头 / 无 x-portal-user-id 一律 401，应用无法伪造。
- DB 角色仍无超级用户属性、无 DELETE/TRUNCATE/REFERENCES，符合最小权限审计（readiness 会继续校验）。
- 与 stock-manage 的一致模型已在实际生产运行，风险可控。

## 迁移与回退

- DBA 迁移（docker exec psql，单事务）：改 policy 表达式为 true、补 UPDATE(id) grant、state 行 default→usr_admin。
- 应用部署：qqq-dip + portal。
- 回退：恢复原 policy 表达式、收回 UPDATE(id)、state 行改回 default、恢复 403、从 owner-aware 移除 qqq-dip。

## 测试

- DB：迁移后 qqq-dip 角色可读 usr_admin 与其他用户行、不能写白名单类元数据；readiness 通过。
- 应用：postgres-store 多用户单测（在两个 owner 下 state 互不干扰、新用户 emptyData）；access-http 验证不同用户拿到各自 state、无身份头 401。
- 生产：admin 见原数据；另一登录用户见空数据；伪造头被拒。
