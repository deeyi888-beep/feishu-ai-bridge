# Feishu -> Codex/XHS Bridge

This bridge receives Feishu bot messages, parses `/codex` or `/xhs` commands,
generates Xiaohongshu copy, writes it to the verified Bitable target, and sends a
bot reply back to the chat.

## Current Target

- AppToken: `MGE0w9Uh9iSv9HkxAEycEscdn2e`
- Table ID: `tblZPWavy3yObYd7`
- Title field: `选题灵感`
- Body field: `文案正文`
- User token file: `work/feishu_user_token.json`

## Command Format

```text
/codex 生成小红书文案
主题：Corporate Core
选题：极简白衬衫的10种穿法
同步：飞书表格
```

Short form:

```text
/xhs Corporate Core｜极简白衬衫的10种穿法
```

## Setup

1. Copy the env template:

```bash
cp work/feishu_bridge.env.example work/.env
```

2. Fill these values in `work/.env`:

```text
FEISHU_APP_ID=cli_...
FEISHU_APP_SECRET=...
FEISHU_VERIFICATION_TOKEN=...
OPENAI_API_KEY=...
```

`OPENAI_API_KEY` is optional. Without it, the bridge uses a local deterministic
template so the Feishu -> table workflow can still run.

3. Start the bridge:

```bash
node work/feishu_bridge_server.js
```

4. Expose the local service with HTTPS if you use Feishu webhook event
subscription:

```bash
ngrok http 8790
```

Then configure this URL in Feishu Event Subscription:

```text
https://<your-public-domain>/feishu/events
```

Local health check:

```text
http://127.0.0.1:8790/health
```

## Feishu App Configuration

Enable bot capability and add event subscription:

- Event: `im.message.receive_v1`
- Receive p2p messages: `im:message.p2p_msg`
- Receive group @ messages: `im:message.group_at_msg`
- Send bot messages: `im:message:send_as_bot` or equivalent send permission
- Bitable user scope is already handled by `work/feishu_user_token.json`

If Feishu reports URL verification, this server responds with the required
`challenge` payload at `/feishu/events`.

## Local Parser Test

Dry run, no real Feishu writes or replies:

```bash
FEISHU_BRIDGE_DRY_RUN=1 node work/feishu_bridge_server.js
```

In another terminal:

```bash
curl -sS -X POST http://127.0.0.1:8790/test/run \
  -H 'Content-Type: application/json' \
  --data '{"text":"/codex 生成小红书文案\n主题：Corporate Core\n选题：极简白衬衫的10种穿法\n同步：飞书表格"}'
```

Logs:

```text
work/feishu_bridge.log
```
