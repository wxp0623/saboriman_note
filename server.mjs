import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
const env = process.env,
  port = Number(env.PORT || 8080),
  origins = (env.PUBLIC_ORIGIN || "http://127.0.0.1:" + port)
    .split(",")
    .map((x) => x.trim());
const hashFile = env.LOGIN_HASH_FILE || "secrets/login_hash";
if (process.argv[2] === "healthcheck")
  process.exit(
    (await fetch("http://127.0.0.1:" + port + "/health")).ok ? 0 : 1,
  );
const hashLogin = (password) =>
  hash(password, {
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
    algorithm: 2,
  });
if (process.argv[2] === "hash-password") {
  if (hashFile === "secrets/login_hash" && !fs.existsSync("secrets"))
    fs.mkdirSync("secrets", { mode: 0o700 });
  if (!process.stdin.isTTY) throw Error("需要交互终端");
  const rl = createInterface({
    input: process.stdin,
    output: new Writable({
      write(c, e, done) {
        done();
      },
    }),
    terminal: true,
  });
  console.log("输入站点密码（至少 8 位，无回显）");
  const pw = await rl.question("");
  console.log("再次输入密码");
  if (Array.from(pw).length < 8 || pw !== (await rl.question("")))
    throw Error("密码太短或不一致");
  rl.close();
  fs.writeFileSync(
    process.argv[3] === "--output" ? process.argv[4] : hashFile,
    await hashLogin(pw),
    { flag: "wx", mode: 0o600 },
  );
  process.exit(0);
}
if (!env.NOTES_ROOT && !fs.existsSync("notes"))
  fs.mkdirSync("notes", { mode: 0o700 });
const {
  operate,
  check,
  recover,
  readShare,
  pluginSettings,
  loginSettings,
  readerSettings,
} = await import("./storage.mjs");
const secret = fs.readFileSync(hashFile, "utf8").trim();
check(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[\w+/]+\$[\w+/]+$/.test(secret));
const allowedOrigins = new Set(origins);
const lanHTTPOrigin = (url) =>
  env.ALLOW_LAN_HTTP === "true" &&
  url.protocol === "http:" &&
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+(?:\.\d+){1,2}$/.test(
    url.hostname,
  );
check(
  allowedOrigins.size === origins.length &&
    origins.every((candidate) => {
      let url;
      try {
        url = new URL(candidate);
      } catch {
        return false;
      }
      return (
        url.origin === candidate &&
        (url.protocol === "https:" ||
          lanHTTPOrigin(url) ||
          /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(candidate))
      );
    }),
  400,
  "请检查 PUBLIC_ORIGIN",
);
recover();
let loginHash = await loginSettings(secret);
let readers = new Map(await readerSettings(secret));
const readerOps = new Set([
  "tree",
  "read",
  "search",
  "unlock",
  "lock",
  "check",
  "touch",
  "logout",
]);
const { hosts, settings, initSettings, updateSettings, testUpload, sendImage } =
  await import("./images.mjs");
await initSettings(secret);
const { initAI, aiInfo, saveAI, prepareAI, generateAI, thread, moveThreads } =
  await import("./ai.mjs");
await initAI(secret);
const sessions = new Map(),
  attempts = new Map(),
  id = () => randomBytes(32).toString("hex");
function prune() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (s.until <= now) sessions.delete(k);
    for (const [t, g] of s.keys) if (g.until <= now) s.keys.delete(t);
  }
  for (const [k, a] of attempts) if (a.end <= now) attempts.delete(k);
}
setInterval(prune, 30000).unref();
let queue = Promise.resolve();
function serial(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}
async function api(req, res, op, q, file) {
  prune();
  const sid = req.headers.cookie?.match(/(?:^|; )note=([a-f0-9]{64})/)?.[1],
    s = sessions.get(sid),
    requestOrigin = req.headers.origin;
  const cookie = (value, extra = "") =>
    res.setHeader(
      "Set-Cookie",
      "note=" +
        value +
        "; HttpOnly; SameSite=Strict; Path=/" +
        (requestOrigin?.startsWith("https://") ? "; Secure" : "") +
        extra,
    );
  const info = (x) => ({
    csrfToken: x.csrf,
    role: x.role,
    username: x.username,
    upload: x.role === "admin" && settings().upload,
    privateUpload: x.role === "admin" && settings().privateUpload,
    expiresAt: x.until,
  });
  if (op === "session" && req.method === "GET") {
    check(s, 401);
    return info(s);
  }
  check(
    allowedOrigins.has(requestOrigin),
    403,
    "请检查 PUBLIC_ORIGIN（允许的地址：" + origins.join("、") + "）",
  );
  if (req.method === "PUT" && op === "files") op = "save";
  else check(req.method === "POST" && op !== "save", 405);
  if (op === "shared") {
    check(
      typeof q.id === "string" && /^[a-f0-9]{64}$/.test(q.id),
      404,
      "分享不存在或已取消",
    );
    const rate = "share:" + req.socket.remoteAddress + ":" + q.id;
    const attempt = attempts.get(rate) || {
      count: 0,
      end: Date.now() + 300000,
    };
    if (q.password !== undefined) {
      check(
        typeof q.password === "string" &&
          q.password.length > 0 &&
          q.password.length <= 1024,
      );
      if (attempt.count >= 5) {
        res.setHeader(
          "Retry-After",
          String(Math.ceil((attempt.end - Date.now()) / 1000)),
        );
        check(false, 429, "尝试过多，请稍后重试");
      }
    }
    try {
      const result = await readShare(q.id, q.password);
      if (!result.requiresPassword) attempts.delete(rate);
      return result;
    } catch (err) {
      if (err.status === 403) {
        attempt.count++;
        attempts.set(rate, attempt);
      }
      throw err;
    }
  }
  if (op !== "login") {
    check(s, 401, "请重新登录");
    check(s.csrf === req.headers["x-csrf-token"], 403);
    check(
      s.role === "admin" || readerOps.has(op),
      403,
      "参照模式仅允许查看文档",
    );
    // 后台同步不能延长空闲会话。
    if (op === "plugins") return pluginSettings(q.version);
    s.until = Math.min(s.end, Date.now() + 1800000);
  }
  const rate = req.socket.remoteAddress + op;
  if (["login", "unlock", "settings/password"].includes(op)) {
    const a = attempts.get(rate) || { count: 0, end: Date.now() + 300000 };
    if (a.count >= 5) {
      res.setHeader("Retry-After", "300");
      check(false, 429, "尝试过多，请稍后重试");
    }
    a.count++;
    attempts.set(rate, a);
    check(typeof q.password === "string" && q.password.length <= 1024);
  }
  if (op === "settings/password") {
    check(
      typeof q.next === "string" &&
        Array.from(q.next).length >= 8 &&
        q.next.length <= 1024,
      400,
      "新密码至少 8 位",
    );
    check(q.next !== q.password, 400, "新密码不能与当前密码相同");
    check(await verify(loginHash, q.password), 403, "当前密码错误");
    const next = await hashLogin(q.next);
    await loginSettings(secret, next);
    loginHash = next;
    for (const key of sessions.keys()) if (key !== sid) sessions.delete(key);
    attempts.delete(rate);
    return {};
  }
  if (op === "settings/readers") {
    const { action, username, password } = q;
    check(
      typeof username === "string" &&
        /^[\p{L}\p{N}_.-]{1,32}$/u.test(username) &&
        username.toLowerCase() !== "admin",
      400,
      "用户名限 1–32 个文字、数字、点、下划线或短横线，不能使用 admin",
    );
    check(["create", "reset", "delete"].includes(action));
    check(
      action === "create" ? !readers.has(username) : readers.has(username),
      409,
      "账号已变更或用户名重复，请重新打开设置",
    );
    const next = new Map(readers);
    if (action === "delete") next.delete(username);
    else {
      check(
        typeof password === "string" &&
          Array.from(password).length >= 8 &&
          password.length <= 1024,
        400,
        "密码至少 8 位",
      );
      next.set(username, await hashLogin(password));
    }
    await readerSettings(secret, [...next]);
    readers = next;
    for (const [key, session] of sessions)
      if (session.username === username) sessions.delete(key);
    return { readers: [...readers.keys()] };
  }
  if (op === "login") {
    const { username = "admin" } = q;
    const admin = username === "admin";
    const credential = admin ? loginHash : readers.get(username);
    const valid = await verify(credential ?? loginHash, q.password);
    check(credential && valid, 401, "用户名或密码错误");
    const key = id(),
      session = {
        username,
        role: admin ? "admin" : "reader",
        csrf: id(),
        keys: new Map(),
        until: Date.now() + 1800000,
        end: Date.now() + 43200000,
      };
    sessions.delete(sid);
    sessions.set(key, session);
    cookie(key);
    attempts.delete(rate);
    return info(session);
  }
  if (op === "logout") {
    sessions.delete(sid);
    cookie("", "; Max-Age=0");
    return {};
  }
  if (op === "plugins/save") {
    check(q.prefs !== undefined);
    return pluginSettings(q.version, q.prefs);
  }
  if (op === "ai/info") return aiInfo();
  if (op === "ai/save") return saveAI(q, secret);
  if (op === "ai/thread" || op === "ai/generate") {
    const token = req.headers["x-unlock-token"];
    if (op === "ai/generate" && q.action === "test") return prepareAI(q, s);
    const privateDoc = await operate("ai/scope", q, s, token);
    if (op === "ai/thread") {
      check(!privateDoc, 403, "加密文档不保存对话");
      return thread(q, secret);
    }
    return prepareAI(q, s, privateDoc ? token : undefined);
  }
  if (op === "settings")
    return { ...settings(), ai: aiInfo(), readers: [...readers.keys()] };
  if (op === "settings/save") return updateSettings(q, secret);
  if (op === "settings/test") {
    check(q.version === settings().version, 409, "设置已变更，请重新打开设置");
    check(
      q.confirm === true && settings().upload,
      400,
      "请先启用图床并配置令牌",
    );
    return {};
  }
  if (op === "lock") {
    for (const [k, g] of s.keys) if (g.path === q.path) s.keys.delete(k);
    return {};
  }
  const token = req.headers["x-unlock-token"];
  if (op === "check") {
    check(s.keys.has(token), 423);
    return {};
  }
  if (op === "touch") {
    const g = s.keys.get(token);
    check(g, 423);
    g.until = Math.min(g.end, Date.now() + 900000);
    return { until: g.until };
  }
  recover();
  const result = await operate(op, q, s, token, req.headers["if-match"]);
  if (["encrypt", "delete", "rename"].includes(op)) {
    await moveThreads(
      q.path,
      op === "rename" ? result.path : null,
      secret,
    ).catch(() => {
      result.historyWarning = true;
    });
  }
  if (op === "unlock") attempts.delete(rate);
  if (op === "images") {
    check(!result || (settings().privateUpload && q.confirm === "yes"), 403);
    return { image: file };
  }
  if (result.etag) res.setHeader("ETag", result.etag);
  return result;
}
// Vditor 4.0.1's internal looseJsonParse uses Function, blocked by our CSP.
// Patch only the pinned browser bundle in memory and fail closed on upgrades.
const bundlePath = "/vditor/dist/index.min.js";
const rawEditor = fs.readFileSync("node_modules" + bundlePath, "utf8");
const unsafeParser = `Function('"use strict";return ('.concat(e,")"))()`;
if (rawEditor.split(unsafeParser).length !== 2)
  throw Error("请检查当前 Vditor 版本的图表配置解析器");
// Use the packaged Graphviz worker directly. Blob workers are blocked by CSP.
const graphvizWorker =
  /try\{var n=new Blob\(\["importScripts\('[^{}]*vditorGraphVizScript.*?catch\(e\)\{console\.error\("graphviz error",e\)\}/;
if (!graphvizWorker.test(rawEditor))
  throw Error("请检查当前 Vditor 版本的 Graphviz 渲染接口");
const editorBundle = rawEditor
  .replace(graphvizWorker, "window.renderGraphviz(e,t);")
  .replace(unsafeParser, "JSON5.parse(e)")
  .replace(
    'e.innerHTML="echarts render error: <br>"',
    'e.textContent="ECharts 配置错误，请使用 JSON 或 JSON5："',
  );
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; manifest-src 'self'; worker-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-src https://www.youtube-nocookie.com/embed/; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' blob: data: " +
      hosts.map((h) => "https://" + h).join(" "),
  );
  try {
    const route = req.url.split("?")[0];
    if (route === "/health") return res.end("ok");
    if (route === "/export.js") {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      const origins = hosts.map((host) => "https://" + host);
      return res.end(
        "const imageHosts = " +
          JSON.stringify(origins) +
          ";\n" +
          fs.readFileSync("public/export.js", "utf8"),
      );
    }
    if (route === bundlePath) {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      return res.end(editorBundle);
    }
    if (route.startsWith("/api/v1/")) {
      res.setHeader("Content-Type", "application/json");
      const op = route.slice(8),
        chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        check(size <= (op === "images" ? 11 : 31) * 1048576, 413);
        chunks.push(chunk);
      }
      let q = {},
        file;
      try {
        const body = Buffer.concat(chunks);
        if (op === "images") {
          const form = await new Response(body, {
            headers: { "content-type": req.headers["content-type"] },
          }).formData();
          q = Object.fromEntries(form);
          file = q.file;
        } else if (size) q = JSON.parse(body);
        check(q && typeof q === "object");
      } catch {
        check(false);
      }
      let result = await serial(() => api(req, res, op, q, file));
      if (op === "ai/generate") {
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        if (res.destroyed) return;
        result = await generateAI(result, controller.signal);
      }
      if (op === "images") result = await sendImage(result.image);
      if (op === "settings/test") result = await testUpload();
      return res.end(JSON.stringify(result));
    }
    const assets = {
      "/manifest.webmanifest": "public/manifest.webmanifest",
      "/icon.svg": "public/icon.svg",
      "/icon-192.png": "public/icon-192.png",
      "/icon-512.png": "public/icon-512.png",
      "/sw.js": "public/sw.js",
      "/install.js": "public/install.js",
      "/print.css": "public/print.css",
      "/print.js": "public/print.js",
      "/": "public/index.html",
      "/share": "public/share.html",
      "/share.js": "public/share.js",
      "/render.js": "public/render.js",
      "/ai.js": "public/ai.js",
      "/app.js": "public/app.js",
      "/plugins.js": "public/plugins.js",
      "/style.css": "public/style.css",
      "/icons.js": "node_modules/lucide/dist/umd/lucide.min.js",
      "/clean.js": "node_modules/dompurify/dist/purify.min.js",
      "/json5.js": "node_modules/json5/dist/index.min.js",
    };
    const f = Object.hasOwn(assets, route)
      ? assets[route]
      : /^\/vditor\/dist\/[\w./-]+$/.test(route) && !route.includes("..")
        ? "node_modules" + route
        : null;
    check(f && fs.existsSync(f) && fs.statSync(f).isFile(), 404);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css",
        ".js": "text/javascript",
        ".webmanifest": "application/manifest+json",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
      }[path.extname(f)] || "application/octet-stream",
    );
    res.end(fs.readFileSync(f));
  } catch (e) {
    res.statusCode =
      e.status || { EEXIST: 409, ENOENT: 404, ENOSPC: 507 }[e.code] || 500;
    res.end(
      JSON.stringify({
        message: e.status ? e.message : "操作失败，请检查文件、空间和权限",
      }),
    );
  }
});
server.listen(port, env.BIND_HOST || "127.0.0.1");
process.on("SIGTERM", () => server.close());
