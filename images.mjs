import fs from "node:fs";
import sharp from "sharp";
import { check, uploadSettings } from "./storage.mjs";
import { randomUUID } from "node:crypto";
const env = process.env;
export { hosts, sendImage };
const hosts = (env.PICHOST_IMAGE_HOSTS || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
check(hosts.every((h) => /^[a-z0-9.-]+$/.test(h)));
let config = {
  enabled: true,
  privateUpload: env.ALLOW_PRIVATE_UPLOAD === "true",
  tags: ["note"],
  quality: 90,
  token: "",
  version: randomUUID(),
};
const endpoint = env.PICHOST_UPLOAD_URL || "";
let unreadable = false;
export async function initSettings(secret) {
  try {
    const stored = await uploadSettings(secret);
    if (stored) {
      config = stored;
      if (stored.endpoint !== endpoint) {
        config = { ...config, enabled: false, token: "" };
        unreadable = true;
      }
    }
  } catch {
    config.enabled = false;
    unreadable = true;
  }
}
function readToken() {
  if (!endpoint || !hosts.length) return "";
  if (config.token) return config.token;
  try {
    return fs.readFileSync(env.PICHOST_TOKEN_FILE, "utf8").trim();
  } catch {
    return "";
  }
}
export function settings() {
  const { token, ...visible } = config;
  const available = Boolean(readToken());
  return {
    ...visible,
    endpoint,
    unreadable,
    upload: config.enabled && available,
    source: token ? "site" : available ? "file" : "none",
  };
}
export async function updateSettings(q, secret) {
  check(q.version === config.version, 409, "设置已变更，请重新打开设置");
  const { enabled, privateUpload, quality, tags } = q;
  check(
    typeof enabled === "boolean" &&
      typeof privateUpload === "boolean" &&
      Number.isInteger(quality) &&
      quality >= 40 &&
      quality <= 100,
    400,
    "请检查上传开关和图片质量",
  );
  check(
    Array.isArray(tags) &&
      tags.length <= 10 &&
      tags.every(
        (t) =>
          typeof t === "string" &&
          t.trim() === t &&
          t.length > 0 &&
          t.length <= 32 &&
          !/[\p{Cc}]/u.test(t),
      ),
    400,
    "最多 10 个标签，每个标签最多 32 个字符",
  );
  check(
    typeof q.token === "string" &&
      /^[!-~]{0,2048}$/.test(q.token) &&
      typeof q.useFile === "boolean",
    400,
    "请填写纯 API 令牌，不带空格或前缀",
  );
  const token = q.useFile ? "" : q.token || config.token;
  const next = {
    enabled,
    privateUpload,
    quality,
    tags: [...new Set(tags)],
    token,
    endpoint,
    version: randomUUID(),
  };
  await uploadSettings(secret, next);
  config = next;
  unreadable = false;
  return settings();
}
export async function testUpload() {
  const bytes = await sharp({
    create: { width: 16, height: 16, channels: 3, background: "#26634f" },
  })
    .png()
    .toBuffer();
  return sendImage(
    new File([bytes], "note-upload-test.png", { type: "image/png" }),
  );
}
async function sendImage(file, request = fetch) {
  const current = config;
  check(current.enabled, 403, "图片上传已关闭");
  const apiKey = readToken();
  check(apiKey, 503, "尚未配置图床上传令牌");
  check(
    file instanceof File && file.size <= 10485760,
    413,
    "图片无效或超过 10 MiB",
  );
  const data = Buffer.from(await file.arrayBuffer()),
    img = sharp(data, { limitInputPixels: 25000000 });
  let bytes;
  try {
    const m = await img.metadata();
    check(
      ["png", "jpeg", "webp"].includes(m.format) &&
        !(m.pages > 1) &&
        !(m.format === "png" && data.includes(Buffer.from("acTL"))),
    );
    bytes = await img.rotate().webp({ quality: current.quality }).toBuffer();
  } catch {
    check(false, 415, "请使用静态 PNG、JPEG 或 WebP");
  }
  const form = new FormData();
  form.set("tagNames", JSON.stringify(current.tags));
  form.set(
    env.PICHOST_FILE_FIELD || "file",
    new Blob([bytes], { type: "image/webp" }),
    (file.name
      .replace(/\.[^.]*$/, "")
      .replace(/[^\w.-]/g, "_")
      .slice(0, 100) || "note") + ".webp",
  );
  try {
    const url = new URL(env.PICHOST_UPLOAD_URL);
    check(url.protocol === "https:");
    const response = await request(url, {
      method: "POST",
      redirect: "error",
      body: form,
      headers: {
        [env.PICHOST_AUTH_HEADER || "Authorization"]: (
          (env.PICHOST_AUTH_SCHEME ?? "Bearer") +
          " " +
          apiKey
        ).trim(),
      },
      signal: AbortSignal.timeout(20000),
    });
    if ([401, 403].includes(response.status))
      check(
        false,
        502,
        "PicHost 拒绝授权（" + response.status + "），请在设置中检查 API 令牌",
      );
    check(response.ok);
    let buf = Buffer.alloc(0);
    for await (const c of response.body) {
      buf = Buffer.concat([buf, c]);
      check(buf.length <= 65536);
    }
    const obj = JSON.parse(buf);
    check(obj.success !== false);
    const result = new URL(
      (env.PICHOST_URL_POINTER || "/url")
        .split("/")
        .slice(1)
        .reduce(
          (v, k) => v[k.replaceAll("~1", "/").replaceAll("~0", "~")],
          obj,
        ),
    );
    check(
      result.protocol === "https:" &&
        hosts.includes(result.host) &&
        !result.username &&
        !result.password,
    );
    return { url: result.href };
  } catch (err) {
    if (err.status === 502) throw err;
    if (err.name === "TimeoutError")
      check(false, 504, "图床响应超时，图片可能已上传");
    check(false, 502, "图床未返回有效链接，图片可能已上传");
  }
}
