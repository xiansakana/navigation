# 股票管理（navigation 子服务）

美股与 A 股（含场内 ETF）持仓、交易记录、盈亏统计与海外报税估算。运行时数据统一写入仓库根目录 `data/navigation.db`（与 Portal RBAC 共用）；首次启动会自动从 `data/portfolio.json` 导入（若 DB 为空）。

现金为双币种：`cashUsd` + `cashCny`，总资产与权重按 `usdCnyRate` 折成美元。A 股代码（6 位，可带 SH/SZ）自动记为 CNY；行情走腾讯 / 新浪 / 东财（Yahoo 兜底）。盈亏曲线里的人民币交易按**当前汇率**折美元（MVP，非历史汇率）。

抄底监控与 QQ 提醒是独立服务 `qqq-dip`（:5001），从页面顶部 Tab 进入 `/stock-manage/dip/`，不读写本服务的持仓与现金。

量化分析页面位于 `/stock-manage/quant/`，使用独立于真实持仓的服务器端自选池，可随时修改保存。页面包含 Dashboard、Strategy、Backtest 和模拟盘：四者共用 RSI、MACD、布林带与 SMA50 组合策略；模拟盘资金、持仓与交易记录和真实持仓完全隔离。行情来自 Polygon、Sina Finance、Finnhub 的真实美股日线并自动回退；A 股和期权暂不参与该策略。

## 海外报税计算

持仓页「海外报税」按钮（权限 `service:stock-manage:tax:view`）面向中国大陆税收居民个人自动估算境外所得：
- 可勾选纳入计算的证券账户、纳税年度、地区口径与收益项目（资本利得、股息红利、利息、其它收益）。
- 地区按账户币种归属（USD→美国、HKD→中国香港、CNY→中国大陆），无账户时按标的市场/币种兜底；例如众安投资美股账户里的 HK ISIN 美元货币 ETF 归美国。
- 按账户独立 FIFO 计算资本利得（已扣分摊买卖费用）；股息按毛额计入，券商预扣税或「股息税」记录作为境外已纳税额；同一笔股息同时存在两种预扣记录时只计一次。
- **只有资本利得（财产转让所得）允许在同一地区、同一自然年度内盈亏互抵**，净亏损按 0 且不结转、不抵其他类别；股息红利、利息、其它收益分别单独按 20% 估算，互不抵减。
- 利息负项（如融资利息）不抵减利息收入；回赠/奖赏类记录（如 moomoo 卡券）从税基剔除；明细中保留并标注「不计入税基」。
- 境外已纳税额按类别分别限额抵免（股息预扣税仅抵股息税，超过部分为超限额境外税额）；中国大陆地区所得仅列示，不估算税额。
- 金额折算支持两种方式：默认「当前记账汇率（估算）」；或选择「申报月上一月最后一日中间价（自动获取）」，选择申报月份后自动从中国外汇交易中心获取 1 USD 与 1 HKD 兑人民币的中间价（按《个人所得税法实施条例》第三十二条，境外已纳税额按同一汇率折算；上一月最后一日遇非交易日时取该日前最近一个公布日），报告会给出对应基准日与汇率来源。
- 结果为估算参考，不构成税务意见。
- 卖出无对应买入批次、美元兑港币汇率缺失时会明确提示或报错，不静默按零成本处理。

## 本地开发

```bash
cd stock-manage
npm install
npm test
npm start
```

浏览器打开 http://127.0.0.1:5000

## ECS 部署

```bash
cd /opt/navigation/stock-manage
./deploy-ecs.sh
```

portal 中访问路径：`/stock-manage/`（需在 `portal/config.json` 注册，`injectBar: false` 以免样式冲突）。

## 配置

复制 `config.example.json` 为 `config.json`：

| 字段 | 说明 |
|------|------|
| `server.host` | 监听地址，ECS 用 `127.0.0.1` |
| `server.port` | 默认 `5000` |
| `dbPath` | SQLite 路径，默认仓库 `data/navigation.db` |

行情 API 密钥通过环境变量 `FINNHUB_API_KEY`、`POLYGON_API_KEY` 覆盖（美股/期权）。A 股不依赖这些 Key。

## API（常用）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/portfolio` | 持仓、双币种现金、汇总 |
| GET | `/api/tax/report` | 海外报税估算；`year`、`region`（`all`/`US`/`HK`/`CN`）、`accounts`（逗号分隔账户 ID/`unassigned`，省略为全部）、`categories`（`capitalGain,dividend,interest,other`）；可选 `rateMode`（`current` 默认，或 `filing`）、`filingMonth`（`YYYY-MM`，`rateMode=filing` 时自动获取上一月最后公布日中间价；仍兼容显式传 `usdCnyRate`、`hkdCnyRate` 手动覆盖） |
| PUT | `/api/cash` | `{ cashUsd, cashCny, usdCnyRate? }`（兼容旧字段 `cash`→美元） |
| POST | `/api/trades` | 记一笔（可带 `currency`） |
| POST | `/api/quotes/refresh` | 刷新持仓行情并更新汇率 |
| GET | `/api/stock/:symbol` | 股票/A股报价 |
| GET | `/api/option/:symbol` | Polygon 期权报价 |
| GET | `/api/analysis` | 美股量化信号；支持 `symbols`、`period`、`config` 查询参数 |
| GET/PUT | `/api/quant/settings` | 读取或保存量化自选池、策略和模拟盘设置 |
| GET | `/api/quant/history/:symbol` | 获取标的真实历史 K 线；支持 `period` 查询参数 |
| POST | `/api/quant/backtest` | 使用真实历史日线运行组合回测，返回逐笔买卖记录 |
| GET | `/api/quant/paper` | 读取独立模拟盘 |
| POST | `/api/quant/paper/sync` | 根据最新策略信号执行模拟交易 |
| POST | `/api/quant/paper/reset` | 清空并重置模拟盘 |
| GET | `/api/search` | 代码搜索 |
