const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const config = {
  appId: process.env.FEISHU_APP_ID,
  appSecret: process.env.FEISHU_APP_SECRET,
  appToken: process.env.FEISHU_APP_TOKEN || "MGE0w9Uh9iSv9HkxAEycEscdn2e",
  tableId: process.env.FEISHU_TABLE_ID || "tblZPWavy3yObYd7",
  port: Number(process.env.FEISHU_OAUTH_PORT || 8787),
  scope: process.env.FEISHU_SCOPE || "bitable:app offline_access",
};

if (!config.appId || !config.appSecret) {
  throw new Error("Missing FEISHU_APP_ID or FEISHU_APP_SECRET");
}

const redirectUri =
  process.env.FEISHU_REDIRECT_URI ||
  `http://127.0.0.1:${config.port}/oauth/feishu/callback`;
const state = crypto.randomBytes(16).toString("hex");
const tokenPath = path.resolve("work/feishu_user_token.json");
const resultPath = path.resolve("work/feishu_oauth_result.json");

const title = "Corporate Core｜极简白衬衫的100种穿法";
const body = `🤍 开篇
Corporate Core 的白衬衫，不是普通基础款，而是职场精英衣橱里最稳定的气场底牌。它干净、克制、利落，能从会议室穿到晚餐，也能在不同场景里切换出 100 种高级感。

👔 公式一：白衬衫 + 西装裤
最经典，也最不容易出错。选择微宽松白衬衫，搭配高腰直筒西装裤，把下摆半塞进裤腰，配细皮带和尖头鞋，整个人会显得清醒又有分寸。

🖤 公式二：白衬衫 + 黑色铅笔裙
适合需要气场的工作日。衬衫领口解开一颗，袖口挽到小臂，搭配低跟鞋和小号通勤包，精致但不咄咄逼人。

🌫️ 公式三：白衬衫 + 灰色套装
灰白配色自带冷静感，很适合 Corporate Core。外搭薄西装或马甲，保留干净线条，比用力的时髦更耐看。

☕ 公式四：白衬衫 + 牛仔裤
周五或差旅日可以这样穿。选硬挺一点的直筒牛仔裤，配乐福鞋和极简腕表，既放松又不失专业度。

✨ 细节加分
白衬衫最怕廉价感，所以重点看领型、纽扣、袖口和面料。高支棉、府绸、真丝混纺都很适合；配饰控制在细金项链、珍珠耳钉、皮质腰带、腕表之间，越少越显贵。

👜 穿搭心法
所谓 100 种穿法，不是把造型堆满，而是用一件白衬衫搭配不同下装、外套和配饰，让它在通勤、会面、出差、约会里都成立。真正的职场精英风，是低调但始终在线。

🏷️ #CorporateCore #职场穿搭 #白衬衫穿搭 #极简穿搭 #通勤穿搭 #高级感穿搭 #老钱风 #QuietLuxury #精英感穿搭 #质感穿搭`;

fs.mkdirSync(path.dirname(tokenPath), { recursive: true });

async function requestJson(url, options) {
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

async function exchangeCodeForToken(code, gotState) {
  if (gotState !== state) {
    throw new Error(`state mismatch: expected ${state}, got ${gotState}`);
  }

  const token = await requestJson(
    "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: config.appId,
        client_secret: config.appSecret,
        code,
        redirect_uri: redirectUri,
        scope: config.scope,
      }),
    },
  );

  if (token.json.code !== 0) {
    return {
      ok: false,
      stage: "exchange_code",
      http_status: token.status,
      code: token.json.code,
      msg: token.json.msg || token.json.error_description,
      response: token.json,
    };
  }

  const savedToken = {
    access_token: token.json.access_token,
    refresh_token: token.json.refresh_token,
    expires_at: Date.now() + (token.json.expires_in || 0) * 1000,
    refresh_expires_at:
      Date.now() + (token.json.refresh_token_expires_in || 0) * 1000,
    scope: config.scope,
    app_token: config.appToken,
    table_id: config.tableId,
    obtained_at: new Date().toISOString(),
  };

  if (config.scope.split(/\s+/).includes("offline_access") && !savedToken.refresh_token) {
    return {
      ok: false,
      stage: "exchange_code",
      code: "missing_refresh_token",
      msg:
        "offline_access was requested, but Feishu did not return refresh_token.",
      token_saved: false,
    };
  }

  fs.writeFileSync(tokenPath, JSON.stringify(savedToken, null, 2));
  return savedToken;
}

async function refreshUserAccessToken(savedToken) {
  const token = await requestJson(
    "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        client_id: config.appId,
        client_secret: config.appSecret,
        refresh_token: savedToken.refresh_token,
        scope: config.scope,
      }),
    },
  );

  if (token.json.code !== 0) {
    return {
      ok: false,
      stage: "refresh_token",
      http_status: token.status,
      code: token.json.code,
      msg: token.json.msg || token.json.error_description,
      response: token.json,
    };
  }

  const refreshedToken = {
    access_token: token.json.access_token,
    refresh_token: token.json.refresh_token,
    expires_at: Date.now() + (token.json.expires_in || 0) * 1000,
    refresh_expires_at:
      Date.now() + (token.json.refresh_token_expires_in || 0) * 1000,
    scope: config.scope,
    app_token: config.appToken,
    table_id: config.tableId,
    obtained_at: savedToken.obtained_at,
    refreshed_at: new Date().toISOString(),
  };

  fs.writeFileSync(tokenPath, JSON.stringify(refreshedToken, null, 2));
  return refreshedToken;
}

async function getValidUserAccessToken() {
  if (!fs.existsSync(tokenPath)) {
    return null;
  }

  const savedToken = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
  const refreshSkewMs = 10 * 60 * 1000;
  if (
    savedToken.access_token &&
    savedToken.scope === config.scope &&
    Date.now() < savedToken.expires_at - refreshSkewMs
  ) {
    return savedToken.access_token;
  }

  if (!savedToken.refresh_token) {
    return null;
  }

  const refreshed = await refreshUserAccessToken(savedToken);
  if (refreshed.ok === false) {
    fs.writeFileSync(resultPath, JSON.stringify(refreshed, null, 2));
    return null;
  }

  return refreshed.access_token;
}

async function createRecord(accessToken, tokenMeta) {
  const create = await requestJson(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${config.appToken}/tables/${config.tableId}/records`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        fields: {
          "选题灵感": title,
          "文案正文": body,
        },
      }),
    },
  );

  if (create.json.code !== 0) {
    return {
      ok: false,
      stage: "create_record",
      http_status: create.status,
      code: create.json.code,
      msg: create.json.msg,
      error: create.json.error,
      token_saved: true,
      token_path: tokenPath,
      has_refresh_token: Boolean(tokenMeta?.refresh_token),
    };
  }

  return {
    ok: true,
    stage: "create_record",
    record_id: create.json.data?.record?.record_id,
    token_saved: true,
    token_path: tokenPath,
    has_refresh_token: Boolean(tokenMeta?.refresh_token),
    title,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, redirectUri);
  if (url.pathname !== "/oauth/feishu/callback") {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const code = url.searchParams.get("code");
  const gotState = url.searchParams.get("state");
  if (!code) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`Missing code. Query: ${url.search}`);
    return;
  }

  const result = await exchangeCodeForToken(code, gotState)
    .then((token) =>
      token.ok === false ? token : createRecord(token.access_token, token),
    )
    .catch((error) => ({ ok: false, stage: "callback", error: error.message }));

  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));

  res.writeHead(result.ok ? 200 : 500, {
    "Content-Type": "text/html; charset=utf-8",
  });
  res.end(
    `<html><body><h2>${result.ok ? "Feishu sync complete" : "Feishu sync failed"}</h2><pre>${JSON.stringify(result, null, 2)
      .replace(/[<>&]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char])}</pre></body></html>`,
  );

  setTimeout(() => server.close(() => process.exit(result.ok ? 0 : 2)), 1200);
});

server.listen(config.port, "127.0.0.1", () => {
  const params = [
    ["client_id", config.appId],
    ["redirect_uri", redirectUri],
    ["response_type", "code"],
    ["scope", config.scope],
    ["state", state],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  const authUrl = `https://accounts.feishu.cn/open-apis/authen/v1/authorize?${params}`;
  console.log(
    JSON.stringify(
      {
        listening: true,
        redirect_uri: redirectUri,
        scope: config.scope,
        state,
        auth_url: authUrl,
        note:
          "Open auth_url in your browser. If Feishu reports redirect_uri mismatch, add redirect_uri to the app redirect URL allowlist and reopen auth_url.",
      },
      null,
      2,
    ),
  );
});
