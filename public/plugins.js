const notePlugins = (() => {
  const popup = $("#tool-popup"),
    dialog = $("#tool-dialog"),
    form = $("#tool-form"),
    fields = $("#tool-fields"),
    results = $("#tool-results"),
    feedback = $("#tool-form small"),
    submit = $("#tool-form .primary");
  const storeKey = "saboriman.plugins.v1";
  let prefs = {},
    cursor,
    serial = 0;
  let version, initialForm;
  // 首次使用时仅在服务端没有设置的情况下迁移旧浏览器配置。
  async function loadPrefs() {
    const session = auth,
      before = version;
    if (!session || isReader() || preferences.open) return;
    let data = await api("plugins", { version: before });
    if (
      auth !== session ||
      preferences.open ||
      before !== version ||
      !data.prefs
    )
      return;
    if (data.version === null && before === undefined) {
      let legacy;
      try {
        legacy = JSON.parse(localStorage.getItem(storeKey));
      } catch {}
      if (legacy && Object.keys(legacy).length) {
        try {
          const saved = await api("plugins/save", {
            version: null,
            prefs: legacy,
          });
          data = { ...saved, prefs: legacy };
        } catch (err) {
          if (err.code !== 409) throw err;
          data = await api("plugins", {});
        }
      }
    }
    if (auth === session && !preferences.open && version === before)
      applyPrefs(data.prefs, data.version);
  }
  function applyPrefs(next, tag) {
    const linksBefore = enabled("links");
    prefs = next;
    version = tag;
    sync();
    if (ready && linksBefore !== enabled("links"))
      editor.vditor.preview?.render(editor.vditor);
  }
  function resetPrefs() {
    prefs = {};
    version = initialForm = undefined;
    templateDrafts = [];
    $("#plugin-panel").replaceChildren();
    sync();
  }
  function refreshPrefs() {
    if (auth && !document.hidden && !preferences.open)
      loadPrefs().catch(() => {}); // 网络恢复后下次同步重试
  }
  setInterval(refreshPrefs, 20000);
  window.addEventListener("focus", refreshPrefs);
  const enabled = (id) => prefs[id] !== false;
  // 插件注册表：open 指向下方同名功能区。options 声明独立设置，key 对应 prefs 中的存储字段。
  const registry = [
    {
      id: "templates",
      name: "文档模板",
      description: "管理常用 Markdown 模板和日期占位符",
      key: "M",
      open: templates,
      configure: templateSettings,
    },
    {
      id: "date",
      name: "日期时间",
      description: "按本地时间插入日期或时间",
      key: "D",
      open: dates,
      options: [
        {
          key: "format",
          label: "日期格式",
          choices: { iso: "年-月-日", cn: "年月日" },
        },
      ],
    },
    {
      id: "image",
      name: "图片增强",
      description: "设置图片宽度、描述和对齐方式",
      key: "I",
      open: picture,
      options: [
        {
          key: "width",
          label: "图片宽度（%）",
          min: 10,
          max: 100,
          initial: 70,
        },
        {
          key: "align",
          label: "默认对齐",
          choices: { center: "居中", left: "左对齐", right: "右对齐" },
        },
      ],
    },
    {
      id: "table",
      name: "表格增强",
      description: "创建表格或粘贴 Excel 单元格",
      key: "T",
      open: table,
      options: [
        { key: "cols", label: "默认列数", min: 1, max: 20, initial: 3 },
        { key: "rows", label: "数据行数", min: 1, max: 100, initial: 3 },
      ],
    },
    {
      id: "callout",
      name: "提示块",
      description: "插入提示、注意和警告等区块",
      key: "A",
      open: callout,
      options: [
        {
          key: "kind",
          label: "默认类型",
          choices: {
            NOTE: "说明",
            TIP: "提示",
            IMPORTANT: "重要",
            WARNING: "警告",
            CAUTION: "注意",
          },
        },
      ],
    },
    {
      id: "links",
      name: "双向链接",
      description: "插入 [[文档]]，查看反向链接",
      key: "L",
      open: links,
      options: [
        {
          key: "refs",
          label: "列出本文已有链接",
          choices: { show: "显示", hide: "隐藏" },
        },
      ],
    },
    {
      id: "search",
      name: "全文搜索",
      description: "搜索未加密文档的文件名和正文",
      key: "F",
      open: search,
      options: [
        {
          key: "snippets",
          label: "结果正文摘要",
          choices: { show: "显示", hide: "隐藏" },
        },
      ],
    },
  ];
  function button(label, fn) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = run(fn);
    return b;
  }
  // 插件管理：每次打开设置都从已保存值生成表单，取消时丢弃草稿。
  function settings() {
    const panel = $("#plugin-panel");
    panel.innerHTML =
      "<p>保存后同步至登录本站的所有设备。模板请勿填写敏感内容。</p>";
    for (const plugin of registry) {
      const card = document.createElement("div");
      card.className = "plugin-card";
      const label = document.createElement("label");
      label.innerHTML =
        "<span>" +
        plugin.name +
        "<p>" +
        plugin.description +
        '</p></span><input type="checkbox" role="switch" id="plug-' +
        plugin.id +
        '">';
      label.querySelector("input").checked = enabled(plugin.id);
      const details = document.createElement("details");
      details.id = "config-" + plugin.id;
      details.innerHTML = "<summary>设置</summary>";
      for (const option of plugin.options || []) {
        const field = document.createElement("label");
        field.textContent = option.label;
        const input = document.createElement(
          option.choices ? "select" : "input",
        );
        input.id = "plugin-" + option.key;
        if (option.choices) {
          for (const [value, title] of Object.entries(option.choices))
            input.add(new Option(title, value));
        } else {
          Object.assign(input, {
            type: "number",
            min: option.min,
            max: option.max,
            required: true,
            value: option.initial,
          });
        }
        if (prefs[option.key] != null) input.value = prefs[option.key];
        field.append(input);
        details.append(field);
      }
      plugin.configure?.(details);
      card.append(label, details);
      panel.append(card);
    }
    initialForm = JSON.stringify(readPrefs());
  }
  function sync() {
    hide("#full-search", !enabled("search"));
    document.body.classList.toggle(
      "plugins-off",
      !registry.some((p) => enabled(p.id)),
    );
    document.body.classList.toggle("links-off", !enabled("links"));
  }
  function readPrefs() {
    const next = { ...prefs, templateList: readTemplates() };
    for (const { id, options = [] } of registry) {
      next[id] = $("#plug-" + id).checked;
      for (const { key, choices } of options) {
        const value = $("#plugin-" + key).value;
        next[key] = choices ? value : Number(value);
      }
    }
    return next;
  }
  async function savePrefs() {
    const next = readPrefs();
    const serialized = JSON.stringify(next);
    if (serialized === initialForm) return;
    const session = auth;
    const saved = await api("plugins/save", { version, prefs: next });
    if (session !== auth) throw Error("请重新登录");
    applyPrefs(next, saved.version);
    initialForm = serialized;
    channel.postMessage({ pluginsChanged: true });
  }
  // 共用编辑器操作：记录光标、插入内容、管理工具弹窗
  function remember() {
    const mode = editor.getCurrentMode(),
      field = editor.vditor[mode].element;
    cursor = {
      instance: editor,
      mode,
      field,
      point: insertionPoint(mode, field),
      end: field.selectionEnd,
      revision: rev,
    };
  }
  function insert(text, inline = false) {
    const { instance, mode, field, point, end, revision } = cursor;
    if (
      instance !== editor ||
      !ready ||
      mode !== editor.getCurrentMode() ||
      revision !== rev ||
      (mode !== "sv" && !field.contains(point.startContainer))
    )
      throw Error("编辑位置已改变，请重新选择插入位置");
    popup.hidePopover();
    dialog.close();
    field.focus();
    if (mode === "sv") field.setSelectionRange(point, end);
    else {
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(point);
      editor.vditor[mode].range = point;
    }
    if (inline)
      editor.insertValue(
        mode === "sv"
          ? text
          : text.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
      );
    else editor.insertMD("\n\n" + text + "\n\n");
    cursor = null;
    changed();
  }
  function tool(title, html, action, caption = "插入") {
    serial++;
    feedback.textContent = "";
    results.replaceChildren();
    $("#tool-form h2").textContent = title;
    fields.innerHTML = html;
    submit.textContent = caption;
    submit.hidden = !action;
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await action?.(Object.fromEntries(new FormData(form)));
      } catch (err) {
        feedback.textContent = err.message;
      }
    };
    if (!dialog.open) dialog.showModal();
  }
  $("#tool-form header button").onclick = () => dialog.close();
  dialog.onclose = () => {
    serial++;
    fields.replaceChildren();
    results.replaceChildren();
    form.onsubmit = null;
    feedback.textContent = "";
  };
  // 日期时间（date）：模板也复用这里的本地日期格式
  function date() {
    const now = new Date(),
      pad = (n) => String(n).padStart(2, "0"),
      y = now.getFullYear(),
      m = pad(now.getMonth() + 1),
      d = pad(now.getDate());
    return [
      prefs.format === "cn"
        ? y + "年" + m + "月" + d + "日"
        : [y, m, d].join("-"),
      [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join(":"),
      "星期" + "日一二三四五六"[now.getDay()],
    ];
  }
  function dates() {
    const [d, t, w] = date();
    tool("日期时间", "");
    for (const v of [d, t, d + " " + t, d + " " + w])
      results.append(button(v, () => insert(v, true)));
  }
  // 文档模板（templates）：模板名称用于菜单，正文完整控制插入内容。
  const defaultTemplates = Object.entries({
    会议记录:
      "参会人：\n\n## 讨论事项\n\n- \n\n## 决议与行动\n\n- [ ] 待办事项",
    工作日报:
      "## 今日完成\n\n- \n\n## 遇到的问题\n\n- \n\n## 明日计划\n\n- [ ] 待办事项",
    项目计划:
      "## 项目目标\n\n## 里程碑\n\n| 任务 | 负责人 | 截止日期 |\n| --- | --- | --- |\n| 第一阶段 | | |",
  }).map(([name, body]) => ({
    name,
    body: "# " + name + " · {{date}}\n\n" + body,
  }));
  // 下拉框以索引定位草稿，改名和切换模板都不会修改已保存的配置。
  let templateDrafts = [];
  function templateSettings(details) {
    const picker = document.createElement("label");
    picker.innerHTML = '选择模板<select id="template-picker"></select>';
    const select = picker.querySelector("select");
    const entry = document.createElement("div");
    entry.className = "template-entry";
    entry.innerHTML =
      '<input aria-label="模板名称" placeholder="模板名称" required><textarea aria-label="模板正文" placeholder="Markdown 正文" required></textarea>';
    const input = entry.querySelector("input"),
      body = entry.querySelector("textarea");
    function show() {
      const draft = templateDrafts[select.selectedIndex];
      input.value = draft.name;
      body.value = draft.body;
    }
    function renderPicker(index) {
      select.replaceChildren(
        ...templateDrafts.map(
          ({ name }, i) => new Option(name.trim() || "未命名模板", String(i)),
        ),
      );
      select.selectedIndex = index;
      show();
    }
    function load(items) {
      templateDrafts = items.map((item) => ({ ...item }));
      renderPicker(0);
    }
    select.onchange = show;
    input.oninput = () => {
      templateDrafts[select.selectedIndex].name = input.value;
      select.selectedOptions[0].text = input.value.trim() || "未命名模板";
    };
    body.oninput = () => {
      templateDrafts[select.selectedIndex].body = body.value;
    };
    entry.append(
      button("删除", () => {
        if (templateDrafts.length === 1) {
          $("#settings-message").textContent = "请至少保留一个模板";
          return;
        }
        const index = select.selectedIndex;
        templateDrafts.splice(index, 1);
        renderPicker(Math.min(index, templateDrafts.length - 1));
      }),
    );
    const help = document.createElement("p");
    help.textContent =
      "插入时自动替换 {{date}} 日期、{{time}} 时间和 {{weekday}} 星期。";
    details.append(
      picker,
      help,
      entry,
      button("新增模板", () => {
        templateDrafts.push({ name: "", body: "" });
        renderPicker(templateDrafts.length - 1);
        input.focus();
      }),
      button("恢复默认模板", async () => {
        if (await confirmAction("用内置模板替换当前列表？保存设置后生效。"))
          load(defaultTemplates);
      }),
    );
    load(prefs.templateList || defaultTemplates);
  }
  function readTemplates() {
    return templateDrafts.map(({ name, body }) => ({
      name: name.trim(),
      body,
    }));
  }
  function validateSettings() {
    const names = new Set();
    for (const [index, { name, body }] of readTemplates().entries()) {
      if (!name || names.has(name) || !body.trim()) {
        panel("plugin-panel");
        $("#config-templates").open = true;
        const select = $("#template-picker");
        select.selectedIndex = index;
        select.onchange();
        const field =
          !name || names.has(name)
            ? $(".template-entry input")
            : $(".template-entry textarea");
        field.focus();
        $("#settings-message").textContent = !name
          ? "请填写模板名称"
          : names.has(name)
            ? "模板名称不能重复"
            : "请填写模板正文";
        return false;
      }
      names.add(name);
    }
    return true;
  }
  function templates() {
    tool("文档模板", "");
    for (const { name, body } of prefs.templateList || defaultTemplates)
      results.append(
        button(name, () => {
          const [dateText, time, weekday] = date();
          const values = { date: dateText, time, weekday };
          insert(
            body.replace(/{{(date|time|weekday)}}/g, (_, key) => values[key]),
          );
        }),
      );
  }
  // 图片增强（image）
  function picture() {
    tool(
      "图片增强",
      '<label>图片地址<input type="url" name="url" required placeholder="https://…"></label><label>图片描述<input name="alt" maxlength="180"></label><label>宽度（%）<input type="number" name="width" min="10" max="100" required></label><label>对齐方式<select name="align"><option value="center">居中</option><option value="left">左对齐</option><option value="right">右对齐</option></select></label><p>仅支持网站允许的图床域名。</p>',
      (q) => {
        const url = new URL(q.url);
        if (!imageHosts.includes(url.origin) || url.username || url.password)
          throw Error("请使用已配置的 HTTPS 图床地址");
        const p = document.createElement("p"),
          img = new Image();
        p.align = q.align;
        img.src = url.href;
        img.alt = q.alt;
        img.setAttribute("width", q.width + "%");
        p.append(img);
        insert(p.outerHTML);
      },
    );
    form.elements.width.value = prefs.width || 70;
    form.elements.align.value = prefs.align || "center";
  }
  // 表格增强（table）
  function table() {
    tool(
      "表格增强",
      '<label>列数<input type="number" name="cols" min="1" max="20" required></label><label>数据行数<input type="number" name="rows" value="3" min="1" max="100" required></label><label>列对齐<select name="align"><option>左对齐</option><option>居中</option><option>右对齐</option></select></label><label>或粘贴 Excel 数据<textarea name="cells" placeholder="第一行作为表头，按制表符自动分列"></textarea></label>',
      (q) => {
        const rows = q.cells.trim()
          ? q.cells
              .replace(/\r/g, "")
              .trimEnd()
              .split("\n")
              .map((line) => line.split("\t"))
          : Array.from({ length: +q.rows + 1 }, (_, i) =>
              Array.from({ length: +q.cols }, (_, j) =>
                i ? "" : "列 " + (j + 1),
              ),
            );
        if (rows.length > 101 || rows.some((r) => r.length > 20))
          throw Error("最多支持 20 列、100 行数据");
        const width = Math.max(...rows.map((r) => r.length));
        rows.splice(
          1,
          0,
          Array(width).fill(
            { 左对齐: ":---", 居中: ":---:", 右对齐: "---:" }[q.align],
          ),
        );
        insert(
          rows
            .map(
              (r) =>
                "| " +
                Array.from({ length: width }, (_, i) =>
                  (r[i] || "").replaceAll("|", "\\|").replaceAll("<", "&lt;"),
                ).join(" | ") +
                " |",
            )
            .join("\n"),
        );
      },
    );
    form.elements.cols.value = prefs.cols || 3;
    form.elements.rows.value = prefs.rows || 3;
  }
  // 提示块（callout）
  function callout() {
    tool(
      "提示块",
      '<label>类型<select name="kind"><option value="NOTE">说明</option><option value="TIP">提示</option><option value="IMPORTANT">重要</option><option value="WARNING">警告</option><option value="CAUTION">注意</option></select></label><label>内容<textarea required name="content"></textarea></label>',
      (q) =>
        insert("> [!" + q.kind + "]\n> " + q.content.replaceAll("\n", "\n> ")),
    );
    form.elements.kind.value = prefs.kind || "NOTE";
  }
  // 全文搜索与双向链接共用的路径跳转和结果列表
  async function navigate(path) {
    dialog.close();
    await save();
    const names = path.split("/");
    names.pop();
    let base = "";
    for (const n of names) {
      base = base ? base + "/" + n : n;
      await load(base);
    }
    const item = tree
      .get(base)
      ?.find((i) => i.path === path && !i.encrypted && !i.dir);
    if (!item) throw Error("文档不存在或已加密");
    $("#filter").value = "";
    await choose(item);
  }
  async function lookup(query, options = {}) {
    const id = ++serial;
    results.replaceChildren();
    feedback.textContent = "正在查找…";
    const data = await api("search", { query, ...options });
    if (id !== serial || !dialog.open) return;
    feedback.textContent =
      data.items.length +
      " 条结果" +
      (data.truncated ? " · 已达到搜索上限" : "");
    for (const item of data.items) {
      const b = button(item.path, () =>
        options.namesOnly
          ? insert("[[" + item.path + "]]", true)
          : navigate(item.path),
      );
      if (item.snippet && (options.backlink || prefs.snippets !== "hide")) {
        const line = document.createElement("small");
        line.textContent = item.snippet;
        b.append(line);
      }
      results.append(b);
    }
  }
  // 全文搜索（search）
  function search() {
    tool(
      rootPath ? "全文搜索 · " + rootPath : "全文搜索",
      '<input name="query" required maxlength="512" placeholder="搜索普通笔记的文件名和已保存正文">',
      (q) => lookup(q.query, { scope: rootPath }),
      "搜索",
    );
  }
  // 双向链接（links）：反向链接、插入、跳转和预览
  async function backlinks(path) {
    tool("反向链接", "<p></p>");
    fields.firstChild.textContent = path;
    await lookup("", { backlink: path });
  }
  async function links() {
    tool(
      "双向链接",
      '<input name="query" maxlength="512" placeholder="查找并插入普通笔记链接">',
      (q) => lookup(q.query, { namesOnly: true }),
      "查找",
    );
    if (!inside(doc.path))
      fields.append(button("查看本文的反向链接", () => backlinks(doc.path)));
    if (prefs.refs === "hide") return lookup("", { namesOnly: true });
    const refs = new Set();
    for (const match of editor
      .getValue()
      .matchAll(/\[\[([^\]\n]{1,512})\]\]/g)) {
      refs.add(match[1].trim());
      if (refs.size === 100) break;
    }
    for (const ref of refs)
      fields.append(button("打开 · " + ref, () => follow(ref)));
    await lookup("", { namesOnly: true });
  }
  async function follow(ref) {
    const { items } = await api("search", { query: ref, namesOnly: true });
    const stem = (p) => p.replace(/\.(md|markdown)$/i, "");
    const found =
      items.find((i) => i.path === ref) ||
      items.find((i) => stem(i.path) === ref);
    if (found) return navigate(found.path);
    const matches = items.filter(
      (i) => stem(i.path.split("/").pop()) === stem(ref),
    );
    if (matches.length === 1) return navigate(matches[0].path);
    tool("选择链接目标", "");
    await lookup(ref);
  }
  function decorate(root) {
    if (!enabled("links")) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const n = walker.currentNode;
      if (
        n.data.includes("[[") &&
        !n.parentElement.closest(
          "a,pre,code,button,svg,textarea,.language-math",
        )
      )
        nodes.push(n);
    }
    for (const node of nodes) {
      const fragment = document.createDocumentFragment();
      let start = 0;
      for (const match of node.data.matchAll(/\[\[([^\]\n]{1,512})\]\]/g)) {
        fragment.append(node.data.slice(start, match.index));
        const b = button(match[0], () => follow(match[1]));
        b.className = "wiki-note";
        fragment.append(b);
        start = match.index + match[0].length;
      }
      if (start) {
        fragment.append(node.data.slice(start));
        node.replaceWith(fragment);
      }
    }
  }
  // 公共入口：插件菜单、特殊图标和快捷键
  function openPlugin(plugin) {
    if (!enabled(plugin.id) || !auth) return;
    popup.hidePopover();
    if (plugin.id !== "search" && !ready) return;
    return plugin.open();
  }
  const groups = {
    常用: "⚙️ 🧲 🪨 🌞 🚀 🌟 📖 🛠️ 📁 📂 🔗 📝",
    标记: "✅ ❌ ⚠️ 💡 📌 🔥 ⭐ ❤️ 🎯 🏷️ 🔒 🔑",
    文档: "📋 📎 📄 📚 🗂️ 🗃️ 📊 📈 📅 🕒 🔍 💾",
    方向: "⬆️ ⬇️ ⬅️ ➡️ ↗️ ↘️ 🔄 🔁 ▶️ ⏸️ ➕ ➖",
  };
  function dropdown(event, symbols) {
    if (!ready) return;
    remember();
    popup.replaceChildren();
    if (symbols) {
      for (const [name, chars] of Object.entries(groups)) {
        const group = document.createElement("div"),
          title = document.createElement("b");
        title.textContent = name;
        group.className = "symbol-grid";
        group.append(title);
        for (const char of chars.split(" "))
          group.append(button(char, () => insert(char, true)));
        popup.append(group);
      }
    } else {
      for (const plugin of registry.filter((p) => enabled(p.id))) {
        const b = button(plugin.name, () => openPlugin(plugin));
        b.dataset.plugin = plugin.id;
        const key = document.createElement("kbd");
        key.textContent =
          plugin.id === "search" ? "Ctrl+Shift+F" : "Alt+Shift+" + plugin.key;
        b.append(key);
        popup.append(b);
      }
      popup.append(
        button("管理插件", async () => {
          popup.hidePopover();
          await $("#settings").onclick();
          panel("plugin-panel");
        }),
      );
    }
    const box = event.currentTarget.getBoundingClientRect();
    popup.showPopover();
    popup.style.left =
      Math.max(6, Math.min(box.left, innerWidth - popup.offsetWidth - 8)) +
      "px";
    popup.style.top =
      Math.max(
        6,
        Math.min(box.bottom + 5, innerHeight - popup.offsetHeight - 8),
      ) + "px";
    popup.scrollTop = 0;
  }
  function toolbar() {
    return [
      ["symbols", "特殊图标", "smile"],
      ["plugins", "插件", "puzzle"],
    ].map(([name, tip, icon]) => ({
      name,
      tip,
      icon: lucide.createElement(
        lucide.icons[icon === "smile" ? "Smile" : "Puzzle"],
      ).outerHTML,
      click: (event) => dropdown(event, name === "symbols"),
    }));
  }
  $("#full-search").onclick = run(search);
  document.addEventListener(
    "keydown",
    run(async (e) => {
      if (!auth || !e.shiftKey || document.querySelector("dialog[open]"))
        return;
      const plugin = registry.find(
        (p) =>
          enabled(p.id) &&
          e.code === "Key" + p.key &&
          (p.id === "search" ? e.ctrlKey || e.metaKey : e.altKey && ready),
      );
      if (!plugin) return;
      e.preventDefault();
      if (ready) remember();
      await openPlugin(plugin);
    }),
  );
  for (const control of preferences.querySelectorAll('input[type="checkbox"]'))
    control.setAttribute("role", "switch");
  sync();
  return {
    enabled,
    loadPrefs,
    refreshPrefs,
    resetPrefs,
    settings,
    validateSettings,
    save: savePrefs,
    toolbar,
    remember,
    insert,
    backlinks,
    decorate,
    clear() {
      cursor = null;
      serial++;
      results.replaceChildren();
      fields.replaceChildren();
    },
  };
})();
