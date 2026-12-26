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
  try {
    prefs = JSON.parse(localStorage.getItem(storeKey)) || {};
  } catch {}
  const enabled = (id) => prefs[id] !== false;
  const registry = [
    {
      id: "templates",
      name: "文档模板",
      description: "会议记录、工作日报和项目计划",
      key: "M",
      open: templates,
    },
    {
      id: "date",
      name: "日期时间",
      description: "按本地时间插入日期或时间",
      key: "D",
      open: dates,
    },
    {
      id: "image",
      name: "图片增强",
      description: "设置图片宽度、描述和对齐方式",
      key: "I",
      open: picture,
    },
    {
      id: "table",
      name: "表格增强",
      description: "创建表格或粘贴 Excel 单元格",
      key: "T",
      open: table,
    },
    {
      id: "callout",
      name: "提示块",
      description: "插入提示、注意和警告等区块",
      key: "A",
      open: callout,
    },
    {
      id: "links",
      name: "双向链接",
      description: "插入 [[文档]]，查看反向链接",
      key: "L",
      open: links,
    },
    {
      id: "search",
      name: "全文搜索",
      description: "搜索未加密文档的文件名和正文",
      key: "F",
      open: search,
    },
  ];
  function button(label, fn) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = run(fn);
    return b;
  }
  function settings() {
    const panel = $("#plugin-panel");
    panel.innerHTML =
      "<p>内置插件 · 仅在当前浏览器生效。关闭插件不会改变已有内容。</p>";
    for (const plugin of registry) {
      const label = document.createElement("label");
      label.innerHTML =
        "<span>" +
        plugin.name +
        " <small>v1.0</small><p>" +
        plugin.description +
        '</p></span><input type="checkbox" role="switch" id="plug-' +
        plugin.id +
        '">';
      label.querySelector("input").checked = enabled(plugin.id);
      panel.append(label);
    }
    const options = document.createElement("details");
    options.innerHTML =
      '<summary>插件默认值</summary><label>日期格式<select id="date-format"><option value="iso">年-月-日</option><option value="cn">年月日</option></select></label><label>图片宽度（%）<input id="image-size" type="number" min="10" max="100" required></label><label>默认表格列数<input id="table-size" type="number" min="1" max="20" required></label>';
    panel.append(options);
    $("#date-format").value = prefs.format || "iso";
    $("#image-size").value = prefs.width || 70;
    $("#table-size").value = prefs.cols || 3;
  }
  function sync() {
    hide("#full-search", !enabled("search"));
    document.body.classList.toggle(
      "plugins-off",
      !registry.some((p) => enabled(p.id)),
    );
    document.body.classList.toggle("links-off", !enabled("links"));
  }
  function savePrefs() {
    const linksBefore = enabled("links");
    for (const { id } of registry) prefs[id] = $("#plug-" + id).checked;
    prefs.format = $("#date-format").value;
    prefs.width = Number($("#image-size").value);
    prefs.cols = Number($("#table-size").value);
    try {
      localStorage.setItem(storeKey, JSON.stringify(prefs));
    } catch {}
    sync();
    if (ready && linksBefore !== enabled("links"))
      editor.vditor.preview?.render(editor.vditor);
  }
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
  function templates() {
    const d = date()[0];
    tool("文档模板", "");
    for (const [name, body] of Object.entries({
      会议记录:
        "参会人：\n\n## 讨论事项\n\n- \n\n## 决议与行动\n\n- [ ] 待办事项",
      工作日报:
        "## 今日完成\n\n- \n\n## 遇到的问题\n\n- \n\n## 明日计划\n\n- [ ] 待办事项",
      项目计划:
        "## 项目目标\n\n## 里程碑\n\n| 任务 | 负责人 | 截止日期 |\n| --- | --- | --- |\n| 第一阶段 | | |",
    }))
      results.append(
        button(name, () => insert("# " + name + " · " + d + "\n\n" + body)),
      );
  }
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
  }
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
  }
  function callout() {
    tool(
      "提示块",
      '<label>类型<select name="kind"><option value="NOTE">说明</option><option value="TIP">提示</option><option value="IMPORTANT">重要</option><option value="WARNING">警告</option><option value="CAUTION">注意</option></select></label><label>内容<textarea required name="content"></textarea></label>',
      (q) =>
        insert("> [!" + q.kind + "]\n> " + q.content.replaceAll("\n", "\n> ")),
    );
  }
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
      if (item.snippet) {
        const line = document.createElement("small");
        line.textContent = item.snippet;
        b.append(line);
      }
      results.append(b);
    }
  }
  function search() {
    tool(
      "全文搜索",
      '<input name="query" required maxlength="512" placeholder="搜索普通笔记的文件名和已保存正文">',
      (q) => lookup(q.query),
      "搜索",
    );
  }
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
    settings,
    save: savePrefs,
    toolbar,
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
