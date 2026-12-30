import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { hash } from "@node-rs/argon2";
import { chromium } from "playwright-core";
const root = (process.env.NOTES_ROOT = fs.mkdtempSync("test-data-"));
const { operate, recover, readShare } = await import("./storage.mjs");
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
test("删除校验目录变化、隐藏文件和分享撤销", async () => {
  await assert.rejects(operate("delete/inspect", { path: "" }, s));
  const folder = { path: "删除测试" };
  fs.mkdirSync(root + "/删除测试/子目录", { recursive: true });
  const path = "删除测试/子目录/文档.md";
  fs.writeFileSync(root + "/" + path, "test");
  const { etag } = await operate("read", { path }, s);
  const share = await operate(
    "share/create",
    { path, previous: null },
    s,
    null,
    etag,
  );
  const first = await operate("delete/inspect", folder, s);
  assert.equal(first.count, 3);
  fs.writeFileSync(root + "/" + path, "changed");
  await assert.rejects(
    operate("delete", { ...folder, digest: first.digest }, s),
    { status: 412 },
  );
  fs.writeFileSync(root + "/删除测试/.hidden", "keep");
  await assert.rejects(operate("delete/inspect", folder, s), { status: 409 });
  fs.unlinkSync(root + "/删除测试/.hidden");
  const info = await operate("delete/inspect", folder, s);
  await operate("delete", { ...folder, ...info }, s);
  assert(!fs.existsSync(root + "/删除测试"));
  await assert.rejects(readShare(share.id), { status: 404 });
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
  const latest = await operate("read", file, s, token);
  const req = { path: file.path, previous: null };
  for (const op of ["share/status", "share/create", "share/revoke"])
    await assert.rejects(
      operate(op, { ...req, password: randomUUID() }, s, token, latest.etag),
      { status: 403 },
    );
  await assert.rejects(operate("delete/inspect", { path }, s), { status: 423 });
  const sub = { path: path + "/空" };
  const inspected = await operate("delete/inspect", sub, s, token);
  assert.equal(inspected.count, 2);
  await operate("delete", { ...sub, ...inspected }, s, token);
  assert.equal(
    (await operate("read", { path: path + "/一月.md" }, s, token)).content,
    "",
  );
  const whole = await operate("delete/inspect", { path }, s, token);
  assert.equal(whole.count, 2);
  await operate("delete", { path, ...whole }, s, token);
  assert(!fs.existsSync(root + "/" + path + ".tar.age"));
  assert(!s.keys.has(token));
});
test("重命名保留分享、阻止覆盖和跨目录操作", async () => {
  const path = "旧目录/旧文档.md";
  fs.mkdirSync(root + "/旧目录");
  fs.writeFileSync(root + "/" + path, "正文");
  fs.writeFileSync(root + "/旧目录/已有.md", "保留");
  const req = { path, dir: false, encrypted: false };
  const { etag } = await operate("read", req, s);
  const { id } = await operate(
    "share/create",
    { path, previous: null },
    s,
    null,
    etag,
  );
  for (const name of [
    "已有.md",
    "../逃逸.md",
    "子目录/新.md",
    "无效.txt",
    ".隐藏.md",
  ])
    await assert.rejects(operate("rename", { ...req, name }, s));
  assert.equal(fs.readFileSync(root + "/旧目录/已有.md", "utf8"), "保留");
  await operate("rename", { ...req, name: "新文档.markdown" }, s);
  await operate(
    "rename",
    { path: "旧目录", name: "新目录", dir: true, encrypted: false },
    s,
  );
  assert.deepEqual(await readShare(id), {
    name: "新文档.markdown",
    content: "正文",
  });
  assert.equal(
    (await operate("share/status", { path: "新目录/新文档.markdown" }, s)).id,
    id,
  );
});
test("重命名加密目录和内部项目", async () => {
  await operate("folders", { parent: "", name: "私密", password }, s);
  const { token, etag } = await operate(
    "unlock",
    { path: "私密", password },
    s,
  );
  const sub = await operate(
    "folders",
    { parent: "私密", name: "子目录" },
    s,
    token,
    etag,
  );
  const file = await operate(
    "files",
    { parent: sub.path, name: "笔记.md" },
    s,
    token,
    sub.etag,
  );
  const rename = { dir: true, encrypted: true, path: sub.path, name: "归档" };
  await assert.rejects(operate("rename", rename, s, token, sub.etag), {
    status: 412,
  });
  const moved = await operate("rename", rename, s, token, file.etag);
  await operate(
    "rename",
    { ...rename, path: "私密", name: "保险箱" },
    s,
    token,
    moved.etag,
  );
  const note = await operate(
    "rename",
    {
      path: "保险箱/归档/笔记.md",
      parent: "保险箱",
      name: "记录.md",
      dir: false,
      encrypted: true,
    },
    s,
    token,
    moved.etag,
  );
  assert.equal((await operate("read", note, s, token)).content, "");
});
test("普通分享同步更新，加密后原链接失效", async () => {
  const path = "公开.md";
  fs.writeFileSync(root + "/" + path, "first");
  const { etag } = await operate("read", { path }, s);
  const { id } = await operate(
    "share/create",
    { path, previous: null },
    s,
    null,
    etag,
  );
  fs.writeFileSync(root + "/" + path, "second");
  assert.equal((await readShare(id)).content, "second");
  const { digest } = await operate("encrypt/inspect", { path }, s);
  await operate("encrypt", { path, password, digest }, s);
  await assert.rejects(readShare(id), { status: 404 });
});
test("多个来源地址分别通过校验并按访问协议设置 Cookie", async () => {
  const dir = fs.mkdtempSync("test-origin-"),
    file = dir + "/.hash",
    port = 18944,
    url = "http://127.0.0.1:" + port,
    lan = "http://192.168.50.10:8080",
    remote = "https://notes.example.test";
  fs.writeFileSync(
    file,
    await hash(password, {
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
      algorithm: 2,
    }),
  );
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      PORT: String(port),
      PUBLIC_ORIGIN: remote + "," + lan,
      ALLOW_LAN_HTTP: "true",
      LOGIN_HASH_FILE: file,
      NOTES_ROOT: dir,
    },
    stdio: "inherit",
  });
  try {
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(url + "/health")).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const login = (origin) =>
      fetch(url + "/api/v1/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
    const viaRemote = await login(remote);
    assert.equal(viaRemote.status, 200);
    assert.match(viaRemote.headers.get("set-cookie"), /; Secure/);
    const viaLAN = await login(lan);
    assert.equal(viaLAN.status, 200);
    assert.doesNotMatch(viaLAN.headers.get("set-cookie"), /; Secure/);
    assert.equal((await login("http://192.168.50.11:8080")).status, 403);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
      for (let i = 1; i <= 7; i++)
        fs.writeFileSync(root + "/标签" + i + ".md", "内容" + i);
      await page.goto(url);
      assert.equal(await page.title(), "saboriman");
      const cdp = await page.context().newCDPSession(page);
      const manifest = await cdp.send("Page.getAppManifest");
      assert.equal(JSON.parse(manifest.data).display, "standalone");
      assert.deepEqual(manifest.errors, []);
      await page.waitForFunction(
        async () => !!(await navigator.serviceWorker.getRegistration())?.active,
      );
      const installability = await cdp.send("Page.getInstallabilityErrors");
      assert.deepEqual(installability.installabilityErrors, []);
      await cdp.detach();
      await page.evaluate(() =>
        localStorage.setItem(
          "saboriman.plugins.v1",
          JSON.stringify({ rows: 4 }),
        ),
      );
      await page.fill("#password", password);
      await page.click("#signin .primary");
      const tabNames = page.locator("#documents button:first-child");
      const openTab = async (i) => {
        await page.click('nav [title="标签' + i + '.md"]');
        await page.waitForSelector(
          '#documents [aria-current][title="标签' + i + '.md"]',
        );
        await page.waitForSelector("#opening", { state: "hidden" });
      };
      await openTab(1);
      const togglePin = async (i, title) => {
        await page.click('#documents [title="标签' + i + '.md"]', {
          button: "right",
        });
        assert.equal(await page.innerText("#tab-actions button"), title);
        await page.click("#tab-actions button");
      };
      await togglePin(1, "固定");
      for (let i = 2; i <= 6; i++) await openTab(i);
      assert.deepEqual(
        await tabNames.allTextContents(),
        [1, 6, 5, 4, 3].map((i) => "标签" + i + ".md"),
      );
      await page.click('#documents [title="标签4.md"]');
      await page.waitForSelector('#documents [aria-current][title="标签4.md"]');
      await page.waitForSelector("#opening", { state: "hidden" });
      assert.deepEqual(
        await tabNames.allTextContents(),
        [1, 4, 6, 5, 3].map((i) => "标签" + i + ".md"),
      );
      for (const i of [4, 6, 5, 3]) await togglePin(i, "固定");
      await page.click('nav [title="标签7.md"]');
      await page.waitForSelector('#toast:has-text("均已固定")');
      assert.equal(await tabNames.count(), 5);
      await togglePin(3, "取消固定");
      await openTab(7);
      await page.click('#documents [aria-label="关闭 标签7.md"]');
      await page.waitForSelector('#documents [aria-current][title="标签4.md"]');
      assert.equal(await tabNames.count(), 4);
      await page.reload();
      await page.click("#settings");
      await page.waitForSelector("#preferences");
      await page.click('[data-panel="plugin-panel"]');
      assert.equal(
        await page.locator('#plugin-panel [role="switch"]').count(),
        7,
      );
      assert.equal(await page.locator("#plugin-panel details").count(), 7);
      await page.click("#config-templates summary");
      await page.fill(".template-entry input", "未保存的修改");
      await page.mouse.click(4, 4);
      await page.waitForSelector("#preferences", { state: "hidden" });
      await page.click("#settings");
      await page.click('[data-panel="plugin-panel"]');
      await page.click("#config-templates summary");
      assert.equal(await page.inputValue(".template-entry input"), "会议记录");
      await page.click('#config-templates button:has-text("新增模板")');
      assert.equal(await page.locator(".template-entry").count(), 1);
      await page.fill(".template-entry input", "测试周报");
      await page
        .locator(".template-entry textarea")
        .last()
        .fill("## 周报 {{weekday}}\n\n本周进展");
      await page.selectOption("#template-picker", "0");
      assert.equal(await page.inputValue(".template-entry input"), "会议记录");
      await page.selectOption("#template-picker", { label: "测试周报" });
      assert.equal(
        await page.inputValue(".template-entry textarea"),
        "## 周报 {{weekday}}\n\n本周进展",
      );
      await page.click("#config-templates summary");
      await page.click("#config-table summary");
      assert.equal(await page.inputValue("#plugin-rows"), "4");
      const second = await browser.newPage();
      second.setDefaultTimeout(6000);
      await second.goto(url);
      await second.fill("#password", password);
      await second.click("#signin .primary");
      await second.click("#settings");
      await second.click('[data-panel="plugin-panel"]');
      await second.click("#config-table summary");
      assert.equal(await second.inputValue("#plugin-rows"), "4");
      await second.fill("#plugin-rows", "8");
      await page.fill("#plugin-rows", "6");
      await page.uncheck("#plug-date");
      await page.click('[data-panel="host-panel"]');
      assert.equal(await page.innerText("#host-source"), "未配置");
      await page.fill(
        "#pic-endpoint",
        "https://images.example.test/api/images/upload",
      );
      await page.fill("#pic-hosts", "images.example.test, cdn.example.test");
      await page.click("#pic-advanced summary");
      assert.equal(await page.inputValue("#pic-header"), "auth-token");
      await page.fill("#pic-scheme", "Bearer");
      await page.fill("#host-token", "settings-test-secret");
      await page.fill("#host-tags", "note，笔记");
      await page.fill("#host-quality", "82");
      await page.uncheck("#host-enabled");
      await page.click('[data-panel="editor-panel"]');
      await page.selectOption("#pref-delay", "3000");
      await page.uncheck("#pref-outline");
      await page.uncheck("#pref-extension");
      const savedSettings = page.waitForResponse((r) =>
        r.url().endsWith("/settings/save"),
      );
      await page.click("#settings-form .primary");
      const settingResponse = await savedSettings;
      assert.equal(settingResponse.status(), 200);
      assert(!(await settingResponse.text()).includes("settings-test-secret"));
      assert(
        !fs
          .readFileSync(root + "/.vditor-internal/upload-settings.age")
          .includes("settings-test-secret"),
      );
      await page.waitForSelector("#preferences", { state: "hidden" });
      await second.click("#settings-form .primary");
      await second.waitForSelector('#settings-message:has-text("其他设备")');
      await second.click("#settings-cancel");
      await second.click("#settings");
      await second.click('[data-panel="plugin-panel"]');
      assert.equal(await second.inputValue("#plugin-rows"), "6");
      assert.equal(await second.isChecked("#plug-date"), false);
      await second.click("#config-templates summary");
      await second.selectOption("#template-picker", { label: "测试周报" });
      assert.equal(
        await second.inputValue(".template-entry input"),
        "测试周报",
      );
      await second.close();
      await page.reload();
      await page.click("#settings");
      await page.waitForSelector("#preferences");
      assert.equal(await page.inputValue("#host-token"), "");
      assert.equal(await page.isChecked("#host-enabled"), false);
      assert.equal(await page.inputValue("#host-tags"), "note, 笔记");
      assert.equal(await page.inputValue("#host-quality"), "82");
      assert.equal(
        await page.innerText('nav [title="中文 A.md"] span'),
        "中文 A",
      );
      await page.selectOption("#provider", "oss");
      assert(await page.isVisible("#bucket"));
      await page.selectOption("#provider", "cloudinary");
      assert(await page.isVisible("#cloud"));
      await page.selectOption("#provider", "imgbb");
      assert.equal(await page.innerText("#credential-name"), "API Key");
      await page.selectOption("#provider", "pichost");
      await page.check("#host-enabled");
      assert.equal(
        await page.inputValue("#pic-hosts"),
        "images.example.test, cdn.example.test",
      );
      assert.equal(await page.inputValue("#pic-scheme"), "Bearer");
      await page.click('[data-panel="editor-panel"]');
      assert.equal(await page.inputValue("#pref-delay"), "3000");
      assert.equal(await page.isChecked("#plug-date"), false);
      assert.equal(await page.isChecked("#pref-outline"), false);
      await page.click("#pref-reset");
      await page.click("#settings-form .primary");
      await page.waitForSelector("#preferences", { state: "hidden" });
      await page.selectOption("#theme", "ocean");
      await page.reload();
      await page.waitForSelector("aside");
      const divider = await page.locator("#splitter").boundingBox();
      const x = divider.x + 3;
      await page.mouse.move(x, 220);
      await page.mouse.down();
      await page.mouse.move(x + 80, 220, { steps: 5 });
      await page.mouse.up();
      await page.reload();
      await page.waitForSelector("aside");
      assert.equal((await page.locator("aside").boundingBox()).width, 346);
      assert.equal(
        await page.evaluate(
          () =>
            document.querySelector("article").getBoundingClientRect().left -
            document.querySelector("nav").getBoundingClientRect().right,
        ),
        1,
      );
      await page.dblclick("#splitter");
      assert.equal((await page.locator("aside").boundingBox()).width, 266);
      fs.mkdirSync(root + "/拖拽目标");
      fs.mkdirSync(root + "/临时目录");
      fs.writeFileSync(root + "/临时目录/删除.md", "test");
      await page.click("#refresh");
      await page.click('nav [title="临时目录"]', { button: "right" });
      await page.click('#file-actions [data-action="root"]');
      await page.waitForSelector('nav [title="临时目录/删除.md"]');
      assert.equal(await page.innerText("#root"), "临时目录");
      assert.equal(await page.locator("nav button").count(), 1);
      await page.reload();
      await page.waitForSelector('nav [title="临时目录/删除.md"]');
      assert.equal(await page.locator("nav button").count(), 1);
      await page.click("aside .new");
      assert.match(await page.innerText("#modal p"), /临时目录/);
      await page.click("#cancel");
      await page.click("#switch-root");
      await page.click('#root-picker button:has-text("全部笔记")');
      await page.click('#root-picker button:has-text("拖拽目标")');
      await page.click("#modal .primary");
      await page.waitForSelector('#root[title="拖拽目标"]');
      assert.equal(await page.locator("nav button").count(), 0);
      await page.click("#switch-root");
      await page.click('#root-picker button:has-text("上一级")');
      await page.waitForSelector('#root-picker button:has-text("临时目录")');
      await page.click("#modal .primary");
      await page.click('nav [title="临时目录"]');
      const readRoute = "**/api/v1/read";
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      await page.route(
        readRoute,
        async (route) => {
          await gate;
          await route.fulfill({
            status: 404,
            json: { message: "读取失败测试" },
          });
        },
        { times: 1 },
      );
      await page.click('[title="临时目录/删除.md"]');
      await page.waitForSelector("#opening");
      assert.equal(await page.innerText("#opening strong"), "删除.md");
      release();
      await page.waitForSelector("#opening", { state: "hidden" });
      assert(await page.isVisible("#blank"));
      assert.equal(await page.innerText("#toast"), "读取失败测试");
      let resume;
      const delayed = new Promise((resolve) => (resume = resolve));
      await page.route(
        readRoute,
        async (route) => {
          const response = await route.fetch();
          await delayed;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      const slow = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/v1/read") &&
          r.request().postDataJSON().path === "中文 A.md",
      );
      await page.click('nav [title="中文 A.md"]');
      await page.waitForSelector("#opening");
      await page.click('[title="临时目录/删除.md"]');
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      await page.waitForSelector("#opening", { state: "hidden" });
      const uploadButton = page.locator('#editor [data-type="upload"]').first();
      await uploadButton.waitFor({ state: "visible" });
      for (const enabled of [false, true]) {
        await page.click("#settings");
        await page.waitForSelector("#preferences");
        await page.setChecked("#host-enabled", enabled);
        await page.click("#settings-form .primary");
        await page.waitForSelector("#preferences", { state: "hidden" });
        assert.equal(await uploadButton.isVisible(), enabled);
      }
      resume();
      await slow;
      assert.equal(await page.innerText("#crumb"), "临时目录/删除.md");
      assert.equal(await page.getAttribute("#editor", "aria-busy"), null);
      const pluginMenu = async (id) => {
        await page.click('[data-type="plugins"]');
        assert.equal(await page.locator('[data-plugin="date"]').count(), 0);
        await page.click('[data-plugin="' + id + '"]');
      };
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.press("End");
      await page.click('[data-type="symbols"]');
      await page.getByRole("button", { name: "🚀", exact: true }).click();
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("🚀"),
      );
      await pluginMenu("table");
      assert.equal(await page.inputValue('#tool-fields [name="rows"]'), "6");
      await page.fill("#tool-fields textarea", "项目\t金额\n苹果\t10");
      await page.click("#tool-form .primary");
      await page.waitForSelector(".vditor-ir table");
      assert.equal(
        await page
          .locator(".vditor-ir thead th")
          .first()
          .evaluate((el) => getComputedStyle(el).backgroundColor),
        await page
          .locator("#save")
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      );
      assert.equal(
        await page.locator("#editor .vditor-toolbar__divider").count(),
        3,
      );
      await pluginMenu("callout");
      await page.fill("#tool-fields textarea", "提示内容");
      await page.click("#tool-form .primary");
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("提示内容"),
      );
      await pluginMenu("links");
      await page
        .locator("#tool-results button")
        .filter({ hasText: "中文 A.md" })
        .first()
        .click();
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("中文 A.md"),
      );
      await page.click("#save");
      await page.waitForFunction(
        () => document.querySelector("#status").textContent === "已保存",
      );
      await page.click('nav [title="中文 A.md"]', { button: "right" });
      await page.click('[data-action="backlinks"]');
      await page.waitForSelector("#tool-results button");
      assert.match(await page.innerText("#tool-results"), /删除.md/);
      await page.mouse.click(4, 4);
      await page.waitForSelector("#tool-dialog", { state: "hidden" });
      await pluginMenu("templates");
      await page.click('#tool-results button:has-text("测试周报")');
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("周报 星期"),
      );
      await pluginMenu("templates");
      await page.click("#tool-results button:first-child");
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("会议记录"),
      );
      await page.click("#settings");
      await page.click('[data-panel="plugin-panel"]');
      await page.check("#plug-date");
      await page.click("#settings-form .primary");
      await page.click('[data-type="plugins"]');
      await page.click('[data-plugin="date"]');
      await page.click("#tool-results button:last-child");
      await page.waitForFunction(() =>
        document.querySelector(".vditor-ir").innerText.includes("星期"),
      );
      const pluginImage = "https://images.example.test/plugin-test.webp";
      await page.route(pluginImage, (r) => r.fulfill({ status: 204 }));
      await page.click('[data-type="plugins"]');
      await page.click('[data-plugin="image"]');
      await page.fill("#tool-fields [name=url]", pluginImage);
      await page.fill("#tool-fields [name=alt]", "图片测试");
      await page.click("#tool-form .primary");
      await page.click("#save");
      await page.waitForFunction(
        () => document.querySelector("#status").textContent === "已保存",
      );
      const pluginText = fs.readFileSync(root + "/临时目录/删除.md", "utf8");
      for (const value of [
        "🚀",
        "星期",
        "会议记录",
        "[!NOTE]",
        "苹果",
        "70%",
        "center",
        "图片测试",
      ])
        assert(pluginText.includes(value), value + " 未保存 " + pluginText);
      await page.click("#full-search");
      await page.fill("#tool-fields input", "提示内容");
      await page.click("#tool-form .primary");
      await page.waitForSelector("#tool-results button");
      assert.match(await page.innerText("#tool-results"), /删除.md/);
      await page.keyboard.press("Escape");
      await page.dragAndDrop('nav [title="临时目录/删除.md"]', "#root");
      await page.waitForSelector('nav [title="删除.md"]');
      await page.dragAndDrop('nav [title="删除.md"]', 'nav [title="临时目录"]');
      await page.waitForSelector('nav [title="临时目录/删除.md"]');
      await page.dragAndDrop(
        'nav [title="临时目录"]',
        'nav [title="拖拽目标"]',
      );
      await page.waitForSelector('nav [title="拖拽目标/临时目录/删除.md"]');
      assert.equal(await page.innerText("#crumb"), "拖拽目标/临时目录/删除.md");
      await page.dragAndDrop('nav [title="拖拽目标/临时目录"]', "#root");
      await page.waitForSelector('nav [title="临时目录/删除.md"]');
      for (const [old, name, newPath] of [
        ["临时目录/删除.md", "改名", "临时目录/改名.md"],
        ["临时目录", "改名目录", "改名目录/改名.md"],
      ]) {
        await page.click('nav [title="' + old + '"]', { button: "right" });
        await page.click('#file-actions [data-action="rename"]');
        await page.fill("#modal [name=name]", name);
        await page.click("#modal .primary");
        await page.waitForSelector('nav [title="' + newPath + '"]');
        assert.equal(await page.innerText("#crumb"), newPath);
        assert(fs.existsSync(root + "/" + newPath));
      }
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.insertText("重命名后保存");
      await page.click("#save");
      await page.waitForFunction(
        () => document.querySelector("#status").textContent === "已保存",
      );
      assert.match(
        fs.readFileSync(root + "/改名目录/改名.md", "utf8"),
        /重命名后保存/,
      );
      for (const path of ["改名目录/改名.md", "改名目录"]) {
        const row = page.locator('nav [title="' + path + '"]');
        await row.click({ button: "right" });
        await page.click('#file-actions [data-action="delete"]');
        await page.waitForSelector("#modal");
        await page.mouse.click(4, 4);
        await page.waitForSelector("#modal", { state: "hidden" });
        assert(fs.existsSync(root + "/" + path));
        await row.click({ button: "right" });
        await page.click('#file-actions [data-action="delete"]');
        await page.click("#modal .primary");
        await row.waitFor({ state: "detached" });
        assert(!fs.existsSync(root + "/" + path));
      }
      assert(await page.isVisible("#blank"));
      const imageURL = "https://images.example.test/sample/test.webp";
      await page.route(imageURL, (route) =>
        route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
            "base64",
          ),
        }),
      );
      const imageNote =
        "# 图片示例\n\n![sample.png]\\(https\\://images.example.test/sample/test.webp)\n\n![正常链接](" +
        imageURL +
        ")\n\n[官方示例](https://www.youtube.com/watch?v=M7lc1UVf-VE)\n\n[短链接](https://youtu.be/M7lc1UVf-VE?t=1m5s)\n\n[无效地址](https://example.org/watch?v=M7lc1UVf-VE)\n";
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
      await page.locator('[data-mode="sv"]').dispatchEvent("click");
      await checkImages(".vditor-preview");
      const play = page.locator(".vditor-preview .youtube-play");
      assert.equal(await play.count(), 2);
      assert.equal(await page.locator(".youtube-player").count(), 0);
      const embed = "https://www.youtube-nocookie.com/embed/M7lc1UVf-VE";
      if (process.env.LIVE_YOUTUBE) {
        await page.unrouteAll();
        page.on("requestfailed", (r) => {
          if (r.url().includes("videoplayback"))
            console.log("stream", r.failure()?.errorText);
        });
        page.on("response", (r) => {
          if (r.url().includes("videoplayback"))
            console.log(
              "stream status",
              r.status(),
              r.headers()["content-type"],
            );
        });
      }
      if (!process.env.LIVE_YOUTUBE) {
        await page.route(embed + "**", (route) =>
          route.fulfill({ contentType: "text/html", body: "test" }),
        );
      }
      const request = page.waitForRequest((r) => r.url().startsWith(embed), {
        timeout: 6000,
      });
      await play.nth(1).click();
      const frameRequest = await request;
      assert.equal(new URL(frameRequest.url()).searchParams.get("start"), null);
      assert.equal(frameRequest.headers().referer, url + "/");
      if (process.env.LIVE_YOUTUBE) {
        const response = await frameRequest.response();
        console.log("YouTube embed HTTP", response?.status());
        const player = page.frameLocator(".youtube-player");
        await player
          .locator("video")
          .waitFor({ state: "attached", timeout: 15000 });
        await player.locator("video").evaluate((v) => (v.muted = true));
        const video = player.locator("video");
        await page.locator(".youtube-player").scrollIntoViewIfNeeded();
        const start = player.locator(".ytp-large-play-button").first();
        if (await start.isVisible())
          await start.click({ timeout: 2000 }).catch(() => {});
        const playback = await video.evaluate(async (v) => {
          for (let i = 0; i < 16; i++) {
            if (v.readyState >= 2 && !v.paused && v.currentTime > 1.5) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          return {
            time: v.currentTime,
            paused: v.paused,
            ready: v.readyState,
            error: v.error?.code,
          };
        });
        console.log("Player", playback);
        if (!playback.ready)
          console.log((await player.locator("body").innerText()).slice(0, 300));
        assert.ok(
          playback.time > 1.5 && !playback.paused && playback.ready >= 2,
        );
      }
      assert(await page.isVisible(".vditor-outline"));
      assert.equal(fs.readFileSync(root + "/图片.md", "utf8"), imageNote);
      fs.writeFileSync(
        root + "/图表.md",
        [
          "# 图表测试",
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
          "|项目|值|",
          "|---|---|",
          "|A|1|",
          "|B|2|",
          "",
          ">>> 引用测试",
          "",
          "> [!TIP]",
          "> 插件提示测试",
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
          "## 流程图示例",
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
          "长行与分页检查",
          "",
          "```js",
          "// " + "abcdef".repeat(48),
          ...Array.from(
            { length: 48 },
            (_, i) => "const item" + i + " = " + i + ";",
          ),
          "```",
          "",
          "|日期|说明|状态|",
          "|---|---|---|",
          "|2026-12-27|https://example.org/" + "abc".repeat(120) + "|OK|",
          "",
          "|编号|说明|",
          "|---|---|",
          "|0|https://example.org/" + "abcdef".repeat(22) + "|",
          ...Array.from(
            { length: 37 },
            (_, i) => "|" + (i + 1) + "|松林白打印测试|",
          ),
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
      await page.locator('[data-mode="sv"]').dispatchEvent("click");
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
      async function customPrint() {
        await page.click("#export");
        await page.evaluate(() => {
          window.printedNote = null;
          document.querySelector('[data-format="print"]').click();
          const frame = document.querySelector("#note-print").contentWindow;
          frame.print = () =>
            new Promise((resolve) => {
              window.finishPrint = resolve;
              window.printedNote =
                frame.document.querySelector("#preview").textContent;
            });
        });
        await page.waitForFunction(() => window.printedNote !== null, null, {
          timeout: 25000,
        });
      }
      await customPrint();
      const pdfPreview = page.frameLocator("#note-print").locator("#preview");
      if (process.env.PRINT_PROOF) {
        const proof = await browser.newPage();
        await proof.goto(url + "/health");
        await proof.setContent(
          "<!doctype html>" +
            (await pdfPreview.evaluate((root) => {
              const copy = root.ownerDocument.documentElement.cloneNode(true);
              copy.querySelectorAll("script").forEach((el) => el.remove());
              return copy.outerHTML;
            })),
        );
        await proof.pdf({
          path: process.env.PRINT_PROOF,
          format: "A4",
          printBackground: false,
        });
        await proof.close();
      }
      assert.ok(
        await pdfPreview.evaluate((root) => {
          const [date, details, status] = [
            ...root.querySelectorAll("table"),
          ].at(-2).rows[1].cells;
          const range = root.ownerDocument.createRange();
          range.selectNodeContents(date);
          if (!(
            range.getClientRects().length === 1 &&
            date.offsetWidth > status.offsetWidth &&
            details.offsetWidth > date.offsetWidth &&
            date.clientWidth >= date.scrollWidth
          ))
            return false;
          const [id, description] = [...root.querySelectorAll("table")].at(-1)
            .rows[0].cells;
          const bg = (sel) =>
            getComputedStyle(root.querySelector(sel)).backgroundColor;
          return (
            ["png", "svg"].every(
              (type) =>
                root.querySelector('img[src^="data:image/' + type + '"]')
                  ?.naturalWidth > 0,
            ) &&
            description.offsetWidth > id.offsetWidth * 2 &&
            id.offsetHeight < 2 * parseFloat(getComputedStyle(id).lineHeight) &&
            bg("tbody tr:first-child td") !== bg("tbody tr:last-child td") &&
            bg(".language-js") === "rgb(245, 247, 244)" &&
            getComputedStyle(root.querySelector("h1")).color ===
              "rgb(38, 99, 79)" &&
            root.querySelectorAll("figure.diagram img").length >= 4 &&
            root.scrollWidth <= root.clientWidth + 1 &&
            [...root.querySelectorAll("pre,pre > code")].every(
              (e) => e.scrollHeight <= e.clientHeight + 1,
            )
          );
        }),
      );
      await page.evaluate(() => window.finishPrint());
      await page.waitForSelector("#note-print", { state: "detached" });
      await page.click('nav [title="图表.md"]', { button: "right" });
      await page.click('#file-actions [data-action="export"]');
      await page.waitForSelector("#export-dialog");
      await page.mouse.click(4, 4);
      await page.waitForSelector("#export-dialog", { state: "hidden" });
      await page.click('nav [title="图表.md"]', { button: "right" });
      await page.click('#file-actions [data-action="protect"]');
      await page.waitForSelector("#modal");
      await page.click("#cancel");
      await page.click('nav [title="图表.md"]', { button: "right" });
      await page.click('#file-actions [data-action="share"]');
      await page.click("#share-form button");
      await page.waitForSelector("#share-url");
      const chartGuest = await browser.newPage();
      chartGuest.setDefaultTimeout(7000);
      await chartGuest.goto(await page.inputValue("#share-url"));
      await chartGuest.waitForSelector("#document .language-graphviz svg");
      await chartGuest.waitForSelector("#document .language-js .hljs-keyword");
      await chartGuest.waitForSelector("#document .language-echarts canvas");
      await chartGuest.waitForSelector("#document .callout");
      const sharedUrl = chartGuest.url();
      async function downloadNote(tab, format, name) {
        await tab.click("#export");
        const downloaded = tab.waitForEvent("download", { timeout: 20000 });
        await tab.click('[data-format="' + format + '"]');
        const file = await downloaded;
        assert.equal(file.suggestedFilename(), name);
        return fs.readFileSync(await file.path(), "utf8");
      }
      const html = await downloadNote(chartGuest, "html", "图表.html");
      assert.match(html, /插件提示测试/);
      assert.match(html, /data:image\/png/);
      assert.match(html, /data:image\/svg/);
      assert.match(html, /图表测试/);
      assert(!html.includes(sharedUrl.split("#")[1]));
      assert(!html.includes("<script"));
      const standalone = await browser.newPage();
      await standalone.setContent(html);
      assert.match(await standalone.innerText(".file-title"), /图表/);
      assert.ok((await standalone.locator("img").count()) >= 4);
      assert.ok(
        await standalone
          .locator("img")
          .evaluateAll((images) => images.every((img) => img.naturalWidth > 0)),
      );
      await standalone.close();
      await chartGuest.waitForSelector("#contents");
      assert.equal(await chartGuest.locator("#sections button").count(), 2);
      assert.equal(await chartGuest.isVisible("#back-top"), false);
      await chartGuest.click("#sections button:last-child");
      await chartGuest.waitForSelector("#back-top");
      await chartGuest.waitForSelector(
        "#sections button:last-child[aria-current]",
      );
      assert.equal(chartGuest.url(), sharedUrl);
      await chartGuest.click("#back-top");
      await chartGuest.waitForFunction(() => scrollY === 0);
      await chartGuest.selectOption("#theme", "ocean");
      await chartGuest.waitForFunction(
        () =>
          document.body.classList.contains("dark") &&
          document
            .querySelector("#vditorHljsStyle")
            .href.endsWith("github-dark.min.css"),
      );
      await chartGuest.reload();
      await chartGuest.waitForSelector("#contents");
      assert.equal(await chartGuest.inputValue("#theme"), "ocean");
      await chartGuest.setViewportSize({ width: 390, height: 720 });
      await chartGuest.waitForSelector("#contents", { state: "hidden" });
      await chartGuest.click("#toggle-outline");
      await chartGuest.click("#sections button:last-child");
      assert.equal(await chartGuest.isVisible("#contents"), false);
      await chartGuest.waitForSelector("#back-top");
      assert.equal(chartGuest.url(), sharedUrl);
      assert.ok(
        await chartGuest.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await chartGuest.close();
      await page.click("#share-close");
      await page.click("aside .new");
      await page.fill("[name=name]", "测试");
      await page.click("#modal .primary");
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.insertText("hello markdown");
      assert.equal(await page.locator('[data-type="export"]').count(), 0);
      const draft = await downloadNote(page, "md", "测试.md");
      assert.equal(draft.trim(), "hello markdown");
      const standaloneHTML = await downloadNote(page, "html", "测试.html");
      assert.match(standaloneHTML, /hello markdown/);
      assert.ok(!standaloneHTML.includes("<script"));
      await customPrint();
      assert.match(
        await page.evaluate(() => window.printedNote),
        /hello markdown/,
      );
      await page.evaluate(() => window.finishPrint());
      await page.waitForTimeout(2400);
      assert.match(
        fs.readFileSync(root + "/测试.md", "utf8"),
        /hello markdown/,
      );
      await page.click("#share");
      await page.click("#share-form button");
      await page.waitForSelector("#share-url");
      const openLink = await page.inputValue("#share-url");
      const guest = await browser.newPage();
      guest.setDefaultTimeout(6000);
      guest.on("pageerror", (err) => console.log("guest", err.message));
      await guest.goto(openLink);
      await guest.getByText("hello markdown").waitFor();
      assert.equal(await guest.innerText("#filename"), "测试");
      assert.equal(await guest.isVisible("#toggle-outline"), false);
      assert.equal(await guest.title(), "测试");
      assert.equal(await guest.locator("#filename").count(), 1);
      assert.equal(
        await guest.locator("[contenteditable=true], #save").count(),
        0,
      );
      await page.click("#share-renew");
      await page.check("#share-private");
      await page.fill("#share-password", "guest123");
      await page.click("#share-form button");
      await page.waitForSelector("#share-url");
      const link = await page.inputValue("#share-url");
      assert.notEqual(link, openLink);
      await guest.reload();
      await guest.getByText("分享不存在或已取消").waitFor();
      await guest.goto(link);
      await guest.waitForSelector("#gate");
      assert.equal(await guest.isVisible("#export"), false);
      assert.equal(await guest.locator("#document").textContent(), "");
      await guest.fill("#password", "wrong");
      await guest.click("#gate button");
      await guest.getByText("分享密码错误").waitFor();
      await guest.fill("#password", "guest123");
      await guest.click("#gate button");
      await guest.getByText("hello markdown").waitFor();
      assert.equal(
        (await downloadNote(guest, "md", "测试.md")).trim(),
        "hello markdown",
      );
      await guest.emulateMedia({ media: "print" });
      await guest.evaluate(() => {
        window.print = () => {
          window.printOutput = {
            visible: document.querySelector(".exported").innerText,
            hidden: getComputedStyle(document.querySelector("#reader")).display,
            hash: location.hash,
          };
        };
      });
      await guest.click("#export");
      await guest.click('[data-format="print"]');
      await guest.waitForFunction(() => window.printOutput);
      const printed = await guest.evaluate(() => window.printOutput);
      assert.match(printed.visible, /hello markdown/);
      assert.equal(printed.hidden, "none");
      assert.equal(printed.hash, "");
      assert.equal(guest.url(), link);
      await guest.emulateMedia({ media: "screen" });
      assert.equal((await guest.context().cookies()).length, 0);
      for (const [method, op] of [
        ["PUT", "files"],
        ["POST", "tree"],
        ["POST", "read"],
        ["POST", "share/create"],
      ]) {
        const response = await guest.request.fetch(url + "/api/v1/" + op, {
          method,
          headers: { Origin: url },
          data: {
            id: link.split("#")[1],
            password: "guest123",
            path: "测试.md",
            content: "changed",
          },
        });
        assert.equal(response.status(), 401);
      }
      await guest.reload();
      await guest.waitForSelector("#gate");
      await page.click("#share-revoke");
      await page.waitForSelector("#confirmation");
      await page.mouse.click(4, 4);
      await page.waitForSelector("#confirmation", { state: "hidden" });
      assert(await page.isVisible("#share-revoke"));
      await page.click("#share-revoke");
      await page.click("#confirmation .primary");
      await page.waitForSelector("#share-form");
      await guest.reload();
      await guest.getByText("分享不存在或已取消").waitFor();
      await guest.close();
      await page.click("#share-close");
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
            url: "https://images.example.test/test" + uploads + ".webp",
          },
        });
      });
      await page.route("https://images.example.test/test*.webp", (route) =>
        route.fulfill({ status: 204 }),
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
            /!\[paste\.png\]\(https:\/\/images\.example\.test\/test\d\.webp\)/g,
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
      assert.equal(await page.isVisible("#share"), false);
      await page.click('nav [title="日记.md"]', { button: "right" });
      assert.equal(
        await page.isVisible('#file-actions [data-action="share"]'),
        false,
      );
      assert.equal(
        await page.isVisible('#file-actions [data-action="export"]'),
        true,
      );
      await page.keyboard.press("Escape");
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.type("# private text");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("正文");
      await page.waitForTimeout(250);
      await page.click("#lock");
      await page.click("#confirmation .primary");
      await page.waitForSelector("#lock", { state: "hidden" });
      assert(!fs.readFileSync(root + "/日记.md.age").includes("private text"));
      await page.click('button[title="日记.md"]');
      await page.fill("dialog [name=password]", password);
      await page.click("#modal .primary");
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      assert.match(await page.innerText(".vditor-ir"), /private text/);
      const updated = randomUUID();
      const other = await browser.newPage();
      await other.goto(url);
      await other.fill("#password", password);
      await other.click("#signin .primary");
      await other.waitForSelector("aside");
      await page.click("#settings");
      await page.click('[data-panel="password-panel"]');
      assert.equal(
        await page
          .locator("#preferences")
          .evaluate((el) => getComputedStyle(el, "::backdrop").backgroundColor),
        "rgba(0, 0, 0, 0.4)",
      );
      await page.fill("#current-password", "wrong");
      await page.fill("#new-password", updated);
      await page.fill("#repeat-password", updated);
      await page.click("#password-panel .primary");
      await page.waitForSelector(
        '#password-panel small:has-text("当前密码错误")',
      );
      await page.fill("#current-password", password);
      await page.click("#password-panel .primary");
      await page.waitForSelector(
        '#password-panel small:has-text("登录密码已修改")',
        { timeout: 15000 },
      );
      assert.equal(
        (await other.request.get(url + "/api/v1/session")).status(),
        401,
      );
      await other.close();
      const { loginSettings } = await import("./storage.mjs");
      const { verify } = await import("@node-rs/argon2");
      assert(
        await verify(
          await loginSettings(fs.readFileSync(file, "utf8").trim()),
          updated,
        ),
      );
      await page.click("#settings-close");
      await page.click("#logout");
      await page.waitForSelector("#login");
      await page.fill("#password", password);
      await page.click("#signin .primary");
      await page.waitForSelector('#error:has-text("用户名或密码错误")');
      await page.fill("#password", updated);
      await page.click("#signin .primary");
      await page.waitForSelector("aside");
      await page.click("#settings");
      await page.click('[data-panel="reader-panel"]');
      const reader = await browser.newPage(),
        readerPassword = randomUUID();
      for (const name of ["访客", "同事"]) {
        await page.selectOption("#reader-select", "");
        await page.fill("#reader-name", name);
        await page.fill("#reader-password", readerPassword);
        await page.click("#reader-panel .primary");
        await page.waitForSelector(
          '#reader-panel small:has-text("已创建账号")',
        );
      }
      fs.writeFileSync(
        root + "/大纲测试.md",
        "# 开始\n\n" + "正文\n\n".repeat(60) + "## 结束\n",
      );
      await reader.goto(url);
      await reader.fill("#username", "同事");
      await reader.fill("#password", readerPassword);
      await reader.click("#signin .primary");
      await reader.waitForSelector("#reader-label");
      await reader.reload();
      await reader.waitForSelector('nav [title="日记.md"]');
      assert.equal(
        await reader
          .locator(
            "#settings:visible,.new:visible,.folder:visible,nav [draggable=true],nav [aria-haspopup]",
          )
          .count(),
        0,
      );
      await reader.click('nav [title="日记.md"]', { button: "right" });
      assert.equal(await reader.locator("nav [aria-haspopup]").count(), 0);
      await reader.click('nav [title="日记.md"]');
      await reader.waitForSelector("#modal [name=password]");
      assert.equal(await reader.locator("#document").count(), 0);
      await reader.fill("#modal [name=password]", password);
      await reader.click("#modal .primary");
      await reader.waitForSelector('#document:has-text("private text")');
      assert.equal(
        await reader
          .locator(
            "#editor [contenteditable=true],.vditor-toolbar,#save:visible,#share:visible,#protect:visible",
          )
          .count(),
        0,
      );
      const denied = await reader.evaluate(async () => {
        const session = await (await fetch("/api/v1/session")).json();
        const results = {};
        for (const op of [
          "settings",
          "settings/save",
          "settings/readers",
          "ai/info",
          "ai/thread",
          "ai/save",
          "ai/generate",
          "settings/password",
          "plugins",
          "plugins/save",
          "files",
          "folders",
          "rename",
          "delete",
          "encrypt",
          "share/create",
          "images",
          "save",
        ]) {
          results[op] = (
            await fetch("/api/v1/" + (op === "save" ? "files" : op), {
              method: op === "save" ? "PUT" : "POST",
              headers: { "X-CSRF-Token": session.csrfToken },
              body: op === "images" ? new FormData() : "{}",
            })
          ).status;
        }
        return results;
      });
      for (const [op, status] of Object.entries(denied))
        assert.equal(status, 403, op);
      await reader.waitForSelector('#sections button:has-text("private text")');
      await reader.click("#lock");
      await reader.click("#confirmation .primary");
      await reader.waitForSelector("#document", { state: "detached" });
      assert.equal(await reader.locator("#sections button").count(), 0);
      await reader.click('nav [title="大纲测试.md"]');
      await reader.waitForSelector("#contents");
      assert.deepEqual(
        await reader.locator("#sections button").allTextContents(),
        ["开始", "结束"],
      );
      await reader.click("#outline");
      assert.equal(await reader.isVisible("#contents"), false);
      await reader.click("#outline");
      await reader.click("#sections button:last-child");
      await reader.waitForSelector("#sections button:last-child[aria-current]");
      assert(
        await reader.locator("#editor").evaluate((el) => el.scrollTop > 0),
      );
      await reader.setViewportSize({ width: 390, height: 720 });
      await reader.waitForSelector("#contents", { state: "hidden" });
      await reader.click("#outline");
      await reader.click("#sections button:first-child");
      assert.equal(await reader.isVisible("#contents"), false);
      await reader.setViewportSize({ width: 1280, height: 720 });
      if (!(await reader.isVisible("aside"))) await reader.click("#menu");
      await reader.click('nav [title="标签7.md"]');
      await reader.waitForSelector('#document:has-text("内容7")');
      assert.equal(await reader.isVisible("#outline"), false);
      const replacement = randomUUID();
      await page.fill("#reader-password", replacement);
      await page.click("#reader-panel .primary");
      await page.waitForSelector('#reader-panel small:has-text("已重置密码")');
      assert.equal(
        (await reader.request.get(url + "/api/v1/session")).status(),
        401,
      );
      await reader.reload();
      await reader.fill("#username", "同事");
      await reader.fill("#password", replacement);
      await reader.click("#signin .primary");
      await reader.waitForSelector("#reader-label");
      await page.click("#reader-delete");
      await page.click('button[value="accept"]');
      await page.waitForSelector('#reader-panel small:has-text("已删除账号")');
      assert.equal(
        (await reader.request.get(url + "/api/v1/session")).status(),
        401,
      );
      await reader.close();
      await page.click("#settings-close");
      await page.click("#logout");
      await page.waitForSelector("#login");
    } finally {
      await browser?.close();
      child.kill();
    }
  },
);
test("PicHost 转码、凭据和返回域名校验", async () => {
  const { sendImage, settings, updateSettings } = await import("./images.mjs");
  const secret = randomUUID();
  const pic = {
    ...settings().pic,
    endpoint: "https://upload.example.org/upload",
    hosts: ["img.example.org"],
  };
  const initial = { ...settings(), pic, token: "test-token", enabled: true };
  for (const invalid of [
    { endpoint: "http://example.org/upload" },
    { hosts: ["bad; img-src *"] },
    { header: "Host" },
    { scheme: "bad\r\nheader" },
    { pointer: "items" },
  ]) {
    await assert.rejects(
      updateSettings({ ...initial, pic: { ...pic, ...invalid } }, secret),
      { status: 400 },
    );
  }
  await updateSettings(initial, secret);
  await assert.rejects(
    updateSettings(
      {
        ...settings(),
        pic: { ...pic, endpoint: "https://other.example.org/upload" },
        token: "",
      },
      secret,
    ),
    { status: 400 },
  );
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
    assert.deepEqual(JSON.parse(options.body.get("tagNames")), ["note"]);
    assert.equal(options.body.get("image").type, "image/webp");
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
  const next = {
    ...settings(),
    token: "changed-token",
    tags: ["note", "笔记"],
    quality: 75,
  };
  await updateSettings(next, secret);
  await assert.rejects(updateSettings(next, secret), { status: 409 });
  const restarted = await import("./images.mjs?restart");
  await restarted.initSettings(secret);
  assert.equal(restarted.settings().source, "site");
  assert.equal(restarted.settings().token, undefined);
  await restarted.sendImage(file, async (target, options) => {
    assert.equal(options.headers["auth-token"], "changed-token");
    assert.deepEqual(JSON.parse(options.body.get("tagNames")), next.tags);
    return Response.json({ success: true, items: [{ url }] });
  });
  await restarted.updateSettings(
    { ...next, version: restarted.settings().version, enabled: false },
    secret,
  );
  await assert.rejects(restarted.sendImage(file), { status: 403 });
  for (const provider of ["oss", "cloudinary", "imgbb", "pichost"]) {
    const opts = {
      ...next,
      provider,
      version: restarted.settings().version,
      account: "123456",
      cloud: "demo",
      bucket: "note-test",
      region: "cn-hangzhou",
      token: provider === "pichost" ? "" : "secret-" + provider,
    };
    const info = await restarted.updateSettings(opts, secret);
    assert(!JSON.stringify(info).includes("secret-"));
    let checked = false;
    const image = await restarted.sendImage(
      file,
      async (u, { body, headers }) => {
        checked = true;
        if (provider === "oss") {
          assert.equal(u.hostname, "note-test.oss-cn-hangzhou.aliyuncs.com");
          assert.match(body.get("x-oss-signature"), /^[a-f0-9]{64}$/);
          assert.equal([...body.keys()].at(-1), "file");
          return new Response(null, { status: 204 });
        }
        if (provider === "imgbb") {
          assert.equal(body.get("key"), "secret-imgbb");
          assert.equal(body.get("image").type, "image/webp");
          return Response.json({ data: { url: "https://i.ibb.co/demo.webp" } });
        }
        if (provider === "cloudinary") {
          assert.equal(body.get("tags"), "note,笔记");
          assert.equal(
            headers.Authorization,
            "Basic " +
              Buffer.from("123456:secret-cloudinary").toString("base64"),
          );
          return Response.json({
            secure_url: "https://res.cloudinary.com/demo/test.webp",
          });
        }
        assert.equal(headers["auth-token"], "changed-token");
        return Response.json({ items: [{ url }] });
      },
    );
    assert(checked);
    assert(restarted.hosts.includes(new URL(image.url).host));
  }
});
test("移动笔记到子目录和根目录，拒绝覆盖与越界", async () => {
  fs.mkdirSync(root + "/移动/子目录", { recursive: true });
  fs.writeFileSync(root + "/移动.md", "原文");
  const req = {
    path: "移动.md",
    name: "移动.md",
    dir: false,
    encrypted: false,
  };
  for (const parent of ["..", "不存在", "移动.md"])
    await assert.rejects(operate("rename", { ...req, parent }, s));
  const { path } = await operate(
    "rename",
    { ...req, parent: "移动/子目录" },
    s,
  );
  assert.equal(path, "移动/子目录/移动.md");
  assert(!fs.existsSync(root + "/移动.md"));
  fs.writeFileSync(root + "/移动.md", "同名");
  const back = { ...req, path, parent: "" };
  await assert.rejects(operate("rename", back, s), { status: 409 });
  assert.equal(fs.readFileSync(root + "/移动.md", "utf8"), "同名");
  fs.unlinkSync(root + "/移动.md");
  await operate("rename", back, s);
  assert.equal(fs.readFileSync(root + "/移动.md", "utf8"), "原文");
});
test("移动文件夹保留子树，拒绝循环和同名覆盖", async () => {
  fs.mkdirSync(root + "/来源/子目录", { recursive: true });
  fs.mkdirSync(root + "/目标/来源", { recursive: true });
  fs.mkdirSync(root + "/目标/收纳");
  fs.writeFileSync(root + "/来源/子目录/记录.md", "正文");
  const req = { path: "来源", name: "来源", dir: true, encrypted: false };
  for (const parent of ["来源", "来源/子目录", "目标"])
    await assert.rejects(operate("rename", { ...req, parent }, s), {
      status: 409,
    });
  const { path } = await operate("rename", { ...req, parent: "目标/收纳" }, s);
  assert.equal(path, "目标/收纳/来源");
  assert(!fs.existsSync(root + "/来源"));
  assert.equal(
    (await operate("read", { path: path + "/子目录/记录.md" }, s)).content,
    "正文",
  );
  await operate("rename", { ...req, path, parent: "" }, s);
  assert(fs.existsSync(root + "/来源/子目录/记录.md"));
});

test("全文搜索仅遍历选定顶级目录，保留完整路径", async () => {
  fs.mkdirSync(root + "/范围/子目录", { recursive: true });
  fs.writeFileSync(root + "/范围/子目录/内.md", "查找范围测试");
  fs.writeFileSync(root + "/外.md", "查找范围测试");
  const q = { query: "查找范围测试", scope: "范围" };
  const { items } = await operate("search", q, s);
  assert.deepEqual(
    items.map((i) => i.path),
    ["范围/子目录/内.md"],
  );
  for (const scope of ["..", "范围/../", "外.md", "不存在"])
    await assert.rejects(operate("search", { ...q, scope }, s));
});
test("AI 服务配置、密钥隔离与加密文档确认", async () => {
  const { saveAI, aiInfo, prepareAI } = await import("./ai.mjs");
  const secret = randomUUID(),
    key = randomUUID();
  const active = await saveAI(
    {
      version: aiInfo().version,
      provider: "deepseek",
      enabled: true,
      model: "test",
      base: "https://api.deepseek.com",
      key,
      clearKey: false,
    },
    secret,
  );
  assert(!JSON.stringify(active).includes(key));
  assert(
    !fs.readFileSync(root + "/.vditor-internal/ai-settings.age").includes(key),
  );
  const restarted = await import("./ai.mjs?restart");
  await restarted.initAI(secret);
  assert.deepEqual(restarted.aiInfo(), active);
  await assert.rejects(
    saveAI(
      {
        version: active.version,
        provider: "deepseek",
        enabled: true,
        model: "demo",
        base: "https://other.example.org",
        key: "",
        clearKey: false,
      },
      secret,
    ),
    { status: 400 },
  );
  const q = {
    version: active.version,
    action: "write",
    instruction: "项目计划",
    content: "不发送旧文档",
  };
  assert(!JSON.stringify(prepareAI(q, s).messages).includes(q.content));
  const locked = { keys: new Map([["token", {}]]) };
  assert.throws(() => prepareAI(q, locked, "token"), { status: 403 });
  assert.throws(() => prepareAI({ ...q, confirm: true }, locked, "wrong"), {
    status: 423,
  });
  const req = prepareAI(
    { ...q, action: "organize", confirm: true },
    locked,
    "token",
  );
  assert(req.messages[1].content.includes(q.content));
  assert.equal(req.key, key);
});
test(
  "AI 侧栏多轮对话、局部审阅、选区、撤销和上锁清理",
  { skip: !process.env.CHROME },
  async () => {
    const { createServer } = await import("node:http");
    const dir = fs.mkdtempSync(root + "/ai-");
    const key = randomUUID(),
      calls = [];
    const mock = createServer(async (req, res) => {
      let data = "";
      req.setEncoding("utf8");
      for await (const chunk of req) data += chunk;
      const input = JSON.parse(data);
      calls.push({ url: req.url, auth: req.headers.authorization, input });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  [
                    "OK",
                    "## 起草",
                    "## 新增",
                    "新标题\n\n中段\n\n新结论",
                    "只替换这里",
                    "[[回答]]## 可以继续\n\n- **重点**\n\n| 名称 | 内容 |\n| --- | --- |\n| A | B |\n\n```js\nlet a = 1;\n```\n\n<button id=bad>bad</button>",
                    "## 插入内容",
                    "摘要文字",
                  ][calls.length - 1] || "修改稿",
              },
              finish_reason: "stop",
            },
          ],
        }),
      );
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    const file = dir + "/.hash";
    fs.writeFileSync(
      file,
      await hash(password, {
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 1,
        algorithm: 2,
      }),
    );
    fs.writeFileSync(dir + "/计划.md", "原始内容\n\n中段\n\n原始内容");
    fs.writeFileSync(dir + "/其他.md", "另一个文档");
    await operate(
      "files",
      { parent: dir.slice(root.length + 1), name: "私有.md", password },
      s,
    );
    const url = "http://127.0.0.1:18946";
    const child = spawn(process.execPath, ["server.mjs"], {
      env: {
        ...process.env,
        NOTES_ROOT: dir,
        LOGIN_HASH_FILE: file,
        PORT: 18946,
        PUBLIC_ORIGIN: url,
      },
      stdio: "inherit",
    });
    let browser;
    try {
      for (let i = 0; i < 60; i++) {
        try {
          if ((await fetch(url + "/health")).ok) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      browser = await chromium.launch({
        ignoreDefaultArgs: ["--hide-scrollbars"],
        executablePath: process.env.CHROME,
      });
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      page.on("pageerror", (e) => console.error(e.message));
      await page.goto(url);
      await page.fill("#password", password);
      await page.click("#signin .primary");
      await page.click('nav [title="计划.md"]');
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      const button = '#editor [data-type="ai"]';
      await page.click(button);
      await page.click("#confirmation .primary");
      await page.selectOption("#ai-provider", "ollama");
      await page.fill(
        "#ai-base",
        "http://127.0.0.1:" + mock.address().port + "/v1",
      );
      await page.fill("#ai-key", key);
      await page.check("#ai-enabled");
      await page.click("#ai-panel .primary");
      await page.waitForSelector('#ai-panel small:has-text("已保存")');
      assert.equal(await page.inputValue("#ai-key"), "");
      await page.click("#ai-test");
      await page.click("#confirmation .primary");
      await page.waitForSelector('#ai-panel small:has-text("连接成功")');
      await page.click("#settings-close");
      await page.click(button);
      const waitForDock = () =>
        page.waitForSelector("#ai-dock:not(.sliding):not([hidden])");
      await waitForDock();
      const splitter = page.locator("#ai-splitter");
      const dockWidth = async () =>
        page.locator("#ai-dock").evaluate((el) => el.offsetWidth);
      const originalWidth = await dockWidth();
      const grip = await splitter.boundingBox();
      await page.mouse.move(grip.x + 3, grip.y + 80);
      await page.mouse.down();
      await page.mouse.move(grip.x - 97, grip.y + 80, { steps: 8 });
      await page.mouse.up();
      assert.equal(await dockWidth(), originalWidth + 100);
      await page.reload();
      await page.click('nav [title="计划.md"]');
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      await page.click(button);
      await waitForDock();
      assert.equal(await dockWidth(), originalWidth + 100);
      await splitter.press("ArrowRight");
      assert.equal(await dockWidth(), originalWidth + 84);
      await splitter.dblclick();
      assert.equal(await dockWidth(), originalWidth);
      await page.fill("#ai-instruction", "未发送的要求");
      await page.click("#ai-close");
      await page.waitForSelector("#ai-dock.sliding");
      await page.keyboard.press("Alt+Shift+k");
      await waitForDock();
      assert.equal(await page.isVisible("#ai-reopen"), false);
      assert.equal(
        await page.locator("#ai-dock").evaluate((el) => el.inert),
        false,
      );
      // 收起侧栏和显示快捷入口是连续两段动画，逐帧检查页面尺寸。
      const checkCollapse = async () => {
        const overflow = await page.evaluate(async () => {
          const root = document.documentElement;
          const frames = [];
          document.querySelector("#ai-close").click();
          do {
            await new Promise(requestAnimationFrame);
            frames.push([
              root.scrollWidth - root.clientWidth,
              root.scrollHeight - root.clientHeight,
            ]);
          } while (
            document.querySelector("#ai-reopen").hidden ||
            document.querySelector("#ai-reopen").getAnimations().length
          );
          return [0, 1].map((i) => Math.max(...frames.map((f) => f[i])));
        });
        assert.deepEqual(overflow, [0, 0]);
      };
      await checkCollapse();
      await page.click("#ai-reopen");
      assert.equal(await page.inputValue("#ai-instruction"), "未发送的要求");
      await page.keyboard.press("Alt+Shift+k");
      await page.waitForSelector("#ai-reopen");
      await page.keyboard.press("Alt+Shift+k");
      await waitForDock();
      await page.click('[data-task="write"]');
      assert.equal(
        await page.getAttribute('[data-task="write"]', "aria-pressed"),
        "true",
      );
      await page.fill("#ai-instruction", "写一份计划");
      await page.click("#ai-generate");
      await page.waitForFunction(
        () =>
          !document.querySelector("#ai-preview").hidden ||
          document.querySelector("#ai-status").textContent !== "正在生成…",
      );
      assert(
        await page.isVisible("#ai-preview"),
        await page.innerText("#ai-status"),
      );
      assert.equal(calls[1].url, "/v1/chat/completions");
      assert.equal(calls[1].auth, "Bearer " + key);
      assert(!JSON.stringify(calls[1].input).includes("原始内容"));
      assert(!fs.readFileSync(dir + "/计划.md", "utf8").includes("起草"));
      await page.click("#ai-reject");
      await page.click('[data-task="append"]');
      await page.click("#ai-generate");
      await page.waitForSelector("#ai-preview");
      assert(calls[2].input.messages.at(-1).content.includes("原始内容"));
      assert.equal(calls[2].input.messages[2].content, "## 起草");
      await page.click("#ai-apply");
      await page.click("#save");
      await page.waitForSelector('#status:has-text("已保存")');
      assert.match(
        fs.readFileSync(dir + "/计划.md", "utf8"),
        /中段[\s\S]+新增/,
      );
      await page.click("#ai-undo");
      const value = () => page.evaluate(() => editor.getValue());
      assert(!(await value()).includes("新增"));
      await page.fill("#ai-instruction", "重写标题，补充结论并整理");
      await page.click("#ai-generate");
      await page.waitForSelector("#ai-preview");
      assert.equal(await page.locator(".ai-change").count(), 2);
      await page.click(".ai-change:first-child button:last-child");
      await page.click("#ai-reject");
      assert.match(await value(), /^新标题[\s\S]+原始内容/);
      await page.click("#ai-undo");
      await page.evaluate(() => {
        const field = editor.vditor.ir.element;
        const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
        let n, found;
        while ((n = walker.nextNode()))
          if (n.data.includes("原始内容")) found = n;
        const r = document.createRange();
        r.setStart(found, 0);
        r.setEnd(found, 4);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        field.dispatchEvent(new Event("pointerup", { bubbles: true }));
      });
      await page.waitForSelector("#ai-scope");
      await page.fill("#ai-instruction", "改写这段");
      await page.click("#ai-generate");
      await page.waitForSelector("#ai-preview");
      assert.equal(calls[4].input.messages.length, 2);
      assert.equal(
        JSON.parse(calls[4].input.messages[1].content).原文,
        "原始内容",
      );
      await page.click("#ai-apply");
      assert.match(await value(), /^原始内容[\s\S]+只替换这里/);
      await page.fill("#ai-instruction", "还能补充什么？");
      await page.keyboard.press("Enter");
      await page.waitForSelector('.ai-answer:visible:has-text("可以继续")');
      assert(!(await page.isVisible("#ai-preview")));
      assert(!(await value()).includes("可以继续"));
      const answer = page.locator(".ai-answer:visible");
      assert.equal(await answer.locator("h2").innerText(), "可以继续");
      assert.equal(await answer.locator("li strong").innerText(), "重点");
      assert.equal(await answer.locator("table td").first().innerText(), "A");
      assert.match(await answer.locator("pre code").innerText(), /let a/);
      assert.equal(await answer.locator("button,#bad").count(), 0);
      assert.match(
        await page.locator("#ai-chat summary").first().innerText(),
        /起草/,
      );
      await page.locator("#ai-chat summary").first().click();
      await page.waitForSelector(
        '#ai-chat details:first-of-type h2:has-text("起草")',
      );
      await page.click('nav [title="其他.md"]');
      await page.waitForSelector("#ai-dock");
      await page.waitForFunction(
        () =>
          doc?.path === "其他.md" && !document.querySelector("#ai-dock").hidden,
      );
      assert.equal(await page.locator("#ai-chat p").count(), 0);
      await page.click('nav [title="计划.md"]');
      await page.waitForSelector('#ai-chat p:has-text("改写这段")');
      assert(
        !fs
          .readFileSync(dir + "/.vditor-internal/ai-history.age")
          .includes("改写这段"),
      );
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.press("Control+End");
      await page.click('[data-task="append"]');
      await page.click("#ai-generate");
      await page.waitForSelector("#ai-preview");
      await page.click("#ai-insert");
      assert.match(await value(), /只替换这里[\s\S]*插入内容/);
      await page.click(".vditor-ir [contenteditable=true]");
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText("手动修改");
      await page.click("#ai-undo");
      assert((await value()).includes("手动修改"));
      await page.click('[data-task="summary"]');
      await page.click("#ai-generate");
      await page.click("#ai-close");
      await page.waitForSelector("#ai-reopen.unread");
      await page.click("#ai-reopen");
      assert.equal(await page.locator("#ai-reopen.unread").count(), 0);
      await page.waitForSelector('.ai-answer:visible:has-text("摘要文字")');
      await page.setViewportSize({ width: 390, height: 720 });
      await waitForDock();
      await checkCollapse();
      await page.click("#ai-reopen");
      await waitForDock();
      await page.waitForSelector('.ai-answer:visible:has-text("摘要文字")');
      assert(
        await page
          .locator("#ai-dock")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.getBoundingClientRect().right <= innerWidth,
          ),
      );
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.click("#ai-close");
      assert.equal(await page.isVisible("#ai-dock"), false);
      await page.click("#ai-reopen");
      assert.equal(await page.locator("#ai-dock.sliding").count(), 0);
      await page.click("#ai-clear-chat");
      await page.click("#confirmation .primary");
      await page.waitForSelector("#ai-chat p", { state: "detached" });
      await page.click("#ai-close");
      await page.waitForSelector("#ai-dock", { state: "hidden" });
      if (!(await page.isVisible("aside"))) await page.click("#menu");
      await page.click('nav [title="私有.md"]');
      await page.fill("#modal [name=password]", password);
      await page.click("#modal .primary");
      await page.waitForSelector("#lock");
      await page.waitForSelector(".vditor-ir [contenteditable=true]");
      await page.click(button);
      await page.fill("#ai-instruction", "机密对话");
      await page.click("#ai-generate");
      await page.click('#confirmation [value="cancel"]');
      assert.equal(calls.length, 8);
      const historyFile = dir + "/.vditor-internal/ai-history.age",
        prior = fs.readFileSync(historyFile);
      await page.click("#ai-generate");
      await page.click("#confirmation .primary");
      await page.waitForSelector("#ai-preview");
      assert.deepEqual(fs.readFileSync(historyFile), prior);
      await page.click("#lock");
      await page.click("#confirmation .primary");
      await page.waitForSelector("#ai-dock", { state: "hidden" });
      assert.equal(await page.innerText("#ai-chat"), "");
      assert.equal(await page.inputValue("#ai-instruction"), "");
    } finally {
      await browser?.close();
      child.kill();
      mock.close();
    }
  },
);

test("AI 对话重启恢复、并发校验与目录迁移", async () => {
  const secret = randomUUID(),
    history = await import("./ai.mjs?threads");
  const q = {
    path: "旧目录/文档.md",
    action: "add",
    version: null,
    turn: { question: "整理", answer: "修订稿" },
  };
  const saved = await history.thread(q, secret);
  await assert.rejects(history.thread(q, secret), { status: 409 });
  const restarted = await import("./ai.mjs?threadsReload");
  assert.deepEqual(
    await restarted.thread({ ...q, action: "load" }, secret),
    saved,
  );
  await restarted.moveThreads("旧目录", "新目录", secret);
  assert.equal(
    (await restarted.thread({ ...q, action: "load" }, secret)).turns.length,
    0,
  );
  const moved = { path: "新目录/文档.md", action: "load" };
  assert.deepEqual(await restarted.thread(moved, secret), saved);
  await restarted.moveThreads("新目录", null, secret);
  assert.equal((await restarted.thread(moved, secret)).turns.length, 0);
});
