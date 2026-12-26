import { createHmac, randomUUID } from "node:crypto";
import { check } from "./storage.mjs";

export const providers = ["pichost", "oss", "imgbb", "cloudinary"];
export function profileFor(provider, q, old = {}) {
  const secret = q.clearKey ? "" : q.token || old.secret || "";
  if (q.clearKey) return {};
  const { account = "", bucket = "", region = "", cloud = "" } = q;
  for (const value of [account, bucket, region, cloud])
    check(typeof value === "string");
  if (provider === "oss") {
    check(
      /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) &&
        /^[a-z]{2}(-[a-z0-9]+){1,4}$/.test(region) &&
        region.length < 48 &&
        /^[A-Za-z0-9]{3,128}$/.test(account),
      400,
      "请检查 Bucket、地域及 AccessKey ID",
    );
    check(
      q.token ||
        (account === old.account &&
          region === old.region &&
          bucket === old.bucket),
      400,
      "更换 OSS 配置时请重新填写密钥",
    );
    return { account, bucket, region, secret };
  }
  if (provider === "cloudinary") {
    check(
      /^[a-zA-Z0-9_-]{1,100}$/.test(cloud) && /^\d{3,64}$/.test(account),
      400,
      "请检查 Cloud Name 和 API Key",
    );
    check(
      q.token || (account === old.account && cloud === old.cloud),
      400,
      "更换账号时请重新填写密钥",
    );
    return { cloud, account, secret };
  }
  return { secret };
}
export function imageHost(provider, p) {
  if (provider === "oss")
    return p.bucket + ".oss-" + p.region + ".aliyuncs.com";
  return provider === "imgbb" ? "i.ibb.co" : "res.cloudinary.com";
}
function ossPolicy(form, p, key) {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = stamp.slice(0, 8);
  const fields = {
    key,
    "Content-Type": "image/webp",
    "x-oss-date": stamp,
    "x-oss-signature-version": "OSS4-HMAC-SHA256",
    "x-oss-credential": [
      p.account,
      date,
      p.region,
      "oss",
      "aliyun_v4_request",
    ].join("/"),
  };
  const conditions = [{ bucket: p.bucket }];
  for (const [name, value] of Object.entries(fields)) {
    conditions.push({ [name]: value });
    form.set(name, value);
  }
  const policy = Buffer.from(
    JSON.stringify({
      expiration: new Date(+now + 300000).toISOString(),
      conditions,
    }),
  ).toString("base64");
  const sign = (key, data) => createHmac("sha256", key).update(data).digest();
  const signingKey = [date, p.region, "oss", "aliyun_v4_request"].reduce(
    sign,
    "aliyun_v4" + p.secret,
  );
  form.set("policy", policy);
  form.set("x-oss-signature", sign(signingKey, policy).toString("hex"));
}
export function prepareProvider(name, p, form, tags) {
  const host = imageHost(name, p);
  if (name === "oss") {
    const url = "https://" + host + "/";
    const key = "note/" + randomUUID() + ".webp";
    ossPolicy(form, p, key);
    return { url, host, field: "file", direct: url + key };
  }
  if (name === "imgbb") {
    form.set("key", p.secret);
    return {
      url: "https://api.imgbb.com/1/upload",
      host,
      field: "image",
      pointer: "/data/url",
    };
  }
  if (tags.length) form.set("tags", tags.join(","));
  const authorization =
    "Basic " + Buffer.from(p.account + ":" + p.secret).toString("base64");
  return {
    url: "https://api.cloudinary.com/v1_1/" + p.cloud + "/image/upload",
    host,
    field: "file",
    pointer: "/secure_url",
    headers: { Authorization: authorization },
  };
}
