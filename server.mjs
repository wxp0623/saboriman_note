import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
const env = process.env,
  port = Number(env.PORT || 8080),
  origin = env.PUBLIC_ORIGIN || "http://127.0.0.1:" + port;
const hashFile = env.LOGIN_HASH_FILE || "secrets/login_hash";
if (process.argv[2] === "healthcheck")
  process.exit(
    (await fetch("http://127.0.0.1:" + port + "/health")).ok ? 0 : 1,
  );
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
    await hash(pw, {
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
      algorithm: 2,
    }),
    { flag: "wx", mode: 0o600 },
  );
  process.exit(0);
}
if (!env.NOTES_ROOT && !fs.existsSync("notes"))
  fs.mkdirSync("notes", { mode: 0o700 });
const { operate, check, recover, readShare } = await import("./storage.mjs");
const secret = fs.readFileSync(hashFile, "utf8").trim();
check(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[\w+/]+\$[\w+/]+$/.test(secret));
const secure = origin.startsWith("https://");
const publicURL = new URL(origin);
const lanHTTP =
  env.ALLOW_LAN_HTTP === "true" &&
  publicURL.protocol === "http:" &&
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+(?:\.\d+){1,2}$/.test(
    publicURL.hostname,
  );
check(
  publicURL.origin === origin &&
    (secure ||
      lanHTTP ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)),
);
recover();
const { hosts, upload, privateUpload, sendImage } =
  await import("./images.mjs");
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
    s = sessions.get(sid);
  const cookie = (value, extra = "") =>
    res.setHeader(
      "Set-Cookie",
      "note=" +
        value +
        "; HttpOnly; SameSite=Strict; Path=/" +
        (secure ? "; Secure" : "") +
        extra,
    );
  const info = (x) => ({
    csrfToken: x.csrf,
    upload: upload(),
    privateUpload,
    expiresAt: x.until,
  });
  if (op === "session" && req.method === "GET") {
    check(s, 401);
    return info(s);
  }
  check(req.headers.origin === origin, 403, "请检查 PUBLIC_ORIGIN");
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
    s.until = Math.min(s.end, Date.now() + 1800000);
  }
  const rate = req.socket.remoteAddress + op;
  if (["login", "unlock"].includes(op)) {
    const a = attempts.get(rate) || { count: 0, end: Date.now() + 300000 };
    if (a.count >= 5) {
      res.setHeader("Retry-After", "300");
      check(false, 429, "尝试过多，请稍后重试");
    }
    a.count++;
    attempts.set(rate, a);
    check(typeof q.password === "string" && q.password.length <= 1024);
  }
  if (op === "login") {
    check(await verify(secret, q.password), 401, "站点密码错误");
    const key = id(),
      session = {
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
  if (op === "unlock") attempts.delete(rate);
  if (op === "images") {
    check(!result || (privateUpload && q.confirm === "yes"), 403);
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
// Keep Vditor's own toolbar, converters, downloader and print iframe. The
// pinned 4.0.1 build needs a document name and the same diagram runtime as the editor.
function adaptExport(source) {
  const edits = [
    ['t.substr(0,10)+".md"', 'e.element.dataset.exportName+".md"'],
    ['t.substr(0,10)+".html"', 'e.element.dataset.exportName+".html"'],
  ];
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2)
      throw Error("请检查 Vditor 原生导出版本");
    source = source.replace(before, after);
  }
  const start = source.indexOf(
    "t.contentDocument.open()",
    source.indexOf("vditorExportIframe"),
  );
  const end = source.indexOf('}(t);break;case"html"', start);
  if (start < 0 || end < 0) throw Error("请检查 Vditor PDF 导出接口");
  const page =
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/vditor/dist/index.css">' +
    '<link rel="stylesheet" href="/print.css">' +
    '<script src="/clean.js"></script><script src="/json5.js"></script>' +
    '<script src="/vditor/dist/index.min.js"></script><script src="/render.js"></script>' +
    '<div id="preview"></div><script src="/print.js"></script>';
  return (
    source.slice(0, start) +
    "t.contentDocument.open(),t.contentWindow.printNote={content:a(e),title:e.element.dataset.exportName},t.contentDocument.write(" +
    JSON.stringify(page) +
    "),t.contentDocument.close()" +
    source.slice(end)
  );
}
const editorBundle = adaptExport(rawEditor)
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
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-src https://www.youtube-nocookie.com/embed/; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' blob: data: " +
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
      if (op === "images") result = await sendImage(result.image);
      return res.end(JSON.stringify(result));
    }
    const assets = {
      "/print.css": "public/print.css",
      "/print.js": "public/print.js",
      "/": "public/index.html",
      "/share": "public/share.html",
      "/share.js": "public/share.js",
      "/render.js": "public/render.js",
      "/app.js": "public/app.js",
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
