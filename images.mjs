import {
  providers,
  profileFor,
  prepareProvider,
  imageHost,
} from "./providers.mjs";
import sharp from "sharp";
import { check, uploadSettings } from "./storage.mjs";
import { randomUUID } from "node:crypto";
export { hosts, sendImage };
const hosts = [];
const defaults = {
  endpoint: "",
  hosts: [],
  header: "auth-token",
  scheme: "",
  field: "image",
  pointer: "/items/0/url",
};
function picSettings(input) {
  check(input && typeof input === "object", 400, "请检查 PicHost 设置");
  const { endpoint, hosts, header, scheme, field, pointer } = {
    ...defaults,
    ...input,
  };
  const hostname = (v) =>
    typeof v === "string" &&
    v.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v) &&
    !v.endsWith(".localhost");
  check(
    typeof endpoint === "string" && endpoint.length <= 2048,
    400,
    "请检查上传地址",
  );
  let url;
  if (endpoint) {
    try {
      url = new URL(endpoint);
    } catch {}
    check(
      url?.protocol === "https:" &&
        hostname(url.hostname) &&
        !url.username &&
        !url.password &&
        !url.hash &&
        !url.search,
      400,
      "请填写 HTTPS 上传地址，不含账号、查询参数或片段",
    );
  }
  check(
    Array.isArray(hosts) && hosts.length <= 32 && hosts.every(hostname),
    400,
    "图片域名请填写主机名，使用逗号分隔",
  );
  check(
    typeof header === "string" &&
      /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(header) &&
      !/^(host|content-.*|transfer-encoding|connection|cookie|proxy-.*|origin|referer|forwarded|x-forwarded-.*)$/i.test(
        header,
      ),
    400,
    "请检查认证请求头",
  );
  check(
    typeof scheme === "string" && /^[a-zA-Z0-9._-]{0,64}$/.test(scheme),
    400,
    "请检查令牌前缀",
  );
  check(
    typeof field === "string" &&
      /^[a-zA-Z0-9_.-]{1,64}$/.test(field) &&
      field !== "tagNames",
    400,
    "请检查文件字段",
  );
  check(
    typeof pointer === "string" &&
      /^\/[^\s]{1,255}$/.test(pointer) &&
      !/~(?![01])/.test(pointer),
    400,
    "请填写以 / 开头的 JSON 路径",
  );
  return {
    endpoint: url?.href || "",
    hosts: hosts.length ? [...new Set(hosts)] : url ? [url.hostname] : [],
    header,
    scheme,
    field,
    pointer,
  };
}
let config = {
  provider: "pichost",
  profiles: {},
  history: [],
  enabled: true,
  privateUpload: false,
  pic: defaults,
  tags: ["note"],
  quality: 90,
  token: "",
  version: randomUUID(),
};

let unreadable = false;
export async function initSettings(secret) {
  try {
    const stored = await uploadSettings(secret);
    if (stored) {
      // 旧版本只在加密配置中保留上传地址和网站令牌。
      const { endpoint, pic, ...other } = stored;
      config = {
        ...config,
        ...other,
        pic: picSettings(pic ?? { endpoint: endpoint || "" }),
      };
      for (const host of config.pic.hosts) allowHost(host);
      for (const host of config.history) allowHost(host);
      for (const [name, p] of Object.entries(config.profiles))
        if (p.secret) allowHost(imageHost(name, p));
    }
  } catch {
    config.enabled = false;
    unreadable = true;
  }
}
function allowHost(host) {
  if (/^[a-z0-9.-]+$/.test(host) && !hosts.includes(host)) hosts.push(host);
}
function readToken() {
  if (config.provider !== "pichost")
    return config.profiles[config.provider]?.secret || "";
  return config.pic.endpoint && config.pic.hosts.length ? config.token : "";
}
export function settings() {
  const { token, profiles, ...visible } = config;
  const masked = Object.fromEntries(
    Object.entries(profiles).map(([k, { secret, ...fields }]) => [
      k,
      { ...fields, saved: !!secret },
    ]),
  );
  const available = Boolean(readToken());
  return {
    ...visible,
    profiles: masked,
    imageOrigins: hosts.map((h) => "https://" + h),
    unreadable,
    upload: config.enabled && available,
    source: token ? "site" : "none",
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
    typeof q.token === "string" && /^[!-~]{0,2048}$/.test(q.token),
    400,
    "请填写纯 API 令牌，不带空格或前缀",
  );
  const provider = q.provider ?? "pichost";
  check(providers.includes(provider));
  const profiles = { ...config.profiles };
  if (provider !== "pichost") {
    profiles[provider] = profileFor(provider, q, profiles[provider]);
    check(
      !enabled || profiles[provider].secret,
      400,
      "请填写所选图床的密钥，清除密钥前请关闭上传",
    );
  }
  let { pic, token } = config;
  if (provider === "pichost") {
    pic = picSettings(q.pic);
    token = q.clearKey ? "" : q.token || token;
    check(
      !token || q.token || pic.endpoint === config.pic.endpoint,
      400,
      "更换上传地址时请重新填写 API 令牌",
    );
    check(
      !enabled || (pic.endpoint && token),
      400,
      "请填写上传地址和 API 令牌，清除令牌前请关闭上传",
    );
  }
  const history = [
    ...new Set([...config.history, ...config.pic.hosts, ...pic.hosts]),
  ];
  if (provider !== "pichost" && profiles[provider].secret) {
    const host = imageHost(provider, profiles[provider]);
    if (!history.includes(host)) history.push(host);
  }
  check(history.length <= 32, 400, "已达到历史图床域名数量上限");
  const next = {
    provider,
    profiles,
    history,
    enabled,
    privateUpload,
    quality,
    tags: [...new Set(tags)],
    token,
    pic,
    version: randomUUID(),
  };
  await uploadSettings(secret, next);
  config = next;
  for (const host of history) allowHost(host);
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
  const { provider, profiles } = current;
  const target =
    provider === "pichost"
      ? {
          url: current.pic.endpoint,
          field: current.pic.field,
          pointer: current.pic.pointer,
          headers: {
            [current.pic.header]: (current.pic.scheme + " " + apiKey).trim(),
          },
        }
      : prepareProvider(provider, profiles[provider], form, current.tags);
  if (provider === "pichost")
    form.set("tagNames", JSON.stringify(current.tags));
  form.set(
    target.field,
    new Blob([bytes], { type: "image/webp" }),
    (file.name
      .replace(/\.[^.]*$/, "")
      .replace(/[^\w.-]/g, "_")
      .slice(0, 100) || "note") + ".webp",
  );
  try {
    const url = new URL(target.url);
    check(url.protocol === "https:");
    const response = await request(url, {
      method: "POST",
      redirect: "error",
      body: form,
      headers: target.headers,
      signal: AbortSignal.timeout(20000),
    });
    if ([401, 403].includes(response.status))
      check(
        false,
        502,
        provider +
          " 拒绝授权（" +
          response.status +
          "），请在设置中检查 API 令牌",
      );
    check(
      response.ok,
      502,
      provider + " 上传失败（" + response.status + "），请检查图床配置",
    );
    if (target.direct) {
      await response.body?.cancel();
      return { url: target.direct };
    }
    let buf = Buffer.alloc(0);
    for await (const c of response.body) {
      buf = Buffer.concat([buf, c]);
      check(buf.length <= 65536);
    }
    const obj = JSON.parse(buf);
    check(obj.success !== false);
    const result = new URL(
      target.pointer
        .split("/")
        .slice(1)
        .reduce(
          (v, k) => v[k.replaceAll("~1", "/").replaceAll("~0", "~")],
          obj,
        ),
    );
    check(
      result.protocol === "https:" &&
        (target.host
          ? target.host === result.host
          : current.pic.hosts.includes(result.host)) &&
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
