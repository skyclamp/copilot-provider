# Copilot API Proxy — 透传代理设计

## 透传原则

代理只服务 Responses API 客户端（Codex 的 gpt 模型、grok-build 的 grok 模型）。
Request body 不做校验，只读取 `input` 计算 `X-Initiator`，以及把
`gpt-5.6-sol` + `service_tier: fast|priority` 改写为 `gpt-5.6-sol-fast`。CAPI 默认
返回 usage，代理不添加 usage 请求字段。

上游状态码原样转发；response body 除 Responses 流式 ID 归一化（见下）外原样转发。
代理自身故障返回 502。

## 路由与上游路径映射

| 代理端点 | 上游路径 |
|----------|----------|
| `POST /responses` | `{api}/responses` |
| `POST /chat/completions` | `{api}/chat/completions` |
| `POST /v1/images/generations` | `{api}/v1/images/generations` |
| `POST /v1/images/edits` | `{api}/v1/images/edits` |
| `POST /v1/systemone` | `{api}/v1/systemone` |
| `POST /embeddings` | `{api}/embeddings` |
| `GET /`、`HEAD /` | `200`（健康检查；grok-build 会话启动时用 `GET /` 预热连接） |

本地路径与 CAPI 路径保持一致：`/responses`、`/chat/completions` 和 `/embeddings` 无 `/v1` 前缀
（`/v1/embeddings` 上游返回 404）；images 和 systemone 上游只有 `/v1` 路径
（`/images/edits`、`/systemone` 返回 404）。

### Chat Completions（2026-12 实测）

`src/chat-completions.ts` 把 request body 原样转发到 `{api}/chat/completions`，只读取
`messages` 判定 `X-Initiator`（末项 `role` 为 `user` 时为 `user`，否则如 `tool` 结果为 `agent`；
body 不是合法 JSON 时按 `user`，交给上游报错）。headers 对齐 VS Code agent 模式：

```
OpenAI-Intent: conversation-agent
X-Interaction-Type: conversation-agent
X-Initiator: user | agent
```

`stream: true` 时 SSE 原样直通；响应额外带 `copilot_usage` 字段。

### Images、SystemOne 与 Embeddings（2026-11 实测）

`src/passthrough.ts` 把 request body 原样流式转发到同名上游路径，不解析、不改写。
入站 `Content-Type`（images/edits 为 `multipart/form-data`，含 boundary）和 `Accept`
覆盖默认值，其余 headers 用公共 header 集，不加 `OpenAI-Intent` / `X-Initiator`。
上游 `/models` 中对应模型：

- `gpt-image-2.5-flare`（`type: image`）：OpenAI Images 格式，返回 `b64_json`；
  `stream: true` 上游返回 400 `streaming image generation is not supported`。
- `microsoft-decision-1`（`type: decisions`）：TypeSafe System One 格式
  （`state` + `questions`，问题类型 `noul` / `choice` / `score`），返回 `answers` + `usage`；
  body 不合法时上游返回 `400 Bad Request`（text/plain）。
- `text-embedding-3-small`（`type: embeddings`，`text-embedding-3-small-inference` 同样可用）：
  OpenAI Embeddings 格式，但与标准接口有以下差异，代理不做修正：

  | 项 | OpenAI | CAPI |
  |---|---|---|
  | `input` 为字符串 | 支持 | `400 Bad Request`（text/plain），必须用字符串数组 |
  | `input` 为 token 数组 | 支持 | `400 Bad Request` |
  | `encoding_format: "base64"` | 返回 base64 字符串 | 忽略，始终返回 float 数组 |
  | 响应顶层字段 | `object`、`data`、`model`、`usage` | 只有 `data`、`usage` |
  | `dimensions` | 支持 | 支持 |
  | 错误 body | JSON `{"error": …}` | 纯文本 `Bad Request` |

其他所有请求 → 404。

## 流式转发

`/responses` 上游返回 `text/event-stream` 时，经 `src/responses-stream.ts` 归一化后转发：
按 `output_index` 保留首次出现的输出项 ID，统一后续 `item.id`、`item_id` 和生命周期事件
（`response.created/queued/in_progress/completed/failed/incomplete`）`response.output` 中的 ID。
每个请求独立记录，完整事件到达后立即转发；无需修改的事件（含注释、`event:` 行和原换行符）、
非 JSON 或缺少 `type` 的 data 按原字节转发。`call_id`、响应 ID 和加密 reasoning 内容保持原值。

SSE 解析照搬 openai-node（`src/internal/decoders/line.ts` 的 `LineDecoder`、
`src/core/streaming.ts` 的 `SSEDecoder`）：支持 CR / LF / CRLF 及跨 chunk 拆分，行尾 CR
立即结束该行；字段按第一个 `:` 切分并去掉值开头一个空格，多个 `data:` 以 `\n` 拼接；
上游最后一个事件缺少空行时在 EOF 仍会处理，但不补写空行。ID 规则对应 SDK
accumulator 的校验：`item_id` 必须等于 `output[output_index].id`，done 与 completed
中的 ID 必须与 added 一致，否则官方 SDK 会直接抛错。

**为什么必须归一化（2026-10 实测）**：CAPI 对同一输出项的每个事件都给出不同的不透明 ID
（`output_item.added`、各个 delta、`output_item.done`、`response.completed` 各不相同，
均为 ~424 字符的加密串）。Codex 在 `output_item.added` 时以该 ID 发出 item started，
delta 挂在该 ID 上，`output_item.done` 时以 done 事件的 ID 发出 item completed；ID 不一致会
导致 started 的项永远不完成、completed 的项没有开始。Codex 回放历史时会剥离不含 `_` 前缀的
ID，CAPI 也接受"added 的 ID + done 的 encrypted_content"组合回放，所以归一化不影响回放。

其余响应直接转发上游 `ReadableStream`。

## 请求 Headers

每次代理请求组装以下 headers：

```
Authorization: Bearer <copilot_token>
Content-Type: application/json
X-GitHub-Api-Version: <GITHUB_API_VERSION>          (默认 2026-08-01)
VScode-SessionId / VScode-MachineId / Editor-Device-Id
X-Request-Id: <uuid>                                 (每次请求新生成)
X-Agent-Task-Id: <同 X-Request-Id>
X-Interaction-Id: <uuid>                             (进程启动时生成一次)
Editor-Plugin-Version: copilot-chat/<COPILOT_CHAT_VERSION>
Editor-Version: vscode/<VSCODE_VERSION>
User-Agent: GitHubCopilotChat/<COPILOT_CHAT_VERSION>
```

`/responses` 按客户端区分（`session.ts` 的 `requestProduct()`：session header 或 UA
含 `grok-shell` / `xai-grok-build` 判定为 grok-build；`session_id` header 或 UA 为 `pi` /
以 `pi/` 开头判定为 pi；其余按 Codex 处理）。

Codex 对齐 VS Code 内置 Responses 代理（见
[vscode-responses-proxy.md](vscode-responses-proxy.md)）：

```
OpenAI-Intent: responses-proxy
X-Interaction-Type: responses-proxy
User-Agent: vscode_codex/<入站 UA 第一个 / 之后的部分>   (入站有 UA 时)
```

pi（[earendil-works/pi](https://github.com/earendil-works/pi) 的 `openai-responses` 自定义
provider）与 Codex 相同（`responses-proxy` intent，`X-Initiator` 按 `input` 判定），但不改写
入站 UA，`User-Agent` 保持 `GitHubCopilotChat/<COPILOT_CHAT_VERSION>`。pi 默认的 session
affinity 格式（`openai`）发送 `session_id: <sessionId>` 和同值的 `x-client-request-id`；代理只
识别 `session_id`，因为其他客户端可能按请求发送 `x-client-request-id`。pi 的压缩/摘要请求没有
session 时每次用新的 uuidv7，因此会映射为独立的短期上游 session。

grok-build 对齐 VS Code 原生 Chat 的请求（CAPI 上 grok 模型只支持 `/responses`），
`User-Agent` 用 `GitHubCopilotChat/<COPILOT_CHAT_VERSION>`，不改写入站 UA。grok-build 没有
subagent header，`src/grok.ts` 从 `x-grok-*` 推断请求类型：

| 类型 | 判定 | `OpenAI-Intent` | `X-Interaction-Type` | `X-Request-Id` |
|---|---|---|---|---|
| main | 根会话、`conv-id == session-id`、`req-id` 为 prompt id | `conversation-agent` | `conversation-agent` | 按 `session-id:req-id` 固定（一个用户回合一个） |
| subagent | `uuidv5(OID, "xai:grok-build:conversation-group:" + session-id) ≠ conv-group-id` | `conversation-agent` | `conversation-subagent` | 按 `session-id:req-id` 固定 |
| compaction | `req-id` 以 `xai-compact-` 开头 | `conversation-agent` | `conversation-compaction` | 每次新生成 |
| background | `conv-id ≠ session-id`、其他 `xai-` 前缀 `req-id` 或空 `req-id`（标题、分类器、memory、goal evaluator） | `conversation-panel` | `conversation-background` | 每次新生成 |

- `X-Initiator`：仅 main、`req-id` 为纯 UUID（非 `goal-summary-` 等系统发起前缀）、非重试
  （`x-grok-transient-retry`）且 `input` 末项为 user 消息时为 `user`，其余为 `agent`。
- `X-Interaction-Id`：按 `conv-group-id` 记录，每个 `user` 请求开始新的 interaction，同组的
  subagent 和后台调用沿用。
- 上游 session 按 `x-grok-conv-group-id` 映射（缺失时用 `x-grok-session-id`），根会话和它的
  subagent 共用同一个 `VScode-SessionId`，对应 VS Code 中 subagent 共用进程级 session id。

Codex 的 `session-id` 对 subagent 本来就是根会话 id；Codex 侧不读 `x-openai-subagent`，与
VS Code 内置 Responses 代理一致。

Codex 的 `X-Initiator`：`input` 末项为字符串或 role=user 的 message 时为 `user`，否则为 `agent`
（同 VS Code 内置代理）。两者都透传入站 `Accept`。

不发送 `Copilot-Integration-Id`。

### Session ID 映射

客户端的 session id 不直接发给 CAPI。`src/session.ts` 在内存中维护
`<产品前缀>:<客户端 session id>` → 上游 session id 的 map：

- 识别的 header：Codex `session-id`（前缀 `cx`）；grok-build `x-grok-conv-group-id`，缺失时
  `x-grok-session-id`（前缀 `gb`）；pi `session_id`（前缀 `pi`）。
- 上游 id 按 VS Code `vscode.env.sessionId` 的格式生成：`<uuid><Date.now()>`。
- 同一客户端会话始终映射到同一个上游 id；首次映射时打印一行 `[proxy] session` 日志。
- 请求不带可识别的 session header 时，使用进程启动时生成的默认上游 id。
- map 最多保留 1000 条，按最近使用淘汰；进程重启后全部重新生成。

## 响应 Headers

转发上游的以下 headers，其余不转发：

- `Content-Type`
- `x-request-id`、`x-github-request-id`
- `retry-after`、`retry-after-ms`、`x-should-retry`
- `x-quota-snapshot-*`、`x-usage-ratelimit-*`
