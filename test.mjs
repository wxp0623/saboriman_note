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
  password = randomUUID().slice(0, 8);
recover();
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test("拒绝不足八位的独立密码", async () => {
  await assert.rejects(
    operate("files", { parent: "", name: "短密码", password: "1234567" }, s),
    { status: 400 },
  );
});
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
    fs.writeFileSync(root + "/.upload", "test-token");
    const child = spawn(process.execPath, ["server.mjs"], {
      env: {
        ...process.env,
        PORT: 18943,
        PUBLIC_ORIGIN: url,
        PICHOST_IMAGE_HOSTS: "pichost.saboriman-note.com",
        PICHOST_UPLOAD_URL:
          "https://pichost.saboriman-note.com/api/images/upload",
        PICHOST_TOKEN_FILE: root + "/.upload",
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
      assert.equal(await page.title(), "saboriman");
      await page.fill("#password", password);
      await page.click("#signin .primary");
      await page.selectOption("#theme", "ocean");
      await page.reload();
      await page.waitForSelector("aside");
      const imageURL =
        "https://pichost.saboriman-note.com/2026/12/eeclPWmaSQsa.webp";
      if (!process.env.LIVE_IMAGE) {
        await page.route(imageURL, (route) =>
          route.fulfill({
            contentType: "image/png",
            body: Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
              "base64",
            ),
          }),
        );
      }
      const imageNote =
        "# 图片示例\n\n![cloudflare.png]\\(https\\://pichost.saboriman-note.com/2026/12/eeclPWmaSQsa.webp)\n\n![正常链接](" +
        imageURL +
        ")\n";
      fs.writeFileSync(root + "/图片.md", imageNote);
      await page.click("#refresh");
      await page.click('button[title="图片.md"]');
      await page.waitForSelector(".vditor-outline__content");
      await page.waitForFunction(() =>
        document
          .querySelector(".vditor-outline__content")
          .innerText.includes("图片示例"),
      );
      const checkImages = async (selector) =>
        page.waitForFunction((selector) => {
          const images = [...document.querySelectorAll(selector + " img")];
          return (
            images.length === 2 && images.every((img) => img.naturalWidth > 0)
          );
        }, selector);
      await checkImages(".vditor-ir");
      await page.click('[data-type="edit-mode"]');
      await page.click('[data-mode="sv"]');
      await checkImages(".vditor-preview");
      assert(await page.isVisible(".vditor-outline"));
      assert.equal(fs.readFileSync(root + "/图片.md", "utf8"), imageNote);
      fs.writeFileSync(
        root + "/图表.md",
        [
          "图表测试",
          "",
          "```graphviz",
          "digraph finite_state_machine {",
          "    rankdir=LR;",
          '    size="8,5"',
          "    node [shape = doublecircle]; S;",
          "    node [shape = point ]; qi",
          "",
          "    node [shape = circle];",
          "    qi -> S;",
          '    S  -> q1 [ label = "a" ];',
          '    S  -> S  [ label = "a" ];',
          '    q1 -> S  [ label = "a" ];',
          '    q1 -> q2 [ label = "ddb" ];',
          '    q2 -> q1 [ label = "b" ];',
          '    q2 -> q2 [ label = "b" ];',
          "}",
          "```",
          "",
          ">>> 引用测试",
          "",
          "```js",
          "const value = 1;",
          "```",
          "",
          "```python",
          "def hello():",
          "    return '你好'",
          "```",
          "",
          "```echarts",
          "{xAxis:{type:'category',data:['A','B']},yAxis:{},series:[{type:'bar',data:[1,2]}]}",
          "```",
          "",
          "```flowchart",
          "st=>start: 开始",
          "e=>end: 结束",
          "st->e",
          "```",
          "",
          "```mermaid",
          "gantt",
          "    title 项目进度",
          "    dateFormat YYYY-MM-DD",
          "    section 开发",
          "    测试 :a1, 2026-03-01, 3d",
          "```",
          "",
        ].join("\n"),
      );
      await page.click("#refresh");
      await page.click('button[title="图表.md"]');
      await page.setViewportSize({ width: 1920, height: 720 });
      async function checkScrollEdge(selector) {
        const scroll = page.locator(selector);
        const outline = await page.locator(".vditor-outline").boundingBox();
        const box = await scroll.boundingBox();
        assert.ok(Math.abs(box.x + box.width - outline.x) <= 1, selector);
        assert.ok(
          await scroll.evaluate((el) => el.scrollHeight > el.clientHeight),
        );
      }
      await page.waitForSelector(".language-flowchart svg");
      await page.waitForSelector(".vditor-ir .language-echarts canvas");
      await page.waitForSelector(".vditor-ir .language-mermaid svg .task");
      async function checkHighlight(mode) {
        const svg = page.locator(mode + " .language-graphviz svg");
        await svg.waitFor({ state: "visible" });
        assert.equal(await svg.locator("g.node").count(), 4);
        assert.equal(await svg.locator("g.edge").count(), 7);
        assert.equal(await svg.locator("g.node ellipse").count(), 5);
        assert.deepEqual(
          (await svg.locator("g.edge text").allTextContents()).sort(),
          ["a", "a", "a", "b", "b", "ddb"],
        );
        await page.waitForSelector(mode + " .language-js .hljs-keyword");
        await page.waitForSelector(mode + " .language-python .hljs-string");
      }
      await checkHighlight(".vditor-ir");
      await checkScrollEdge(".vditor-ir > pre.vditor-reset");
      await page.click('[data-type="edit-mode"]');
      await page.click('[data-mode="wysiwyg"]');
      await checkHighlight(".vditor-wysiwyg");
      await checkScrollEdge(".vditor-wysiwyg > pre.vditor-reset");
      await page.click('[data-type="edit-mode"]');
      await page.click('[data-mode="sv"]');
      await page.waitForSelector(".vditor-preview .language-flowchart svg");
      assert.equal(await page.inputValue("#theme"), "ocean");
      await page.waitForSelector(".vditor-preview .language-echarts canvas");
      await page.waitForSelector(".vditor-preview .language-mermaid svg .task");
      await checkHighlight(".vditor-preview");
      await checkScrollEdge(".vditor-preview");
      const copied = await page.evaluate(async () => {
        let text;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value) => {
              text = value;
            },
          },
        });
        document
          .querySelector(".vditor-preview .language-js")
          .parentElement.querySelector(".vditor-copy span")
          .click();
        delete navigator.clipboard;
        return text;
      });
      assert.equal(copied.trim(), "const value = 1;");
      for (const selector of ["blockquote", "pre > code.language-js"]) {
        const padding = await page
          .locator(".vditor-preview " + selector)
          .first()
          .evaluate((el) => getComputedStyle(el).padding);
        assert.equal(padding, "12px 16px");
      }
      assert.equal(
        await page
          .locator(".vditor-preview blockquote blockquote")
          .first()
          .evaluate((el) => getComputedStyle(el).paddingTop),
        "0px",
      );
      assert.deepEqual(
        await page.evaluate(
          () =>
            window.echarts
              .getInstanceByDom(
                document.querySelector(".vditor-preview .language-echarts"),
              )
              .getOption().series[0].data,
        ),
        [1, 2],
      );
      for (const [width, height, theme] of [
        [1280, 720, "pine"],
        [900, 600, "ocean"],
        [600, 780, "pine"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.selectOption("#theme", theme);
        await page.waitForFunction((dark) => {
          const code = document.querySelector(".vditor-preview .language-js");
          const keyword = code?.querySelector(".hljs-keyword");
          const style = document.querySelector("#vditorHljsStyle");
          return (
            keyword &&
            style?.sheet &&
            style.href.endsWith(
              dark ? "/github-dark.min.css" : "/github.min.css",
            ) &&
            getComputedStyle(keyword).color !== getComputedStyle(code).color
          );
        }, theme === "ocean");
        const source = await page.locator(".vditor-sv").boundingBox();
        const preview = await page.locator(".vditor-preview").boundingBox();
        assert.equal(source.y, preview.y);
        assert.equal(source.height, preview.height);
        const colors = await page.evaluate(() => [
          getComputedStyle(
            document.querySelector(
              ".vditor-preview .language-flowchart svg path[fill=none]",
            ),
          ).stroke,
          getComputedStyle(document.body).color,
        ]);
        assert.equal(colors[0], colors[1]);
        for (const kind of ["echarts", "mermaid", "flowchart"]) {
          const block = page
            .locator(".vditor-preview .language-" + kind)
            .first();
          assert.ok(
            await block.evaluate((el) => {
              const style = getComputedStyle(el);
              return (
                parseFloat(style.paddingLeft) < 12 &&
                parseFloat(style.borderRadius) !== 14
              );
            }),
            kind,
          );
        }
        await page.waitForFunction(() => {
          const el = document.querySelector(
            ".vditor-preview .language-echarts",
          );
          return (
            el &&
            Math.abs(
              window.echarts.getInstanceByDom(el)?.getWidth() -
                el.clientWidth +
                2 * parseFloat(getComputedStyle(el).paddingLeft),
            ) < 2
          );
        });
      }
      await page.setViewportSize({ width: 1280, height: 720 });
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
      await page.click('[data-type="preview"]');
      await page.waitForSelector(".vditor-preview .vditor-reset");
      const backgrounds = new Set();
      for (const theme of await page
        .locator("#theme option")
        .evaluateAll((options) => options.map((o) => o.value))) {
        await page.selectOption("#theme", theme);
        const colors = await page.evaluate(() =>
          [
            "body",
            ".vditor-ir .vditor-reset",
            ".vditor-preview .vditor-reset",
          ].map(
            (selector) =>
              getComputedStyle(document.querySelector(selector))
                .backgroundColor,
          ),
        );
        assert.equal(new Set(colors).size, 1, theme + " " + colors);
        backgrounds.add(colors[0]);
      }
      assert.equal(backgrounds.size, 8);
      await page.click('[data-type="preview"]');
      await page.waitForSelector(".vditor-outline");
      await page.click("#outline");
      await page.waitForSelector(".vditor-outline", { state: "hidden" });
      await page.click("#outline");
      await page.waitForSelector(".vditor-outline");
      let uploads = 0;
      await page.route("**/api/v1/images", async (route) => {
        uploads++;
        assert.match(
          route.request().postDataBuffer().toString(),
          /filename="paste.png"/,
        );
        await route.fulfill({
          json: {
            url: "https://pichost.saboriman-note.com/test" + uploads + ".webp",
          },
        });
      });
      await page.route(
        "https://pichost.saboriman-note.com/test*.webp",
        (route) => route.fulfill({ status: 204 }),
      );
      for (const [mode, type] of [
        ["ir", "paste"],
        ["sv", "drop"],
        ["wysiwyg", "paste"],
      ]) {
        if (mode !== "ir") {
          await page.click('[data-type="edit-mode"]');
          await page.click('[data-mode="' + mode + '"]');
        }
        const field = page
          .locator(
            mode === "sv"
              ? "textarea.vditor-sv"
              : ".vditor-" + mode + " [contenteditable=true]",
          )
          .first();
        await field.click();
        await page.keyboard.press("Control+End");
        await field.evaluate((field, type) => {
          const data = new DataTransfer();
          data.items.add(new File(["png"], "paste.png", { type: "image/png" }));
          field.dispatchEvent(
            type === "paste"
              ? new ClipboardEvent(type, {
                  clipboardData: data,
                  bubbles: true,
                  cancelable: true,
                })
              : new DragEvent(type, {
                  dataTransfer: data,
                  bubbles: true,
                  cancelable: true,
                }),
          );
        }, type);
        await page.waitForFunction(() =>
          document.querySelector("#toast").textContent.startsWith("已插入"),
        );
        await page.click("#save");
        await page.waitForFunction(
          () => document.querySelector("#status").textContent === "已保存",
        );
        const content = fs.readFileSync(root + "/测试.md", "utf8");
        assert.equal(
          content.match(
            /!\[paste\.png\]\(https:\/\/pichost\.saboriman-note\.com\/test\d\.webp\)/g,
          )?.length,
          uploads,
          mode + " " + content,
        );
      }
      assert.equal(uploads, 3);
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
    PICHOST_URL_POINTER: "/items/0/url",
    PICHOST_AUTH_SCHEME: "",
    PICHOST_AUTH_HEADER: "auth-token",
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
    assert.equal(options.headers["auth-token"], "test-token");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.get("file").type, "image/webp");
    return Response.json({ success: true, items: [{ url }] });
  });
  assert.equal(result.url, url);
  await assert.rejects(
    sendImage(file, async () =>
      Response.json({
        success: true,
        items: [{ url: "https://other.example.org/a" }],
      }),
    ),
    { status: 502 },
  );
  await assert.rejects(sendImage(new File(["<svg/>"], "a.png")), {
    status: 415,
  });
});
