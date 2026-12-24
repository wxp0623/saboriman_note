import fs from "node:fs";
import sharp from "sharp";
import { check } from "./storage.mjs";
const env = process.env;
export { hosts, upload, privateUpload, sendImage };
const hosts = (env.PICHOST_IMAGE_HOSTS || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
check(hosts.every((h) => /^[a-z0-9.-]+$/.test(h)));
const upload = !!(
    env.PICHOST_UPLOAD_URL &&
    env.PICHOST_TOKEN_FILE &&
    hosts.length
  ),
  privateUpload = env.ALLOW_PRIVATE_UPLOAD === "true";
const apiKey = upload
  ? fs.readFileSync(env.PICHOST_TOKEN_FILE, "utf8").trim()
  : "";
async function sendImage(file, request = fetch) {
  check(
    upload && file instanceof File && file.size <= 10485760,
    413,
    "上传未配置或图片过大",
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
    bytes = await img.rotate().webp({ quality: 90 }).toBuffer();
  } catch {
    check(false, 415, "请使用静态 PNG、JPEG 或 WebP");
  }
  const form = new FormData();
  form.set(
    env.PICHOST_FILE_FIELD || "file",
    new Blob([bytes], { type: "image/webp" }),
    "note.webp",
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
  } catch {
    check(false, 502, "图床未返回有效链接，图片可能已上传");
  }
}
