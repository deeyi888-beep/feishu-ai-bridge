const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

loadDotEnv(path.resolve("work/.env"));

const config = {
  port: Number(process.env.PORT || process.env.FEISHU_BRIDGE_PORT || 8790),
  host: process.env.HOST || "0.0.0.0",
  appId: process.env.FEISHU_APP_ID,
  appSecret: process.env.FEISHU_APP_SECRET,
  verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || "",
  appToken: process.env.FEISHU_APP_TOKEN || "MGE0w9Uh9iSv9HkxAEycEscdn2e",
  tableId: process.env.FEISHU_TABLE_ID || "tblZPWavy3yObYd7",
  tokenPath: path.resolve(
    process.env.FEISHU_USER_TOKEN_PATH || "work/feishu_user_token.json",
  ),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiModel: process.env.OPENAI_MODEL || "gpt-5.5",
  oauthScope: process.env.FEISHU_OAUTH_SCOPE || "bitable:app offline_access",
  dryRun: process.env.FEISHU_BRIDGE_DRY_RUN === "1",
};

const statePath = path.resolve("work/feishu_bridge_state.json");
const oauthStatePath = path.resolve("work/feishu_bridge_oauth_state.json");
const logPath = path.resolve("work/feishu_bridge.log");
const seenEventIds = new Set();

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function appendLog(entry) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${JSON.stringify({
    at: new Date().toISOString(),
    ...entry,
  })}\n`);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON body: ${error.message}`);
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json };
}

function jsonResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function htmlResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
}

function textResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

function escapeHtml(value) {
  return String(value).replace(
    /[<>&"]/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
      })[char],
  );
}

function getRequestOrigin(req) {
  if (process.env.FEISHU_PUBLIC_BASE_URL) {
    return process.env.FEISHU_PUBLIC_BASE_URL.replace(/\/$/, "");
  }

  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "http";
  return `${proto}://${host}`;
}

function validateEventToken(payload) {
  if (!config.verificationToken) return true;
  const token = payload?.token || payload?.header?.token;
  return token === config.verificationToken;
}

function isUrlVerification(payload) {
  return payload?.type === "url_verification" && payload?.challenge;
}

function parseMessageText(event) {
  const rawContent = event?.message?.content;
  if (!rawContent) return "";

  let content;
  try {
    content = JSON.parse(rawContent);
  } catch {
    content = { text: rawContent };
  }

  const text =
    content.text ||
    content.content ||
    content.title ||
    JSON.stringify(content, null, 2);

  return String(text)
    .replace(/<at\b[^>]*>.*?<\/at>/g, "")
    .replace(/<at\b[^>]*\/>/g, "")
    .trim();
}

function parseCommand(text) {
  const normalized = text.replace(/\r/g, "").trim();
  if (!/^\/(codex|xhs)\b/i.test(normalized)) {
    return { ok: false, reason: "not_codex_command" };
  }

  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const commandLine = lines[0];
  const commandText = commandLine.replace(/^\/(codex|xhs)\s*/i, "").trim();
  const values = {};
  for (const line of lines.slice(1)) {
    const match = line.match(/^([^:：]+)\s*[:：]\s*(.+)$/);
    if (!match) continue;
    values[match[1].trim()] = match[2].trim();
  }

  if (/^\/xhs\b/i.test(commandLine) && commandText && !values["选题"]) {
    const [style, topic] = commandText.split(/[｜|]/).map((part) => part?.trim());
    values["主题"] = values["主题"] || style || "Corporate Core";
    values["选题"] = values["选题"] || topic || commandText;
  }

  const style = values["主题"] || values["风格"] || "Corporate Core";
  const topic =
    values["选题"] ||
    values["标题"] ||
    values["题目"] ||
    commandText.replace(/^生成小红书文案\s*/i, "").trim();

  return {
    ok: Boolean(topic),
    reason: topic ? undefined : "missing_topic",
    commandText,
    style,
    topic,
    sync: /飞书|表格|同步/i.test(values["同步"] || normalized),
  };
}

function fallbackCopy({ style, topic }) {
  const title = `${style}｜${topic}`;
  const body = `🤍 开篇
${style} 的核心不是用力时髦，而是让基础单品变得干净、利落、有分寸。${topic} 这个选题适合从“质感、场景、细节”三个角度展开，既有职场精英感，也保留小红书读者喜欢的可复制性。

👔 穿法一：通勤利落感
用白衬衫搭配高腰西装裤，把下摆半塞进裤腰，配细皮带和尖头鞋。整体线条越清楚，越有 Corporate Core 的冷静气场。

🖤 穿法二：会议室气场
外搭灰色西装或羊毛马甲，配窄框腕表和小号皮包。颜色控制在黑、白、灰之间，少一点装饰，多一点质感。

☕ 穿法三：周五松弛感
白衬衫搭配直筒牛仔裤和乐福鞋，袖口挽到小臂，领口自然解开一颗。它不刻意休闲，但会显得很会穿。

✨ 穿法四：下班约会感
换成黑色半裙或醋酸长裙，配细金项链和低跟凉鞋。白衬衫的干净感会把整套造型衬得更高级。

👜 细节心法
真正决定质感的是领型、面料、纽扣、袖口和熨烫状态。越基础的单品，越要经得起近看。

🏷️ #CorporateCore #职场穿搭 #白衬衫穿搭 #极简穿搭 #通勤穿搭 #高级感穿搭 #老钱风 #QuietLuxury #精英感穿搭 #质感穿搭`;
  return { title, body, source: "fallback_template" };
}

function extractOpenAIText(responseJson) {
  if (responseJson.output_text) return responseJson.output_text;
  const parts = [];
  for (const item of responseJson.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === "string") parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

async function generateCopy(command) {
  if (!config.openaiApiKey) return fallbackCopy(command);

  const instructions = [
    "你是小红书穿搭内容专家。",
    "风格固定为 Corporate Core / Quiet Luxury / 职场精英风。",
    "请输出 JSON，不要 Markdown 代码块。",
    "JSON 字段必须是 title 和 body。",
    "body 需要有 Emoji 分段正文，并包含 10 个热门标签。",
  ].join("\n");

  const input = `主题风格：${command.style}
选题：${command.topic}
要求：精致标题、带 Emoji 的分段正文、10 个热门标签。`;

  const response = await requestJson("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${config.openaiApiKey}`,
    },
    body: JSON.stringify({
      model: config.openaiModel,
      reasoning: { effort: "low" },
      instructions,
      input,
    }),
  });

  if (response.json.error || response.status >= 400) {
    throw new Error(
      `OpenAI generation failed: ${response.status} ${JSON.stringify(response.json)}`,
    );
  }

  const text = extractOpenAIText(response.json);
  const parsed = JSON.parse(text);
  if (!parsed.title || !parsed.body) {
    throw new Error(`OpenAI response missing title/body: ${text.slice(0, 200)}`);
  }

  return { title: parsed.title, body: parsed.body, source: "openai_responses" };
}

async function getTenantAccessToken() {
  if (!config.appId || !config.appSecret) {
    throw new Error("Missing FEISHU_APP_ID or FEISHU_APP_SECRET");
  }

  const response = await requestJson(
    "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        app_id: config.appId,
        app_secret: config.appSecret,
      }),
    },
  );

  if (response.json.code !== 0) {
    throw new Error(
      `tenant_access_token failed: ${response.json.code} ${response.json.msg}`,
    );
  }

  return response.json.tenant_access_token;
}

function saveOAuthState(state, redirectUri) {
  fs.mkdirSync(path.dirname(oauthStatePath), { recursive: true });
  fs.writeFileSync(
    oauthStatePath,
    JSON.stringify(
      {
        state,
        redirect_uri: redirectUri,
        created_at: Date.now(),
      },
      null,
      2,
    ),
  );
}

function loadOAuthState() {
  if (!fs.existsSync(oauthStatePath)) return null;
  return JSON.parse(fs.readFileSync(oauthStatePath, "utf8"));
}

function buildAuthorizeUrl(req) {
  if (!config.appId) throw new Error("Missing FEISHU_APP_ID");

  const redirectUri =
    process.env.FEISHU_OAUTH_REDIRECT_URI ||
    `${getRequestOrigin(req)}/oauth/feishu/callback`;
  const state = crypto.randomBytes(16).toString("hex");
  saveOAuthState(state, redirectUri);

  const params = [
    ["client_id", config.appId],
    ["redirect_uri", redirectUri],
    ["response_type", "code"],
    ["scope", config.oauthScope],
    ["state", state],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");

  return {
    state,
    redirectUri,
    scope: config.oauthScope,
    url: `https://accounts.feishu.cn/open-apis/authen/v1/authorize?${params}`,
  };
}

async function exchangeCodeForUserToken({ code, state }) {
  if (!config.appId || !config.appSecret) {
    throw new Error("Missing FEISHU_APP_ID or FEISHU_APP_SECRET");
  }

  const savedState = loadOAuthState();
  if (!savedState?.state || savedState.state !== state) {
    throw new Error("OAuth state mismatch. Please restart authorization.");
  }

  const response = await requestJson(
    "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: config.appId,
        client_secret: config.appSecret,
        code,
        redirect_uri: savedState.redirect_uri,
        scope: config.oauthScope,
      }),
    },
  );

  if (response.json.code !== 0) {
    throw new Error(
      `OAuth token exchange failed: ${response.json.code} ${
        response.json.msg || response.json.error_description
      }`,
    );
  }

  if (
    config.oauthScope.split(/\s+/).includes("offline_access") &&
    !response.json.refresh_token
  ) {
    throw new Error("offline_access requested but Feishu returned no refresh_token");
  }

  const token = {
    access_token: response.json.access_token,
    refresh_token: response.json.refresh_token,
    expires_at: Date.now() + (response.json.expires_in || 0) * 1000,
    refresh_expires_at:
      Date.now() + (response.json.refresh_token_expires_in || 0) * 1000,
    scope: config.oauthScope,
    app_token: config.appToken,
    table_id: config.tableId,
    obtained_at: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(config.tokenPath), { recursive: true });
  fs.writeFileSync(config.tokenPath, JSON.stringify(token, null, 2));
  return token;
}

async function refreshUserToken(savedToken) {
  if (!config.appId || !config.appSecret) {
    throw new Error("Missing FEISHU_APP_ID or FEISHU_APP_SECRET for refresh");
  }

  const response = await requestJson(
    "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        client_id: config.appId,
        client_secret: config.appSecret,
        refresh_token: savedToken.refresh_token,
        scope: savedToken.scope || "bitable:app offline_access",
      }),
    },
  );

  if (response.json.code !== 0) {
    throw new Error(
      `refresh user token failed: ${response.json.code} ${
        response.json.msg || response.json.error_description
      }`,
    );
  }

  const nextToken = {
    ...savedToken,
    access_token: response.json.access_token,
    refresh_token: response.json.refresh_token,
    expires_at: Date.now() + (response.json.expires_in || 0) * 1000,
    refresh_expires_at:
      Date.now() + (response.json.refresh_token_expires_in || 0) * 1000,
    refreshed_at: new Date().toISOString(),
  };
  fs.writeFileSync(config.tokenPath, JSON.stringify(nextToken, null, 2));
  return nextToken;
}

async function getValidUserAccessToken() {
  if (!fs.existsSync(config.tokenPath)) {
    throw new Error(`Missing user token file: ${config.tokenPath}`);
  }

  const savedToken = JSON.parse(fs.readFileSync(config.tokenPath, "utf8"));
  const refreshSkewMs = 10 * 60 * 1000;
  if (
    savedToken.access_token &&
    Date.now() < Number(savedToken.expires_at || 0) - refreshSkewMs
  ) {
    return savedToken.access_token;
  }

  if (!savedToken.refresh_token) {
    throw new Error("Saved user token has no refresh_token");
  }

  const refreshed = await refreshUserToken(savedToken);
  return refreshed.access_token;
}

async function createBitableRecord(copy) {
  if (config.dryRun) {
    return { record_id: `dry_${crypto.randomBytes(4).toString("hex")}` };
  }

  const accessToken = await getValidUserAccessToken();
  const response = await requestJson(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${config.appToken}/tables/${config.tableId}/records`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        fields: {
          "选题灵感": copy.title,
          "文案正文": copy.body,
        },
      }),
    },
  );

  if (response.json.code !== 0) {
    throw new Error(
      `bitable create failed: ${response.json.code} ${response.json.msg}`,
    );
  }

  return response.json.data.record;
}

async function sendBotText(chatId, text) {
  if (!chatId) return null;
  if (config.dryRun) {
    appendLog({ type: "dry_bot_reply", chat_id: chatId, text });
    return null;
  }

  const tenantAccessToken = await getTenantAccessToken();
  const response = await requestJson(
    "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${tenantAccessToken}`,
      },
      body: JSON.stringify({
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text }),
      }),
    },
  );

  if (response.json.code !== 0) {
    throw new Error(`bot reply failed: ${response.json.code} ${response.json.msg}`);
  }
  return response.json.data;
}

async function processCodexCommand({ text, chatId, eventId }) {
  const command = parseCommand(text);
  if (!command.ok) {
    appendLog({ type: "ignored_command", event_id: eventId, reason: command.reason });
    return;
  }

  appendLog({ type: "command_received", event_id: eventId, command });

  try {
    await sendBotText(chatId, `收到，开始生成：${command.topic}`);
  } catch (error) {
    appendLog({ type: "bot_ack_failed", event_id: eventId, error: error.message });
  }

  try {
    const copy = await generateCopy(command);
    const record = command.sync
      ? await createBitableRecord(copy)
      : { record_id: "sync_skipped" };

    const reply = command.sync
      ? `✅ 穿搭灵感已存入表格\n选题：${copy.title}\nrecord_id：${record.record_id}`
      : `✅ 文案已生成\n\n${copy.title}\n\n${copy.body}`;

    try {
      await sendBotText(chatId, reply);
    } catch (error) {
      appendLog({
        type: "bot_done_reply_failed",
        event_id: eventId,
        error: error.message,
      });
    }
    appendLog({
      type: "command_done",
      event_id: eventId,
      title: copy.title,
      record_id: record.record_id,
      source: copy.source,
    });
  } catch (error) {
    appendLog({ type: "command_failed", event_id: eventId, error: error.message });
    try {
      await sendBotText(chatId, `❌ 执行失败：${error.message}`);
    } catch (replyError) {
      appendLog({
        type: "bot_error_reply_failed",
        event_id: eventId,
        error: replyError.message,
      });
    }
  }
}

function extractEvent(payload) {
  const eventType = payload?.header?.event_type || payload?.event?.type;
  const eventId = payload?.header?.event_id || payload?.uuid || crypto.randomUUID();
  return { eventType, eventId, event: payload?.event || {} };
}

async function handleFeishuEvent(payload) {
  if (!validateEventToken(payload)) {
    appendLog({ type: "invalid_verification_token" });
    return;
  }

  const { eventType, eventId, event } = extractEvent(payload);
  if (seenEventIds.has(eventId)) return;
  seenEventIds.add(eventId);

  if (eventType !== "im.message.receive_v1") {
    appendLog({ type: "ignored_event", event_id: eventId, event_type: eventType });
    return;
  }

  const text = parseMessageText(event);
  const chatId = event?.message?.chat_id;
  await processCodexCommand({ text, chatId, eventId });
}

async function handleHttp(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${config.port}`);

  if (req.method === "GET" && url.pathname === "/health") {
    let tokenSummary = { exists: false };
    if (fs.existsSync(config.tokenPath)) {
      const token = JSON.parse(fs.readFileSync(config.tokenPath, "utf8"));
      tokenSummary = {
        exists: true,
        has_refresh_token: Boolean(token.refresh_token),
        access_token_expired: Date.now() >= Number(token.expires_at || 0),
        refresh_token_expired:
          Date.now() >= Number(token.refresh_expires_at || 0),
        scope: token.scope,
      };
    }

    jsonResponse(res, 200, {
      ok: true,
      dry_run: config.dryRun,
      has_user_token_file: fs.existsSync(config.tokenPath),
      user_token: tokenSummary,
      has_openai_api_key: Boolean(config.openaiApiKey),
      app_token: config.appToken,
      table_id: config.tableId,
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/oauth/feishu/start") {
    const authorize = buildAuthorizeUrl(req);
    htmlResponse(
      res,
      200,
      `<html><body><h2>Feishu OAuth</h2><p>Scope: <code>${escapeHtml(
        authorize.scope,
      )}</code></p><p>Redirect URI: <code>${escapeHtml(
        authorize.redirectUri,
      )}</code></p><p><a href="${escapeHtml(
        authorize.url,
      )}">Authorize with Feishu</a></p></body></html>`,
    );
    return;
  }

  if (req.method === "GET" && url.pathname === "/oauth/feishu/callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code) {
      htmlResponse(res, 400, "<h2>Missing OAuth code</h2>");
      return;
    }

    const token = await exchangeCodeForUserToken({ code, state });
    htmlResponse(
      res,
      200,
      `<html><body><h2>Feishu OAuth Complete</h2><p>Token saved.</p><pre>${escapeHtml(
        JSON.stringify(
          {
            has_access_token: Boolean(token.access_token),
            has_refresh_token: Boolean(token.refresh_token),
            scope: token.scope,
            app_token: token.app_token,
            table_id: token.table_id,
            expires_at: new Date(token.expires_at).toISOString(),
            refresh_expires_at: new Date(token.refresh_expires_at).toISOString(),
          },
          null,
          2,
        ),
      )}</pre></body></html>`,
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/test/run") {
    const body = await readJsonBody(req);
    await processCodexCommand({
      text: body.text || "",
      chatId: body.chat_id || "",
      eventId: `test_${Date.now()}`,
    });
    jsonResponse(res, 200, { ok: true });
    return;
  }

  if (req.method !== "POST" || url.pathname !== "/feishu/events") {
    textResponse(res, 404, "Not found");
    return;
  }

  const payload = await readJsonBody(req);
  if (isUrlVerification(payload)) {
    if (!validateEventToken(payload)) {
      jsonResponse(res, 403, { error: "invalid verification token" });
      return;
    }
    jsonResponse(res, 200, { challenge: payload.challenge });
    return;
  }

  jsonResponse(res, 200, { code: 0 });
  setImmediate(() => {
    handleFeishuEvent(payload).catch((error) => {
      appendLog({ type: "event_handler_failed", error: error.message });
    });
  });
}

fs.mkdirSync(path.dirname(statePath), { recursive: true });
fs.writeFileSync(
  statePath,
  JSON.stringify(
    {
      started_at: new Date().toISOString(),
      port: config.port,
      host: config.host,
      event_url: `http://${config.host}:${config.port}/feishu/events`,
      health_url: `http://${config.host}:${config.port}/health`,
      dry_run: config.dryRun,
    },
    null,
    2,
  ),
);

const server = http.createServer((req, res) => {
  handleHttp(req, res).catch((error) => {
    appendLog({ type: "http_failed", error: error.message });
    jsonResponse(res, 500, { ok: false, error: error.message });
  });
});

server.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify(
      {
        ok: true,
        listening: `http://${config.host}:${config.port}`,
        event_url: `http://${config.host}:${config.port}/feishu/events`,
        health_url: `http://${config.host}:${config.port}/health`,
        dry_run: config.dryRun,
        has_openai_api_key: Boolean(config.openaiApiKey),
      },
      null,
      2,
    ),
  );
});
