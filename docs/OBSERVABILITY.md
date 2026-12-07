# 观测与优雅退出（运维手册）

> 对应 [CLOUD-PROD-GAP.md](./CLOUD-PROD-GAP.md) 的 P11（优雅退出）/ P15（指标）/ P16（结构化日志）。
> 实现：`lib/observability.js`，接线在 `lib/web.js`（请求计时 + `/api/metrics`）与 `bin/dsh-memory.mjs serve`（信号处理）。

## 1. 指标

端点：`GET /memory-eternal/api/metrics`（Prometheus 文本格式，`text/plain; version=0.0.4`）

访问控制：

| 场景 | 行为 |
|---|---|
| 未设 `MEMORY_METRICS_TOKEN` | **只允许回环**（127.0.0.1 / ::1），其余 403 `METRICS_FORBIDDEN` |
| 设了 `MEMORY_METRICS_TOKEN` | 必须带 `x-metrics-token: <token>` 或 `Authorization: Bearer <token>` |

暴露的指标：

| 指标 | 类型 | 标签 | 用途 |
|---|---|---|---|
| `memory_web_requests_total` | counter | route, method, status（+ tenant） | QPS / 错误率 |
| `memory_web_request_duration_ms_bucket` | histogram | route, method, le | p50/p95/p99 延迟 |
| `memory_web_request_duration_ms_sum/_count` | histogram | route, method | 平均延迟 |
| `memory_web_errors_total` | counter | route, status | 5xx 专门告警 |
| `memory_web_route_overflow_total` | counter | route | 路由标签被打爆时留痕 |

**基数控制**：路由会归一化（数字→`:id`、UUID→`:uuid`、长串→`:long`、URL 编码→`:id`），段数封顶 5；
路由标签数超过 400 后新路由归到 `other`，并在 `route_overflow_total` 里记原始名字 —— 扫描器乱打路径不会把 Prometheus 打爆，也不会假装没发生。

Prometheus 抓取示例：

```yaml
scrape_configs:
  - job_name: memory-eternal
    metrics_path: /memory-eternal/api/metrics
    static_configs:
      - targets: ['127.0.0.1:7999']
    # 跨机抓取时：
    # authorization: { credentials: '<MEMORY_METRICS_TOKEN>' }
```

建议告警：
- `rate(memory_web_errors_total[5m]) > 0.05` → 5xx 抬头
- `histogram_quantile(0.95, rate(memory_web_request_duration_ms_bucket[5m])) > 2000` → p95 超过 2s
- `increase(memory_web_route_overflow_total[1h]) > 0` → 有人在扫路径，或路由归一化漏了

## 2. 结构化日志

默认**不**逐请求打日志（生产刷屏），只打 5xx。开启：

```bash
MEMORY_LOG_REQUESTS=1     # 逐请求一行 JSON
MEMORY_LOG_LEVEL=error    # 只留 error（配合上面 = 只打 5xx）
```

一行一个 JSON，字段固定：

```json
{"ts":"2026-12-07T13:02:11.031Z","level":"info","msg":"http","method":"GET","route":"/api/cards","status":200,"ms":12,"ip":"127.0.0.1","tenant":"","request_id":""}
```

脱敏：`authorization` / `cookie` / `set-cookie` / `x-me-key` / `x-api-key` / `x-metrics-token` 头，
以及 `password` / `token` / `secret` / `apiKey` / `access_token` / `refresh_token` / `code` 字段，
一律替换成 `[redacted]`（连长度都不留）。

## 3. 优雅退出

`dsh-memory serve`（Dockerfile 的 CMD 就是它）现在收到 `SIGTERM` / `SIGINT` 时：

1. 停止接受新连接（`server.close()`），并关闭空闲 keep-alive 连接（否则 `close` 永远不回调）；
2. 等在飞请求排空，最多 `MEMORY_SHUTDOWN_MS`（默认 8000ms）；
3. 执行收尾：`flushAllRecall()` + `closeAllDb()`（把 SQLite 的 WAL 落干净）；
4. 退出（超时也会走完 3 再退，不会卡死）。

幂等：重复信号（docker 连发两次、Ctrl+C 按两下）不会重复关库。

docker-compose 建议配合：

```yaml
services:
  memory:
    stop_grace_period: 15s   # 必须 > MEMORY_SHUTDOWN_MS
```

## 4. 还没做的（别误以为已经齐了）

- 租户维度指标（`tenant` 标签目前恒为空，cloud-server 还没把租户 id 传给计时层）；
- 队列深度 / 同步积压这类业务指标；
- 日志聚合（Loki/ELK）与日志轮转；
- 告警规则的落地（上面的 PromQL 只是建议，没进仓库的 rules 文件）。
