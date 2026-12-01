# 思源分享服务端（Siyuan Share Web）

自建 [siyuan-plugin-share](https://github.com/b8l8u8e8/siyuan-plugin-share) 的 Web 端，用于生成公开分享链接。

## 部署

```bash
cd siyuan-share
cp .env.example .env          # 可选，改端口或公网地址
cp config.example.php config.php
bash deploy-ecs.sh
```

首次启动空库前，在私有 `config.php` 中设置 `bootstrap_admin_password_hash`。使用 PHP 的 `password_hash` 从无回显输入的独立密码生成哈希，只保存哈希。创建管理员后可清空此项。升级已有数据库时，继续使用原有管理员账号。

在后台重置全部数据后，使用 `admin` 和执行重置前的管理员密码登录，并按提示改密。使用原公开默认密码的管理员需先改密，才能重置数据。

ECS 的 HTTPS 反向代理将 `https://share.saoyu.fun` 转发至本机 `127.0.0.1:6807`。安全组无需开放 6807。

在思源分享的 HTTPS 反代 `location` 中设置 `proxy_cookie_flags PHPSESSID secure httponly samesite=lax;`。用 HTTPS 请求登录页，核对新签发的浏览器会话 Cookie 带有 `Secure`、`HttpOnly` 和 `SameSite=Lax`。

Portal 首页仅提供跳转链接（新标签打开），不再经 `/share` 反代。

## 访问方式

| 入口 | 说明 |
|------|------|
| Portal 首页「笔记分享」 | 外链跳转至 `https://share.saoyu.fun/dashboard` |
| 直接访问 | `https://share.saoyu.fun/dashboard`（Share 独立登录） |
| 公开分享页 | `https://share.saoyu.fun/s/xxxxxxxx` |

插件 **服务端地址** 请填：`https://share.saoyu.fun`

## 插件配置

1. `/notes/` 安装并启用集市插件 **「思源分享」**（`b8l8u8e8/siyuan-plugin-share`）
2. 打开 **https://share.saoyu.fun/dashboard** → 登录 Share 管理员 → 生成 **API Key**
3. 插件设置：
   - **服务端地址**：`https://share.saoyu.fun`
   - **API Key**：粘贴上一步生成的密钥
4. 文档树右键 → **创建分享** → **复制分享链接**

分享链接形如：`https://share.saoyu.fun/s/xxxxxxxx`

**分享链接前缀**由 Share 数据库 `site_base_url` 决定；`ecs-update` 会从 `.env` 的 `SIYUAN_SHARE_PUBLIC_URL` 自动同步（默认 `https://share.saoyu.fun`）。也可在 **https://share.saoyu.fun/admin#settings** 的「网站地址（分享链接前缀）」手动修改。

- `data/storage/` — SQLite 与元数据
- `data/uploads/` — 分享页资源

## 环境变量（`.env`）

| 变量 | 默认 | 说明 |
|------|------|------|
| `SIYUAN_SHARE_PORT` | `6807` | 宿主机回环端口（`127.0.0.1:6807`） |
| `SIYUAN_SHARE_PUBLIC_URL` | `https://share.saoyu.fun` | 对外公开地址；同步到 Share `site_base_url` 与 Portal 外链 |
| `SIYUAN_SHARE_ALLOW_REGISTRATION` | `0` | 是否开放公开注册；自建建议 `0`，仅 `admin` 等已有账号登录 |

## 账号与注册

自建默认 **关闭公开注册**（`.env` 中 `SIYUAN_SHARE_ALLOW_REGISTRATION=0`）。管理员在 **https://share.saoyu.fun/login** 登录即可；也可在管理后台 **设置** 里勾选「允许注册」临时开放。
