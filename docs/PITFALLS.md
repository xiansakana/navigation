# 踩坑记录

## 2026-12-12 · 接口超时先区分代码问题与整机过载

**现象**：用户反馈 `GET /api/bookkeeping/state?month=2020-12&billingDaily=1&...` 超时。本地未登录请求耗时 12 秒返 403；服务器日志显示多个 bookkeeping GET 请求 `durationMs` 约 73 秒并兜底成 400，同时段 ai POST 也耗时 46–60 秒，`portal-error.log` 刷屏 `RBAC_DB_UNAVAILABLE`、`[data-access-audit] write failed`、知识库 Gemini/IMPORT 队列异常。

**根因**：ECS 整机 CPU/内存耗尽，并非记账接口代码问题。2 核实例 `load average` 达 36→39→42（核数 20 倍），可用内存仅 61MB，669 个进程堆积。表现：ping 正常（19ms）但 `healthz`/HTTP 全超时、SSH banner 交换超时、Workbench 免密 SSH 报连接失败、云监控图表全部「暂无数据」、VNC 里 login 响应慢到 10 秒级。Node 单线程事件循环被 CPU 饥饿拖死，所以不相关模块（bookkeeping、ai、RBAC）一起变慢。

**诊断路径**（SSH 连不上时用 VNC 绕过）：阿里云 ECS 控制台 →「远程连接」→ Workbench「立即登录」（免密 SSH 在此场景也失败）→ 弹窗底部「通过VNC连接实例」→ VNC 显示 AlmaLinux `login:` 说明主机活着。VNC 里执行：

```bash
uptime; free -m; nproc; cat /proc/loadavg
```

读到 `nproc=2`、`loadavg=42.07 39.88 38.47 4/669 22044` 即可确认过载。注意该机 `ps`/`top`/`dmesg` 是精简版（`--sort`、`-bn1`、`-eo args` 均不支持），VNC 键盘映射还会打乱长命令里的 `|`/`>` 等字符，复杂诊断脚本输不进去；确认到负载数值就够定位，不必死磕进程排行。

**修复**：ECS 控制台「重启」→ 不勾「强制重启实例」（走软重启）→ 确定 → 完成阿里云安全验证。恢复过程 `healthz` 依次 521（源站关闭）→ 502（服务启动中）→ 200；约 1.5 分钟恢复。重启后 `load average 6.10→1.91→0.66`、可用内存 460MB、5 个 pm2 服务全部 online，原 bookkeeping 接口从 73 秒降到 1.5 秒（403 为正常鉴权响应）。

事后对比日志纠正了「请求太多压垮机器」的初判：

- **请求量反而更少**：全天 ai 请求 12-12 为 979 个，12-11 为 2888 个；事发 5 分钟（UTC 12:15–12:20）ai 123 个、page 87 个。
- **单次请求极慢**：ai 请求平均耗时 12-11 为 **85ms**，12-12 为 **26770ms（约 27 秒）**，慢约 300 倍。是慢请求挂着不释放、进程堆积（669 vs 重启后 172），而非请求数量突发。
- 昨天同样有批量 ai 请求但没事，正是因为昨天每个请求几十毫秒就返回；今天上游 AI 接口变慢/限流才是触发点。机器已连续运行 9 天（up 9 days），进程/内存长期累积放大了影响。

因此根因应是「上游 AI 调用变慢 → 慢请求堆积 → 进程数暴涨 → 2 核 CPU/内存耗尽」，不是「前端发请求太多」。日志只记 namespace 不记 URL，未能锁定是哪个 AI 端点变慢；知识库队列表 `knowledge_upload_queue` 事发时段无新增（349 条中 338 条为历史 submitted）、`knowledge_codex_calls` 为 0，故排除后台知识库队列。

**教训**：
1. 接口超时先看**是不是所有接口一起慢**：是则查整机负载（`uptime`/`free`/`nproc`），别钻进单个接口的 SQL 或算法。
2. `ping 通 + HTTP/SSH 全超时 + 云监控无数据` 三连出现，基本可判系统级过载/假死，此时 SSH 工具一律失效，必须走 VNC（不依赖 sshd）。
3. 重启前想保留现场要趁早抓 `uptime`/`free`/`loadavg`——重启会清空这些证据；本次因 VNC 命令输入受限未能定位到具体耗 CPU 进程，若复发需在云助手（不依赖 SSH/VNC 键盘）里抓进程排行。
4. 2 核小规格机器跑多服务 + 知识库 AI 队列，要留意后台任务堆积把 CPU 打满的风险。

## 2026-11-28 · 本地启动 Portal 必须替换占位 sessionSecret

**现象**：`cd portal && node src/server.js` 直接报错 `请配置至少32字符的独立随机 auth.sessionSecret`，进程起不来。

**根因**：`portal/config.json` 的 `auth.sessionSecret` 是本地占位值，`login-security.js` 明确拒绝 `change-me|example|replace-me` 及长度不足 32 的密钥。

**修复**：复制一份仅供本地预览的配置，改密钥后用环境变量指向它，绝不改真实 `config.json`、也不把预览配置提交 Git：

```bash
python -c "
import json, shutil
p = r'D:\code\navigation\portal\config.preview.json'
shutil.copyfile(r'D:\code\navigation\portal\config.json', p)
d = json.load(open(p, encoding='utf-8'))
d['auth']['sessionSecret'] = 'preview-only-' + 'a' * 40
d['server']['host'] = '127.0.0.1'
d['server']['port'] = 8080
json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
"
cd /d/code/navigation/portal
PORTAL_CONFIG_PATH=/d/code/navigation/portal/config.preview.json node src/server.js
```

用完删除 `config.preview.json`。

**教训**：任何本地起服务的操作先看 `login-security.js` 的密钥校验规则；预览配置属于敏感文件，必须走 `.gitignore` 或会话结束即删。

## 2026-11-28 · 用 Chrome headless 验证窄屏会被最小视口误导

**现象**：`--window-size=390,844` 截出来的登录页卡片右侧被裁掉，看起来像 CSS 溢出 bug。

**根因**：这个版本的 headless Chrome 有最小视口宽度约 504px，设 390 实际渲染宽度仍是 504，截图按 390 裁切造成假象。

**修复**：用 `--window-size=504,900` 作为窄屏验证尺寸；或用 `--dump-dom` + `document.title=window.innerWidth` 先确认真实视口。

**教训**：移动端截图异常时第一步先验证 headless 真实视口，不要直接怀疑样式；配合 `data-theme` 强制浅色时要确认 `theme.js` 的 localStorage 生效，而非只改 HTML 属性。

## 2026-11-28 · 全量测试有一项环境性失败

**现象**：`npm test` 966 项中 1 项失败：`packaged setup detects existing Node using Windows PowerShell 5.1 and PowerShell 7...` 报 `spawn pwsh.exe ENOENT`。

**根因**：测试依赖 PowerShell 7（`pwsh.exe`），本机未安装；与被测代码无关。

**修复**：无需改代码；在装有 PowerShell 7 的机器重跑该项即可确认。

**教训**：报告测试结果时区分「代码回归」与「环境缺失」，不要把环境失败算进本次改动。

## 2026-11-28 · 构建清理把 esbuild 共享 chunk 删了，视图整块白屏

**现象**：`npm test` 里两个 Torn 视图测试报 `UI condition timeout`；`public/generated/torn-chain-view.js` 第一行 `import{...}from"./chunk-DOWNU2B2.js"`，而目录里没有任何 `chunk-*.js`。

**根因**：`scripts/build-vue.mjs` 在**每次构建前**删除 `chunk-*` 与历史入口文件。`build:views` 实际是三个 node 进程串行：第一个（16 个入口，`splitting: true`）产出共享 chunk；第二、三个只有一个入口，`splitting: false`，启动时先把上一个进程产出的 chunk 删掉，自己又不会再生成。结果所有引用该 chunk 的入口全部失效。

**修复**：把清理挪到 `await build()` **之后**，并且只删「没有任何输出文件引用」的 `chunk-*`（扫描目录内所有 js 的 `./chunk-xxx.js` 引用作为保护集）。同时补 `portal/src/generated-assets.test.js`，断言所有生成的入口引用的 chunk 都真实存在。

**教训**：
- 多进程串行构建里，任何「构建前清理」都可能删掉别的进程的产物；清理必须在构建后、基于实际引用关系做。
- 判断生成产物是否健康，不能只看入口文件在不在，要顺着一层 import 走到叶子。
- 部署脚本 `ecs-update.sh --only portal` 会跑 `npm run build:views`，所以这类 bug 只会在构建后的运行期暴露，本地必须实际构建一次再验证页面。

## 2026-11-28 · experience.css 用更高权重抢走按钮配色

**现象**：给 `portalDialog` 的危险按钮写 `.portal-dialog .btn.portal-dialog-danger { background:#d93a44 }`，浏览器算出来仍是主色蓝 `rgb(107,161,255)`，且 `background-image: none`。

**根因**：`experience.css` 里 `body.portal-experience :is(.btn.primary, .save-btn)` 的权重是 (0,3,1)，` :is()` 会取参数里最高的权重。设计层用 (0,3,0) 压不住，`.btn.primary` 的实色背景覆盖了设计层的渐变和危险色。

**修复**：危险按钮再加一条 `html body.portal-experience :is(.portal-dialog .btn.portal-dialog-danger)`（权重 0,4,2）。验证方式不是看截图，而是 `getComputedStyle` 把 `backgroundColor` 写进 `document.title` 再 `--dump-dom` 读出来。

**教训**：这个项目里 `:is()` + `body.portal-experience` 的组合权重普遍偏高，新增组件样式先算权重；颜色类问题优先用 `getComputedStyle` 取证，别凭截图猜。

## 2026-11-28 · 本机对生产做线上验证：绕代理 + CDP 开关 + 进程生命周期

**现象**：`curl https://saoyu.fun` 超时；Node 连 Chrome DevTools 报 `Received network error or non-101 status code`；分两条命令跑 CDP 时第二次连不上浏览器。

**根因/修复**：
1. 本机设了 `HTTP(S)_PROXY`，生产域名走代理不通 → 加 `--noproxy '*'`（curl）或 `--no-proxy-server`（Chrome）。
2. Chrome 111+ 的 DevTools WebSocket 需要 `--remote-allow-origins=*`，否则握手被拒。
3. 后台进程在工具调用结束时会被清理 → 启动浏览器、取 `webSocketDebuggerUrl`、跑 Node 脚本必须写在**同一条命令**里。

**教训**：线上验证一条命令跑完：`chrome --headless=new --no-proxy-server --remote-debugging-port=N --remote-allow-origins=* ... &` → sleep → `curl /json` 取 ws → 同一个 node 脚本里 `Runtime.evaluate` + `Page.captureScreenshot`。用 `Log.enable` + `Runtime.exceptionThrown` 收集控制台错误，比看截图更能证明脚本没崩。

## 2026-11-28 · 流量序列画 K 线会变成「条形码」

**现象**：记账「收支走势」改成 K 线后，收入/净支出的蜡烛全是从 0 到峰值的细长竖线，和累计结余（百万级）挤在一根 y 轴上，几乎看不见。

**根因**：收入/支出是**流量**（每月合计），开高低收没有金融含义——open 常是 0、close 也是 0、high 是当月某天的峰值，画出来就是一根竖线。再加上量级差 80 倍，同一根轴必然压扁。

**修复**：K 线模式只画**存量**序列（累计结余/资产余额/收益），流量序列在图例里置灰并提示切折线；另加兜底——可见序列量级差超过 8 倍时，小量级序列单独走右轴。

**教训**：把折线改成 K 线前先问「这个量有开高低收吗」。存量（余额、累计收益、净值）可以，流量（当日/当月发生额）不行；量级差异大的多序列必须分轴，否则默认视图就是坏的。

## 2026-11-28 · 生成产物的 `?v=` 写死会让用户看不到新代码

**现象**：股票页 K 线本地正常、部署也成功，但线上仍显示旧折线（若无登录检查根本发现不了）。

**根因**：`stock-manage/public/app-vue.js` 里 `import('./generated/holdings-page.js?v=vue-page-1')` 与 `index.html` 的 `app-vue.js?v=vue-page-1` 都是写死的版本号，`generated/` 又被 gitignore、由部署时重新构建，URL 不变 → 浏览器直接用缓存里的旧包。

**修复**：改 `pnl-viz.js` 这类会被打进 generated 包的源文件时，同步把 `app-vue.js` 与 `index.html` 的版本号 +1（`vue-page-2`）。记账那边 `app.js` 用 `?epoch=` + `__bookkeepingViewEpoch` 动态破缓存，没有这个问题。

**教训**：判断「改动是否会被用户看到」要顺着入口 HTML 的 script 引用走一遍，看每个 `?v=` 是否会变；`curl` 到 200 不代表浏览器会重新下载。

## 2026-11-28 · Vue 写死的 value 会把用户选的「全部」改回「月」

**现象**：记账资产页顶部期间选择器点「全部」，按钮高亮和「全部日期」文案都变了，但再操作时又按「月」查询；刷新后也回到月。

**根因**：`bookkeeping-app-view.ts` 的隐藏输入是 `h('input',{id:'period-kind',value:'month'})`——`value` 是**静态 vnode 属性**。期间控制器是用 `el.value = kind` 命令式写入的，Vue 在任一次重渲染时 `patchDOMProp` 发现 `el.value !== 'month'`，就把值写回 `'month'`。于是 DOM 里出现“按钮 active=all、caption=全部日期、隐藏字段=month”的错位状态；`query()` 读的是隐藏字段，所以查询按 month 走。

**修复**：把 kind 和 anchor 提成 `ref`，输入框改成 `value: periodKind.value` / `value: periodAnchor.value`，并在控制器 `update()` 里同步回 ref；按钮 active 也改成读 ref。另补一条源码级回归测试，禁止再出现 `id:'period-kind', value:'month'`。

**教训**：
- 同一个输入只要有一处命令式写 `value`，vnode 里就不能再给静态 `value`，否则每次 patch 都会覆盖。
- 排查这类“点了没反应”优先看**隐藏字段的实际值**而不是按钮样式：样式是控制器写的，值可能已经被框架改回去了。用 `Object.defineProperty` 拦截 `value` 的 setter 打印调用栈，一眼能看出是谁改的。

## 2026-11-28 · 静态资源没有协商缓存，部署后浏览器还在跑旧包

**现象**：记账资产页的新图表本地上好，线上“资产余额走势不展示了”——卡片标题和 K线/折线按钮都在，就是没有图。

**根因**：`serveStatic` 只写 `Content-Type`，没有 `ETag`/`Last-Modified`/`Cache-Control`，浏览器对 `/bookkeeping/style.css?v=import-history-20261121` 走启发式缓存；而我新增的 `.bk-asset-chart{height:320px}` 没改版本号，样式没更新 → 容器高度 0 → echarts 初始化出 0×0 canvas，看起来就是“图没了”。

**修复**：
1. 样式表版本号提到 `asset-1`。
2. `asset-chart.js` 挂载时若容器 `clientHeight < 40` 就写内联 `height:320px`，并在渲染后补一次 `requestAnimationFrame` + 260ms 的 `resize()`（标签页初始 `display:none` 时 canvas 是 0×0）。
3. `serveStatic` 增加 `ETag`（size-mtime）+ `Last-Modified` + `Cache-Control: no-cache`，命中 `If-None-Match` 返回 304。**注意 304 分支必须 `res.end()`**，否则请求挂到超时（我第一次就漏了，`curl` 表现为 HTTP 000）。

**教训**：
- 改 CSS/JS 一定要同步改 `?v=`；只改文件不改 query，等于没发布。
- 图表类组件要假设容器可能没高度：挂载时给兜底高度，并在可见性变化后 resize。
- 静态服务缺少校验头时浏览器会“猜”缓存时长，这类问题只在真实用户机上复现；给 `no-cache` + `ETag` 比每次手动提醒用户强刷可靠。

## 2026-11-28 · 两张图共用一个模式变量，点「折线」立刻被拉回「K线」

**现象**：资产页点「折线」后按钮闪一下又回到「K线」，图也还是蜡烛。

**根因**：资产图的按钮写的是 `data-asset-mode`，但挂载时读的是**账单图**的 `chartMode`（模块级共享变量），点击只改了 echarts 实例内部的 mode，没有回写 `chartMode`。于是任何一次 `renderAsset()`（筛选变更、汇率刷新、重新 load）都执行 `setMode(chartMode)`，把用户的选择覆盖掉。

**修复**：资产图独立一个 `assetMode`，点击时先写 `assetMode` 再 `setMode`，重渲染时以 `assetMode` 为准；按钮 `aria-pressed` 也读它。补了回归断言：点折线后调用一次 `controller.render()`，模式必须保持折线。

**教训**：同一个变量不要给两个独立图表的 UI 状态用；凡是「用户选了 A，稍后自动变回 B」，先查有没有第二条代码路径按旧值重设状态。

## 2026-12-07 · B站官方媒体域名 302 到 PCDN 节点被白名单拒绝

**现象**：知识库 5 条 B站链接导入任务报 `B站视频流域名不在允许范围`，`worker_id` 为空、attempt=0、秒级失败（stage=链接导入失败），与工作器下载中断（10 条、耗时几十分钟）是两类问题。

**根因**：报错唯一来源是 `portal/src/knowledge-bilibili.js` 的 `mediaUrl()` 白名单校验。`download()` 里官方媒体域名（`*.bilivideo.com` 等）请求后会 302 到 PCDN/家用节点域名（`*.szbdyd.com`、`*.mountaintoys.cn`、`*.nexusedgeio.com`、`*.ahdohpiechei.com`），这些域名不在白名单被拒。`txl*.nexitech.cn` 是 12-01 单独加过的另一类 UPOS 域名，已上线仍失败说明命中的是别的族。白名单刻意收紧是为了防 SSRF/Cookie 泄露，不能直接放开。

**修复**：新增 `mediaRedirectUrl()`，仅在重定向环节识别已知 PCDN 域名族并把 host 改写成官方镜像 `upos-sz-mirrorcosov.bilivideo.com`（保留 path/query 签名），其余域名照旧拒绝；补单测覆盖改写与非白名单拒绝。提交 `7039faa`，按 `--expected-sha ... --only portal` 部署，9 项 B站测试全绿（全套 617/619，另 1 个失败是环境缺 pwsh.exe，与改动无关）。重排 5 条后 20 秒内前 2 条即越过域名校验进入 `queued`，验证生效。

**教训**：① 失败任务先看 `worker_id`/stage/耗时区分是服务端导入还是工作器下载，二者根因完全不同；② 报错文本 grep 源码可精确定位校验点；③ 直接放开安全白名单是错解，正确做法是把不受信节点改写回官方域名；④ ECS 出口 IP 被 B站风控时 playurl 返回 HTML 而非 JSON，无法在服务器上复现拉流，只能靠代码逻辑+单测验证；⑤ **在 `ssh 'docker exec psql <<SQL'` 里用 heredoc 传 SQL 会被 stdin 吞掉、psql 无报错但语句没执行**——必须把 SQL 写成文件、`docker cp` 进容器再 `psql -f`，并核对 `UPDATE n` 行数确认生效。


## 2026-12-08 · 线上 API「慢」先拆耗时：本次是 Cloudflare 洛杉矶回源绕路，不是接口本身

**现象**：`https://saoyu.fun/stock-manage/api/holdings-meta/` 浏览器/外部 curl 首字节 1.2～1.4s、个别请求 26～29s，8KB 响应体还要 1s+，看起来像接口很慢。

**根因**：分段测速后定位在公网链路，不是应用：
- 服务器本机直连 `127.0.0.1:80`：**6～15ms**；本机经 nginx 443（`--resolve saoyu.fun:443:127.0.0.1`）：**15～26ms**。
- 经公网域名：连 Cloudflare 边缘 0.6s、TLS 0.5～0.86s、首字节 1.2～3s；`CF-RAY` 后缀全是 `LAX`（洛杉矶）。国内 ECS 经 Cloudflare 免费版回源绕道美国节点，往返 + TLS 握手吃掉全部时间；偶发 26s 是跨境链路抖动/丢包。
- 响应头里 `ratelimit: "600-in-1min"; r=59x` 是余量，不是被限流。

**排查命令**（下次直接照抄）：
```bash
curl -sS -o /dev/null -w 'dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total} http=%{http_code} size=%{size_download}\n' URL
# 服务器上对比三段：
ssh navigation 'curl -sS -o /dev/null -w "..." http://127.0.0.1/stock-manage/api/holdings-meta/'
ssh navigation 'curl -ksS --resolve saoyu.fun:443:127.0.0.1 -o /dev/null -w "..." https://saoyu.fun/stock-manage/api/holdings-meta/'
ssh navigation 'curl -sS -o /dev/null -w "..." https://saoyu.fun/stock-manage/api/holdings-meta/'
curl -sSI URL | grep -i 'cf-ray'   # 后缀 = CF 边缘位置，LAX=洛杉矶
```

**修复**：本轮仅诊断未改配置。可选项：① Cloudflare DNS 改成 DNS-only（灰云）直连源站，但失去 CF 的隐藏源站/DDoS/证书能力；② 保持 CF 但用付费付费线路/自定义回源（Argo Smart Routing 等）优化国内回源；③ 若接口给前端用，浏览器同连接复用后第二次请求可降到 ~0.46s，优先减少请求数和握手次数。

**教训**：① 说「接口慢」先按 DNS→TCP→TLS→TTFB→body 分段计时，并做「本机应用 / 本机 nginx / 公网域名」三段对比，别一开始就翻业务代码；② `CF-RAY` 的地点后缀能直接证明是否绕路，是 Cloudflare 场景第一证据；③ `ratelimit` 头要看 `r=` 余量而不是看到头就认定限流。

## 2026-12-08 · 记账汇率显示的数据日不是当天：FRED H.10 日度序列滞后两周

**现象**：记账页汇率面板显示 `FRED · 数据日 2026-11-23`，而当天是 2026-12-08；刷新后 `fetchedAt` 是当天，但 `asOf` 一直停在 11-23。

**根因**：不是缓存没刷新。`shared/foreign-exchange.js` 的 FRED 分支只取 `fredgraph.csv` 最新一行，FRED 上的 H.10 日度序列本身滞后：生产实测 CSV 最后一行是 `2026-11-23,6.6643,...`，而美联储官网 `https://www.federalreserve.gov/releases/h10/current/` 的 Release Date 为 2026-12-07，已发布到 12-04。线上 `FINNHUB_API_KEY` 未配置（实测 `Boolean(process.env.FINNHUB_API_KEY || integrationConfig().finnhubApiKey) === false`），Finnhub 分支跳过；FRED 成功返回，Yahoo 兜底根本不会触发，所以展示的是两周前的官方日度观测。历史汇率折算是另一条链路（`bookkeeping-historical-fx.js`），当天早些时候的 `700cd65` 已给历史数据补了美联储周报回填，但页面「当前参考汇率」走的共享服务没补。

**排查命令**（服务器上直接跑）：
```bash
ssh navigation 'curl -sS --max-time 20 "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXCHUS,DEXHKUS,DEXJPUS,DEXMAUS,DEXUSEU,DEXUSUK,DEXSIUS&cosd=2026-11-01" | tail -6'
ssh navigation 'cd /opt/navigation && node --input-type=module -e "import { parseFedWeeklyFx } from \"./portal/src/bookkeeping-historical-fx.js\"; import { fetchQuoteResource } from \"./shared/quote-network.js\"; const html = await fetchQuoteResource(\"https://www.federalreserve.gov/releases/h10/current/\", { json:false, logger:null }); console.log(parseFedWeeklyFx(html).filter(r=>r.currency===\"USD\").at(-1));"'
ssh navigation 'cd /opt/navigation && node --input-type=module -e "import { createForeignExchangeService } from \"./shared/foreign-exchange.js\"; const s = createForeignExchangeService({ requestOptions:{timeoutMs:8000,retries:0} }); console.log((await s.getRates()).quotes.USD);"'
```

**修复**：把 `parseFedWeeklyFx` 提到 `shared/fed-h10-weekly.js` 供历史汇率和实时汇率共用；`shared/foreign-exchange.js` 在 FRED 数据日落后 7 天以上时请求美联储周报，按币种取最近观测（`date <= 北京今日`）覆盖 FRED 结果，来源标 `fed-h10-weekly`；不覆盖 Finnhub，不编造实时价。页面来源映射补「美联储周报」。`www.federalreserve.gov` 早已在 `quote-network.js` 白名单内（提交 `67c098f`），不要再改安全白名单。

**教训**：① `fetchedAt` 新只证明请求刚发生，必须同时看 `asOf` 才知道数据有多旧；② 回退链「前一个源成功就不试后面的源」会让**结构性滞后**被当成正常数据，要给数据日设阈值；③ 同一个数据源的「历史接口」和「当前接口」可能是两套代码，修完一条要顺手检查另一条；④ 官方周报能补到最近周五，仍不是当天——要真正当天需配置 Finnhub Key 或接受 Yahoo 指示性报价，别把官方日度数据冒充实时价。

## 2026-12-08 · 本地推 GitHub TLS 失败：用服务器 SSH + git bundle 保住提交 SHA

**现象**：本地 `git push origin main` 报 `schannel: failed to receive handshake, SSL/TLS connection failed`；切 `http.sslBackend=openssl` 报 `unexpected eof while reading`，`curl https://github.com` 直接超时。同一时间服务器 `git ls-remote origin main` 正常。

**根因**：本地到 GitHub 的 HTTPS 链路不通，不是仓库/凭据问题。服务器 origin 是 SSH（`github.com:xiansakana/navigation.git`），可达且有推送权限。

**修复**（保持本地提交 SHA 不变）：
```bash
# 本地
git bundle create /tmp/navigation-fx.bundle 67c098f..HEAD
scp /tmp/navigation-fx.bundle navigation:/tmp/navigation-fx.bundle
# 服务器
cd /opt/navigation
git fetch /tmp/navigation-fx.bundle HEAD:refs/heads/fx-weekly-import
git merge --ff-only fx-weekly-import
git branch -D fx-weekly-import
git push origin main
```
注意：**不要用 `git format-patch` + `git am`**，那会按服务器 committer 重新生成提交，SHA 变化，和部署脚本 `--expected-sha` 对不上。推完后删除 bundle；本地 `origin/main` 远端跟踪引用若因推送发生在服务器而滞后，核对服务器 `git rev-parse origin/main` 后用 `git update-ref refs/remotes/origin/main <sha>` 对齐。

**教训**：① 先分别测本地和服务器的 `git ls-remote`，能快速区分「网络不通」和「认证/仓库问题」；② 需要把本地提交送到另一台机器时，`git bundle` 保留完整对象与 SHA，比贴补丁可靠；③ 部署脚本按 SHA 校验，任何会改变 SHA 的搬运方式都要避免。

## 2026-12-08 · Finnhub Key 明明配了却拿不到外汇：套餐不含 forex 接口

**现象**：用户确认项目已配置 Finnhub，但记账汇率仍不走 Finnhub。服务器核查：`qqq-dip/config.json` 与 `stock-manage/config.json` 均有 40 位 Key，`data/integrations.json` 的 `finnhubApiKey` 是空的，环境变量也没设。

**根因**：两个问题叠加。① `portal/src/bookkeeping-fx.js` 只读 `process.env.FINNHUB_API_KEY || integrationConfig().finnhubApiKey`，没有像 `qqq-dip/src/config.js`、`bookkeeping-market-config.js` 那样回退到股票管理私有配置，所以 Key 存在却读不到。② 把 Key 直接传进去实测：`/api/v1/quote?symbol=AAPL` 返回 200，但 `/api/v1/forex/rates?base=USD` 返回 **403 `{"error":"You don't have access to this resource."}`**——免费套餐不支持外汇端点，补上 Key 也拿不到汇率。Yahoo 兜底同样不可用：服务器请求 `query1.finance.yahoo.com/v8/finance/chart/*` 全部 403 返回 HTML（AAPL 和 USDCNY=X 都一样）。

**修复**：① `resolveBookkeepingFinnhubKey()` 增加 `stock-manage/config.json` 回退并补测试；② 新增新浪财经 `hq.sinajs.cn/list=fx_susdcny,...` 当日指示性报价源（`hq.sinajs.cn` 早已在行情白名单内），仅当官方数据日不是北京当天时覆盖，不覆盖可用的 Finnhub；③ 来源标签加「新浪财经」，前端缓存版本升级；④ 文档写清 Finnhub 外汇需付费套餐。

**验证命令**（服务器上，不打印 Key）：
```bash
ssh navigation 'cd /opt/navigation && node --input-type=module -e "import { readBookkeepingMarketConfig } from \"./portal/src/bookkeeping-market-config.js\"; const key=readBookkeepingMarketConfig().finnhubApiKey; for (const p of [\"/api/v1/quote?symbol=AAPL\",\"/api/v1/forex/rates?base=USD\"]) { const r=await fetch(\"https://finnhub.io\"+p,{headers:{\"X-Finnhub-Token\":key}}); console.log(p,r.status,(await r.text()).slice(0,80)); }"'
ssh navigation 'curl -sS -H "Referer: https://finance.sina.com.cn" "https://hq.sinajs.cn/list=fx_susdcny,fx_shkdcny"'
```

**教训**：① 「Key 配置了」不等于「这个端点有权限」，用同 Key 打一个已知可用端点和一个失败端点对比，立刻区分凭据失效与套餐限制；② 多服务各自保存同一密钥时会漂移，读取方要么统一走共享配置，要么显式回退并写测试；③ 兜底链要实测每一环，Yahoo 在生产出口被 403 时**单元测试的 mock 依然全绿**，只有真实调用才暴露；④ 新浪返回值第 9 个字段（索引 8）是最新价，最后字段是日期，解析要校验日期格式和正数，不能拿买价/卖价混用。

## 2026-12-08 · 只改 Vue 版轮询不够：旧回退脚本和整条 ?v= 版本链都要同步

**现象**：已把 `HoldingsPage.vue` 的轮询从 15s 改成 60s 并上线，但生产日志里 `/portfolio` 仍每 15 秒一次（22:43:17→32→39→51），返回 199KB 完全相同的数据。

**根因**：链路有三层，只改了最里面一层：
1. `app-vue.js` 里 Vue 版加载失败会 `import('./app.js?v=asset-allocation')` 回退到旧脚本 `public/app.js`；旧脚本里还有 `setInterval(syncAccountView, 15000)`，一直没改。
2. 旧脚本的 `?v=asset-allocation` 从 12-05 起没变过 → 浏览器缓存命中，即使服务端改了文件也不会重新下载。
3. 把 `app-vue.js` 里回退引用 bump 成 `?v=poll-60s` 后，**`index.html` 对 `app-vue.js` 自身的 `?v=tag-filter-20261208` 没变** → 浏览器还是用缓存的旧入口，根本看不到新引用。等于白改。

修复：三处一起改并重新部署——`public/app.js` 轮询 15000→60000；`app-vue.js` 回退引用 `?v=poll-60s`；`index.html` 入口 `app-vue.js?v=poll-60s`。commit `139319a` + `22df71d`，`--only stock-manage` 部署。端到端验证：HTML 入口版本、新入口内容、旧脚本 `setInterval(syncAccountView,60000)`、Vue 产物 `6e4` 四者一致，readyz/health 200。

**后续清理（2026-12-16）**：持仓页和量化页现在只加载 Vue 实现，删除了 `?legacy=1` 入口、加载失败回退和旧版 `public/app.js` / `public/quant/app.js`。Vue 加载失败时页面显示错误提示；本节记录的是历史故障链。

**教训**：
- 有「新版 + 回退版」双路径时，改行为要 grep 全仓库同语义代码（`grep -rn "setInterval\\|15000"`），两个实现都改，别只看主路径。
- `?v=` 缓存链是**从 HTML 入口开始的整条链**：入口版本号不变，下游所有 bump 都对浏览器不可见。改完必须顺着 `index.html → app-vue.js → 具体脚本` 逐级核对版本号和线上内容。
- 验证不能只看「源文件改了」，要用 `curl` 拉线上 HTML/JS 逐层确认引用链和内容真的变了（esbuild 会把 60000 压成 `6e4`，15000 压成 `15e3`，按压缩后的值 grep）。

## 2026-12-10 · 统一工作器会拦截新增的 Torn API 路径（白名单要同步改）

**现象**：公司详情接口上线后真实调用失败：`fetchCompanyDetails` 请求被 `createChainApiClient` 拒绝，报 `API 分页地址无效`；单元测试全绿，因为测试直接注入 `request`，没走工作器客户端。

**根因**：`portal/src/torn-chain-monitor.js` 的 `createChainApiClient` 只允许一组固定 Torn API 路径，公司监控只允许 `/company/?selections=applications`。公司详情改用 `/company/?selections=profile,employees,stock,detailed,news`，被当成非法分页地址。生产环境 `NAVIGATION_PROCESS_ROLE=torn-monitor-worker` 时所有 Torn API 都走这个客户端，本地直接 `fetchJsonWithRetry` 测不到。

**修复**：在白名单增加 `companyDetails`：`url.pathname === '/company/'` 且 `selections` 含 `profile`，其余项必须全部属于 `profile/employees/stock/detailed/news`（无员工权限时降级的 `profile,stock,detailed,news` 也放行）；`applications` 仍走原来的精确匹配。补 `portal/src/torn-worker.test.js`：放行完整/降级两组 selections，仍拒绝单独的 `employees`。部署用 `--only portal,torn-monitor-worker`，只重启 worker 不够——工作器客户端代码在 Portal 目录。

**验证命令**：
```bash
ssh navigation 'WATCHER=$(curl -fsS http://127.0.0.1/torn-toolbox/company/api/state | node -e "let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>process.stdout.write(JSON.parse(s).config.company.watchers[0].id))"); curl -fsS "http://127.0.0.1/torn-toolbox/company/api/company/details?watcherId=$WATCHER" | head -c 600'
```

**教训**：① 单元测试注入的 transport 会绕过生产代理/工作器白名单，新增外部 API 路径必须额外验证真实调用链；② 先看 `NAVIGATION_PROCESS_ROLE` 和实际注入的 `request` 再判断「代码有没有走这条线」；③ 白名单要按集合校验而不是只加一个完整字符串，否则无权限降级路径会在生产第二次失败。

## 2026-12-10 · 前端相对 API 路径少写一段：页面 200、接口 404

**现象**：公司详情 Tab 页面和 `/api/state` 都正常，点刷新报 404；部署后真实调用 `curl http://127.0.0.1/torn-toolbox/company/api/details?watcherId=...` 返回 404，但 `.../api/company/details?...` 返回完整公司数据。

**根因**：前端封装的 `api(path)` 固定请求相对路径 `api/' + path`，而服务端路由定义成 `/api/company/details`；`details.js` 里写成了 `api('details?...')`，实际请求 `/api/details`，和已有 `app.js` 里 `api('state')` 的命名习惯不一致。

**修复**：改成 `api('company/details?watcherId=' + encodeURIComponent(selectedId))`。**教训**：复用页面里的 `api()` 封装时，先对照服务端 `url.pathname` 完整值，不要只看最后一段业务名；部署验证必须覆盖「页面静态资源 → 前端实际请求路径 → 服务端路由」三环，页面 200 不能证明新接口接通。

## 2026-12-10 · 改了 Vue 产物却没 bump `?v=`：线上仍是旧 Tab 列表

**现象**：公司详情 Tab 已提交部署、服务端接口真实调用正常，但用户打开页面仍只看到「申请 / 扣工资 / 员工训练 / 库存」，副标题也没有「公司详情」。截图里脚本 URL 仍是 `vue-shell-1`。

**根因**：`public/vue/CompanyApp.vue` 改了模板并重建 `public/generated/main.js`，但 `public/company/index.html` 里 `shared/generated/main.js?v=vue-shell-1`、`app.js?v=vue-shell-1`、`operations.js?v=vue-shell-1` 全部没变；`style.css` 也没有版本号。浏览器命中缓存，根本没下载新 bundle。更糟的是静态处理器对 HTML 没有 `Cache-Control`，HTML 本身也可能被缓存。这正是 2026-12-08 已记过的坑，本次又踩了一次。

**修复**：把公司页面所有引用 bump 到 `?v=company-details-20261210`（含 `style.css`）；`createStaticHandler` 对 `.html` 返回 `Cache-Control: no-store`，并在 `server-common.test.js` 断言该头。部署后 `curl` 线上 HTML 核对版本号和新脚本内容。

**验证命令**：
```bash
ssh navigation 'curl -fsS -D - -o /dev/null http://127.0.0.1/torn-toolbox/company/ | grep -i cache-control; curl -fsS http://127.0.0.1/torn-toolbox/company/ | grep -o "company-details-20261210" | head -1'
```

**教训**：改任何前端产物都要从 `index.html` 入口开始逐级 bump `?v=`，并给 HTML 加 `no-store`；线上验证必须 grep 实际 HTML 的版本号，不能只确认「服务器文件已更新」。踩过的坑要真的落实到代码防护（HTML no-store），否则下次还会重复。

## 2026-12-10 · 删旧表前必须先撤销旧授权，否则 Torn 工作器就绪检查失败

**现象**：提交并推送「删除三张旧兼容表」的代码后，`ecs-update.sh --only portal,torn-monitor-worker` 在预检阶段报 `Error: Torn 工作器数据库权限不匹配`（`POSTGRES_TORN_PERMISSIONS`），部署中断，服务未重启。

**根因**：`readiness.js` 的 Torn 权限检查按集合精确匹配：每张现有表是否有 SELECT/INSERT/UPDATE 必须和 `TORN_READS/TORN_WRITES` 完全一致。代码先从 `TORN_READS` 去掉了 `torn_chain_monitors`，但数据库里该表仍在、且 `navigation_torn_worker` 仍持有 SELECT 授权，于是「表存在 + 有多余权限」被判为不匹配。类似地 `navigation_portal` 对 `blog_images`、`torn_chain_monitors` 的授权也是残留。

**修复**：部署前先手工撤销旧授权，再重新部署，最后执行清理 SQL：

```bash
ssh navigation "docker exec -i navigation-postgres-postgres-1 psql -v ON_ERROR_STOP=1 -U navigation_db_admin -d navigation \
  -c 'REVOKE ALL ON navigation.torn_chain_monitors FROM navigation_torn_worker;' \
  -c 'REVOKE ALL ON navigation.torn_chain_monitors, navigation.blog_images FROM navigation_portal;'"
ssh navigation 'cd /opt/navigation && docker exec -i navigation-postgres-postgres-1 psql -X -v ON_ERROR_STOP=1 --single-transaction -U navigation_db_admin -d navigation < shared/db/postgres/004-drop-legacy-tables.sql'
```

**教训**：① 收紧按集合精确匹配的权限检查时，代码和数据必须同批推进——先撤销多余授权、再部署、最后删表；② 清理脚本不要顺手提升 `navigation_schema_migrations` 版本，否则滚动部署期间旧进程会因版本不在白名单而全部不就绪；③ 删表前用 `pg_dump -Fc -t` 单独备份并做好保留路径记录。

## 2026-12-13 · 误把数据供应商的覆盖起点当成指数基日，白白少用了 2.5 年历史

**现象**：用户指出中证红利低波动100 指数的编制方案基日是 2005-12-30、基点 1000，质疑为何系统里只有 2013 年起的数据。我最初依据「东财 push2his 对 930955 只给 2020 起」判断「该指数 2019 年才发布，早期无数据」，这是错的。

**真相**：指数**发布日晚于基日**，历史由回溯计算，权威源有完整早期数据：
- 930955：中证指数官网 `csindex.com.cn/csindex-home/perf/index-perf`（AKShare 同源）能取到 2006 年甚至基日 2005-12-30 附近，每年约 242-246 条；日期格式必须是无横线 `20251201`，单次跨度约 2 年上限，需分年拉取并串行延时防 403。
- 399006：腾讯 `web.ifzq.gtimg.cn` 最早 **2010-06-02**（创业板指 2010-06 才发布），分段拉（`lmt≤2000`）共 4014 条。
- **交集起点 = 2010-06-02**，比原来的 2013-01-04 多 628 个交易日。

**教训**：① 「指数基日」和「某行情源的覆盖起点」是两回事，供应商拿不到不等于指数没有历史——遇到这类质疑先查权威源（指数编制公司官网 / AKShare 对应实现），别用聚合行情源的覆盖范围下结论；② 扩展历史后所有基准值必须重扫：本次最优参数从 0.15/0.38 变成 **0.16/0.38**（26.65%），默认 0.16/0.37 升到 26.33%，「空仓开局 vs 满仓开局」的优劣甚至反转（新区间创业板下跌，空仓反而更优）——任何写死数值的断言都要同步重算；③ 前端 `data.js` 通过 ESM 静态 import 且无 `?v=`，内容更新后必须给 `import './data.js?v=...'` 加版本号，否则浏览器缓存旧数据；④ 迁移生产持久化 JSON 时要保留属主（`sudo -u <进程账号>`）并 `ensure_ascii=False, separators=(',',':')` 保持体积。

**验证**：新数据 4013 行（2010-06-02~2026-12-11），与旧内嵌在 3385 个重叠交易日 cyb/hl **零差异**；生产缓存已迁移、接口 4013 行、浏览器实测首段「空仓 396 日」正常。

## 2026-12-13 · 回测「开局默认满仓」凭空吃涨幅，年化虚高 7 个百分点

**现象**：回测计算器默认 0.16/0.37 显示年化 30.76%、累计 3567%；用户质疑「开局不该由『起点持仓』这个选择决定，比值在带内就该空仓等信号」。核对后确认用户是对的。

**根因**：`backtest()` 里 `const init = opt.init || 'cyb'`，且 2013-01-04 起点时 ratio=0.1747，**落在 0.16~0.37 的中间带内**，`target` 为 `null`（策略没有任何信号）。但 `sig[0]` 仍取 `init='cyb'`，等于**凭空满仓创业板**。首个真实信号要到 2014-01-27（ratio 突破 0.37 转红利），中间 **256 个交易日、约 1 年**。而 2013 年正是创业板大牛市，这段被"白送"的涨幅直接抬高了整段回测。

**量化影响**（0.16/0.37，cost=10bps，shift=1）：

| 开局 | 年化 | 累计 | 夏普 | 卡玛 |
|---|---|---|---|---|
| 满仓创业板（旧默认） | 30.76% | 3567% | 1.176 | 0.774 |
| **空仓等信号（修正后）** | **23.75%** | **1650%** | **1.006** | **0.598** |

**修复**：引擎新增 `init: 'cash'` 并设为默认（现金仓位当日收益按 0 计算，`ar = pos==='cyb' ? rcyb : pos==='hl' ? rhl : 0`）；前端选择器改为「开局状态」三选，默认「空仓等信号」，另两项标注为对照假设；空仓段在持仓表用中性 pill、净值图用极浅灰背景，空仓段收益 0% 不再误标成下跌色；KPI 的「持有创业板时间」改为「空仓时间」（空仓占比）。

**关键副产品**：修正后 0.16/0.37 的年化（23.75%）**并不高于** 0.19/0.34（25.19%），原先"默认参数收益更优"的结论其实是开局假设造成的假象。它作为默认值的真实理由是风险调整更优（回撤 -39.73% vs -44.70%、夏普 1.006 vs 0.977、卡玛 0.598 vs 0.564）。测试断言已据此改写。

**教训**：① 回测里任何「初始状态」都必须在策略无信号时有明确定义，不能用一个任意默认仓位兜底——它会白吃开局区间的涨跌；② 判断「某组参数更优」前先检查各对比组是否共用同一套前提起步条件；③ 参数默认值变更后要重扫基准，原来"更优"的结论可能直接反转，测试里写死数值的断言必须同步重算；④ 与参考实现（Claw）对齐时，用显式参数（`init:'cyb'`）单独保留一条对照测试，别把参考实现的假设混进自己的默认值。

## 2026-12-13 · 定时器间隔等于缓存 TTL，更新窗口会被整轮跳过；无新数据不推进 TTL 则会每小时打数据源

**现象**：回测序列本应「每天自动补新交易日」，但实际可能一整天不进新数据；反过来在某些时段又会每隔一小时都去请求中证官网/腾讯（易触发 403）。

**根因**（两个独立缺陷叠加）：
1. `CACHE_TTL_MS = 6h`，而 `setInterval` 间隔**也是 6h**。`getData()` 判断 `age < CACHE_TTL_MS` 就整轮跳过，定时器周期与 `updatedAt` 之间存在毫秒级固定偏差，几乎必然命中「还新鲜」分支，最坏把更新周期拖成 12 小时。
2. 更隐蔽：本轮增量**没拉到新交易日**时（周末、盘中、数据源尚未发布），原实现直接 return，不更新 `updatedAt`。于是 `age` 永远大于 TTL，下一次检查又会真的发请求，一天累积几十次，正好撞上数据源反爬限流。

**修复**：
- 定时器间隔改为 **1 小时**（TTL 保持 6 小时），检查频繁但 TTL 内只读文件不发请求，实际请求频率仍是 ~6 小时一次。
- `store` 新增 `markChecked()`：只推进 `lastCheckedAt`（并显式带回原 `updatedAt`，否则 `save()` 会把 `updatedAt` 覆盖成检查时间，丢掉「数据实际写入时间」语义）。TTL 基准改为 `lastCheckedAt || updatedAt`。
- 增量失败也调 `markChecked()`，避免失败后每轮重试把数据源打爆；成功/无新数据/失败都打日志（`[backtest] ...`）。

**验证方式**（可复用）：把生产 JSON 的 `updatedAt` 拨到 7 小时前模拟过期 → 请求接口 → 看日志与 `lastCheckedAt`：
```
[backtest] 增量检查完成：无新交易日（最新仍为 2026-12-11）
```
再用「截断到 2026-12-01 的副本」跑增量，实测自动补齐 `2026-12-02 ... 12-11` 共 8 个交易日并落盘（`source: incremental`）。

**教训**：① 带 TTL 的缓存 + 定时刷新，**定时器间隔必须明显小于 TTL**，否则两者相等时必然因偏差丢更新窗口；② 「没有新数据」也是有效结果，必须推进 TTL 基准，否则会退化成高频轮询；③ 增量更新一定要有日志，静默失败会让「数据不更新」长期无感；④ 改生产 JSON 做验证后要复位，且 python `json.dump` 记得 `ensure_ascii=False, separators=(',',':')`，否则中文转义会让文件体积明显膨胀。

## 2026-12-13 · Vue 挂载清空 #app 会删掉骨架屏，但 data-skeleton-active 仍在 → 黑屏空窗

**现象**：所有页面加载时，骨架屏消失后会有一段黑屏/白屏，才显示内容。

**根因**：skeleton.js 把 `.nav-skeleton` overlay 插在 `#app` 内，`#app` 带 `data-skeleton-active`（CSS：`[data-skeleton-active] > :not(.nav-skeleton){visibility:hidden}`）。Vue 挂载函数执行 `root.innerHTML=''`，把 overlay 删了，但 `data-skeleton-active` 属性还在 → 内容被隐藏、骨架又没了 → 露出纯背景色（深色=黑、浅色=白）。直到 `await loadPortfolio()` 后 `finish()` 才解除。

**修复**：新增 `src/client/mount-host.ts` 的 `createMountHost(root)`：清空 `#app` 时**保留 `.nav-skeleton`**，Vue 挂到内部的 `.app-mount` 容器；三个 `mountXxxPage` 改用它。骨架屏一直保留到数据就绪 `finish()`，中间不再有空窗。

**验证**：浏览器 reload 采样状态，修复前会出现 `sk=false,act=true,rows=0`（黑屏态），修复后直接 `sk=true→sk=false,act=false,rows=34`（骨架→内容，无中间态）。

**教训**：骨架屏/loading 这类覆盖层要和「清空容器的框架挂载」解耦——覆盖层不能放在会被框架清空的容器里，或清空时显式保留；判断「白屏」要采样 DOM 状态连续性，而不是只看首尾两帧。

## 2026-12-13 · 用 pkill 中断 ecs-update.sh 会漏掉 ACL 授权，导致 portal 起不来

**现象**：`ss` 卡住时用 `pkill -f "ecs-update.sh ..."` 强杀，结果 portal 重启失败、80 端口返回 000/502。

**根因**：部署脚本在后半段会给 `data/portal-portfolio.key` 补 `navigation-portal` 读权限（ACL）。pkill 打断在了授权之前，portal 以 `navigation-portal` 账号读不到该文件（`EACCES`）→ 启动即崩。同理 stock-manage 的 `data/backtest-cache` 目录也需要部署时授权 navigation-stock 可写。

**修复**：`setfacl -m u:navigation-portal:r-- /opt/navigation/data/portal-portfolio.key` 后 `pm2 restart portal`；新增的回测缓存目录在 `stock-manage/deploy-ecs.sh` 里 `mkdir + setfacl` 授权 navigation-stock。

**教训**：① 绝不要 pkill 部署脚本，宁可等或让 `timeout` 兜底，中途强杀会留下「半部署」状态（权限、ACL、迁移都可能只做了一半）；② 服务进程以专用账号运行时，任何需要落盘/读盘的路径都要显式授权，父目录必须可穿越（`drwx--x--x` 以上），否则子目录 777 也没用；③ 落盘失败要让代码降级（内存兜底）而不是崩。

## 2026-12-13 · ECharts 只监听 window resize，切全宽后图表仍占半屏

**现象**：回测计算器在普通宽度下图表正常铺满，但用户切到「全宽布局」后，卡片背景铺满全宽、ECharts 画布却仍停在旧宽度（约半屏），右边大片留白。

**根因**：`public/backtest/app.js` 只绑了 `window.addEventListener('resize', ...)` 来 `chart.resize()`。而全宽布局由 `portal/public/layout.js` 通过给容器加 `sm-app--full` 类实现——容器宽度变了，但**窗口尺寸没变，不触发 `resize` 事件**，ECharts 画布自然不跟随。实测：切全宽后容器 1180px、canvas 仍 1110px。

**修复**：改用 `ResizeObserver` 监听每个图表容器（navchart/ratiochart/ddchart），容器尺寸一变就 `chart.resize()`；同时保留 `portal-layout-change` 事件兜底，无 ResizeObserver 时退回 window resize。这样全宽切换、窗口缩放、骨架屏收起导致的宽度变化都能覆盖。

**验证（浏览器级）**：
```bash
agent-browser eval "(()=>{window.portalLayout?.set(true);return 'on'})()"
sleep 2
agent-browser eval "(()=>['navchart','ratiochart','ddchart'].map(id=>{const el=document.getElementById(id);const cv=el?.querySelector('canvas');return {id,containerW:el?.clientWidth,canvasStyleW:cv?.style.width}}))()"
# 期望 containerW === canvasStyleW（修复后均 1180px）
```

**教训**：① 图表库的 resize 不能只靠 window resize——凡是容器尺寸可能被「布局切换类」改动的场景（全宽、侧栏折叠、标签页显隐），都要用 `ResizeObserver` 盯容器本身；② 复现「图表只有半屏」先量 `container.clientWidth` vs `canvas.style.width`，一眼看出是 canvas 没跟上而不是容器没铺满；③ 改完仍要用浏览器实测一遍——这次就是上一轮的截图里已经露馅，但只看 DOM 结构没量宽度漏掉了。

## 2026-12-13 · Vue 页面会重绘 nav，只在 index.html 加静态 Tab 是无效的

**现象**：上一条修完 HTML 缓存后，服务端 HTML 已含第 4 个 Tab、缓存头也已是 no-store，但 admin 在浏览器里仍只看到 3 个 Tab（持仓/抄底监控/量化分析）。用 `agent-browser eval` 观察到一个决定性细节：页面刚加载完 DOM 里有 4 个 `.sm-feature-tab`，但 `sleep` 几秒后再查只剩 3 个——说明不是缓存，而是**前端 JS 在挂载后把 nav 重绘成了 3 个**。

**根因**：股票管理三个页面（持仓 / 量化 / 抄底）的 nav 实际由 Vue 组件渲染，不是 index.html 里的静态 HTML。`src/client/HoldingsPage.vue`、`QuantPage.vue`、`DipPage.vue` 各自有一段 `<nav class="sm-feature-tabs">` 模板，只写了 3 个 tab（按 `can('tab-quant')`、`canDip('tab-monitor')` 等权限条件渲染）。Vue mount 时整段替换了 index.html 的静态 nav，所以之前在 index.html / quant/index.html 里加的静态 `<a>` 全被覆盖。我之前只改了 legacy 路径 `qqq-dip/public/app.js`，而真实页面走的是 Vue 产物 `generated/dip-page.js`，完全没生效。

**修复**：
1. 三个 Vue 组件各加 `showBacktestTab = can('tab-backtest')` 计算属性 + `<a v-if="showBacktestTab" href="/stock-manage/backtest/">回测计算器</a>`（QuantPage/DipPage 用 `canP('tab-backtest')`）。
2. `npm run build` 重建三个 `generated/*.js`（产物被 .gitignore，靠 ECS 部署时 `deploy-ecs.sh` 的 `npm run build` 生成）。
3. 同时 bump 入口版本号：`app-vue.js?v=backtest-tab-20261213`、`generated/holdings-page.js?v=...`、`quant-page.js?v=...`、`dip-page.js?v=...`，否则浏览器仍用旧 bundle。

**验证（必须浏览器级）**：
```bash
# 部署后用 agent-browser 打开三个页面，eval 读取 tab 文本
agent-browser eval "Array.from(document.querySelectorAll('.sm-feature-tab')).map(a=>a.textContent.trim())"
# 三个页面都应返回 [持仓, 抄底监控, 量化分析, 回测计算器]，且等待加载完成后仍为 4 个
```
最终确认：持仓/量化/抄底三页均显示 4 个 Tab；回测页 3 个 canvas 渲染、KPI 31.83%、4 Tab 齐全。

**教训**：① 改「页面顶部 Tab / 导航」这类全局 UI，先确认它是静态 HTML 还是 Vue/框架渲染——本项目 stock-manage 的 nav 由 Vue 组件重建，改 index.html 是白改；② 判断「为什么线上不显示」不能只看服务端 HTML，要看**加载稳定后的真实 DOM**（区分初始 DOM 和挂载后 DOM：等 2-3 秒再查一次）；③ 版本号必须跟着 bundle 一起 bump，Vue 产物文件内容变了但入口 `?v=` 没变，浏览器照样用旧代码；④ 别把 legacy 脚本当成真实路径，先看 index.html 到底 import 哪个 entry。
**记住**：每次工作收尾必须用 agent-browser 打开生产页面截图确认，不能只靠 curl / 单测 / jsdom（用户 2026-12-13 明确要求）。

## 2026-12-13 · stock-manage HTML 被浏览器缓存，新加的 Tab 线上不显示

**现象**：回测计算器 Tab 已上线，服务端 curl 拿到的 HTML 明明有 4 个 Tab，但用户（含 admin）浏览器里股票管理持仓页始终只显示 3 个，没有「回测计算器」。带随机 query 绕缓存、硬刷新都没用；可是用 `fetch(location.href, {cache:'no-store'})` 拿同一 URL 又返回含 4 个 Tab 的新 HTML。

**根因**：`stock-manage/src/server.js` 用 `app.use(express.static(PUBLIC))` 直接托管 HTML，express 默认给 `Cache-Control: public, max-age=0` + ETag。浏览器缓存了部署前的旧 HTML，条件请求协商时复用了旧 body，导致 DOM 里压根没有新的 `<a>` 节点（不是 CSS 隐藏，`document.querySelectorAll('.sm-feature-tab')` 只有 3 个）。这和 2026-12-10 公司详情 Tab 那次是同一类坑，只是换到了 stock-manage 服务——当时只对 torn-toolbox 的 `createStaticHandler` 加了 no-store，没覆盖到这个服务。

**修复**：新建 `stock-manage/src/static-cache.js`，`express.static(PUBLIC, { setHeaders: staticSetHeaders })` 对 `.html` 设 `Cache-Control: no-store`（JS/CSS 保留默认可缓存），兜底 `app.get('*')` 的 `sendFile` 也设 no-store。加 `static-cache.test.js` 断言 HTML 被设为 no-store、静态资源不受影响。

**验证命令**：
```bash
cd D:/code/navigation/stock-manage && npm test
ssh navigation 'curl -s -D - -o /dev/null http://127.0.0.1:5000/ | grep -i cache-control'
# 期望 HTML -> no-store，app.js -> public, max-age=0
```

**教训**：① 任何服务新增/改动前端页面，第一步就要检查该服务的 HTML 响应头——只要是 `public` + ETag 就可能让老用户看不到新功能，必须 no-store；② 排查「线上没有新功能」时，用 `fetch(url,{cache:'no-store'})` 对比浏览器当前 DOM，能快速区分「服务端没更新」和「浏览器缓存旧版」；③ 同类防护要按服务逐个落实，不能因为 A 服务修过就假设 B 服务也安全。

## 2026-12-13 · 从生成器提取 JS 引擎时必须核对 return 字段，否则渲染期才崩

**现象**：把 Claw 的比值轮动回测计算器移植到 `stock-manage/public/backtest/` 后，引擎单测 14 项全过、curl 静态资源全 200、portal 注入也正常，但 jsdom 真实渲染验证时抛 `TypeError: Cannot read properties of undefined (reading '0')`，指向交易明细表的 `r.cyb[i]`。

**根因**：渲染脚本沿用 Claw 原版写法，交易明细表读 `r.cyb[i]` / `r.hl[i]` 取当日点位；但 `gen_calculator.py` 里 `ENGINE_JS` 的 `backtest()` 返回值只带了 `rcyb/rhl`（收益率序列），**从未返回 `cyb/hl` 点位序列**。Claw 原版 HTML 本身这里就是坏的，只是没人触发单步检查到。我只做了「提取引擎→跑数值断言」，没做「引擎输出喂给渲染层」的联调，所以单测全绿却漏了这个字段缺失。

**修复**：在 `public/backtest/engine.js` 的 return 里补上 `cyb,hl`，并新增测试断言 `r.cyb.length === r.dates.length`、切片区间内 `tradeIdx` 对应的点位均为有限数；再用 jsdom 加载真实 `index.html` + `app.js`（ECharts stub）跑完整渲染，确认 7 张表、3 个图表、KPI 和骨架屏收起全部正常。

**验证命令**：
```bash
cd D:/code/navigation && node --test stock-manage/src/quant-backtest.test.js
# 浏览器级：登录 portal 后访问 https://saoyu.fun/stock-manage/backtest/，截图核对图表与表格
```

**教训**：① 移植「生成器内嵌脚本」这类产物时，先用真实渲染层（jsdom 或浏览器）跑一遍端到端，别只测纯函数——纯函数的断言覆盖不到「返回值字段缺失但函数本身算对了」这类问题；② 引擎的 return 字段要和渲染层的字段引用做一次对照清单，尤其点位序列 vs 收益率序列这种易混字段；③ 参考项目里没被触发的路径不代表是对的，照搬时要验证而不是默认正确。

## 2026-12-16 · 本地默认 Node 22 跑不了 portal 测试：better-sqlite3 是按 Node 24 编译的

**现象**：在 `D:/code/navigation` 直接 `node --test portal/src/knowledge.test.js`，所有用到数据库的用例都报 `NODE_MODULE_VERSION 137 ... requires NODE_MODULE_VERSION 127`，好像测试代码坏了。

**根因**：PATH 里先命中 WorkBuddy 自带的 Node v22.23.4（`modules=127`），而 `portal/node_modules/better-sqlite3` 的原生二进制是系统 Node v24.14.0（`modules=137`）编译的；两者 ABI 不兼容，数据库一打开就失败。

**修复**：本地跑 portal 测试和 Vue 构建时显式用系统 Node：
```bash
"/c/Program Files/nodejs/node.exe" --test portal/src/knowledge.test.js
cd portal && "/c/Program Files/nodejs/node.exe" ../scripts/build-vue.mjs public/generated src/client/knowledge-page-view.js
```

**教训**：① 遇到 `NODE_MODULE_VERSION` 报错先查 `node -v` 和 `node -p process.versions.modules`，别急着改测试；② 这个工作区 PATH 上的 Node 未必和 node_modules 里的原生模块匹配，跑测试/构建前先确认 ABI；③ 完整 portal 套件里 `knowledge-worker-exe.test.js` 还会因本机没有 `pwsh.exe` 失败，这是环境缺项，和被测功能无关，单独跑目标测试能避开误判。

## 2026-12-16 · 记账页新增筛选控件只改 index.html 会被 Vue shell 覆盖

**现象**：给 `/bookkeeping/` 资产页加「账户币种」下拉，index.html 里明明加了 `<select id="asset-currency">`，原始 HTML 和 jsdom 初始化后都能查到，但应用启动后该元素消失，事件注册报 `Cannot read properties of null`。

**根因**：`portal/public/bookkeeping/app.js` 启动时会 `await import('../generated/bookkeeping-app-view.js')` 并调用 `mountBookkeepingShell(document.querySelector('.bk-shell'))`；这个 Vue island 用 `h()` 重建了整块 shell DOM，index.html 里的旧标记只是给未加载 JS 时的兜底，运行时会被替换。Vue 模板 `portal/src/client/bookkeeping-app-view.ts` 里的资产筛选区没有新 select，所以运行时没这个节点。

**修复**：在 `bookkeeping-app-view.ts` 的 `bk-filters` 中同步加 `asset-currency` select，重新 `npm run build:views`（或单入口 `node ../scripts/build-vue.mjs public/generated src/client/bookkeeping-app-view.ts`）；index.html 仍保留兜底版本。对通过 ID 取节点的启动代码加 `$(id)?.` 兜底，避免兜底 DOM 与 Vue DOM 不一致时整页崩。

**教训**：① 记账/股票管理这类 Vue island 页面，新增按 ID 取用的 DOM 控件必须同时改 `public/*.html` 和 `src/client/*-view.ts`，只改一边线上不会生效；② 排查「元素明明在 HTML 里却取不到」时，要在 Vue mount 之后再查一次真实 DOM，别只看原始 HTML；③ 本地改完 TS 模板要重建 generated 包，部署时 ecs-update.sh 会重新 build，但本地 jsdom 测试用的是本地生成包。


## 2026-12-17 · 浏览器验证用户弹窗时用猜坐标点到了「保存」，误改生产用户角色

**现象**：验证"模块角色勾选框是否可见"后，生产账号 `google:saltedfishcj@gmail.com` 的角色从 `[role_guest]` 变成了 17 个 `role_module_*`，且 `role_guest` 被取消。用户数据范围因此可能被放大到全部模块。

**根因**：用户编辑弹窗（`<dialog>`）里角色勾选框很多、需要滚动。我用 `cua_execute` 传了一组**估算的屏幕坐标**去点复选框，其中一次落在了弹窗底部的「保存」按钮上，把当时所有选中状态提交到了 `/api/admin/users`；当时 `role_guest` 恰好已被误点取消、模块角色被误点选中。DOM 节点 id 每次点击后会变（`dom_cua_get_visible_dom` 重新分配），按旧 id 连续点也会 `stale`。

**修复**：点「取消」丢弃弹窗状态后，用事务直接改 PostgreSQL `navigation.rbac_snapshot`：

```sql
BEGIN;
SELECT payload, revision FROM navigation.rbac_snapshot WHERE id=1 FOR UPDATE;
-- JSON.parse(payload)，定位 user.username 后把 roleIds 恢复为 ["role_guest"]
UPDATE navigation.rbac_snapshot SET payload=$1, revision=revision+1 WHERE id=1;
COMMIT;
```

revision 自增后 portal 的 RBAC 缓存（按 revision 作 key）会自动失效重载。改完核对全部用户 roleIds 与 module roles 数量（17）无误。

**教训**：① 在带「保存」按钮的表单弹窗里**绝不用猜坐标**点击，要么用 `dom_cua_get_visible_dom` 拿到精确 node_id 逐个点并每次重新抓取，要么只做只读验证（打开看一眼截图就取消）；② 验证"控件是否可见"和"保存功能是否正常"是两件事，前者不需要点保存；③ 生产 RBAC 的权威源是 PostgreSQL（`NAVIGATION_DATABASE_ENGINE=postgres` → `navigation.rbac_snapshot`），本地 `data/navigation.db` 不是；④ 误改用户角色后按 revision 版本机制原子恢复，不要 pm2 restart 碰运气。

## 2026-12-17 · 小规格 ECS 卡顿：Codex 旧版本无限累积 + zram 交换抖动

**现象**：saoyu.fun 访问与 SSH 操作间歇性卡；load 1.3~2.1（2 vCPU），可用内存 200~330MB，zram 713MB/1G 频繁换入（峰值 20MB/s），磁盘 96%（36G/40G）。

**根因**：`scripts/update-codex-cli.mjs` 每次升级都把旧版本完整留在 `/var/lib/codex-cli-versions`（9 个版本共 3.6G），叠加 npm 缓存 1.4G，磁盘接近写满；1.8GiB 内存上同时跑 portal/qqq-dip/stock-manage/codex-worker/思源/QQ/piclist/napcat，Siyuan kernel 260MB 被换出，周期性触发 zram 压缩/解压，CPU 出现 30~60% 突发。另外从本地直连 Cloudflare 节点 IPv4 约 2s、IPv6 约 4s，网络路径放大了体感延迟。

**修复**：删除 0.172.0~0.177.3 七个旧 Codex 版本（保留 0.177.4 可回滚 + 当前 0.178.0），执行 `npm cache clean --force`、`dnf clean all`、journal vacuum；磁盘 96%→85%，`codex-cli 0.178.0` 与 portal `/readyz` 正常。临时把 `vm.swappiness` 60→10 观察（重启后恢复默认，未写入 sysctl.d）。

**教训**：① 自动升级脚本每次落盘完整 node_modules 必须带保留策略（当前+上一版），否则半年撑爆 40G 系统盘；② 排查「卡」先看 `free -h`/`swapon --show`/`vmstat 1` 的 si/so，再看 `du -xh --max-depth=2 /`，不要只盯应用日志；③ 1.8GiB 机器不要同时跑多个桌面/网关进程，Siyuan 已在 12-15 触发 cgroup OOM；④ 页面耗时区分本机回环（3~30ms）与 Cloudflare 路径（2~4s），两者不是同一个问题。

## 2026-12-17 · 别把 NapCat 依赖的 QQNT 当成可停的「QQ 桌面」进程

**现象**：排查卡顿给出优化建议时，看到 `/opt/QQ/qq --no-sandbox -q 2942493314` 及其 Node 子进程常驻，误当成「有人开的桌面 QQ 聊天窗口」，建议不需要就停掉省内存。

**根因**：该进程是 `navigation-napcat` 容器（`image: navigation-napcat:jammy-security`，`./ntqq:/app/.config/QQ` 配置挂载）里的 QQNT 客户端。NapCat 以它为 QQ 协议端，`qq-bot`（`ws://127.0.0.1:3001`）再通过 NapCat 收发消息；停掉它等于停掉整条 QQ 机器人链路。父进程链是 `bash entrypoint.sh` → `/opt/QQ/qq`，cgroup 属于 containerd，不是登录会话里的桌面应用。

**修复**：没有执行停止；更正为「只有确认不再需要 NapCat / qq-bot 时才考虑停这个容器，否则必须保留」。

**教训**：给「停进程省资源」类建议前，先看 `ps -o pid,ppid,cmd` 的父进程链、`/proc/<pid>/cgroup` 和对应 docker-compose，确认它是独立应用还是某个服务的必需依赖；容器里跑的 GUI 进程不等于人工桌面应用。

## 2026-12-17 · 百度网盘分片上传让 1.8GiB 小机周期性卡顿

**现象**：上传一个 752MB 视频到云盘后，用户反馈网站「特别卡」，上传前不卡。

**根因**：任务先传 115（已完成），再串行传百度。`cloud-upload-baidu.js` 的 `uploadPart` 对每个 4MiB 分片做 `Buffer.alloc(4MB)` → `new Blob([body])` → `FormData` → HTTP 序列化，180 个分片反复分配和拷贝约 12~16MB，造成 portal 进程周期性 CPU 突发（实测 18%~19%、间隔 10~14 秒）和 GC 压力；718MB 源文件把 page cache 从约 267MB 推到 400MB+，swap 从 713M 增到 781M，可用内存最低约 95MB，放大 zram 换入换出抖动。磁盘 IO（vda util 约 5.7%）和网络出口（约 500kB/s）并未打满，所以不是带宽瓶颈。

**处理**：当前任务等其完成；根治方向是把分片上传改为 `fs.createReadStream` + `ReadableStream` 流式提交，或把上传 worker 从 portal 进程拆出，避免大 buffer 分配阻塞事件循环。

**教训**：① 小内存机器判断「卡」要看进程级周期突发（`pidstat -u 1 -p <pid>`），整机平均 CPU 会掩盖问题；② 大文件上传避免 `Buffer.alloc(块大小)` + Blob/FormData 二次拷贝，优先流式；③ 磁盘/网络都没打满时，先怀疑 CPU 突发与内存抖动。

## 2026-12-17 · Gemini 视频分段 503 后原地重试，第二次请求挂起被误判为任务失败

**现象**：知识库任务「盲派教你看暗象｜暗夹的含义与用法」（`7e8e813d3cb42f9dc158c4ea92327e57`，10 分钟 1080p）反复失败，最终错误是 `Gemini 第 2 段证据响应超时，重试时会保留已完成的分段`；用户手动重试到 attempt=11，历史成功任务也普遍需要 2~10 次尝试。

**根因**：服务器实测同一视频第 2 段证据请求，`gemini-3.5-flash-lite` 直接返回 `503 This model is currently experiencing high demand`（13.7 秒）；代码对生成请求的 503 只等 4 秒后用**同一模型**再试一次，第二次请求容易长时间挂起，撞上 180 秒 `AbortSignal.timeout`。这个超时只被包装成普通 `Error`，没有 `circuit` 标记，因此 `runGeminiJob` 走 `store.fail()` 把任务判成失败，用户必须点重试；而超时不写冷却，下一次 `claim()` 又选回同一个过载模型，形成死循环。

**修复**：提交 `4e45206 fix(knowledge): fall back when Gemini segment requests stall`，部署 `--only portal`：
- `GENERATE_TIMEOUT_MS` 180s→300s，字幕转写 90s→180s；
- 生成请求返回 503 时不再原地重试，直接抛带 `circuit:true` 的错误，`pauseGeminiJob()` 把任务退回队列并冷却该模型，`claim()` 立即选择备用模型；
- 请求超时/连接中断也标记为 `circuit:true`（连接中断按账号级 `*` 冷却），自动续跑而非判死；
- 新增 2 个单测：503 只发一次请求、超时错误带熔断标记；`knowledge-gemini.test.js` 11/11 通过。

**教训**：① 模型侧 503 表示「现在别用这个模型」，不要短延迟重试同一个模型，应直接交给多模型熔断调度；② 任何 `AbortSignal.timeout` 产生的错误都要显式继承现有熔断语义，否则会绕过自动续跑变成用户可见失败；③ 诊断「总是失败」要同时看任务 `error`、`attempt`、冷却表 strikes 和**真实视频分段请求**的状态码——简单文本请求 200 不代表视频分段请求可用。

**补充（12/18）**：熔断机制正常但任务在指数冷却里反复等（attempt=27，strikes 7，等 60 分钟），因为默认/用户选的两个视频模型都不可用。实测账号可用模型列表后逐个发**同一段视频**请求：`gemini-3.6-flash` 200（29.5s），`gemini-4-hydrogen` 视频请求挂住、简单文本却 200，`gemini-4-carbon/neon` 429 配额不足，`gemini-2.5-pro` 404。提交 `bae795d fix(knowledge): use gemini-3.6-flash as first fallback`，把默认模型和首选备用都改成 `gemini-3.6-flash`，并加单测。部署后任务 attempt=29 自动切到 3.6-flash，进度 58%→分段 3/4。教训：模型列表要按**实际任务模态**（视频/长上下文）探测，文本 200 不能证明视频可用；默认模型不能是没验证过视频请求的未来型号。

**补充（同日）**：上线后任务会自动冷却续跑，但备用模型 strikes 已累积到 5/6，一次 503 就要等 16/32 分钟。根因是成功时只清掉「本次使用的模型」和 `*`，其他冷却行的 `strikes` 跨任务永不清零。提交 `d1c953d fix(knowledge): reset Gemini cooldown strikes after success`：成功时保留仍在生效的 `retry_at`（不能提前放行旧任务、插到其他账号前面），但把所有模型的 `strikes` 归零，让下一次失败从 1 分钟重新退避。生产冷却行已手工重置为 strikes=0 / retry_at=now，任务 attempt=15 自动重新领取。教训：熔断计数是「连续失败」语义，必须和冷却窗口一起做生命周期管理，否则历史成功任务也会把下次失败拖成长时间等待。

## 2026-12-17 · CI 从 12/13 起一直红：多用户改造后 qqq-dip 测试未同步 + test job 超时过短

**现象**：GitHub Actions `Navigation checks` 连续多次失败：`postgres-rehearsal` 里 `scripts/test-qqq-dip-postgres.mjs` 断言 `qqq_dip_state` 主键 `default`，以及 `scripts/test-qqq-dip-postgres-role.mjs` 仍按「单账户 restrictive RLS」要求 qqq-dip 角色只能看 `owner` 行；`test (22)` 跑到 10 分钟被超时取消。

**根因**：当天上线的 qqq-dip 多用户改造把默认 state 主键改为 `usr_admin`，并删掉 `qqq_dip_owner_scope` RLS 策略（跨用户隔离改由应用层按 `x-portal-user-id` 保证）。两个 rehearsal 测试还停留在旧模型。`test (22)` 则是 `stock-manage/src/backtest-series-store.test.js` 的「目录不可写时降级为内存缓存」用例使用 `/proc/nonexistent-dir/...` 模拟不可写目录，在 GitHub 的 Linux runner 上会让整个测试文件挂死（120s、300s 文件级超时都命中同一个文件），本地 Windows 瞬间通过所以一直没暴露。

**修复**：
- `fe89066 test(qqq-dip): expect usr_admin state row in postgres rehearsal`：测试改查 `usr_admin`。
- `29747f9 test(qqq-dip): verify multi-owner grants instead of removed RLS`：角色测试改为验证「可读所有用户、可写 portfolio_users、可 INSERT meta，但不能改 key / 改账本 / 删 state」，并清理测试插入行。
- `92f24c4 ci: widen test timeout and align qqq-dip role multi-owner check`：`.github/workflows/checks.yml` 的 `test` job `timeout-minutes` 10→20。
- `0b5b962 ci: add per-test timeout to root test runner`：`scripts/test.mjs` 给 `node --test` 加 `--test-timeout=120000`；`4510445` 放宽到 300000。文件级超时把挂死范围锁定到 `backtest-series-store.test.js`。
- `4ba3f17 test(backtest): use portable unwritable path in series store test`：改用临时目录里的普通文件当父目录触发 ENOTDIR，跨平台稳定。

**验证**：最终运行 `50106938987` 两个 job 全绿——`test (22)` 1分01秒、`postgres-rehearsal` 43秒。

**教训**：① 安全模型从「DB RLS 隔离」改成「应用层按用户过滤」时，必须同步改权限测试，否则 CI 会按旧边界误报；② 多用户迁移同时改变了主键默认值（`default`→`usr_admin`），所有直接查 `id='default'` 的 rehearsal 脚本都要一起扫；③ CI `npm test` 卡住时，单纯把 job 超时从 10 分钟放宽到 20 分钟只会掩盖问题——给单个测试加超时才能把挂死文件逼出来；④ 用 `/proc` 之类平台特殊路径做「不可写/不存在」测试会在 Linux CI 上挂死，改用临时目录 + 普通文件当父目录这类跨平台手法；⑤ 本地 82 秒跑完而 CI 卡在同一编号，优先怀疑平台相关挂起，不要误判成 runner 慢。

## 2026-12-18 · stock-manage 新增按钮/弹窗别漏掉 CSS 与 Vue bundle 版本号

**现象**：给持仓页新增「海外报税」按钮与弹窗后，Vue 源文件和 `public/generated/holdings-page.js` 已重新构建，但线上页面可能仍加载旧样式或旧 bundle，按钮/弹窗样式与交互不会出现。

**根因**：`stock-manage/src/static-cache.js` 只对 HTML 设 `no-store`，JS/CSS 保持默认可缓存；`public/index.html` 的 `style.css?v=...` 与 `public/app-vue.js` 里 `import('./generated/holdings-page.js?v=...')` 都是手工版本号，只改源码不改版本号时浏览器会继续用缓存。

**修复**：本次同步更新 `public/index.html` → `style.css?v=tax-report-20261218`，`public/app-vue.js` → `holdings-page.js?v=vue-tax-20261218`，部署后用 `curl` 核对 `http://127.0.0.1:5000/` 与 `/app-vue.js` 返回的新版本号，再在真实浏览器验证按钮与弹窗。

**教训**：① 改持仓页组件或样式必须三处一起改：Vue 源 + `public/index.html` 的 CSS 版本 + `public/app-vue.js` 的 bundle 版本；② 部署后验证不能只看构建成功或源文件，必须核对线上 HTML/入口 JS 的版本号并实际打开页面；③ 子页面（quant/backtest）的 CSS 版本号同理，涉及哪些页面就更新哪些入口。

## 2026-12-19 · 503 退避从 1 分钟起步会把候选模型轮着打一遍

**现象**：视频「四墓库，你可能从来没有真正搞懂过！」已保存 15 段证据/14 段字幕、进度 87%，只差合并笔记，却在 `queued` 里反复显示 `Gemini 冷却中（HTTP 503）· 01:07 自动续跑`；attempt=21，三个候选模型 strikes 6~7，等 60 分钟。

**根因**：`cooldownFor()` 对所有非日配额错误都从 1 分钟起步指数退避，且生成请求的 503 只冷却「当前模型」。一次任务失败后会立即按候选顺序换下一个模型再请求，短时间把 3 个模型都打成 503，随后各自进入 60 分钟冷却；而 503 的实际含义是服务端整体繁忙，不是某个模型坏了。

**修复**：提交 `69bf08d fix(knowledge): slow down 503 retries across all models`（已 `--only portal` 部署）：`cooldownFor()` 对 503 改为 5 分钟起步（5/10/20/40/60 分钟），上限仍 1 小时且尊重 `retry-after`；生成阶段 503 标记 `accountWide:true`，`pauseGeminiJob` 对整个账号写 `*` 冷却，不再立刻换模型重试。单测 12/12，生产 `/readyz` ok，浏览器确认队列页仍正常显示等待提示。

**教训**：① 限流类错误要区分「模型级」和「账号/服务端级」，503 high demand 属于后者，必须让所有候选一起退避；② 退避起点要按错误语义设定，1 分钟适合偶发抖动，503 这种繁忙信号从 5 分钟起步更稳；③ 已经写入的冷却不会被新策略追溯修改——改完规则后，老的 60 分钟等待仍要等自然到期，除非明确清理冷却行，不要为了「立刻生效」而人为加速请求。

## 2026-12-19 · 通知管理页改表单只改 index.html 不会生效，Vue 壳会替换整段 DOM

**现象**：给 QQ 卡片新增「掉线告警渠道」勾选框后，`curl http://127.0.0.1:8787/` 能看到新 HTML，JSDOM 测试也通过，但真实浏览器打开通知管理页完全看不到新控件；`app.js` 里 `byId('alert-channel-email')` 直接拿到 `null`，页面加载失败。

**根因**：`qq-bot/public/index.html` 只是骨架，`generated/main.js` 由 `public/vue/App.vue` 构建后会挂载并替换 `#notification-app` 的整段内容。页面最终 DOM 来自 `App.vue`，不是 `index.html`；只改后者等于改了一个会被覆盖的模板。

**修复**：提交 `05648ce fix(notifications): render offline alert channel controls in Vue shell`，在 `qq-bot/public/vue/App.vue` 的 QQ 卡片里同步加入同样的勾选框，并加测试断言 `App.vue` 模板包含 `alert-channel-email` / `alert-channel-slack`。部署时 `npm run build` 会重建 `generated/main.js`。

**教训**：① 改通知管理页任何结构前先判断来源：`index.html` 是首屏骨架，`App.vue` 才是运行时 DOM；② 新增表单控件必须两处同改，或直接在 `App.vue` 改完再回头同步 `index.html`；③ 只跑 JSDOM（读 `index.html`）不足以证明页面可见，必须真实浏览器打开生产页并截图核对；④ 入口 JS 的手工版本号（`app.js?v=...`）也要同步更新，否则浏览器可能继续用旧脚本。

## 2026-12-19 · qq-bot 部署被 Codex 默认模型过期值卡住

**现象**：执行 `./scripts/ecs-update.sh --expected-sha <sha> --only qq-bot` 在 `npm run build` 后失败，报 `AssertionError: catalog.models.some(model => model.id === catalog.defaults.model)`，进程未更新。

**根因**：`scripts/configure-qq-bot-user.sh` 的前置检查会读取 Codex 模型目录，要求用户配置里的默认模型存在于可用模型列表。服务器 `/var/lib/qq-codex/home/.codex/config.toml` 里仍是 `model = "gpt-6.2-sol"`，而 socket 返回的可用模型只有 `gpt-6-luna`（`isDefault: true`）和 `gpt-5.6-luna`，所以前置检查必失败。这是既有配置漂移，与本次代码改动无关。

**修复**：在服务器把默认值改成实际可用的默认型号：
```
python3 - <<'PY'
from pathlib import Path
p = Path('/var/lib/qq-codex/home/.codex/config.toml')
s = p.read_text()
p.write_text(s.replace('model = "gpt-6.2-sol"', 'model = "gpt-6-luna"', 1))
PY
```
然后重跑同一条 `ecs-update.sh`，部署成功。

**教训**：① `ecs-update.sh` 的 qq-bot 路径包含专用账号、Postgres、NapCat restart socket 和 Codex catalog 四重前置检查，失败时先看报错定位到具体脚本，不要直接 `pm2 restart` 绕过；② Codex 默认模型由 `~/.codex/config.toml` 的 `model` 决定，模型列表来自 CLI，型号下线后配置不会自动更新；③ 诊断用 socket 读目录：`NAVIGATION_QQ_CODEX_CATALOG_SOCKET=/run/navigation-qq-codex-catalog.sock node --input-type=module -e '...'`，能同时看到 `defaults.model` 和 `models[]`，比猜快。

## 2026-12-19 · JSDOM 里直接给 location.href 赋值会让退出登录测试在结束后炸掉

**现象**：给顶部栏加「退出登录」后，单测点击按钮、断言到 `fetch('/api/logout')` 就结束，但 Node 测试进程最后报 `generated asynchronous activity after the test ended`，错误是测试里故意设置的 `window.alert` 断言被触发。

**根因**：点击处理函数在 `await fetch` 后执行 `window.location.href = '/login/'`。JSDOM 对该导航只打印 not implemented，不真正跳转；测试 `finally` 里 `window.close()` 后，异步处理链继续跑，后续断言/错误回调落在测试生命周期之外。

**修复**：在 `portal-user-menu.js` 里把重定向抽成一个可覆盖钩子：`var redirect = window.portalUserMenuRedirect || function (url) { window.location.href = url; }; redirect('/login/');`。单测覆盖 `window.portalUserMenuRedirect`，等到钩子被调用再结束，不触发真实导航。

**教训**：① JSDOM 里凡是 `location.href/assign/replace` 这类会触发导航的代码，测试必须能拦截，否则异步尾巴会在测试结束后爆炸；② 给前端模块留一个默认无害、测试可覆盖的重定向钩子，比在测试里强行 mock `window.location` 稳；③ 断言「请求已发出」不等于「处理已完成」，还要等最终副作用（重定向/状态复位）完成。

## 2026-12-19 · 新增功能权限若走"默认全给游客"口径，会把敏感功能一并开放

**现象**：以游客身份打开 `/stock-manage/`，「海外报税」按钮可见且能打开看到基于真实持仓/交易的报税数据。权限校验代码其实都在（前端 `can('tax')`、后端 `requireStockPermission('tax')`），但游客 `role_guest` 本身就持有 `service:stock-manage:tax:view`，所以校验全部通过。

**根因**：两处把报税开放给了游客。① `portal/src/rbac.js` 的 `buildDefaultGuestPermissions()` 对 `buildStockManagePermissions()` 里所有 `action === 'view'` 的权限无脑全加给游客，只排除了 `cash`——2026-12-18 新加的 `tax:view` 自动被纳入。② 同一文件的 `ensureGuestAccess()` 里还有一段 `guestTaxBrowsingVersion` 迁移，专门给已存在的游客补授 `tax:view`（与 backtest tab 同一套"一次性补授"写法）。这类"默认全给 + 显式补授"的组合，导致新增敏感 view 权限时无需任何改动就对游客生效。

**修复**：提交 `77d95b8 fix(rbac): revoke guest access to overseas tax report`。① `buildDefaultGuestPermissions()` 排除条件加上 `&& item.feature !== 'tax'`；② 把 `guestTaxBrowsingVersion` 补授迁移换成 `guestTaxAccessRevokedVersion` 撤销迁移（filter 掉 `tax:view`，admin 显式重授后不再剔除）；③ 同步改 `rbac.test.js` / `guest-browsing.test.js` 断言。部署 `--only portal`，服务器 `loadRbac` 触发迁移落库。

**教训**：① 新增带 `action: view` 的功能权限时，必须意识到它会通过"默认全给游客"口径自动对游客生效——敏感财务数据（持仓成本、报税、资金）要显式加入排除名单，不要依赖事后发现；② "一次性补授"迁移（`guestXxxBrowsingVersion`）本质是白名单扩张，加之前先确认该功能是否适合游客；③ 验证撤销类权限变更要看链路：`/api/me` 的 permissions → 前端 `can()` 按钮显隐 → 后端 `requireStockPermission` 接口 403 → 真实浏览器截图，缺一不可；④ 生产库读 RBAC blob 用 `loadRbacBlob(getDatabase())`，但迁移是 `loadRbac()` 时才跑并持久化，直接读 blob 可能看到未迁移的旧数据，要先触发一次 `loadRbac(config)`。

## 2026-12-19 · 断言写在 HTTP server 回调里，CI 偶发失败只剩一个孤立的 undefined

**现象**：提交 `6a699e0`（只改 `docs/PITFALLS.md`）触发 `Navigation checks / test (22)` 在 59 秒失败。1211 项中 fail 1：`not ok 477 - the stock portfolio API forwards gzip while preserving the JSON representation`，`failureType: uncaughtException`，location 指向 `portal/src/proxy-stream.test.js:55`，错误是 `+ undefined - 'siyuan=service-session'`，stack 落在 `proxy-stream.test.js:58:12`（upstream server 的 request handler）。前一个提交 `77d95b8` 同样代码 CI 通过。

**根因**：文档提交未改任何代码，判定为偶发。① 本地单文件用 Node 22.23.4 和 CI 同版 22.24.0 各跑一次，都是 6/6 通过；② `gh run rerun <run-id> --failed` 重跑 CI 成功（1m6s）；③ 本地全量 `npm test` 也有 1 个失败，但那是 `knowledge-worker-exe.test.js` 的 `spawn pwsh.exe ENOENT`（本机没装 PowerShell 7），与 CI 无关。真正的问题是测试把 `assert.equal(req.headers.cookie, ...)` 写在 upstream 的 HTTP 回调里：回调抛出的异常以 `uncaughtException` 冒泡，被 Node test runner 归因到"当前正在运行的测试"，只剩一个 `undefined`，无法判断是 cookie 被过滤、请求数不对还是请求串台。

**修复**：提交 `b5d3a80 test(portal): collect proxied cookies before asserting in gzip test`。把回调里的断言改成 `forwardedCookies.push(req.headers.cookie)`，两个 fetch 完成后在测试主体 `assert.deepEqual(forwardedCookies, ['siyuan=service-session', 'siyuan=service-session'])`。下次再失败能看到实际收到几个请求、每个请求的 cookie 是什么，而不是孤立的 undefined。

**教训**：① 断言不要写在异步 server / 事件回调里——异常会变成 uncaughtException 并被错误归因，诊断信息极少；先收集数据，在测试主体断言。② CI 失败先看提交改了什么：纯文档提交失败基本可判 flaky，先用 `gh run rerun <run-id> --failed` 复验，不要急着改业务代码。③ 本地复现要区分环境问题（Windows 缺 `pwsh.exe`）和 CI 问题，两边都 `fail 1` 不代表同一个测试；用 `grep -n "not ok" <完整日志>` 定位真实失败项，别只看 tail。④ `npx -y node@<CI版本>` 可本地对齐 CI 的 Node 版本，排除版本差异。

## 2026-12-19 · 切换数据范围后持仓明细迟迟不刷新：localStorage 缓存 key 没带 scope

**现象**：游客身份在股票持仓页把「数据范围」从「我的数据」切成 `admin（只读）` 后，持仓明细一直是空的（或仍是旧数据），要过很久（约 1 分钟）才出现真实持仓。用户体感是「切过去不加载」。

**根因**：`stock-manage/src/client/HoldingsPage.vue` 的 `currentPortfolioCacheKey()` 只用了 `getPortalUserId()` 作为 localStorage 缓存 key 的身份部分，而 `/api/me` 返回的 `userId` 是**登录账号**的 ID，不随数据范围变化。于是同一账号下 `self` 与 `user:usr_admin` 两个范围共用 `stock-portfolio-cache:v1:<userId>` 这一个缓存条目。切换范围触发 `data-scope.js` 的 `location.reload()` 后，`loadPortfolio()` 先命中 55 秒 TTL 内的旧缓存（游客的空持仓）直接渲染，不再请求 `/api/portfolio`；要等缓存过期（`PORTFOLIO_CACHE_TTL = 55_000`）叠加页面 60 秒的 `syncAccountView` 定时同步，才拉到新范围的数据。

**修复**：提交 `c3b828b fix(stock-manage): isolate portfolio localStorage cache by data scope`。① `public/js/portfolio-cache.js` 新增 `portfolioCacheIdentity(userId, scope)`，把 `scope` 拼进缓存身份（如 `usr_guest:user:usr_admin`）；② `public/js/portal-auth.js` 的 `loadPortalContext()` 并行取 `/api/me/data-scopes?module=stock-manage` 的 `selected` 存入 `ctx.scope`，新增 `getDataScope()`；③ `HoldingsPage.vue` 的缓存 key 改用 `portfolioCacheIdentity(getPortalUserId(), getDataScope())`；④ 顺手 bump `index.html` 的 `app-vue.js?v=vue-only-20261219`、`app-vue.js` 的 `holdings-page.js?v=vue-scope-cache-20261219`（改 Vue 源必须整条链 bump，否则浏览器吃旧 bundle）。`portfolio-cache.test.js` 加测试断言同账号不同 scope 的 key 相互隔离。

**验证**：194 项单测全过；服务器 curl 核对首页/入口/bundle 版本号与 `:self` 身份串；真实浏览器（MCP browser）切到 admin（只读）后 3 秒内 DOM 出现 `159509 · 合计（8 项）` 持仓行，不再等 TTL。

**教训**：① 凡是「按身份隔离」的本地缓存，身份必须包含**数据范围**（scope），不能只取登录 userId——同一账号可切换多个范围，缓存维度要和数据归属维度一致；② 缓存命中会跳过网络请求，所以「接口返回是对的」不代表「页面显示是对的」，排查加载慢/不刷新先看缓存 key 的组成和命中逻辑，再看 API；③ 叠加 TTL + 定时同步的管路会把「切范围不刷新」放大成体感「卡了一分钟」，定位时别被时长误导去查后端性能；④ 部署后若 portal 反复重启报 `EACCES: portal-portfolio.key`，按既有踩坑执行 `setfacl -m u:navigation-portal:r-- /opt/navigation/data/portal-portfolio.key && pm2 restart portal` 恢复 ACL 再验。

## 2026-12-19 · 权限树搜索：过滤用 CSS 隐藏而非卸载节点，避免保存角色丢勾选

**现象**：给 admin 权限树加搜索框后，若按常见做法把不匹配的权限行从 VNode 里过滤掉（不渲染），角色编辑弹窗保存时会丢勾选。

**根因**：角色保存逻辑是 `document.querySelectorAll('#role-permissions input[name="perm"]:checked')`，从 DOM 读取勾选值。搜索过滤时若卸载了未命中的 checkbox，这些勾选就不在 DOM 里，保存被漏掉。

**修复**：提交 `cfccbfa feat(portal): add search box to admin permission tree`。过滤统一加 `admin-perm-hidden` class（`display:none !important`）而非卸载节点；匹配时自动展开祖先分支（搜索态 `isCollapsed` 恒 false）、`highlight()` 包 `<mark>` 高亮；服务名/分支标题命中时整棵子树强制显示。验证：游客角色 136 个 checkbox、39 个勾选，搜索"报税"后 DOM 里仍是 136/39（仅 1 个可见），证明保存不丢。

**教训**：① 客户端过滤凡是结果要靠 DOM 回读的（表单提交、checked 序列化），一律用 CSS 隐藏保留节点，不要卸载；② 加搜索类功能先确认数据的回读路径（querySelectorAll / FormData / v-model），再决定过滤实现方式；③ 树形结构搜索要处理"祖先命中"——标题命中时子树全部保留，否则出现只看到标题看不到内容的断裂。

## 2026-12-19 · agent-browser 因 HTTP_PROXY 环境变量反复 relaunch 导致 cookie 丢失

**现象**：用 `cookies set` 注入 admin 会话后再 `open`，浏览器被 relaunch、cookie 清空，每次都跳回登录页；连续命令间页面变 about:blank。

**根因**：环境里 `HTTP_PROXY`/`HTTPS_PROXY` 指向本机代理，agent-browser 每次命令都检测到代理变化并 relaunch 守护进程，进程内 cookie/state 丢失。`--state` 文件也因 relaunch 在 open 后失配。

**修复**：用 wrapper 脚本剥离代理变量再调用：`env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy NO_PROXY="*" agent-browser "$@"`；cookie 值用**解码后的明文**（`v2:dXNy...`，不是 `%3A` 编码形式）通过 `cookies set --url` 注入，浏览器自动编码。随后页面在多条命令间保持稳定。

**教训**：① agent-browser 出现"每次命令都 relaunch / 页面变 about:blank"先查 `HTTP_PROXY` 等环境变量，不要反复重试；② 会话 cookie 注入用明文值 + `--url` 指定域，编码形式会被二次编码导致失效；③ 需要在服务器签发临时 admin 会话时，用 `createSessionCookie(userId, config.auth.sessionSecret)` 直接生成 token，再用 curl 验证 `canAdmin:true` 后注入浏览器。

## 2026-12-19 · 部署 portal 报 EACCES portal-portfolio.key：ACL 未随部署补上

**现象**：`ecs-update.sh --only portal` 后 portal 反复重启，`readyz` 挂，日志报 `EACCES: permission denied, open '/opt/navigation/data/portal-portfolio.key'`。

**根因**：生产用 postgres 引擎时 portal 以低权限账户 `navigation-portal` 运行，读 key 依赖 ACL（`setfacl -m u:navigation-portal:r-- data/portal-portfolio.key`）。该 ACL 因部署过程中断/环境漂移缺失，key 本身是 root:root 0640，低权限账户读不到。

**修复**：在服务器手动跑一次 ACL 配置脚本补回：`NAVIGATION_DATABASE_ENGINE=postgres bash scripts/configure-portal-service-user.sh`（输出 UID/GID 即成功），`getfacl data/portal-portfolio.key` 确认出现 `user:navigation-portal:r--`，再重跑部署。

**教训**：① portal 起不来先看 `/root/.pm2/logs/portal-error.log` 的 EACCES，不要只看 pm2 status online（uptime 0s + 反复重启说明在崩溃循环）；② key 文件属主 root:root 0640 本身正常，低权限账户靠 ACL 读，排查要看 `getfacl` 不只是 `ls -la`；③ 该 ACL 由 `configure-portal-service-user.sh` 维护，`start-scoped-portal.sh` 在 `NAVIGATION_DATABASE_ENGINE=postgres` 时才会调用，环境变量没设就直接跳过。

## 2026-12-19 · design.css 把 .admin-panel 当卡片套边框，权限管理页内容全部贴边

**现象**：权限管理页（`/admin/`）各标签页内容（标题、搜索框、表格、树卡片、表单）都贴着外层卡片边框；按钮/输入框也显得顶到边缘。实际 `.admin-panel` 没有任何 padding。

**根因**：`design.css` 的 "Shared panels / cards" 通用规则把 `.admin-panel` 列入了卡片选择器，给它加了 `border` + 圆角 + 渐变背景 + 阴影。但 `.admin-panel` 只是 `/admin/` 的标签页显隐容器（`.admin-panel { display:none } / .active { display:block }`），在 `portal.css` 里从来没有 padding/尺寸，也不会被其它模块当卡片用。于是外层多出一圈紧贴内容的边框，里面卡片又与之齐边。

**修复**：提交见本次 `fix(portal): fix admin page spacing and permission tree layout`。① `design.css` 三个共享卡片选择器移除 `.admin-panel`；② `portal.css` 调整 admin 间距（shell 28px/gap 24、表格首尾列 22px、树卡片 20/22px、角色卡 20px、弹窗 24px、checkbox 行 gap 等）；③ 权限树只读模式增加 `.admin-perm-tree-sections--readonly`，列宽按权限 ID 自适应、不再在 80px 内 `break-all` 拆词；④ 修复 `.admin-dialog-inner label` 误伤树内 `.admin-check` display:grid 的规则（改为 `> label`）。

**教训**：① 全局 `:is(...)` 卡片选择器只收真正当卡片用的类；容器类（tab panel / wrapper）混进去会多出无 padding 的外框，先查该类在 JavaScript/CSS 里的真实职责；② 看到"内容贴着边框"先量元素 `padding/border` 计算值（`getComputedStyle`），确认是哪个选择器加的边框，不要盲调 margin；③ 同一模块的 label 样式改用子选择器限定表单直接子项，避免把嵌套的 checkbox/树节点标签一并变成 grid。

## 2026-12-19 · 权限树搜索两个交互坑：grid item 的 sticky 与搜索态强制展开

**现象**：权限树加搜索后，① 搜索框不能在滚动时固定；② 搜索结果里的分支箭头点了收不起来。

**根因**：① 权限树两个宿主 `#permissions-list`（`.admin-perm-groups`）和 `#role-permissions`（`.admin-checks`）都是 `display:grid`，grid item 的 `position:sticky` 被限制在自身 grid area（只有一行高），无法相对滚动容器固定。② 搜索功能初版把 `isCollapsed` 写成 `!needle() && collapsed.has(key)`，搜索态下恒返回 false，toggle 点不动。

**修复**：提交 `63949c9 fix(portal): pin permission tree search box and allow collapsing during search`。① 宿主改 `display:block`，搜索框 `position:sticky; z-index:6`；权限清单页 `top:var(--navbar-height)`（navbar fixed 56px）、背景 `var(--bg)`，角色弹窗 `top:0`、背景 `var(--card)`。② `isCollapsed` 改回只读 `collapsed`，在 onInput / 清除按钮里 `collapsed = new Set()`：搜索时默认全展开保证命中可见，之后用户可自由收起任意分支。

**教训**：① `position:sticky` 失效先查祖先链：`display:grid/flex` 容器里的 item sticky 会被限制在自身 area，需改 block 或把 sticky 元素移出 grid；② sticky 元素必须给不透明背景 + z-index，否则下方内容透出；③ "搜索时强制展开"不能用 `isCollapsed = !searching && userCollapsed` 这种恒 false 写法，要改成"搜索时清空折叠集合 + 折叠完全由用户控制"，否则用户无法收起；④ 验证 sticky 要看 `getBoundingClientRect().top` 在滚动前后是否保持不变，只查 computed style 不够。

## 2026-12-19 · 搜索框与树内容分层卡片导致“悬浮缝隙”

**现象**：权限树搜索框看起来悬浮在树卡片上方，中间有明显空隙。

**根因**：搜索框是独立元素（margin/padding 撑出缝隙），下方权限树组是另一个独立卡片（var(--card) 背景 + 边框 + 圆角），弹窗 fieldset 又是第三层卡片，三层卡片叠加产生缝隙。

**修复**：提交 `befcab6` + `6eccf24`。新增 `.admin-perm-panel` 统一卡片，把搜索框和树内容包进同一个面板；搜索框作为面板头部用 `border-bottom` 分隔线连接（负 margin 铺满面板宽度），树组去掉独立背景/边框改为纯内容分区；弹窗 fieldset 去掉边框/padding 只留滚动约束。顺带：搜索态下整组无可见内容时隐藏整个 group（含表头），仍用 CSS hidden 保留 checkbox。

**教训**：① 相邻区块出现“悬浮/缝隙”感，先查是不是多层独立卡片叠加（各自 border/radius/背景），统一到一个容器卡片比调 margin 更彻底；② sticky 元素作为面板头部要用负 margin 铺满面板内边距，否则滚动内容从两侧露出；③ 搜索空组要连表头一起隐藏，否则出现“有标题无内容”的断裂感，但仍用 CSS hidden 保留 checkbox 不丢勾选。

## 2026-12-19 · 503 账号级冷却把可用备用模型一起锁死

**现象**：视频「若知何人贫：财神反不真！！！」从 16:09 跑到 20:00 仍卡在 48%，attempt=7，`Gemini 冷却中（HTTP 503）· 20:01 自动续跑`；账号级冷却 `*` strikes 6，每次等 1 小时。

**根因**：前一天把生成阶段 503 改成 `accountWide:true`（写 `*` 冷却），本意是少发请求，但不同模型的容量/配额独立：当时 `gemini-3.6-flash` 文本请求超时，`gemini-3.5-flash-lite` 的视频请求却 200（10s），账号级 `*` 冷却把可用模型一起锁死。另外 strikes 只在整篇成功时才清零，长任务反复失败会迅速升到 60 分钟。

**修复**：`72685ea fix(knowledge): keep 503 cooldown per model instead of account-wide`（已部署）：503 恢复为只冷却当前模型，仍保留 5 分钟起步；`generate` 成功后调用 `resetGeminiCooldownStrikes` 清零连续失败次数。`c60f8fc fix(knowledge): pace Gemini generation requests`：同一任务相邻两次生成请求至少间隔 5 秒（`minIntervalMs: 5000`），避免 17 段长视频几十个请求连续打满；单测 12/12，CI 两项均 success。

**教训**：① 「降低发送频率」应该用**模型级退避 + 请求间隔**，不要用账号级熔断，否则会把还能用的备用模型一起锁死；② 503 是否代表整体不可用要通过真实请求验证（文本超时 ≠ 视频不可用，反之亦然）；③ 连续失败计数要在任一阶段成功后就清零，长任务不能等整篇完成才重置。

## 2026-12-21 · 记账统计页新增面板只改 index.html 不生效

**现象**：星期消费统计已提交部署（`21010a5`），统计页在「收支走势」和「每日收支」之间仍然没有新面板；`analysis.js` 里 `#weekday-chart` 的渲染代码存在，但页面上找不到该元素。

**根因**：记账页由 Vue 组件 `portal/src/client/bookkeeping-app-view.ts` 的 `statsView()` 生成，`public/bookkeeping/index.html` 只是启动挂载点；组件挂载后覆盖静态 HTML，所以只在 index.html 加面板会被 Vue 渲染结果抹掉。

**修复**：后续提交补上 `bookkeeping-app-view.ts` 的 `h('article', ... h('div', { id: 'weekday-chart' }))`，并在 `bookkeeping-periods.test.js` 增加源码断言，防止再次只改静态模板。部署脚本会重建 `public/generated`（该目录 gitignore）。

**教训**：① 改记账页 DOM 前先确认是静态 HTML 还是 Vue 挂载覆盖，查 `src/client/bookkeeping-app-view.ts`；② 浏览器验证必须看真实生产页面，单测用 jsdom 加载 index.html 会误报「渲染成功」；③ 新增挂载点要在 Vue 源码测试里加断言，不能只测控制器渲染。

## 2026-12-21 · 星期消费日均分母写死 5/2，跨周筛选严重放大

**现象**：年视图显示「工作日日均 ¥10,998、周末日均 ¥12,049」，明显不是日均值；用户指出日均没有考虑筛选范围。

**根因**：`weekdaySpending` 虽然用筛选后的账单汇总支出，但分母固定为 5 个工作日 + 2 个周末日，等价于“每周均值”，不是所选范围的日均；月/年/全部视图会把数字放大约 4~50 倍。

**修复**：改为按筛选范围内**实际有消费的日期**去重计数（`activeDays`），`workdayAvg = 工作日净支出 / workdayDays`、`weekendAvg = 周末净支出 / weekendDays`，并把天数显示在 UI 与 aria-label。测试验证 3 个工作日 + 2 个周末日的样例得到 24 / 15，而不是 14.4 / 15。

**教训**：① 凡「日均/周均/月均」类指标，分子筛选后还要检查分母是否跟着范围变化；② 分母写死 5/2 只有在严格单周筛选下才成立，跨周必须按实际天数；③ 把分母（天数）直接展示出来，用户能自行核对口径，也便于发现异常放大。

## 2026-12-22 · Vue 静态 vnode 的 value/disabled 覆盖阈值输入框

**现象**：给星期消费分布加大额阈值输入后，在浏览器把 1000 改成 500，图表和提示显示服务端已按 ¥500 计算，但输入框又弹回 `1000`，下方提示也回到 ¥1,000，前后端口径不一致。

**根因**：`bookkeeping-app-view.ts` 用 `h('input', { value: '1000', disabled: true, ... })` 写死了默认值和禁用态。Vue 重渲染（如加载状态/周期切换）时把这些 vnode props 重新写回 DOM，覆盖控制器用 `input.value` 和 `input.disabled` 做的命令式修改。同 `period-kind` 注释里记录的 Vue 模板覆盖问题。

**修复**：Vue 侧移除 `value` 与 `disabled` 两个 prop，只保留 `type/min/step/aria-label` 等静态属性；初始值和禁用态由 `analysis.js` 的 `syncWeekdayControls()` 统一控制（空值时设 1000）。`bookkeeping-periods.test.js` 增加断言禁止模板再写 `value:`/`disabled:`。

**教训**：① 在 Vue/React 挂载的静态壳里，凡由原生 JS 命令式维护的 `value`/`checked`/`disabled`，组件 vnode 不能再写死同名 prop，否则重渲染必回滚；② 浏览器验证必须实际改输入值并对比输入框、提示、服务端结果三者一致，不能只点一下开关；③ 这类回滚 jsdom 单测常看不出来（没有重渲染），要加源码断言 + 生产浏览器复验。

## 2026-12-22 · Gemini 上传卡在 0.0/12.2 MiB · 15% 是上行带宽撞上 120s 单块超时

**现象**：知识库任务「真正的贪生忘克，是有条件的」（`bfa6aeea79790591018463fb70f1e8ff`，12782814 B）长期停在 `上传至 Gemini · 0.0/12.2 MiB · 15%`，`heartbeat` 每 20 秒正常更新但已确认字节数始终为 0；块内重试耗尽后 `status=failed`，`error=Gemini 视频上传中断，已尝试断点续传（上传至 Gemini · 0.0/12.2 MiB）。请稍后重试。`。

**根因**：`start` 请求返回 `x-goog-upload-chunk-granularity: 8388608`（8 MiB），Google 只有收到**完整 8 MiB 分块**才确认 `x-goog-upload-size-received`，中断后 `query` 断点仍返回 0。而 ECS 此时上行仅约 63–71 KB/s：经 mihomo 代理（`127.0.0.1:17890` → 德国 trojan 节点 `191.40.25.13:65335`）`ss -ti` 显示 `delivery_rate 357kbps`、重传 400+；`curl -X POST --data-binary @/tmp/up1m https://speed.cloudflare.com/__up` 实测直连 16.5s、走代理 14.8s（约 64–71 KB/s）。8 MiB ÷ 64 KB/s ≈ 128 秒，超过 `knowledge-gemini-upload.js` 对**所有阶段统一**的 `AbortSignal.timeout(120000)`，于是每块都在 120 秒被切断 → query 得 0 → 从第 0 字节重传，死循环。进度百分比 `percent = 15 + floor(29 * bytes / size)`，bytes=0 即显示 15%，所以文案和百分比都不再变化。用真实 Key 复现（`start` + 8 MiB chunk）得到 `START: 200 granularity=8388608`、`CHUNK 8MiB FAILED: TimeoutError ms=120128`，确认不是 API Key 或代理不通。

**修复**：`portal/src/knowledge-gemini-upload.js` 的 `request` 增加 `timeoutMs` 参数（默认仍 120000），分块上传按块长放宽：`Math.max(120000, Math.ceil(bytes / 24576) * 1000 + 30000)`（8 MiB → 371s，按 24 KB/s 兜底留 2 倍余量；上层总租约超时为 120 分钟，安全）。提交 `9e69978` 部署，`knowledge-gemini.test.js` 12/12 通过，CI `Navigation checks` 成功。

**教训**：
1. 判断"卡住"先看数据库 `navigation.knowledge_documents` 的 `stage/progress/heartbeat/error`：`heartbeat` 持续更新而 `progress` 不变，说明进程活着、卡在某个上游请求里，不是队列停摆。
2. 大文件上传异常要读 `x-goog-upload-chunk-granularity`，不能想当然把块调小；Google 按 granularity 整块确认，块内超时就永远 0 字节。
3. 诊断链路：`ss -tnp | grep 17890` 看代理积压、`ss -ti | grep <节点IP>` 看 `delivery_rate/retrans`、1 MiB 实测 `speed.cloudflare.com/__up` 上行速率，再和单次请求超时做除法对比。
4. 低速上行场景下，流式上传的请求超时必须按分块大小自适应，不能和轻量 JSON 请求共用 120s；同时注意 `15%` 是上传阶段起点而不是"已经传了 15%"。

## 2026-12-22 · 误以为思源备份已传 115，清磁盘删掉 4 份本地归档

**现象**：ECS 磁盘 92% 时清理 `/opt/backups/siyuan`，把思源每日 705M 归档的保留数从 7 降为 3，删除了 12/16–12/19 共 4 份 `siyuan-workspace-*.tar.gz` 及对应 `siyuan-env-*.bak`（约 2.8G）。用户随后指出「思源备份我记得不是传到 115 了么」。核查确认这 4 份**没有 115 副本**。

**根因**：把两套独立备份混为一谈。传 115 的是 `scripts/backup-navigation-115.sh` → `scripts/backup-navigation.py` → `scripts/backup-115.mjs upload`，目标 `/115/Navigation-Backups/navigation-*/backup.tar.gz.enc`；`backup-navigation.py` 的 `folders` 仅包含 `data`、`portal/data`、`stock-manage/data`、`qqq-dip/data`、`qq-bot/data`、`torn-toolbox-desktop/data`，**不含 `/opt/navigation/siyuan/data`，也不含 `/opt/backups/siyuan`**。而思源每日备份是 `scripts/backup-siyuan.sh`（每天 12:00 cron），只做本地 `tar -czf` 到 `/opt/backups/siyuan` 并按 `SIYUAN_BACKUP_KEEP`（默认 7）本地 prune，脚本里没有任何 115 上传逻辑；`/opt/backups/siyuan` 下也不存在 `.115.json` 上传回执。

**修复**：确认思源实时 workspace `/opt/navigation/siyuan/data/siyuan`（984M）完好，12/20–12/22 三份本地归档仍在；立即删除 crontab 顶部新增的 `SIYUAN_BACKUP_KEEP=3`，恢复脚本默认保留 7 份。已删除的 4 份无法从 115 找回，只能依赖 ECS 云盘快照（如有）。若需要思源异地备份，须单独给 `backup-siyuan.sh` 增加 115 上传与校验步骤。

**教训**：
1. 清理任何"备份"目录前，必须读实际打包清单和上传回执确认异地副本覆盖范围，不能凭「这个服务有 115 备份」推断其子目录也被覆盖。
2. 本服务两套备份边界：`backup-navigation-115.sh` 只覆盖 navigation 运行数据（上传 115 后本地仅留最新 1 份 + `.115.json`）；`backup-siyuan.sh` 是纯本地 7 天滚动，无异地副本。
3. 115 回执要区分 `state: "verified"` 与 `state: "pending"`：如 2026-12-22 04:17 的整体备份回执仍是 `pending`，本地 `/opt/backups/navigation/postgres/navigation-20261222-041703-*.tar.gz`（1.2G）就是唯一完整副本，清理时绝不能删。
4. 磁盘宽裕（清完还有 13G）时不要为了省 2.8G 降低备份保留窗口；清理报告和日常记录里要明确标注"纯本地、无异地副本"的目录。

## 2026-12-23 · 股票页每次导入/刷新都要重取汇率且很慢：60s 缓存撞上 60s 后台刷新 + 失效上游串行回退

**现象**：股票持仓页导入后提示「正在补查港币汇率」，或点「刷新价格」进度条最后长时间停在「已处理 N/N · 正在更新汇率」；生产日志反复出现 `导入后港币汇率补查失败: USD/HKD 汇率不可用`、`后台行情刷新部分失败：usr_admin 成功 28，失败 1 [ { symbol: 'USDHKD', error: 'USD/HKD 汇率不可用' } ]`。

**根因**：三层叠加，不是导入本身要算汇率。
1. 触发点有三处：`trade-import-routes.js:125-127,286-287`（`usdHkdRate <= 0` 且有港币现金/账户/交易 → 每次导入都排队补查 `getUsdHkd()`）、`server.js:1045-1060`（`refreshQuoteSet` 刷完所有报价后无条件刷 `USDCNY`，有港币账户再刷 `USDHKD`）、`server.js:1110-1161`（后台每 60s 跑一次 `refreshQuoteSet`）。
2. `shared/foreign-exchange.js:42` 的 `cacheMs = 60000`，与后台刷新周期 60s 完全重合；且缓存只在内存，成功后才写，失败时 `lastAttempt` 也只挡 60s。所以每次刷新/导入基本都必然重跑汇率回退链。
3. `retrieve()` 是串行瀑布回退：Finnhub → FRED → 美联储周报（5s 超时）→ 新浪（5s 超时）→ Yahoo（12s × 3 次重试）。生产日志累计失败：`finnhub.io` 403 约 2 万次（免费套餐不含 forex，见 2026-12-08 条目）、`fred.stlouisfed.org` 403 约 733 次、`query1.finance.yahoo.com` 403 约 35 次、`hq.sinajs.cn` 超时 ~6.5s、`www.federalreserve.gov` 超时 ~5s。只有新浪恰好可用时才能成功（实测 708ms 拿到当日价）；一旦全挂就抛 `USD/HKD 汇率不可用`，缓存仍为空，下次从头再来。

**排查命令**（服务器上只读）：
```bash
ssh navigation 'grep -E "导入后|汇率不可用|后台行情刷新" /root/.pm2/logs/stock-manage-error.log | tail -n 20 | cut -c1-260'
ssh navigation 'grep "行情请求失败" /root/.pm2/logs/stock-manage-error.log | sed -E "s/.*\"host\":\"([^\"]+)\".*\"error\":\"[^\"]*（尝试([0-9]+)次，本次([0-9]+)ms）.*/\1 attempts=\2 ms=\3/" | awk -F" " "{h=\$1;m=\$3;sub(/ms=/,\"\",m);cnt[h]++;sum[h]+=m} END{for(h in cnt) printf \"%-28s count=%-6d avg_ms=%d\n\",h,cnt[h],sum[h]/cnt[h]}" | sort -k2 -t= -rn'
ssh navigation 'cd /opt/navigation && time node --input-type=module -e "import { createForeignExchangeService } from \"./shared/foreign-exchange.js\"; const s = createForeignExchangeService(); const t = Date.now(); console.log(Date.now()-t, JSON.stringify(await s.getRates([\"USD\",\"HKD\"])));"'
```

**修复**（提交 `d45b2f7` / `1f26e4b`）：① 新增 `stock-manage/src/fx-cache.js`，按北京时间自然日持久化缓存成功汇率到 `data/fx-cache/rates.json`，上游失败时回退上次成功值并进入 10 分钟冷却，写盘失败自动降级内存缓存；② `quotes.js` 的 `createForeignExchangeService` 不再传 Finnhub forex Key（`finnhubApiKey: ''`）且关闭 Yahoo 汇率兜底（`yahooFallback: false`），`shared/foreign-exchange.js` 增加该选项默认 `true` 不影响其他服务；③ `server.js` 的 `refreshQuoteSet` 把汇率错误拆到 `fxErrors`（只 warn，不计入报价失败数），并把 `USDHKD` 触发条件扩展到港币现金/交易，而非只看港币账户；④ `trade-import-routes.js` 在当日缓存已存在时不再排队补查港币汇率，也不再弹「正在补查港币汇率」。

**验证**：CI `Navigation checks` 全绿；生产 `data/fx-cache/rates.json` 落盘 `USD 6.705 / HKD 0.8556`（`date: 2026-12-24`，`source: sina`），缓存命中读取 14ms、零上游请求；`16:08:10` 后错误日志不再出现 Finnhub 403 与 `USD/HKD 汇率不可用`；真实浏览器（agent-browser）打开生产持仓页显示「美元兑人民币 6.7050 · 美元兑港币 7.8362」，点「刷新价格」28/28 成功完成。

**教训**：① 缓存 TTL 与定时刷新周期相等时，缓存几乎必定每次失效，要留明显余量或改成按日/按业务事件刷新；② 多源串行回退链里如果有长期 403 的源，会同时拖慢耗时并放大失败率，必须定期用生产日志统计各源成功率，不能只看单元测试 mock 全绿；③ 用户说「导入后要等很久」时，要分别核对导入请求内的同步逻辑、后台异步队列、以及用户随后点的「刷新价格」，三者触发条件不同；④ 持久化缓存目录必须验证服务降权用户真的能写，不能只看目录属主（见下一条）。

## 2026-12-24 · 降权服务写不了父目录 700 下的自有子目录

**现象**：汇率缓存已改到 `data/fx-cache/rates.json`，`data/fx-cache` 属 `navigation-stock:navigation-stock` 且 `700`，但 `stock-manage` 仍报 `EACCES: permission denied, mkdir '/opt/navigation/stock-manage/data/fx-cache'`，缓存始终降级内存。

**根因**：父目录 `stock-manage/data` 是 `root:root 700`（`drwx------`），`navigation-stock` 没有穿越（execute）权限，Linux 路径解析在进入 `data/fx-cache` 之前就被拒绝，子目录属主是谁都无所谓。

**修复**：
```bash
mkdir -p /opt/navigation/stock-manage/data/fx-cache
chown navigation-stock:navigation-stock /opt/navigation/stock-manage/data/fx-cache
chmod 700 /opt/navigation/stock-manage/data/fx-cache
# 关键：给降权用户父目录仅 --x（可穿越、不可列目录/创建文件）
setfacl -m u:navigation-stock:--x /opt/navigation/stock-manage/data
su -s /bin/sh navigation-stock -c "touch /opt/navigation/stock-manage/data/fx-cache/t && rm /opt/navigation/stock-manage/data/fx-cache/t"
```
随后 `pm2 restart stock-manage`，缓存成功落盘。

**教训**：① 给降权服务建独立可写子目录时，必须同时检查从根到目标每一级父目录是否有 `x` 权限；② 用 `setfacl -m u:<user>:--x` 授予最小穿越权限，不要放宽 `data` 自身的 `700`；③ 上线后不要只看代码路径对了，要看实际缓存文件和进程日志确认落盘，代码里的「写盘失败降级内存」会静默掩盖权限问题。

## 2026-12-24 · shared/ui 资源启动时缓存 + 强缓存，改完不升版本/不重启会继续跑旧脚本

**现象**：给 `shared/ui/back-to-top.js` 加了 `.wrap:has(button[hidden]) { display:none }`，本地预览服务用 `?v=3` 的新 URL 请求，页面仍执行旧代码，回到顶部圆环在未滚动时常驻显示。

**根因**：两层缓存叠加——① `shared/ui-assets.js` 在模块加载时用 `readFileSync` 把 `shared/ui/*` 读进内存 Map，改文件后不重启 Node 进程永远返回旧内容；② serveUiAsset 返回 `Cache-Control: public, max-age=3600`，同一 URL 在 1 小时内直接用浏览器缓存；且 `page-shell.js` 的 `hasScript` 只看路径不看版本，HTML 自带的旧 `<script src="/toast.js">` 还会阻止注入新版脚本。

**修复**：所有 shared/ui 改动都要同步升 `?v=`（本次 back-to-top 到 `?v=3`，所有 HTML 与 page-shell.js 一起改）并重启服务进程；本地验证用 CDP `Network.setCacheDisabled` + `Page.reload({ignoreCache:true})`，或换新版本号。

**教训**：看到「文件改了、浏览器也请求了新 URL 但执行的是旧逻辑」时，先确认服务端响应体是新内容（`curl .../ui/xxx.js | grep 新改动`）再查浏览器；本轮 curl 一直是旧内容就是内存缓存没重启。改 shared/ui 固定动作：升版本号 → 重启/部署 → 用 curl 看重启后的响应体 → 浏览器无缓存验证。

## 2026-12-24 · 删掉旧顶栏节点 #welcome 后 admin.js 抛 null.textContent，整页数据不加载

**现象**：WP-3 精简 `admin.html` 时顺手移除了顶栏旧 `<span id="welcome">`，之后用管理员账号打开 `/admin/`，页面只渲染空表格并弹出 Toast `Cannot set properties of null (setting 'textContent')`。

**根因**：`portal/public/admin.js` 仍在 `loadMe()` 成功后执行裸写 `document.getElementById('welcome').textContent = ...`，DOM 节点被移除后脚本在初始化中途抛错，后面的表格/角色数据加载全部中断；此前本地只以访客跑过页面和单测，单测不加载 admin.js 的这段逻辑，所以没有暴露。

**修复**：删除该行（用户名已由全局 `portal-user-menu.js` 展示）；同时把 `.portal-data-scope` 等 App Shell 控件样式提到 `@layer overrides` 并加 `!important`，避免模块 CSS 里裸 `label { display:block }`（如 knowledge/style.css）在层叠中压过组件层把顶栏数据范围选择器挤成竖排溢出。

**教训**：① 删除或重命名任何带 `id` 的 HTML 节点前先全仓 grep `getElementById` / `querySelector('#id')`，不要只搜测试；②「美化/精简顶栏」这类改动必须用真实账号登录后在每个页面看控制台，访客页不会跑到登录后分支；③ 共享壳层组件在模块样式之后还要生效时，放进最高层的 `@layer overrides` 或 `!important`，仅靠组件层会被后加载的模块 CSS 按层序覆盖。

## 2026-12-24 · 公司运营历史总滞后一天：定时记录早于 Torn 日报生成，且当天记录写入后不再更新

**现象**：公司详情页「公司动态」已出现 2026-12-24 02:31:38 的 Wednesday report（如 muyui：`We had a total of 2 customers and made a gross income of $37,021,512`），但「运营历史」里 2026-12-24 行的 Income 仍是 48,555,196（其实是 12-23 的 Tuesday report 数据），当天报告怎么刷新都进不了历史。

**根因**：两层叠加。① `server-company.js` 的 `recordAllWatcherHistory` 每天约北京时间 02:02 触发（worker 启动 30 秒后 + 每 6 小时），而 Torn 公司日报在北京时间 02:03–02:04 才生成（12-24 延迟到 02:31:38），02:02 抓到的 `daily_income` 还是前一天结算值；② `company-details-history.js` 的 `recordCompanyHistory` 以 `if (byDate[date]) return` 按北京时间自然日去重，02:02 写入后当天永远不会被修正，所以整个运营历史相对 Torn 日报固定错位一天。

**修复**：`company-details.js` 的 `normalizeCompanyDetails` 从全部 news（v1 API 返回 25 条，字段是 `news` 不是 v2 的 `text`）提取每个日报的北京时间日期与发布时间 `reportTimes`；`recordCompanyHistory` 只在当天日报已生成时才写当天记录，若当天已有早于日报发布时间的旧记录则覆盖更新；`server-company.js` 定时改为每小时一次并给每个 watcher 单独 try/catch，避免单个账号报错中断其余账号。单测覆盖了「日报未出不写」「旧记录被覆盖」「覆盖后不再重复写」。

**排查命令**：
```bash
ssh navigation 'sudo docker exec navigation-postgres-postgres-1 psql -U navigation_db_admin -d navigation -Atc "select id, updated_at from navigation.torn_company_monitor_state"'
ssh navigation 'sudo docker exec navigation-postgres-postgres-1 psql -U navigation_db_admin -d navigation -Atc "select data from navigation.torn_company_monitor_state where id='\''company-details-history'\''"'
# 用 v1 API 核对某公司最新日报时间与 daily_income（脚本读 config.company.json 的 key，不打印 key）
```

**教训**：① 依赖外部每日结算数据的定时记录不能定在自然日边界或结算窗口之前，要么等数据里的结算标记出现再写，要么把记录时间放到结算后并留足余量；② 「每天只记一次」的去重逻辑遇到上游延迟会把错误值永久冻结，需要允许当天在结算后覆盖；③ 排查数据对不上时先把上游原始接口（含 news 时间戳）与库里的 RecordTime 对齐，能直接看出错位一天。

## 2026-12-24 · 导入/记一笔后短暂提示缺少美元兑港币汇率：applyCashDelta 条件分支丢掉字段

**现象**：导入含港币的交易后，持仓页立即提示「缺少美元兑港币汇率，暂不能折算含港币的合计」，约一分钟后后台刷新又自动恢复；期间数据库 `navigation.portfolio_users.data` 的 `usdHkdRate` 被清空，下一分钟后端刷新重新取到 7.8362 才写回。

**根因**：`stock-manage/src/trades.js` 的 `applyCashDelta` / `undoCashDelta` 在构造新现金状态时，把 `usdHkdRate` 写在条件展开 `...(cur === 'HKD' || cashState.cashHkd != null ? { cashHkd, usdHkdRate: cashState.usdHkdRate } : {})` 里。交易序列第一笔是 USD/CNY 时 `next` 不含 `usdHkdRate`，字段在第一笔就被丢掉；后续遇到 HKD 交易时又把 `usdHkdRate: undefined` 写入 `next`；导入路由 `Object.assign(data, recalcCashFromTrades(...))` 把 `data.usdHkdRate` 覆盖成 `undefined`，`normalizePortfolio` 只保留 `>0` 的字段，落库时整字段被丢弃。

**修复**：提交 `ceed2df`。`trades.js` 新增 `carryHkdRate(cashState)`，`applyCashDelta` / `undoCashDelta` 无条件保留 `usdHkdRate > 0`；`recalcCashFromTrades` 初始状态同样用 `carryHkdRate(base)`；`shared/db/portfolio-bridge.js` 的 `appendTradesApplyCash` 初始 cashState 补上 `usdHkdRate`；`trades.test.js` 增加 USD+HKD 混合交易保留汇率与重算的 2 个测试。

**验证**：`node scripts/test.mjs stock-manage shared` 242 项全过；服务器上用生产库当前 `usr_admin` 组合数据调用 `recalcCashFromTrades` 追加一笔 USD + 一笔 HKD 交易，`usdHkdRate` 保持 `7.8362005503989955`、`cashHkd=-39208.26`、`cash` 为有限值；真实浏览器打开生产页显示「美元兑人民币 6.7050 · 美元兑港币 7.8362」，无缺失提示；CI run `51599653243` 成功。

**教训**：① 对象条件展开里夹带"旁路字段"（汇率、标记等）时，其它分支会静默丢字段，关键字段应无条件保留或在函数出口显式断言；② `normalizePortfolio` 对无效值静默丢弃字段，让 bug 表现为「字段突然消失」而不是报错，排查时先确认写入前的对象是否已丢字段；③ 页面提示缺汇率要先区分是服务端 portfolio 缺字段还是 fx-cache 缺值——本次是 portfolio 字段被清、下一分钟后台刷新自动补回，正是它把问题掩盖成「时有时无」。

## 2026-12-25 · 二级浮层按 Escape 把一级下拉一起关掉：keydown 冒泡与 outside 判定漏了浮层

**现象**：首页「服务导航」下拉悬浮一级服务展开子菜单浮层后，在浮层里按 Escape，原本期望只收起二级浮层，结果整张一级菜单也一起消失。

**根因**：`portal/public/navbar-dropdown.js` 的二级浮层 keydown 处理只调用了 `closeSubmenu()`，没有 `stopPropagation()`，事件继续冒泡到 document 的全局 Escape 监听，把 `active` 一级菜单一并 `close()`；同时 document 的 `pointerdown` / `focusin` 外部点击判定只检查 `active.wrap` 与 `active.panel`，浮层是挂在 `body` 上的独立节点，点击或聚焦浮层链接会误判为「点到外部」而提前关掉整张菜单。

**修复**：子菜单浮层 Escape / ArrowLeft 处理加 `event.stopPropagation()`；document 的 `pointerdown` / `focusin` 外部判定补上 `active.flyout?.contains(event.target)`；`close()` 内先 `closeSubmenu()` 再移除主面板。新增 `portal/src/navbar-dropdown.test.js` 用 jsdom 覆盖悬浮展开、权限过滤与 Escape 只关二级。

**教训**：① 挂在 `body` 上的浮层不属于触发面板 DOM，所有「点击外部关闭」「焦点离开关闭」「Escape 关闭」的全局监听都要把浮层纳入白名单；② 多级弹层的键盘事件要显式阻止冒泡，否则子层与全局监听会叠加执行关闭；③ 嵌套菜单必须同时做真实浏览器悬浮截图验证，jsdom 测试只覆盖事件逻辑与权限过滤。

## 2026-12-25 · 悬浮一级菜单后下拉瞬间消失：骨架屏 finish 派发合成 resize 命中 close

**现象**：首页打开「服务导航」下拉，鼠标移向一级菜单项（尤其带二级浮层的股票管理 / Torn 工具箱）时，整个下拉偶尔瞬间消失；快速点击或慢速移动都可能复现，带随机性。

**根因**：`shared/ui/skeleton.js` 的 `finish()` 为让隐藏初始化的图表重算尺寸，在最后一行 `window.dispatchEvent(new Event('resize'))`。首页骨架屏是在 `/api/services`、Vue 卡片挂载后才异步结束，时间恰好撞上用户悬浮；而 `portal/public/navbar-dropdown.js` 把 `window.addEventListener('resize', close)` 直接绑到关闭整张菜单，导致合成 resize 把正在悬浮的菜单关掉。另有一层放大因素：触发区与面板之间曾有 4px 间隙 + 180ms 延时关闭，慢速移动也会误关。

**修复**：提交 `6fbc18a` / 本次修复。`navbar-dropdown.js` 把 `resize` 改为 `reposition()`（按触发区与当前行重新定位主面板和二级浮层，不关闭）；触发区与面板、面板与浮层改为 2px 重叠，延时关闭放宽到 450ms，并在 `pointermove` 时持续取消关闭计时；`portal/src/navbar-dropdown.test.js` 增加慢速移动与合成 resize 两个回归用例。

**教训**：① 任何全局 `resize` 监听都要警惕合成事件（`skeleton.finish`、图表库、布局观察器都可能派发），悬浮型菜单应重排而非直接关闭；② 偶发「悬浮就消失」不能只靠直接 hover 断言，要用真实浏览器慢速鼠标路径 + 拦截 `Element.prototype.remove` 打调用栈，才能抓到异步事件源。

## 2026-12-26 · Gemini 上传再次卡 0.0 MiB：undici 默认 300s headersTimeout 先杀掉慢分块

**现象**：知识库任务「八字论出生富贵贫贱，视频宝贵！！！」（`9c9bd460d1a5c34c320f3d791a79f353`，`161016791 B` = 153.6 MiB）失败，错误为 `Gemini 视频上传中断，已尝试断点续传（上传至 Gemini · 0.0/153.6 MiB）。请稍后重试。`，`attempt=1`，进度 15%，从 05:42:40Z 到 06:03:52Z 耗时约 21 分钟，正好是 4 次 8 MiB 分块失败重试后放弃。

**根因**：两层超时叠加。
1. **ECS 出口被限到约 128 Kbps**：`curl -X POST --data-binary @/tmp/up1m https://speed.cloudflare.com/__up` 直连 `16.3 KB/s`、经 mihomo（`127.0.0.1:17890`）`11.9 KB/s`，256 KB 测试同为 ~15 KB/s；而下载 `440–696 KB/s` 正常。速率稳定停在 16 KB/s ≈ 128 Kbps，是云侧上行限速/流量包阈值特征，不是本机业务打满（空闲时 eth0 发送仅 ~12 KB/s）。8 MiB 分块在 12–16 KB/s 下需要 520–700 秒。
2. **实际上先触发的是 undici 默认 `headersTimeout` 300s**：`knowledge-gemini.js` 的 `new ProxyAgent(proxyUrl)` 没有传 `headersTimeout/bodyTimeout`，undici 默认 300s，早于 12-22 给分块设置的 372s；同时 372s 本身也只按 24 KB/s 兜底，对 16 KB/s 依然不够。服务器上写探针 `/opt/navigation/portal/.probe-upload.mjs`（从 `/proc/<portal-pid>/environ` 取库连接、从加密凭据读 Gemini Key，不打印 Key）真实上传 8 MiB：`2026-12-26T06:16:41Z` 开始，`06:22:50Z` 报 `ERR 上传视频 TypeError fetch failed UND_ERR_HEADERS_TIMEOUT ms 368768`，耗时与 4 次重试 ≈ 21 分钟吻合。另外 `runGeminiJob` 的总超时固定 120 分钟，153.6 MiB 在 16 KB/s 下完整上传需约 164 分钟，即使分块不死也会在总超时被砍。

**修复**：
- `portal/src/knowledge-gemini-upload.js`：抽出 `geminiUploadChunkTimeoutMs(bytes)`，按 4 KB/s 下限计算单块超时（8 MiB → 2078s ≈ 34.6 分钟），替代原来的 24 KB/s 口径。
- `portal/src/knowledge-gemini.js`：导出 `GEMINI_DISPATCHER_TIMEOUT_MS = 45 分钟`，`ProxyAgent`（以及无代理时的 `Agent`）传入 `headersTimeout/bodyTimeout`，必须大于单块超时；`runGeminiJob` 总超时改为 `min(8h, max(120min, ceil(byte_size/4096)*1000 + 30min))`，153.6 MiB 可给到 8 小时。
- `portal/src/knowledge-gemini.test.js` 增加断言：单块超时 ≥30 分钟且小于 dispatcher 超时。旧 `24 KB/s`/300s 默认值下该断言必失败。

**教训**：
1. 给 `fetch` 传 `AbortSignal.timeout` 不代表它就是实际超时上限——undici `Agent/ProxyAgent` 默认 `headersTimeout`/`bodyTimeout` 300s 会先触发（错误是 `UND_ERR_HEADERS_TIMEOUT` 而不是 `TimeoutError`）。长耗时上传必须同时调大 dispatcher 超时，并保持 dispatcher 超时 > 单请求超时。
2. 「请稍后重试」类上传失败先做真实 8 MiB 探针记录每步毫秒数，能直接区分是自定义超时还是底层库超时、是 API 问题还是链路带宽问题。
3. 稳定 16 KB/s ≈ 128 Kbps 而下载正常，通常不是代码能根治的：需去阿里云控制台核对公网带宽/流量包是否触发限速；代码只能保证慢速下不提前放弃，153.6 MiB 在 128 Kbps 下仍要约 2.7 小时，期间单并发 Gemini 队列会被占用。
4. 排查完清理服务器探针文件与 `/tmp/probe-upload.log`，不要把 `.probe-*.mjs` 留在部署目录。

## 2026-12-27 · 云盘上传踩同一个 undici 300s 坑：OpenList 网关连接失败 + 百度 408 分片无重试

**现象**：用户一次上传中出现三条错误：`OpenList 网关连接失败，请稍后重试`（115 网盘，32,626,918 B 任务 `bea0149ec0bd7d99d9f6445d94e94b49`，进度 99%、stage「已传输到网关，等待写入115 网盘」）、`115 网盘上传失败`；以及 `百度网盘暂时不可用（HTTP 408）：{"error_code":31233, "error_msg":"read request body timeout"}`、`百度网盘上传失败`（474,456,783 B 任务 `9d12702462646cbf331554f2fccc3290`，115 已 100% 成功，百度在 419,430,400 B / 88.4% 即第 100 个 4 MiB 分片后失败）。

**根因**：
1. OpenList 网关（`/usr/local/lib/navigation-115-open/runtime/openlist`，监听 `127.0.0.1:15244`）日志显示 12:54:11 `failed put /115/MAD相关/MAD/b站源/2026/: context canceled`（5m50s）、12:54:56 `failed put /115/Navigation-Backups/.../: context canceled`（5m0s）、13:00:16 `failed put /115/MAD相关/MAD/b站源/2026/: failed to read all data: (expect =11655398, actual =9957656) unexpected EOF`（6m20s）。`/api/fs/put` 要等上游 115/Baidu 写完才返回响应头，与 12-26 Gemini 上传同源：`cloud-upload-openlist.js` 的 `api()` 只传了 `AbortSignal.timeout(3600000)`，未配置 dispatcher，undici 默认 `headersTimeout/bodyTimeout = 300s` 先触发，客户端断流导致 OpenList 记 `context canceled`/`unexpected EOF`；而 `catch` 把所有 fetch 异常一律包装成「OpenList 网关连接失败」，掩盖了超时真相。当天 12:45–13:00 每日 115 备份 `/115/Navigation-Backups/...` 与云盘上传、知识库上传并发抢 ECS 上行，把 PUT 拖到 4–6 分钟，直接撞上 300s。
2. 百度 PCS 对单个 4 MiB 分片因上行慢返回 408 `error_code 31233 read request body timeout`，`cloud-upload-baidu.js` 的分片循环没有重试，一次 408 就终止整个 474 MB 任务（尽管 precreate 的 `block_list` 机制支持续传剩余分片）。

**修复**：提交 `184852a` 部署 `--only portal`：
- `portal/src/cloud-upload-openlist.js`：新增模块级 `Agent({ headersTimeout: OPENLIST_DISPATCHER_TIMEOUT_MS, bodyTimeout: OPENLIST_DISPATCHER_TIMEOUT_MS, connectTimeout: 30000 })`（2 小时 > 1h PUT 预算），传给 `fetchImpl` 的 `dispatcher`；catch 中按 `UND_ERR_(HEADERS|BODY)_TIMEOUT` / `AbortError` / `TimeoutError` 区分「响应超时」与「连接失败」。
- `portal/src/cloud-upload-baidu.js`：分片 POST 增加 `BAIDU_PART_MAX_ATTEMPTS = 3` 次有限重试（退避 1s/4s，尊重 `signal`），对 `HTTP_408/5xx/31233/31064/31364/UPLOAD_NETWORK` 与 `TimeoutError` 重试同一 `uploadid/partseq`，每次重建 `uploadPartStream` 并 cancel 旧流；最终失败仍抛脱敏后的错误。
- `portal/src/cloud-upload.test.js` 新增 2 个回归用例，20/20 通过；服务器单测 20/20、CI `Navigation checks` 成功、生产 `/readyz` 200。

**教训**：
1. `AbortSignal.timeout` 不是唯一超时上限：凡是用 Node 内置 `fetch` 做长耗时流式上传，都要检查 undici `Agent/ProxyAgent` 的 `headersTimeout/bodyTimeout`（默认 300s），并确保 dispatcher 超时 > 单请求超时；12-26 Gemini 已踩过一次，本次在云盘上传复发，说明应在同类模块中全面排查。
2. 分片上传客户端必须做分片级幂等重试：网盘服务端 408/5xx 通常是瞬时上行抖动，没有重试会让数百 MB 的已传分片全部作废；同一 `uploadid/partseq` 重传是幂等的。
3. 诊断「网关连接失败」要先看网关自身日志：OpenList `log.log` 的 `context canceled` / `unexpected EOF` + PUT 耗时（4–6m20s）能把「客户端 300s 超时」和「网关真挂了」区分开，避免误重启网关。
4. 1.8GiB ECS 上每日 115 备份与大文件云盘上传并发会显著拉长上游写入时间；后续可考虑把备份时段与手动上传错峰，或给云盘上传加并发限制。

## 2026-12-28 · 文件名里的 `|` 让百度 precreate 返回 errno -7，115 却已上传成功

**现象**：B站视频任务 `ac5b4f89335a9a3a6b8d9a3c22760342`（79,620,901 B）显示 `115 网盘上传失败` 之外的另一半：`百度网盘上传失败`，百度 target 的 error 为「文件或目录名不合法」、progress 0，而 115 已 100% 完成。文件名为 `2026-12-27 27年运势详解 | 针对每个普通人的27年年运详解！.mp4`，目标目录 `/bilibili/终悟师兄讲盲派`。

**根因**：`cloud-upload-store.js` 的 `normalizeFileName()` / `normalizeFolderPath()` 只拒绝 `[\\/\u0000-\u001f\u007f]`，放过 `< > : " | ? *`；而百度 PCS 的 `xpan/file?method=precreate` 对这些字符返回 `errno -7`（映射到 `ERRORS['-7'] = '文件或目录名不合法'`）。`uploadTitle()` 原本就把这些字符替换成 `-`，但自定义名称走的是 `normalizeFileName()`，两套口径不一致。115 允许 `|`，所以同一任务一半成功一半失败。

**服务器实证**（拿 `usr_admin` 的百度密文解出 token，直接调 precreate，`block_list` 需为 19 个 32 位 md5 与 size 对应，否则假报 errno 2）：
```bash
ssh navigation 'pm2 env 5 2>/dev/null | awk -F": " "/^[A-Z_]+: /{print \$1\"=\"\$2}" > /tmp/pm2env; cd /opt/navigation/portal && set -a && source /tmp/pm2env 2>/dev/null; set +a; /opt/navigation-runtime/node-v22.23.5/bin/node /tmp/probe-baidu-name.mjs'
# orig（含 |）errno= -7；fixed（| → -）errno= 0, return_type= 1
```
注意读生产 RBAC 快照需同时设置 `NAVIGATION_POSTGRES_URL` 与 `NAVIGATION_POSTGRES_DATABASE=navigation`，否则 `postgresProductionTarget()` 报 `POSTGRES_CONFIG_INVALID`；直接 `source pm2 env` 最省事（个别非 KV 行忽略即可）。

**修复**：
- `portal/src/cloud-upload-store.js`：新增 `sanitizeCloudName()` 把 `[<>:"|?*]` 替换为 `-`；`normalizeFileName()` 与 `normalizeFolderPath()`（逐段）统一调用；控制字符与路径分隔符仍严格拒绝，保持原有安全测试不变。
- `portal/src/cloud-upload-engine.js`：`runCloudUploadJob()` 开头 `normalizeTargets(job)` 并用 `cleanStoredName()` 清洗历史任务遗留的 `job.name` / `job.customName` 后落盘，使失败任务点「重试」即可自动修复而无需手工改名；`remotePath` 与实际上传名称保持一致。
- `portal/src/cloud-upload.test.js`：新增字符清洗断言与「历史任务重试前自动清洗并持久化」用例，21/21 通过。

**教训**：
1. 同一份任务元数据会同时发往多个网盘，入口校验必须按**最严格Provider**的字符集做规范化，不能因为某一个网盘接受就放行（`uploadTitle` 与 `normalizeFileName` 两套口径是最典型的漏点）。
2. 修「新任务校验」时别忘了**已落盘的历史失败任务**：重试路径若直接读 `job.json`，不会重新经过 API 入口校验，必须在 worker 执行前再清洗一次并持久化。
3. 用真实 API 探针验证 errno 时，参数要按真实客户端完整构造（如百度 precreate 的 `block_list` 数量必须匹配 `size/4MiB`），否则 errno 2 会掩盖真正的字符校验结论。

## 2026-12-29 · 公司监听 Vue shell 的 `?v=` 缓存链漏 bump，页面仍显示旧 Tab

**现象**：员工离职提醒上线后，服务器 `/torn-toolbox/company/` 已是新版 HTML（含「员工离职」按钮，`operations.js?v=alerts-leaving-20261229` 也是新版），但真实浏览器打开页面仍显示旧 subtitle 和 5 个 Tab，看不到「员工离职」，强制刷新也无效。

**根因**：`torn-toolbox-desktop/public/company/index.html` 挂载了 Vue shell `shared/generated/main.js?v=company-details-20261210-3-2`（由 `public/vue/CompanyApp.vue` 构建到 `public/generated/main.js`，经 `server-common.js` 的 `/shared/generated/main.js` 映射提供）。`CompanyApp.vue` 已改并重建产物，但该 `<script>` 的 `?v=` 未 bump，浏览器继续用缓存的旧 Vue shell 覆盖 DOM；`operations.js` 版本号更新对此无效。

**修复**：把 `public/company/index.html` 中同链的 `shared/generated/main.js`、`app.js`、`details.js` 的 `?v=` 一并 bump 为 `company-details-20261229-leaving`；部署 `--only torn-monitor-worker,company` 会触发 `start-torn-monitor-worker.sh` 内的 `npm run build` 重建 Vue 产物。

**教训**：① 静态 HTML 入口的 `?v=` 缓存链要顺着「HTML → Vue shell → 具体脚本」逐级核对，改了 Vue 组件必须 bump 挂载它的 HTML 里的 `?v=`（同版本号链一起 bump），只 bump 下游业务脚本对 Vue shell 无效；② 页面验证要看浏览器实际 DOM 与 Network 加载的脚本版本，不能只看 `curl` 返回的 HTML；③ esbuild 会把中文转义成 `\uXXXX`，grep 产物要搜 `leaving` 等 ASCII 标识符或用 Node `includes()` 判断，别因 grep 不到中文误判产物没更新。

## 2026-12-29 · 记账折旧：生产已切 PostgreSQL、bigint `"0"` 真值误判与 Vue shell 模板漏同步

**现象**：折旧统计上线后，生产页面（`/bookkeeping/` 统计页）始终看不到「折旧日均消费」卡片，且第一版 API 返回 `depreciation.count=3486`（全库几乎所有账单都被当成折旧），而按用户清单只应标记 14 笔。

**根因（三个独立问题叠加）**：
1. **生产记账后端是 PostgreSQL 而非 SQLite**：`/opt/navigation/data/navigation.db` 是切换前的只读快照（3,731 条），portal 进程带 `NAVIGATION_BOOKKEEPING_POSTGRES_URL`，实际读写 `navigation.bookkeeping_entries`。最初在 SQLite 上执行迁移和 14 笔 UPDATE，对生产 API 完全无效（`systemctl is-active postgresql` 显示 inactive 是因为 PG 跑在 Docker 容器 `navigation-postgres-postgres-1` 中）。
2. **Postgres `bigint` 经 node-postgres 返回字符串**：`!!e.depreciable` 对 `"0"` 为 `true`，导致所有默认 0 的记录被误判为可折旧；SQLite 返回 0/1 数字，本地测试与 SQLite 路径无法复现。
3. **记账页 Vue shell 覆盖静态 HTML**：`app.js` 挂载 `public/generated/bookkeeping-app-view.js`（源自 `portal/src/client/bookkeeping-app-view.ts`），用 `mountBookkeepingShell()` 重绘 `.bk-shell`，`index.html` 里新增的静态 `<article>` 会被 Vue 模板覆盖。只改 `index.html` 时，curl 能看到新卡片，但 Vue 挂载后卡片消失（与上次公司监听踩坑同源）。

**修复**：
- Postgres 迁移以表 owner 执行（应用角色无 ALTER 权限）：
  ```bash
  ssh navigation 'cd /opt/navigation && docker exec -i navigation-postgres-postgres-1 psql -X -v ON_ERROR_STOP=1 --single-transaction -U navigation_db_admin -d navigation < shared/db/postgres/006-bookkeeping-depreciation.sql'
  ```
  14 笔折旧标记通过 `NAVIGATION_BOOKKEEPING_POSTGRES_URL` 以应用角色 UPDATE；同时回滚此前误改的 SQLite 快照。
- `bookkeeping-store.js` 与 `bookkeeping-postgres.js`：改为 `depreciable: Number(e.depreciable) === 1`，并在 Postgres `entryRow` 中增加 `depreciable: Number(row.depreciable)`。
- `portal/src/client/bookkeeping-app-view.ts` 的 `statsView()` 同步添加折旧卡片节点；`app.js` 的 `epoch` 从 `vue-shell-7` bump 为 `vue-shell-8-depreciation`，`index.html` 的 `app.js?v=` 同步 bump。

**教训**：
1. 判断生产数据库后端要看**运行进程的变量**（`tr '\0' '\n' < /proc/<pid>/environ | grep NAVIGATION_BOOKKEEPING_POSTGRES_URL`），不要只看 `data/navigation.db` 文件或 `systemctl is-active postgresql`；PG 可能在 Docker 中运行。
2. Postgres 的 `bigint` 列映射为 JS 字符串，布尔标记一律用 `Number(v) === 1`，禁止 `!!v`；涉及双后端的字段要同时核对 SQLite 与 Postgres 两套 store 映射。
3. 改记账页静态结构前先检查 `portal/src/client/bookkeeping-app-view.ts` 与 `epoch` 缓存链；页面验证必须看 Vue 挂载后的实际 DOM（如 `document.getElementById('depreciation-chart')`），不能只凭 curl 返回的 HTML 或页面初次加载瞬间判断。
4. 用独立浏览器 + 临时会话验证生产时，可用 `createSessionCookie('usr_admin', config.auth.sessionSecret)` 生成 cookie，通过 `agent-browser cookies set portal_session <value> --url https://saoyu.fun` 注入，避免依赖用户本机 Chrome 的缓存态。

## 2026-12-29 · 记账折旧残值：显示器归属修正、`docker exec` 缺 `-i` 与逐笔残值口径

**现象 / 根因**：
1. 折旧标记上线后把「闲鱼 27寸显示器 ¥351.01」误配到 2025-09-09 淘宝显示器（¥531.44）并把 2025-10-14 京东显示器（¥596.77）移出清单；用户澄清：**回收卖出的是淘宝显示器，仍在用的是京东显示器**。两笔都应计入折旧，淘宝那笔按净残值 `531.44 − 351.01 = 180.43` 摊销、截止日 2026-03-02。
2. 通过 SSH + heredoc 给 `docker exec` 喂 SQL 时漏了 `-i`，`docker exec navigation-postgres-postgres-1 psql ... <<SQL` 直接返回空输出、退出码 0，UPDATE 实际没执行；`psql` 没报错是因为根本没连上 stdin。
3. 以旧换新与二手回收两种残值处理无法用同一个全局开关表达：天选按用户确认的实付口径（不扣残值），显示器需要按回收残值抵扣；最终确定为 `bookkeeping_entries` 增加第 4 列 `depreciation_residual bigint`（分，可空），折旧基数 = `amount − refund − residual`。

**修复**：
- `shared/db/postgres/006-bookkeeping-depreciation.sql` 追加 `ADD COLUMN IF NOT EXISTS depreciation_residual bigint`；`portal/src/bookkeeping-depreciation.js` 的 `normalizeDepreciation` 校验残值非负且不超过实付，`depreciationSummary` 扣减残值并输出 `residualTotal` 与逐笔 `residual`；SQLite/PG 两套 store 同步透传，前端表单、详情、统计卡片加残值输入与展示。
- 生产数据：淘宝显示器 `0e4c55d4124896460fa17fe04dcbaa2c` → `depreciation_end_date=2026-03-02, depreciation_residual=35101`；京东显示器 `d68b69ca2be22f7bd928ef8171bf56a8` → `depreciable=1, depreciation_end_date=NULL, depreciation_residual=NULL`，共 15 笔（13 在用 / 2 已处置）。

**教训**：
1. 通过 SSH 管道给容器内命令喂输入必须加 `docker exec -i`，否则命令静默跳过；写入后用同一条命令 `SELECT` 回显核对受影响行数，不要只看退出码。
2. 混合处置口径（以旧换新实付 vs 回收净残值）必须落到逐条字段，别用全局规则；新增涉及金额的折旧字段要同步 001 基线、006 迁移、SQLite/PG store、API 映射、前端表单/详情/统计与单测。
3. 同品类回收配对（显示器）应先向用户确认具体是哪一笔购买，不要凭「时间最接近」自行替换清单。

## 2026-12-29 · 记账折旧以旧换新：漏记旧机残值，改 amount 后未清 discount

**现象**：用户指出两处与已确认口径不符：① 天选4（旧机 ¥7,699）`depreciation_residual` 为空，按全额摊销；② 天选6（新机）账单 `amount` 已是实付 ¥3,142.05，但 `discount` 仍为 2,850，详情页「优惠信息（辅助）」仍显示 ¥2,850.00。

**根因**：
1. 用户此前已明确「¥2,850 算旧机回收残值」「天选6 不要优惠，算到实付里直接改账单」，但实施时擅自按「统一实付口径、不扣残值」折中，只给天选4 填了截止日，漏了残值。
2. 更早修正天选6 时只把 `amount` 从原价改成实付 314205，没有同步清空同一行的 `discount=285000`；`discount` 只是辅助展示字段不参与统计，因此 API 数字没暴露问题，直到用户看账单详情才发现。

**修复**（生产 PostgreSQL `navigation.bookkeeping_entries`）：
```sql
UPDATE navigation.bookkeeping_entries SET depreciation_residual = 285000
WHERE id = '6858da3ce5a4084def113c4b4f799da3';  -- 天选4 回收残值 ¥2,850
UPDATE navigation.bookkeeping_entries SET discount = 0
WHERE id = '825e88bdb09d42be79eb3c4016446970';  -- 天选6 实付 ¥3,142.05，清空优惠
```
修正后卡片：原值 ¥29,965.10（已扣回收残值 ¥3,201.01）、实际计入 2,643 天、日均 ¥11.34、当前在用日均 ¥50.85；明细表中天选4 残值 ¥2,850.00 / 日折旧 ¥5.08 / 955 天 / 本区间 ¥4,849.00。真实浏览器核验了统计卡片、15 笔明细及天选6 详情（优惠信息 ¥0.00）。

**教训**：
1. 以旧换新要三处同时核对：**新机账单实付（amount）**、**新机优惠/退款辅助字段清零**、**旧机残值（depreciation_residual）与截止日**；只改其中一两项会出现「账面总额守恒但单笔语义错」的半成品状态。
2. 用户已经明确给出的口径不要自行折中或降级为「以后可改」；口径变更必须逐项对照用户原话落地，并在收尾时按用户原话复述核对。
3. 修改一条账单的金额类字段时，连带检查同一行的 `refund` / `discount` / `fee`，并用「账单详情 + 统计明细 + 汇总卡片」三处做端到端校验，不能只看聚合数字。

## 2026-12-29 · 记账以旧换新最终口径：原价入账 + 残值回收记收入（前一条中间方案更正）

**现象**：按上一条中间方案（天选4 残值 2,850；天选6 仍按实付 3,142.05）处理后，用户指出：优惠 2,850 应加回原价，天选6 按原价 5,992.05 入账，同时把旧机残值回收 2,850 记到收入端，这样账才平、残值统计才合理。

**中间方案的问题**：
- 天选6 只按实付 3,142.05 折旧，旧机按 7,699−2,850=4,849 折旧，两笔折旧合计 7,991.05，比两机实际现金支出 7,699+3,142.05=10,841.05 **少 2,850**（新机成本中由旧机折价支付的部分没有进入任何折旧）。
- 旧机残值 2,850 被抵扣折旧基数，但账本里没有对应的回收收入记录，以旧换新的对价在收入/支出端不可见。

**最终修复（生产 PostgreSQL）**：
```sql
UPDATE navigation.bookkeeping_entries SET amount = 599205, discount = 0
WHERE id = '825e88bdb09d42be79eb3c4016446970'; -- 天选6：原价 ¥5,992.05 = 实付 3,142.05 + 优惠 2,850

INSERT INTO navigation.bookkeeping_entries
  (id,user_id,date,type,amount,currency,category,subcategory,note,book,tags,location,refund,discount,fee,affects_balance,created_at,depreciable)
VALUES
  ('752d49a3f411088e4a330868644e41ee','usr_admin','2026-03-22T19:15:00','收入',285000,'CNY','回收','',
   '华硕天选4以旧换新回收残值','个人账本','','',0,0,0,0,now()::text,0);
-- 天选4 保持 depreciation_residual=285000、depreciation_end_date='2026-03-22'
```
- 新收入账单 `affects_balance=0`、不关联账户（与原历史回收账单一致），`depreciable=0`；`type='收入'` 使其进入现有收入统计与「分类收入 → 回收」。
- 守恒关系：账本净支出 7,699 + 5,992.05 − 2,850 = 10,841.05；折旧总额 4,849 + 5,992.05 = 10,841.05；实际现金支出 7,699 + 3,142.05 = 10,841.05，三者相等。
- 修正后卡片：15 笔，原值 ¥32,815.10（已扣回收残值 ¥3,201.01），实际计入 2,643 天，日均 ¥12.42，当前在用日均 ¥60.92；天选6 实付 ¥5,992.05 / ¥21.17/天 / 283 天；「回收」收入 7 笔 ¥4,023.46（原 6 笔 ¥1,173.46 + 2,850）。

**教训**：
1. 以旧换新要按「新机原价入账（实付 + 旧机折价）+ 旧机残值回收记收入/回收 + 旧机折旧扣残值」三件套处理，并做三方守恒校验：**账本净支出 = 折旧总额 = 实际现金支出**；只改其中一两项会少计或多计折价金额。
2. 抵扣折旧基数与确认残值收入不要同时用于同一笔残值而不核对守恒关系：折旧基数按净残值扣减是为了不让旧机重复折旧，新机必须按含折价的原价折旧，残值收入用于把新机多记的支出在账面上对冲回实付。
3. 中间方案也是用户口头确认口径时容易出现的「只调一边」错误；若用户说「帐要平」「残值记收入」，必须把收入端、支出端、折旧端三处账都算一遍再落库。

## 2026-12-29 · 粘性日期合计条套半透明 hover-bg + backdrop-filter，日夜间都看不清

**现象**：记账明细列表按日期分组的合计条（如 `2026-01-01 星期四 · CNY 收入 ¥2,000.00 净支出 ¥0.00 结余 ¥2,000.00`）在日间和夜间都发灰、文字与滚动经过的账单混在一起，顶部吸顶时尤其糊；用户反馈「月度合计看不清」。

**根因**：`portal/public/bookkeeping/style.css` 中 `.bk-day` 复用了 hover 背景 `var(--hover-bg)`（暗色 `rgba(148,163,184,.08)`、亮色 `rgba(15,23,42,.05)`），又加了 `backdrop-filter: blur(10px)`；文字用 `var(--muted)`（暗色 `#64748b`、亮色 `#6b7280`），12px 小字对比度不足。半透明背景让底下账单文字透出，blur 又把透出的内容糊化。顶部浮动 `.bk-period-dock` 的 `var(--surface-glass)` + `blur(16px)` 有同样问题。

**修复**：`.bk-day` 改为不透明 `background:var(--surface-2)` + `border:1px solid var(--border)` + `color:var(--text-secondary)`，日期 `.bk-day-date` 用 `var(--text-primary)` 加粗；sticky 规则去掉 `backdrop-filter` 改 `box-shadow:var(--shadow-sm)`。`.bk-period-dock` 同样改为不透明 `var(--surface-2)` + `color:var(--text-primary)` 并去掉 blur。bump `index.html` 中 `style.css?v=day-totals-legible-20261229`，并在 `portal/src/bookkeeping-details.test.js` 加样式回归测试。提交 `9645aff`，真实浏览器日间/夜间及吸顶截图确认清晰。

**教训**：粘性吸顶条（sticky）绝不要复用 `var(--hover-bg)` 这类极淡半透明色或叠 `backdrop-filter`——它必然与下方滚动内容叠加；吸顶容器用不透明的 `var(--surface-2)` / `var(--card)` + 明确边框或阴影，文字至少用 `var(--text-secondary)`，关键标签用 `var(--text-primary)`，并同时在日间/夜间与吸顶状态截图核验。

## 2027-01-02 · 思源启动报 /api/petal/loadPetals 超时：插件把响应撑到 2.4MB，前端只给 3 秒

**现象**：打开 `/notes/` 显示 `SiYuan 3.8.12 / stage=plugins / Error: url=/api/petal/loadPetals / attempts=3 / TimeoutError: Request timed out`，`startup.e4e967feb7c22e1485f7.js` 报的错；但 portal 日志里这些 POST 全是 `namespace=petal status=200 durationMs=79~290`。

**根因**：思源 `startup.js` 对 `/api/petal/loadPetals`、`/api/system/getConf` 等核心接口硬编码 3 秒超时（`Promise.race` + `AbortController`，最多 3 次尝试）。`loadPetals` 会把已启用插件的 JS 全部内联返回：`siyuan-plugin-picgo` 1.45MB（2026-11-30 更新）+ `siyuan-plugin-share` 553KB，整个 JSON **2.38MB**（gzip 598KB / brotli 394KB）。Portal 原先对该响应 chunked gzip 流式透传，经 Cloudflare 回源时首字节/传输稍有抖动就超过 3 秒，浏览器 abort 重试，服务端每次都记 200。带 cookie 从本机经公网复现：旧版 TTFB 2.8~3.1s，15s 只收到约 230KB。

**修复**（提交 `ecd87f5`、`4e8cba8`、`1e02752`，`portal/src/proxy.js`）：
1. notes / siyuan-publish 的 `POST /api/petal/loadPetals` 单独处理：一次性缓冲上游 JSON，按 `Accept-Encoding` 预压缩成 Brotli（q5，394KB）或 gzip（578KB），带 `Content-Length` 返回，不再 chunked；按 `service.id + frontend` 缓存 20 秒并复用压缩结果。
2. 思源 HTML 响应（非 auth 页，发布站同样）直接把同一份 loadPetals JSON 内联进 `<head>`，并注入 shim 拦截 `fetch(/api/petal/loadPetals)` 用内存 `Response` 返回——启动时该请求 13ms、0 次网络请求，彻底移出 3 秒窗口；HTML 用 Brotli 压缩下发。
3. 注入后 HTML 与上游原文不一致：删除 `ETag` / `Last-Modified`，设 `Cache-Control: private, no-cache`，避免浏览器按旧 `Last-Modified` 启发式缓存没有 shim 的旧 HTML。
4. 回归测试：`portal/src/siyuan-petals-proxy.test.js`（压缩/缓存/发布站强制 `frontend=publish`/HTML 内联与 shim 拦截）。

**验证**：真实 Chromium 打开 `https://saoyu.fun/notes/stage/build/desktop/?v=...` 正常进入工作空间文档树；`performance.getEntriesByType('resource')` 中 `petal` 相关请求为 0，页面内 `fetch('/api/petal/loadPetals')` 13ms 返回 5 个插件；origin 直连 HTML 395KB br + `content-length`；CI 三次提交均绿。

**教训**：
1. 反代场景下「服务端 200 且几十毫秒」不代表浏览器成功：前端若对接口有硬编码短超时，只盯 portal 的 `durationMs` 会误判，要看清前端错误里的 `attempts=` / `url=`，最好在浏览器里直接测该 fetch。
2. `/api/petal/loadPetals` 响应体会随已启用插件线性增大（picgo 一个就 1.45MB），公网反代下超过约 1MB 就容易撞思源启动的 3 秒上限；思源启动类报错先量这个接口的响应体和 TTFB。
3. 给上游 HTML 注入动态内容后必须去掉其缓存校验头并设 `no-cache`，否则已访问过的浏览器可能继续用没有注入的旧 HTML，修复看起来「没生效」。

**同日追补（stage=interface / getCloudUser 同样超时）**：只内联 loadPetals 后，用户打开又报 `stage=interface / Error: url=/api/setting/getCloudUser / attempts=3`。portal 日志同样是连续 3 次 200/5~12ms（间隔 3.5~4s，前端 3 秒中止重试）。`startup.js` 的 3 秒超时名单是一组：5 个 POST（`/api/system/getConf`、`/api/petal/loadPetals`、`/api/storage/getLocalStorage`、`/api/setting/getCloudUser`、`/api/system/getEmojiConf`）+ 任意 `GET /appearance/langs/<lang>.json`（实测还会请求 `en.json` 做命令面板 fallback）。

提交 `6177b51`、`b2ce7fe` 把 7 项全部并行预取内联进 HTML，shim 按参数放行：getConf/getEmojiConf/getLocalStorage 仅空 body 命中；getCloudUser 仅 token 为空时命中（带真实 token 的云账号登录走网络）；loadPetals 仅 frontend 与内联值一致；语言包仅内联的 zh-CN、en 命中。发布站仍只内联 petals —— getConf 含 `conf.api.token` 与 `accessAuthCode`，不能进公开页面。真实 Chromium 打开页面正常进入工作空间，`performance` 中上述接口与语言包网络请求为 0，页面内 fetch 各接口 0~2ms；CI 绿。

**教训（补充）**：这类「前端硬编码短超时」要按前端源码里的**同组超时清单**一次覆盖（startup.js 的 `F` 集合 + lang 正则），只修第一个报错点会让用户下一次打开卡在下一阶段；同时内联数据涉及配置时，先确认响应里是否含 token/授权码等敏感字段，公开站不能照搬。

## 2027-01-02 · 记账页 tab 吸顶条背景用纯色，与 body 固定渐变对不上出现色带

**现象**：记账模块 `.bk-tabs` 外层加 `.bk-tabs-bar` 做桌面端 sticky 吸顶后，功能正常，但真实浏览器截图发现吸顶条是一条横贯全宽的纯色带，与页面背景的蓝紫径向渐变明显不匹配，视觉上像多了一块遮罩。

**根因**：`portal/public/styles/tokens.css` 的 `body` 背景不是纯色，而是 `var(--bg-canvas)` + 两层 `background-attachment: fixed` 的 `radial-gradient`；sticky 条只写 `background: var(--bg)`，缺少同样的固定渐变，且固定渐变锚定视口，纯色无法覆盖。

**修复**：`.bk-tabs-bar` 改为复制 `body` 的 `background-color: var(--bg-canvas)` + 两层相同的 `radial-gradient` + `background-attachment: fixed`，与 body 在视口坐标中完全对齐；`period-dock.js` 的 `top` 取 navbar 与 `.bk-tabs-bar` 底部较大值，避免浮动时间条和吸顶 tab 条重叠。提交 `b198f84`、`652b5b6`，bump `style.css?v=sticky-tabs-20270102b`，CI 全绿。

**教训**：给透明 body 背景的页面加 sticky/fixed 遮罩层时，不能想当然用 `var(--bg)` 纯色；要么复制 body 的完整 `background-image` 并保持 `fixed` 对齐，要么先截一张吸顶前后对比图。固定背景层的渐变按视口锚定，因此复制规则就能逐像素对齐。

## 2027-01-02 · 扫货助手改了 portal 代码但接口没生效：API runtime 在 torn-monitor-worker

**现象**：修改 `portal/src/torn-shopping-monitor.js`（去掉「至少勾选市场或巴扎」保存限制，提交 `5532899`），按惯例 `./scripts/ecs-update.sh --expected-sha <sha> --only portal` 部署，portal 重启成功、磁盘代码已是新版，但浏览器里保存配置仍报旧错误「至少勾选市场或巴扎」。

**根因**：`portal/src/modules.js` 里扫货助手模块声明 `runtime: 'torn-monitor-worker'`、`apiPrefix: '/api/torn-shopping/'` —— `/api/torn-shopping/*` 由独立的 `torn-monitor-worker` 进程处理，不是 portal。`--only portal` 不会重启它，worker 还跑着旧代码（当时 uptime 20h）。

**修复**：补执行 `./scripts/ecs-update.sh --expected-sha <sha> --only torn-monitor-worker`，保存立即正常。浏览器实测：两来源都不勾选的物品可保存成功（提示「已保存，请启动」），勾选了来源但不设最高价/百分比仍会报错；启动后监控恢复「运行中」。

**教训**：
1. navigation 里改「模块后端逻辑」前先查 `portal/src/modules.js` 该模块的 `runtime` 字段：`torn-shopping`、torn-chain 等模块的 API 跑在 `torn-monitor-worker`，只在 `--only` 里写 portal 等于没部署；不确定时把受影响模块的 runtime 服务一起列进 `--only`。
2. 部署后「磁盘代码是新的 + portal 在线」不等于「接口行为已更新」；接口类改动要在真实页面点一遍目标操作（本次就是在浏览器里实际保存一次才暴露的）。
3. worker 进程重启会丢监控运行态（轮次清零、监控停止），部署涉及 worker 时要提醒/代替用户重新「启动」，并核对运行徽章恢复。
