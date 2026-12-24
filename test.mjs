import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { hash } from "@node-rs/argon2";
import { chromium } from "playwright-core";
const root = (process.env.NOTES_ROOT = fs.mkdtempSync("test-data-"));
const { operate, recover } = await import("./storage.mjs");
const s = { keys: new Map() },
  password = randomUUID();
recover();
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test("UTF-8、换行、冲突与路径检查", async () => {
  fs.writeFileSync(root + "/中文 A.md", "\ufeffabc\r\n");
  const q = { path: "中文 A.md" };
  const r = await operate("read", q, s);
  await operate("save", { ...q, content: "新\n" }, s, null, r.etag);
  assert.equal(fs.readFileSync(root + "/" + q.path, "utf8"), "\ufeff新\r\n");
  await assert.rejects(
    operate("save", { ...q, content: "覆盖" }, s, null, r.etag),
    { status: 412 },
  );
  for (const path of ["../a.md", "/x", "a//x", ".vditor-internal", "a\\b"])
    await assert.rejects(operate("tree", { path }, s));
});
test("转换、错密、子目录和加密保存", async () => {
  const path = "财务";
  await operate("folders", { parent: "", name: path }, s);
  await operate("folders", { parent: path, name: "空" }, s);
  await operate("files", { parent: path, name: "一月" }, s);
  fs.writeFileSync(root + "/" + path + "/image.png", "x");
  await assert.rejects(operate("encrypt/inspect", { path }, s));
  fs.unlinkSync(root + "/" + path + "/image.png");
  const { digest } = await operate("encrypt/inspect", { path }, s);
  await operate("encrypt", { path, digest, password }, s);
  assert(!fs.existsSync(root + "/" + path));
  await assert.rejects(operate("unlock", { path, password: "wrong" }, s), {
    status: 403,
  });
  const { token, etag } = await operate("unlock", { path, password }, s);
  assert.equal((await operate("tree", { path }, s, token)).items.length, 2);
  const file = await operate(
    "files",
    { parent: path + "/空", name: "二月" },
    s,
    token,
    etag,
  );
  await operate(
    "save",
    { path: file.path, content: "secret note" },
    s,
    token,
    file.etag,
  );
  assert.equal((await operate("read", file, s, token)).content, "secret note");
  assert(
    !fs.readFileSync(root + "/" + path + ".tar.age").includes("secret note"),
  );
  await assert.rejects(operate("read", file, { keys: new Map() }, token), {
    status: 423,
  });
});
test(
  "浏览器登录、新建、保存和退出",
  { skip: !process.env.CHROME },
  async () => {
    const file = root + "/.hash";
    fs.writeFileSync(
      file,
      await hash(password, {
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 1,
        algorithm: 2,
      }),
    );
    const url = "http://127.0.0.1:18943";
    const child = spawn(process.execPath, ["server.mjs"], {
      env: {
        ...process.env,
        PORT: 18943,
        PUBLIC_ORIGIN: url,
        LOGIN_HASH_FILE: file,
      },
      stdio: "inherit",
    });
    let browser;
    try {
      for (let i = 0; i < 50; i++) {
        try {
          if ((await fetch(url + "/health")).ok) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(
        (
          await fetch(url + "/api/v1/tree", {
            method: "POST",
            headers: { Origin: url },
          })
        ).status,
        401,
      );
      browser = await chromium.launch({ executablePath: process.env.CHROME });
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      page.on("pageerror", (e) => console.log(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") console.log(m.text().slice(0, 180));
      });
      await page.goto(url);
      await page.fill("#password", password);
      await page.click("#signin .primary");
      await page.click("aside .new");
      await page.fill("[name=name]", "测试");
      await page.click("#modal .primary");
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.insertText("hello markdown");
      await page.waitForTimeout(2400);
      assert.match(
        fs.readFileSync(root + "/测试.md", "utf8"),
        /hello markdown/,
      );
      await page.click("#outline");
      await page.waitForSelector(".vditor-outline");
      await page.click("aside .new");
      await page.fill("[name=name]", "日记");
      await page.check("[name=encrypt]");
      await page.fill("[name=password]", password);
      await page.fill("[name=repeat]", password);
      await page.click("#modal .primary");
      await page.click('button[title="日记.md"]');
      await page.fill("dialog [name=password]", password);
      await page.click("#modal .primary");
      await page.waitForSelector("#lock");
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.insertText("private text");
      await page.waitForTimeout(250);
      page.on("dialog", (d) => d.accept());
      await page.click("#lock");
      await page.waitForSelector("#lock", { state: "hidden" });
      assert(!fs.readFileSync(root + "/日记.md.age").includes("private text"));
      await page.click('button[title="日记.md"]');
      await page.fill("dialog [name=password]", password);
      await page.click("#modal .primary");
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      assert.match(await page.innerText(".vditor-ir"), /private text/);
      await page.click("#logout");
      await page.waitForSelector("#login");
    } finally {
      await browser?.close();
      child.kill();
    }
  },
);
test("PicHost 转码、凭据和返回域名校验", async () => {
  const key = root + "/.token";
  fs.writeFileSync(key, "test-token");
  Object.assign(process.env, {
    PICHOST_TOKEN_FILE: key,
    PICHOST_UPLOAD_URL: "https://upload.example.org/upload",
    PICHOST_IMAGE_HOSTS: "img.example.org",
    PICHOST_FILE_FIELD: "file",
    PICHOST_URL_POINTER: "/url",
    PICHOST_AUTH_SCHEME: "Bearer",
    PICHOST_AUTH_HEADER: "Authorization",
  });
  const { sendImage } = await import("./images.mjs");
  const { default: sharp } = await import("sharp");
  const png = await sharp({
    create: { width: 2, height: 3, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const file = new File([png], "a.png");
  const url = "https://img.example.org/abc.webp";
  const result = await sendImage(file, async (target, options) => {
    assert.equal(target.hostname, "upload.example.org");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.get("file").type, "image/webp");
    return Response.json({ url });
  });
  assert.equal(result.url, url);
  await assert.rejects(
    sendImage(file, async () =>
      Response.json({ url: "https://other.example.org/a" }),
    ),
    { status: 502 },
  );
  await assert.rejects(sendImage(new File(["<svg/>"], "a.png")), {
    status: 415,
  });
});
