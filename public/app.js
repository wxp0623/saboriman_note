const $ = (s) => document.querySelector(s),
  hide = (s, h = true) => ($(s).hidden = h),
  icons = () => lucide.createIcons();
const channel = new BroadcastChannel("notes"),
  mobile = () => innerWidth <= 760;
let auth,
  grant,
  doc,
  editor,
  selected = "",
  parent = "",
  rootPath = "",
  dirty = false,
  rev = 0,
  pending,
  timer,
  toastTimer,
  ready = false,
  active = false,
  epoch = 0;
const tree = new Map(),
  inside = (p) => grant && (p === grant.path || p.startsWith(grant.path + "/"));
const status = (t) => ($("#status").textContent = t);
const isReader = () => auth?.role === "reader";
function tell(t) {
  clearTimeout(toastTimer);
  $("#toast").textContent = t;
  hide("#toast", false);
  toastTimer = setTimeout(() => hide("#toast"), 5000);
}
function run(fn) {
  return async (e) => {
    try {
      await fn(e);
    } catch (err) {
      tell(err.message);
    }
  };
}
async function api(op, data, tag, signal) {
  const headers = {
    "X-CSRF-Token": auth?.csrfToken || "",
    "X-Unlock-Token":
      op === "ai/generate" && !inside(doc?.path || "")
        ? ""
        : grant?.token || "",
  };
  if (tag) headers["If-Match"] = tag;
  if (data && !(data instanceof FormData))
    headers["Content-Type"] = "application/json";
  const response = await fetch("/api/v1/" + op, {
    signal,
    method: tag && op === "files" ? "PUT" : data ? "POST" : "GET",
    headers,
    body: data instanceof FormData ? data : JSON.stringify(data),
  });
  const out = await response.json();
  if (!response.ok) {
    if (response.status === 401 && auth && op !== "plugins") reset();
    if (response.status === 423 && headers["X-Unlock-Token"] === grant?.token)
      clearPrivate();
    throw Object.assign(Error(out.message), { code: response.status });
  }
  if (out.historyWarning) tell("文档已更新，但 AI 对话未同步");
  return out;
}
// 所有原生弹窗共用遮罩关闭行为，保留各自的 cancel 和 close 清理逻辑。
for (const dialog of document.querySelectorAll("dialog")) {
  if ("closedBy" in dialog) {
    dialog.closedBy = "any";
    continue;
  }
  let startedOutside = false;
  function outside(event) {
    const box = dialog.getBoundingClientRect();
    return (
      event.target === dialog &&
      (event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom)
    );
  }
  dialog.addEventListener("pointerdown", (e) => {
    startedOutside = e.button === 0 && outside(e);
  });
  dialog.addEventListener("click", (e) => {
    if (!startedOutside || !outside(e)) return;
    startedOutside = false;
    if (dialog.requestClose) dialog.requestClose();
    else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true })))
      dialog.close();
  });
}
const confirmation = $("#confirmation");
function confirmAction(text) {
  if (confirmation.open) return Promise.resolve(false);
  $("#confirmation-text").textContent = text;
  confirmation.returnValue = "";
  return new Promise((resolve) => {
    confirmation.onclose = () => {
      confirmation.onclose = null;
      $("#confirmation-text").textContent = "";
      resolve(confirmation.returnValue === "accept");
    };
    confirmation.showModal();
  });
}
function modal(title, text, fields = "", submit) {
  const dialog = $("dialog");
  $("#modal").classList.remove("deleting");
  $("#modal .primary").disabled = false;
  $("#modal .primary").textContent = "确定";
  $("#modal h2").textContent = title;
  $("#modal p").textContent = text;
  $("#fields").innerHTML = fields;
  $("#modal small").textContent = "";
  $("#cancel").onclick = () => dialog.close();
  $("#modal").onsubmit = async (e) => {
    e.preventDefault();
    const b = $("#modal .primary");
    b.disabled = true;
    try {
      const form = Object.fromEntries(new FormData(e.target));
      if (
        form.encrypt &&
        (!form.password ||
          Array.from(form.password).length < 8 ||
          form.password !== form.repeat)
      )
        throw Error("密码至少 8 位，两次输入需一致");
      await submit(form);
      dialog.close();
    } catch (err) {
      $("#modal small").textContent = err.message;
    } finally {
      b.disabled = false;
    }
  };
  dialog.onclose = () => {
    $("#fields").replaceChildren();
    $("#modal").onsubmit = null;
    $("#modal p").textContent = "";
  };
  dialog.showModal();
}
// Vditor replaces preview blocks on edits. Keep only mounted charts alive.
const charts = new Map();
const chartSizes = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    if (contentRect.width && contentRect.height) charts.get(target)?.resize();
  }
});
function syncCharts() {
  if (!window.echarts) return;
  const root = $("#editor");
  for (const [el, chart] of charts) {
    if (root.contains(el) && el.querySelector("canvas")) continue;
    chartSizes.unobserve(el);
    charts.delete(el);
    chart.dispose();
  }
  for (const el of root.querySelectorAll(
    ".language-echarts[data-processed=true]",
  )) {
    if (charts.has(el)) continue;
    const chart = window.echarts.getInstanceByDom(el);
    if (!chart) continue;
    charts.set(el, chart);
    chartSizes.observe(el);
  }
}
new MutationObserver(syncCharts).observe($("#editor"), {
  childList: true,
  subtree: true,
  attributeFilter: ["data-processed"],
});
let opening;
function finishOpening(request) {
  if (!request || opening !== request) return;
  opening = null;
  hide("#opening");
  $("#opening strong").textContent = "";
  $("#editor").inert = false;
  $("#editor").removeAttribute("aria-busy");
}
const readerOutline = createPreviewOutline(
  $("#outline"),
  $("#reading-area"),
  $("#editor"),
);
function destroy(keepOpening = false) {
  if ($("#document")) readerOutline.clear();
  noteAI.detach(keepOpening);
  notePlugins.clear();
  $("#tool-popup").hidePopover();
  $("#tool-dialog").close();
  if (!keepOpening) finishOpening(opening);
  documentExport.cancel();
  $("#share-dialog").close();
  previewVisibility.disconnect();
  clearTimeout(timer);
  epoch++;
  ready = false;
  dirty = false;
  doc = null;
  const iconScript = $("#vditorIconScript");
  editor?.destroy();
  if (iconScript && !iconScript.isConnected) document.head.append(iconScript);
  editor = null;
  $("#editor").replaceChildren();
  hide("#editor");
  if (isReader()) hide("#outline");
  hide("#blank", false);
  hide("#merge");
  hide("#discard");
  $("#stats").textContent = "";
  status("就绪");
}
function clearPrivate() {
  if (!grant) return;
  if (opening && inside(opening.path)) finishOpening(opening);
  $("dialog").close();
  confirmation.close();
  if (inside(doc?.path || "")) destroy();
  for (const k of tree.keys()) if (inside(k)) tree.delete(k);
  documents = documents.filter((tab) => !inside(tab.path));
  if (inside(rootPath)) setRoot("");
  grant = null;
  selected = "";
  parent = rootPath;
  $("#filter").value = "";
  render();
  if (!doc) status("已锁定");
}
function reset() {
  confirmation.close();
  $("#filter").value = "";
  $("#error").textContent = "";
  $("#preferences").close();
  auth = null;
  notePlugins.resetPrefs();
  documents = [];
  grant = null;
  destroy();
  tree.clear();
  rootPath = "";
  $("dialog").close();
  selected = parent = "";
  render();
  hide("main");
  hide("#login", false);
  $("#password").value = "";
}
function displayFile(path) {
  return showExtension ? path : path.replace(/\.(md|markdown)$/i, "");
}
const maxDocuments = 5;
let documents = [];

function checkCapacity(path) {
  if (
    documents.length >= maxDocuments &&
    documents.every((tab) => tab.pinned && tab.path !== path)
  )
    throw Error("5 个文档均已固定，请先取消固定或关闭一个文档");
}

function rememberDocument(path) {
  const tab = documents.find((t) => t.path === path) || { path, pinned: false };
  documents = [tab, ...documents.filter((t) => t !== tab)];
  if (documents.length > maxDocuments)
    documents.splice(
      documents.findLastIndex((t) => !t.pinned),
      1,
    );
}

function openDocument(tab) {
  return choose({ path: tab.path, name: tab.path.split("/").pop() });
}

async function closeDocument(tab) {
  if (opening) throw Error("请等待文档打开");
  if (doc?.path === tab.path) {
    const next = documents.find((t) => t !== tab);
    if (next) {
      await openDocument(next);
      if (doc?.path !== next.path) return;
    } else {
      await save();
      if (opening || dirty || doc?.path !== tab.path) return;
      destroy();
      selected = parent;
    }
  }
  documents = documents.filter((t) => t !== tab);
  render();
}

function renderDocuments() {
  const bar = $("#documents");
  const menu = $("#tab-actions");
  menu.hidePopover();
  const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const previous = new Map();
  if (animate) {
    for (const row of bar.children)
      previous.set(
        row.firstElementChild.title,
        row.getBoundingClientRect().left,
      );
  }
  bar.hidden = !documents.length;
  bar.replaceChildren();
  const ordered = [...documents].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned),
  );
  for (const tab of ordered) {
    const row = document.createElement("div");
    const name = displayFile(tab.path.split("/").pop());
    const active = doc?.path === tab.path;
    const label = document.createElement("button");
    label.textContent = name;
    label.title = tab.path;
    if (active) label.setAttribute("aria-current", "page");
    label.onclick = run(() => {
      if (!active || opening) return openDocument(tab);
    });
    row.append(label);
    function action(icon, title, fn) {
      const button = document.createElement("button");
      button.title = title;
      button.setAttribute("aria-label", title + " " + tab.path);
      const glyph = document.createElement("i");
      glyph.dataset.lucide = icon;
      button.append(glyph);
      button.onclick = run(fn);
      row.append(button);
      return button;
    }
    function togglePin() {
      menu.hidePopover();
      if (opening) throw Error("请等待文档打开");
      tab.pinned = !tab.pinned;
      renderDocuments();
    }
    function showTabMenu(x, y) {
      menu.hidePopover();
      const option = menu.querySelector("button");
      option.textContent = tab.pinned ? "取消固定" : "固定";
      option.onclick = run(togglePin);
      showMenu(menu, x, y);
    }
    label.setAttribute("aria-haspopup", "menu");
    row.oncontextmenu = (e) => {
      e.preventDefault();
      showTabMenu(e.clientX, e.clientY);
    };
    label.onkeydown = (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const box = label.getBoundingClientRect();
        showTabMenu(box.left, box.bottom);
      }
    };
    if (tab.pinned)
      action("pin", "取消固定", togglePin).setAttribute("aria-pressed", "true");
    action("x", "关闭", () => closeDocument(tab));
    bar.append(row);
  }
  lucide.createIcons({ root: bar });
  bar
    .querySelector("[aria-current]")
    ?.parentElement.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (!animate) return;
  for (const row of bar.children) {
    const left = previous.get(row.firstElementChild.title);
    const dx = left === undefined ? 0 : left - row.getBoundingClientRect().left;
    if (left !== undefined && Math.abs(dx) < 1) continue;
    row.animate(
      [
        left === undefined
          ? { opacity: 0, transform: "translateY(4px)" }
          : { transform: "translateX(" + dx + "px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
  }
}

function applyPathChange(item, path, result) {
  const g = grant;
  const moved = (p) =>
    p === path || p.startsWith(path + "/")
      ? result.path + p.slice(path.length)
      : p;
  if (g) {
    g.path = moved(g.path);
    if (result.etag) g.etag = result.etag;
  }
  if (doc) {
    doc.path = moved(doc.path);
    if (result.etag && inside(doc.path)) doc.etag = result.etag;
  }
  noteAI.moved(moved);
  for (const tab of documents) tab.path = moved(tab.path);
  parent = moved(parent);
  selected = moved(selected);
  for (const [folder, items] of [...tree]) {
    const next = moved(folder);
    if (next !== folder) tree.delete(folder);
    for (const entry of items) {
      if (entry.path === path) entry.name = result.path.split("/").pop();
      entry.path = moved(entry.path);
    }
    if (items.includes(item))
      items.sort(
        (a, b) =>
          Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "zh"),
      );
    tree.set(next, items);
  }
}
let draggedItem;
function dropTarget(button, target, locked = false) {
  function accepts(item) {
    if (isReader() || !item || locked) return false;
    const { path } = item;
    const inArchive = !!inside(path) && path !== grant.path;
    return (
      inArchive === !!inside(target) &&
      target !== path &&
      !target.startsWith(path + "/") &&
      path.split("/").slice(0, -1).join("/") !== target
    );
  }
  button.ondragover = (e) => {
    if (!accepts(draggedItem)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    button.classList.add("drop-target");
  };
  button.ondragleave = (e) => {
    if (!button.contains(e.relatedTarget))
      button.classList.remove("drop-target");
  };
  button.ondrop = run(async (e) => {
    const item = draggedItem;
    if (!item) return;
    e.preventDefault();
    button.classList.remove("drop-target");
    draggedItem = null;
    const path = item.path,
      source = path.split("/").slice(0, -1).join("/"),
      g = grant;
    if (!accepts(item)) return;
    await save();
    if (
      opening ||
      dirty ||
      pending ||
      g !== grant ||
      !tree.get(source)?.includes(item)
    )
      throw Error("状态已变化，请重新拖动");
    const result = await api(
      "rename",
      {
        path,
        name: item.name,
        parent: target,
        dir: item.dir,
        encrypted: !!inside(path),
      },
      inside(path) ? g.etag : null,
    );
    if (!auth || grant !== g) return;
    if (!item.dir && selected === path) parent = target;
    if (tree.has(source))
      tree.set(
        source,
        tree.get(source).filter((i) => i.path !== path),
      );
    applyPathChange(item, path, result);
    render();
    await load(target);
    render();
    tell("已移动到 " + (target || "全部笔记"));
  });
}
// 顶级目录只限定侧栏和全文搜索范围，文件、链接与分享仍使用挂载目录内的完整路径。
const rootKey = "saboriman.root";
function withinRoot(path) {
  return !rootPath || path === rootPath || path.startsWith(rootPath + "/");
}
function setRoot(path) {
  rootPath = parent = path;
  selected = "";
  $("#filter").value = "";
  try {
    if (path && !inside(path)) localStorage.setItem(rootKey, path);
    else localStorage.removeItem(rootKey);
  } catch {}
}
async function switchRoot(path) {
  if (opening || uploading) throw Error("请等待文档打开或上传完成");
  await save();
  const session = auth,
    g = grant;
  const result = await api("tree", { path });
  if (!auth || session !== auth || g !== grant || dirty || pending || opening)
    throw Error("状态已变化，请重新选择目录");
  if (grant && !inside(path)) await lock();
  if (!auth || session !== auth) return;
  const allNotes = tree.get("");
  tree.clear();
  if (inside(path)) {
    grant.etag = result.etag;
    if (allNotes) tree.set("", allNotes);
  }
  tree.set(path, result.items);
  setRoot(path);
  render();
}
$("#switch-root").onclick = () => {
  let current = rootPath;
  modal("切换顶级目录", "", '<div id="root-picker"></div>', () =>
    switchRoot(current),
  );
  const picker = $("#root-picker");
  const submit = $("#modal .primary");
  submit.textContent = "使用此目录";
  let request = 0;
  async function browse(path) {
    const id = ++request;
    submit.disabled = true;
    $("#modal small").textContent = "";
    try {
      const { items } = await api("tree", { path });
      if (id !== request || !picker.isConnected) return;
      current = path;
      $("#modal p").textContent = path
        ? "全部笔记 / " + path.split("/").join(" / ")
        : "全部笔记";
      picker.replaceChildren();
      function option(icon, name, target, disabled = false) {
        const b = document.createElement("button");
        b.type = "button";
        b.disabled = disabled;
        b.append(lucide.createElement(lucide.icons[icon]), name);
        b.onclick = () => browse(target);
        picker.append(b);
      }
      if (path) {
        option("Library", "全部笔记", "");
        option("ArrowUp", "上一级", path.split("/").slice(0, -1).join("/"));
      }
      const folders = items.filter((item) => item.dir && !item.conflict);
      for (const folder of folders) {
        const locked = folder.encrypted && !inside(folder.path);
        option(
          locked ? "Lock" : "Folder",
          folder.name + (locked ? "（请先解锁）" : ""),
          folder.path,
          locked,
        );
      }
      if (!folders.length) picker.append("没有子目录");
      picker.scrollTop = 0;
      submit.disabled = false;
    } catch (err) {
      if (id !== request || !picker.isConnected) return;
      if (path && [404, 409, 423].includes(err.code)) return browse("");
      $("#modal small").textContent = err.message;
    }
  }
  browse(current);
};
function render() {
  const nav = $("nav"),
    filter = $("#filter").value.toLowerCase();
  actions.hidePopover();
  nav.replaceChildren();
  function walk(p, depth) {
    for (const item of tree.get(p) || []) {
      const unlocked = inside(item.path),
        expanded = tree.has(item.path);
      if (item.name.toLowerCase().includes(filter)) {
        const b = document.createElement("button"),
          span = document.createElement("span"),
          icon = document.createElement("i");
        icon.dataset.lucide = item.encrypted
          ? unlocked
            ? "lock-open"
            : "lock"
          : item.dir
            ? expanded
              ? "folder-open"
              : "folder"
            : "file-text";
        span.textContent =
          (item.dir ? item.name : displayFile(item.name)) +
          (item.conflict ? " (冲突)" : "");
        b.disabled = !!item.conflict;
        b.title = item.path;
        b.append(icon, span);
        b.style.paddingLeft = 10 + (filter ? 0 : depth * 14) + "px";
        b.classList.toggle("selected", item.path === selected);
        b.onclick = run(() => choose(item));
        if (isReader()) b.oncontextmenu = (e) => e.preventDefault();
        else if (!item.conflict) {
          if (item.dir) dropTarget(b, item.path, item.encrypted && !unlocked);
          if (!item.encrypted || unlocked) {
            b.draggable = true;
            b.ondragstart = (e) => {
              draggedItem = item;
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("application/x-note", "move");
            };
            b.ondragend = () => {
              draggedItem = null;
              $(".drop-target")?.classList.remove("drop-target");
            };
          }
          b.setAttribute("aria-haspopup", "menu");
          b.oncontextmenu = (e) => {
            e.preventDefault();
            showActions(item, b, e.clientX, e.clientY);
          };
          b.onkeydown = (e) => {
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              const box = b.getBoundingClientRect();
              showActions(item, b, box.left + 24, box.bottom);
            }
          };
        }
        nav.append(b);
      }
      if (expanded) walk(item.path, depth + 1);
    }
  }
  $("#root span").textContent = rootPath.split("/").pop() || "全部笔记";
  $("#root").title = rootPath || "全部笔记";
  dropTarget($("#root"), rootPath);
  walk(rootPath, 0);
  icons();
  renderDocuments();
  $("#crumb").textContent = doc
    ? displayFile(doc.path)
    : selected || rootPath || "全部笔记";
  hide("#lock", !grant);
  hide("#protect", !selected || !!inside(selected));
  $("#protect").title = "加密 " + selected;
  hide("#share", !doc || !!inside(doc.path));
  hide("#export", !doc);
  $("#save").disabled = !doc;
  $("#outline").disabled = !doc;
}
async function load(path) {
  const g = grant,
    r = await api("tree", { path });
  if (g !== grant || !auth) return;
  tree.set(path, r.items);
  if (inside(path)) grant.etag = r.etag;
}
async function refresh() {
  tree.clear();
  await load("");
  if (rootPath) {
    try {
      await load(rootPath);
    } catch (err) {
      if (![404, 409, 423].includes(err.code)) throw err;
      setRoot("");
      tell("原顶级目录不可用，已返回全部笔记");
    }
  }
  let p = rootPath;
  for (const n of parent.slice(rootPath.length).split("/").filter(Boolean)) {
    p = p ? p + "/" + n : n;
    await load(p);
  }
  render();
}
async function lock() {
  if (!grant) return;
  await save();
  const path = grant.path;
  await api("lock", { path });
  clearPrivate();
  channel.postMessage(path);
}
async function choose(item) {
  await save();
  const p = item.path;
  if (!item.dir) checkCapacity(p);
  if (item.encrypted && !inside(p)) {
    return modal(
      "解锁",
      p,
      '<input name="password" type="password" required placeholder="独立密码">',
      async (form) => {
        const result = await api("unlock", { path: p, ...form });
        if (grant) await lock();
        grant = { ...result, path: p, until: Date.now() + 900000 };
        await choose(item);
      },
    );
  }
  if (item.dir) {
    if (tree.has(p)) {
      for (const k of tree.keys())
        if (k === p || k.startsWith(p + "/")) tree.delete(k);
    } else await load(p);
    parent = selected = p;
  } else {
    const request = (opening = { path: p });
    $("#opening strong").textContent = displayFile(item.name);
    $("#editor").inert = true;
    $("#editor").setAttribute("aria-busy", "true");
    hide("#opening", false);
    if (mobile()) $("main").classList.add("closed");
    try {
      const data = await api("read", { path: p });
      if (opening !== request) return;
      await save();
      if (opening !== request) return;
      destroy(true);
      doc = { path: p, ...data };
      rememberDocument(p);
      selected = p;
      parent = withinRoot(p) ? p.split("/").slice(0, -1).join("/") : rootPath;
      if (isReader()) await previewNote(request);
      else mount(request);
    } catch (error) {
      if (opening !== request) return;
      finishOpening(request);
      throw error;
    }
  }
  render();
}
const actions = $("#file-actions");
function showActions(item, button, x, y) {
  actions.hidePopover();
  $("nav .context-target")?.classList.remove("context-target");
  const locked = item.encrypted && !inside(item.path);
  const privateItem = item.encrypted || inside(item.path);
  const allowed = {
    root: item.dir && !locked,
    backlinks: !privateItem && !item.dir && notePlugins.enabled("links"),
    unlock: locked,
    rename: !locked,
    export: !locked && !item.dir,
    protect: !privateItem,
    share: !privateItem && !item.dir,
    delete: !locked,
  };
  for (const option of actions.querySelectorAll("button")) {
    const action = option.dataset.action;
    option.hidden = !allowed[action];
    option.onclick = run(async () => {
      actions.hidePopover();
      if (!allowed[action]) return;
      if (action === "root") return switchRoot(item.path);
      if (action === "backlinks") return notePlugins.backlinks(item.path);
      if (action === "unlock") return choose(item);
      if (action === "rename") return renameItem(item);
      if (action === "delete") return removeItem(item);
      if (action === "protect") return encryptItem(item.path);
      if (doc?.path !== item.path) await choose(item);
      if (doc?.path !== item.path) return;
      $("#" + action).click();
    });
  }
  showMenu(actions, x, y);
  button.classList.add("context-target");
  actions.ontoggle = () => {
    if (!actions.matches(":popover-open"))
      button.classList.remove("context-target");
  };
}
function showMenu(menu, x, y) {
  menu.showPopover();
  menu.style.left =
    Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top =
    Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + "px";
  menu.querySelector("button:not([hidden])").focus({ preventScroll: true });
}
async function renameItem(item) {
  await save();
  if (opening) throw Error("请等待文档打开后再重命名");
  const path = item.path,
    g = grant,
    encrypted = !!inside(path);
  const ext = item.dir ? "" : item.name.match(/\.(md|markdown)$/i)[0];
  modal(
    item.dir ? "重命名文件夹" : "重命名文件",
    path,
    '<input name="name" aria-label="新名称" required autocomplete="off" maxlength="255">',
    async (form) => {
      if (g !== grant || dirty || pending || opening)
        throw Error("状态已变化，请重新确认");
      let name = form.name.trim();
      if (!name) throw Error("名称不能为空");
      if (ext && !/\.(md|markdown)$/i.test(name)) name += ext;
      if (name === item.name) return;
      const result = await api(
        "rename",
        { path, name, dir: item.dir, encrypted },
        encrypted ? g.etag : null,
      );
      if (!auth || g !== grant) return;
      applyPathChange(item, path, result);
      render();
      tell("已重命名为 " + result.path);
    },
  );
  const input = $("#fields [name=name]");
  input.value = item.name;
  input.focus();
  input.setSelectionRange(0, item.name.length - ext.length);
  $("#modal .primary").textContent = "重命名";
}
async function removeItem(item) {
  await save();
  const path = item.path,
    g = grant;
  const info = await api("delete/inspect", { path });
  if (g !== grant || !auth) return;
  if (info.dir !== item.dir || (info.etag && info.etag !== g?.etag))
    throw Error("项目已变化，请刷新后重试");
  const scope = info.dir ? "及其内部 " + (info.count - 1) + " 个项目" : "";
  modal(
    info.dir ? "删除文件夹" : "删除文件",
    "永久删除「" +
      path +
      "」" +
      scope +
      "？相关分享链接也会失效，此操作无法撤销。",
    "",
    async () => {
      if (g !== grant || dirty || pending)
        throw Error("状态已变化，请重新确认");
      const result = await api("delete", { path, digest: info.digest });
      if (!auth) return;
      const removed = (p) => p === path || p?.startsWith(path + "/");
      if (grant?.chats)
        for (const path of grant.chats.keys())
          if (removed(path)) grant.chats.delete(path);
      documents = documents.filter((tab) => !removed(tab.path));
      if (removed(doc?.path)) destroy();
      if (grant?.path === path) {
        clearPrivate();
        channel.postMessage(path);
      } else if (result.etag && grant === g && g) {
        g.etag = result.etag;
        if (inside(doc?.path || "")) doc.etag = result.etag;
      }
      if (removed(parent)) parent = path.split("/").slice(0, -1).join("/");
      if (removed(selected)) selected = parent;
      for (const k of tree.keys()) if (removed(k)) tree.delete(k);
      const folder = path.split("/").slice(0, -1).join("/");
      if (tree.has(folder))
        tree.set(
          folder,
          tree.get(folder).filter((i) => i.path !== path),
        );
      render();
      tell("已删除 " + path);
    },
  );
  $("#modal").classList.add("deleting");
  $("#modal .primary").textContent = "永久删除";
  $("#cancel").focus();
}
function create(dir) {
  if (isReader()) return;
  const priv = inside(parent);
  modal(
    dir ? "新建目录" : "新建文档",
    "位置 /" + parent + (priv ? " · 继承目录密码" : ""),
    '<input name="name" required placeholder="名称">' +
      (priv
        ? ""
        : '<label><input type="checkbox" name="encrypt"> 设置密码</label>' +
          passwordFields),
    async (form) => {
      await save();
      if (!dir && !form.encrypt) checkCapacity();
      const item = await api(
        dir ? "folders" : "files",
        {
          name: form.name,
          parent,
          password: form.encrypt ? form.password : undefined,
        },
        priv ? grant.etag : null,
      );
      if (priv) {
        grant.etag = item.etag;
        if (inside(doc?.path || "")) doc.etag = item.etag;
      }
      await load(parent);
      render();
      if (!item.encrypted) await choose(item);
    },
  );
  if (!priv) passwordToggle();
}
const passwordFields =
  '<section hidden id="pw"><input name="password" type="password" autocomplete="new-password" placeholder="独立密码，至少 8 位"><input name="repeat" type="password" autocomplete="new-password" placeholder="再次输入密码">遗忘后无法恢复，请妥善保管。</section>';
function passwordToggle() {
  $("[name=encrypt]").onchange = (e) => hide("#pw", !e.target.checked);
}
$("#protect").onclick = run(() => encryptItem(selected));
async function encryptItem(path) {
  await save();
  const info = await api("encrypt/inspect", { path });
  modal(
    "加密 " + path,
    info.count +
      " 项，共 " +
      info.size +
      " 字节。请先备份并暂停外部写入。转换后将删除原明文。",
    '<input type="hidden" name="encrypt" value="yes">' + passwordFields,
    async (form) => {
      await api("encrypt", {
        path,
        password: form.password,
        digest: info.digest,
      });
      documents = documents.filter(
        (tab) => tab.path !== path && !tab.path.startsWith(path + "/"),
      );
      if (doc?.path === path || doc?.path.startsWith(path + "/")) destroy();
      selected = "";
      parent = withinRoot(path)
        ? path.split("/").slice(0, -1).join("/")
        : rootPath;
      await refresh();
    },
  );
  hide("#pw", false);
}
function stats() {
  $("#stats").textContent =
    "UTF-8 · " +
    doc.newline +
    " · " +
    editor.getValue().replace(/\s/g, "").length +
    " 字";
}
$("#editor").addEventListener(
  "input",
  (e) => {
    if (e.target.isContentEditable) changed();
  },
  true,
);
function changed() {
  if (!ready) return;
  dirty = true;
  rev++;
  status("已修改");
  stats();
  clearTimeout(timer);
  timer = setTimeout(run(save), saveDelay);
}
async function save() {
  if (pending) {
    await pending;
    return save();
  }
  if (!doc || !dirty) return;
  clearTimeout(timer);
  if (doc.newline === "混合") {
    const target = doc;
    if (
      !(await confirmAction("混合换行将统一为 LF，继续保存？")) ||
      doc !== target
    )
      throw Error("已取消保存");
  }
  const current = doc,
    version = rev,
    content = editor.getValue();
  status("保存中");
  pending = api("files", { path: doc.path, content }, doc.etag)
    .then((r) => {
      if (current !== doc) return;
      doc.etag = r.etag;
      doc.content = content;
      if (inside(doc.path)) grant.etag = r.etag;
      if (doc.newline === "混合") doc.newline = "LF";
      dirty = version !== rev;
      status(dirty ? "已修改" : "已保存");
      hide("#merge");
      hide("#discard");
    })
    .catch((err) => {
      if (current === doc) {
        status(err.code === 412 ? "冲突" : "保存失败");
        hide("#merge", false);
        hide("#discard", false);
      }
      throw err;
    })
    .finally(() => (pending = null));
  await pending;
  if (dirty) return save();
}
$("#merge").onclick = run(async () => {
  const remote = await api("read", { path: doc.path });
  modal(
    "合并修改",
    "上方为服务器版本，请在下方编辑草稿。确定后使用最新版本保存。",
    '<textarea readonly></textarea><textarea name="draft"></textarea>',
    async (form) => {
      doc.etag = remote.etag;
      editor.setValue(form.draft);
      changed();
      await save();
    },
  );
  $("textarea").value = remote.content;
  $("[name=draft]").value = editor.getValue();
});
$("#discard").onclick = async () => {
  const target = doc;
  if ((await confirmAction("放弃本地修改并关闭文档？")) && target === doc) {
    documents = documents.filter((tab) => tab.path !== doc?.path);
    destroy();
    selected = parent;
    render();
  }
};
function insertionPoint(mode, field, drop) {
  if (mode === "sv") return field.selectionStart;
  const selection = window.getSelection();
  let range;
  if (drop && document.caretRangeFromPoint)
    range = document.caretRangeFromPoint(drop.clientX, drop.clientY);
  if (!range || !field.contains(range.startContainer))
    range = selection.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !field.contains(range.startContainer))
    range = editor.vditor[mode].range;
  if (!range || !field.contains(range.startContainer)) {
    range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
  }
  return range.cloneRange();
}

function insertPictures(mode, field, point, pictures) {
  field.focus();
  if (mode === "sv") field.setSelectionRange(point, point);
  else {
    const selection = window.getSelection();
    selection.removeAllRanges();
    point.collapse(true);
    selection.addRange(point);
  }
  const text =
    pictures
      .map(({ name, url }) => {
        if (mode === "wysiwyg") {
          const image = document.createElement("img");
          image.alt = name;
          image.src = url;
          return image.outerHTML;
        }
        return "![" + name + "](" + url + ")";
      })
      .join("\n") + "\n";
  editor.insertValue(mode === "ir" ? text.replaceAll("&", "&amp;") : text);
  changed();
}

let uploading = null;
async function upload(files, drop) {
  if (!doc || !ready || !files.length) return null;
  const target = doc,
    priv = inside(target.path);
  if (uploading === target) {
    tell("图片上传中，请稍候");
    return null;
  }
  uploading = target;
  try {
    if (!auth.upload || (priv && !auth.privateUpload))
      throw Error("当前文档未启用图片上传");
    if (files.length > 5) throw Error("每次最多 5 张图片");
    if (
      files.some(
        (f) =>
          !f ||
          !["image/jpeg", "image/png", "image/webp"].includes(f.type) ||
          f.size > 10485760,
      )
    )
      throw Error("仅支持 10 MiB 以内的 PNG、JPEG、WebP 图片");
    if (
      priv &&
      (!(await confirmAction("图片将以明文发送到外部图床，继续？")) ||
        target !== doc)
    )
      return null;
    const mode = editor.getCurrentMode(),
      field = editor.vditor[mode].element;
    const point = insertionPoint(mode, field, drop),
      before = editor.getValue();
    const pictures = [];
    let failure;
    for (const file of files) {
      if (target !== doc) return null;
      tell("正在上传图片 " + (pictures.length + 1) + " / " + files.length);
      const form = new FormData();
      form.append("file", file);
      form.append("path", target.path);
      if (priv) form.append("confirm", "yes");
      try {
        const { url } = await api("images", form);
        const name =
          file.name.replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 100) || "图片";
        pictures.push({
          name,
          url: url.replaceAll("(", "%28").replaceAll(")", "%29"),
        });
      } catch (err) {
        failure = err;
        break;
      }
    }
    if (pictures.length) {
      if (
        target !== doc ||
        editor.getCurrentMode() !== mode ||
        editor.getValue() !== before ||
        (mode !== "sv" && !field.contains(point.startContainer))
      )
        throw Error("编辑位置已改变，图片已上传但未插入");
      insertPictures(mode, field, point, pictures);
      tell("已插入 " + pictures.length + " 张图片");
    }
    if (failure) throw failure;
  } catch (err) {
    tell(err.message);
  } finally {
    if (uploading === target) uploading = null;
  }
  return null;
}

// Handle file events once before Vditor can also process the HTML clipboard.
for (const type of ["paste", "dragover", "drop"]) {
  $("#editor").addEventListener(
    type,
    (event) => {
      const data = event.clipboardData || event.dataTransfer;
      if (!data || !Array.from(data.types).includes("Files")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (type !== "dragover")
        upload(Array.from(data.files), type === "drop" ? event : null);
    },
    true,
  );
}
async function previewNote(request) {
  const view = document.createElement("div");
  const dark = document.body.classList.contains("dark");
  const mode = dark ? "dark" : "light";
  view.id = "document";
  $("#editor").replaceChildren(view);
  hide("#blank");
  hide("#editor", false);
  $("#editor").scrollTop = 0;
  await Vditor.preview(view, normalizePicHostImages(doc.content), {
    cdn: "/vditor",
    lang: "zh_CN",
    markdown: { sanitize: true },
    mode,
    hljs: {
      enable: true,
      style: dark ? "github-dark" : "github",
      renderMenu: bindCodeCopy,
    },
    render: { media: { enable: false } },
    transform: cleanMarkdown,
    theme: { current: mode, path: "/vditor/dist/css/content-theme" },
  });
  if (opening !== request) return;
  for (const input of view.querySelectorAll("input")) input.disabled = true;
  renderYouTube(view);
  readerOutline.build(view);
  status("参照模式");
  finishOpening(request);
}
function mount(request) {
  hide("#blank");
  hide("#editor", false);
  setOutline(defaultOutline);
  const instance = epoch,
    dark = document.body.classList.contains("dark");
  applyUpload(auth);
  editor = new Vditor("editor", {
    height: "100%",
    cdn: "/vditor",
    lang: "zh_CN",
    mode: "ir",
    theme: dark ? "dark" : "classic",
    cache: { enable: false },
    value: normalizePicHostImages(doc.content),
    toolbar: [
      "headings",
      "bold",
      "italic",
      "strike",
      "line",
      "|",
      "list",
      "ordered-list",
      "check",
      "quote",
      "code",
      "inline-code",
      "link",
      "upload",
      "table",
      "|",
      ...notePlugins.toolbar(),
      noteAI.toolbar(),
      {
        name: "note-outline",
        tip: "大纲",
        icon: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
          width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2" y="3" width="20" height="18" rx="2"/>
          <path d="M11 3v18M14 8h5m-3 4h3m-5 4h5"/>
        </svg>`,
        click() {
          if (ready) setOutline(!$("#editor").classList.contains("outline-open"));
        },
      },
      "|",
      "undo",
      "redo",
      "edit-mode",
      "preview",
      "fullscreen",
    ],
    upload: { handler: upload, accept: "image/png,image/jpeg,image/webp" },
    preview: {
      render: { media: { enable: false } },
      parse: (preview) => {
        renderYouTube(preview);
        notePlugins.decorate(preview);
      },
      markdown: { sanitize: true },
      hljs: {
        enable: true,
        style: dark ? "github-dark" : "github",
        renderMenu: bindCodeCopy,
      },
      theme: {
        current: dark ? "dark" : "light",
        path: "/vditor/dist/css/content-theme",
      },
      transform: cleanMarkdown,
    },
    outline: { enable: defaultOutline, position: "right" },
    input: () => {
      if (instance === epoch) changed();
    },
    after() {
      if (instance !== epoch) return;
      ready = true;
      syncOutlineButton();
      finishOpening(request);
      stats();
      status("已保存");
      if (!opening) editor.focus();
      noteAI.mounted();
    },
  });
}
function syncOutlineButton() {
  const button = $('#editor .vditor-toolbar [data-type="note-outline"]');
  if (!button) return;
  const open = $("#editor").classList.contains("outline-open");
  button.setAttribute("aria-expanded", String(open));
  button.classList.toggle("vditor-menu--current", open);
}
function setOutline(open) {
  $("#editor").classList.toggle("outline-open", open);
  syncOutlineButton();
  if (!ready) return;
  const v = editor.vditor;
  v.options.outline.enable = open;
  v.outline.toggle(v, open, false);
  if (open) v.outline.render(v);
}
const themeSelect = $("#theme");
function applyTheme() {
  const dark = themeSelect.selectedOptions[0].hasAttribute("data-dark");
  document.body.dataset.theme = themeSelect.value;
  document.body.classList.toggle("dark", dark);
  editor?.setTheme(
    dark ? "dark" : "classic",
    dark ? "dark" : "light",
    dark ? "github-dark" : "github",
  );
}
const themeKey = "saboriman.theme";
try {
  const saved = localStorage.getItem(themeKey);
  if ([...themeSelect.options].some((option) => option.value === saved))
    themeSelect.value = saved;
} catch {}
applyTheme();
themeSelect.onchange = () => {
  applyTheme();
  try {
    localStorage.setItem(themeKey, themeSelect.value);
  } catch {}
};
$("#menu").onclick = () => $("main").classList.toggle("closed");
const splitter = $("#splitter");
let sideWidth = 266,
  drag;
try {
  sideWidth = Number(localStorage.getItem("sidebarWidth")) || 266;
} catch {}
function applyWidth(width = sideWidth) {
  const max = Math.min(640, Math.floor(innerWidth * 0.55)),
    value = Math.max(220, Math.min(max, Math.round(width)));
  $("aside").style.setProperty("--sidebar-width", value + "px");
  splitter.setAttribute("aria-valuemin", 220);
  splitter.setAttribute("aria-valuemax", max);
  splitter.setAttribute("aria-valuenow", value);
  return value;
}
function rememberWidth(width) {
  sideWidth = applyWidth(width);
  try {
    localStorage.setItem("sidebarWidth", sideWidth);
  } catch {}
}
applyWidth();
window.addEventListener("resize", () => applyWidth());
splitter.onpointerdown = (e) => {
  if (e.button !== 0 || drag) return;
  drag = { id: e.pointerId, offset: $("aside").offsetWidth - e.clientX };
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add("dragging");
};
splitter.onpointermove = (e) => {
  if (drag?.id === e.pointerId) applyWidth(e.clientX + drag.offset);
};
splitter.onlostpointercapture = (e) => {
  if (drag?.id !== e.pointerId) return;
  drag = null;
  splitter.classList.remove("dragging");
  rememberWidth($("aside").offsetWidth);
};
splitter.ondblclick = () => rememberWidth(266);
splitter.onkeydown = (e) => {
  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  rememberWidth($("aside").offsetWidth + (e.key === "ArrowLeft" ? -12 : 12));
};
$("article").addEventListener("pointerdown", (e) => {
  if (mobile() && !e.target.closest("#menu")) $("main").classList.add("closed");
});
$("#root").onclick = () => {
  selected = "";
  parent = rootPath;
  render();
};
$("#filter").oninput = render;
$("#refresh").onclick = run(refresh);
$("#lock").onclick = run(async () => {
  const target = grant;
  if (
    (await confirmAction("上锁 " + target.path + " 及其全部内容？")) &&
    grant === target
  )
    await lock();
});
$("#save").onclick = run(save);
document
  .querySelectorAll(".new")
  .forEach((b) => (b.onclick = () => create(false)));
document
  .querySelectorAll(".folder")
  .forEach((b) => (b.onclick = () => create(true)));
$("#logout").onclick = run(async () => {
  await save();
  await api("logout", {});
  reset();
  channel.postMessage(null);
});
channel.onmessage = ({ data }) => {
  if (data === null) reset();
  else if (data?.pluginsChanged) notePlugins.refreshPrefs();
  else if (data?.uploadChanged && auth && !isReader())
    run(async () => applyUpload(await api("settings", {})))();
  else if (data === grant?.path) clearPrivate();
};
window.onkeydown = (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    run(save)();
  }
};
window.onbeforeunload = (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
};
for (const name of ["keydown", "pointerdown", "input"])
  document.addEventListener(name, () => (active = true));
setInterval(async () => {
  if (!grant) return;
  const g = grant;
  if (Date.now() >= g.until) return clearPrivate();
  if (active && !document.hidden) {
    active = false;
    try {
      const r = await api("touch", {});
      g.until = r.until;
    } catch {}
  }
  if (g.until - Date.now() < 60000) {
    tell("即将自动上锁，未保存的更改会丢失");
    run(save)();
  }
}, 10000);
document.onvisibilitychange = async () => {
  $("main").style.visibility = "hidden";
  if (!document.hidden && auth) {
    try {
      const current = await api("session");
      if (current.csrfToken !== auth?.csrfToken) reset();
      else applyUpload(current);
      notePlugins.refreshPrefs();
      if (grant) {
        if (Date.now() >= grant.until) clearPrivate();
        else await api("check", {});
      }
    } catch (err) {
      if (err.code !== 423) reset();
    }
  }
  if (!document.hidden) $("main").style.visibility = "";
};
async function start(info) {
  auth = info;
  $("main").classList.toggle("reference", isReader());
  hide("#outline");
  hide("#reader-label", !isReader());
  $("#reader-label").textContent = isReader()
    ? "参照模式 · " + info.username
    : "";
  $("#blank h2").textContent = isReader()
    ? "选择一篇笔记查看"
    : "打开或新建一篇笔记";
  try {
    rootPath = parent = localStorage.getItem(rootKey) || "";
  } catch {}
  await run(notePlugins.loadPrefs)();
  if (auth !== info) return;
  hide("#login");
  hide("main", false);
  $("main").classList.toggle("closed", mobile());
  await refresh();
}
$("#eye").onclick = () => {
  const p = $("#password");
  p.type = p.type === "password" ? "text" : "password";
};
$("#signin").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await start(
      await api("login", {
        username: $("#username").value.trim(),
        password: $("#password").value,
      }),
    );
    $("#password").value = "";
  } catch (err) {
    $("#error").textContent = err.message;
  }
};
icons();
document.addEventListener(
  "DOMContentLoaded",
  () => api("session").then(start).catch(reset),
  { once: true },
);

const shareDialog = $("#share-dialog");
$("#export").onclick = () => {
  if (!doc) return;
  documentExport.open({
    editorPrint: !isReader(),
    name: doc.path.split("/").pop(),
    content: dirty ? editor.getValue() : doc.content,
    sensitive: !!inside(doc.path),
    newline: doc.newline,
    bom: doc.bom,
  });
};
$("#share-close").onclick = () => shareDialog.close();
shareDialog.onclose = () => {
  $("#share-password").value = "";
  $("#share-url").value = "";
  $("#share-name").textContent = "";
  $("#share-form").onsubmit = null;
  $("#share-renew").onclick = $("#share-revoke").onclick = null;
};
$("#share-copy").onclick = async () => {
  const input = $("#share-url");
  input.select();
  try {
    if (navigator.clipboard?.writeText)
      await navigator.clipboard.writeText(input.value);
    else if (!document.execCommand("copy")) throw Error();
    $("#share-feedback").textContent = "链接已复制";
  } catch {
    $("#share-feedback").textContent = "已选中链接，请手动复制";
  }
};
$("#share").onclick = run(async () => {
  const target = doc;
  await save();
  if (!target || target !== doc) return;
  const path = target.path;
  if (inside(path)) return;
  let current = await api("share/status", { path });
  if (target !== doc || shareDialog.open) return;
  const protect = $("#share-private"),
    pw = $("#share-password"),
    feedback = $("#share-feedback");
  $("#share-name").textContent = path;
  $("#share-help").textContent =
    "访客只能查看此文档，刷新后可看到最新保存的内容。";
  function configure() {
    pw.hidden = !protect.checked;
    pw.required = protect.checked;
    $("#share-warning").textContent =
      (current.id ? "重新生成将使旧链接失效。" : "") +
      (protect.checked
        ? "每次打开链接都需输入密码。"
        : "任何拿到链接的人都能查看正文。");
  }
  function show() {
    feedback.textContent = "";
    pw.value = "";

    protect.checked = !!current.protected;
    hide("#share-current", !current.id);
    hide("#share-form", !!current.id);
    $("#share-access").textContent = current.protected
      ? "只读 · 密码保护"
      : "只读 · 持有链接即可查看";
    $("#share-url").value = current.id
      ? location.origin + "/share#" + current.id
      : "";
    configure();
  }
  async function update(action) {
    const controls = shareDialog.querySelectorAll("button, input");
    controls.forEach((el) => (el.disabled = true));
    feedback.textContent = "处理中…";
    try {
      const result = await api(
        "share/" + action,
        {
          path,
          previous: current.id || null,
          password: protect.checked ? pw.value : "",
        },
        target.etag,
      );
      if (!shareDialog.open || doc !== target) return;
      current = result;
      show();
      if (action === "revoke")
        feedback.textContent = "已取消分享，原链接已失效";
    } catch (err) {
      feedback.textContent = err.message;
    } finally {
      controls.forEach((el) => (el.disabled = false));
    }
  }
  protect.onchange = configure;
  $("#share-renew").onclick = () => {
    hide("#share-current");
    hide("#share-form", false);
    feedback.textContent = "";
    configure();
  };
  $("#share-revoke").onclick = async () => {
    if (
      (await confirmAction(
        "取消分享后，原链接将无法再读取此文档。确定取消？",
      )) &&
      shareDialog.open &&
      target === doc
    )
      update("revoke");
  };
  $("#share-form").onsubmit = (e) => {
    e.preventDefault();
    update("create");
  };
  show();
  shareDialog.showModal();
});

let showExtension = true,
  saveDelay = 1500,
  defaultOutline = true;
try {
  showExtension = localStorage.getItem("saboriman.extension") !== "false";
  const delay = Number(localStorage.getItem("saboriman.delay"));
  if ([500, 1500, 3000, 5000].includes(delay)) saveDelay = delay;
  defaultOutline = localStorage.getItem("saboriman.outline") !== "false";
} catch {}
function applyUpload(info) {
  if (!auth) return;
  auth.upload = info.upload;
  auth.privateUpload = info.privateUpload;
  $("#editor").classList.toggle(
    "no-upload",
    !info.upload || !!(doc && inside(doc.path) && !info.privateUpload),
  );
}
const preferences = $("#preferences"),
  settingsForm = $("#settings-form"),
  message = $("#settings-message");
let original, initialHost;
$("#pref-theme").replaceChildren(
  ...[...themeSelect.options].map((option) => option.cloneNode(true)),
);
function editorFields(theme, outline, delay, width, extension = true) {
  $("#pref-extension").checked = extension;
  $("#pref-theme").value = theme;
  $("#pref-outline").checked = outline;
  $("#pref-delay").value = delay;
  $("#pref-width").value = width;
}
const picFields = ["endpoint", "hosts", "header", "scheme", "field", "pointer"];
function providerFields() {
  const provider = $("#provider").value;
  const pic = provider === "pichost",
    oss = provider === "oss",
    cld = provider === "cloudinary";
  const profile = original.profiles[provider] || {};
  for (const name of ["bucket", "region", "cloud", "account"]) {
    $("#" + name).value = profile[name] || "";
    hide(
      "#" + name + "-row",
      name === "cloud" ? !cld : name === "account" ? !cld && !oss : !oss,
    );
  }
  $("#account-name").textContent = oss ? "AccessKey ID" : "API Key";
  $("#credential-name").textContent = {
    pichost: "API 令牌",
    oss: "AccessKey Secret",
    imgbb: "API Key",
    cloudinary: "API Secret",
  }[provider];
  hide("#host-address", pic);
  hide("#pic-options", !pic);
  $("#host-address").textContent = {
    pichost: "",
    oss: "上传至 note/ 目录。请使用可公开读取图片的 Bucket，并仅授权写入该目录。",
    imgbb: "图片将上传到 ImgBB，使用 API Key 授权。",
    cloudinary: "使用 Cloudinary 标准上传接口。",
  }[provider];
  const saved = pic ? original.source === "site" : profile.saved;
  $("#host-source").textContent = saved ? "已在网站保存" : "未配置";
  $("#host-token").value = "";
  $("#host-token").disabled = false;
  $("#host-file").checked = false;
  $("#clear-caption").textContent = pic
    ? "清除令牌（需关闭上传）"
    : "清除此服务的配置和密钥（需关闭上传）";
  hide("#file-option", !saved);
  hide("#host-tags", !pic && !cld);
  hide('label[for="host-tags"]', !pic && !cld);
}
$("#provider").onchange = providerFields;
function hostFields() {
  return {
    version: original.version,
    provider: $("#provider").value,
    bucket: $("#bucket").value.trim(),
    region: $("#region").value.trim().replace(/^oss-/, ""),
    account: $("#account").value.trim(),
    cloud: $("#cloud").value.trim(),
    clearKey: $("#host-file").checked,
    pic:
      $("#provider").value === "pichost"
        ? Object.fromEntries(
            picFields.map((key) => {
              const value = $("#pic-" + key).value.trim();
              return [
                key,
                key === "hosts"
                  ? value
                      .split(/[,，]/)
                      .map((x) => x.trim().toLowerCase())
                      .filter(Boolean)
                  : value,
              ];
            }),
          )
        : undefined,
    enabled: $("#host-enabled").checked,
    privateUpload: $("#host-private").checked,
    quality: Number($("#host-quality").value),
    tags: $("#host-tags")
      .value.split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean),
    token: $("#host-token").value.trim(),
  };
}
const readerSelect = $("#reader-select"),
  readerForm = $("#reader-panel");
function clearReaderForm() {
  const existing = !!readerSelect.value;
  hide("#reader-new", existing);
  $("#reader-name").required = !existing;
  $("#reader-name").value = "";
  $("#reader-password").value = "";
  hide("#reader-delete", !existing);
  $("#reader-panel .primary").textContent = existing ? "重置密码" : "创建账号";
  $("#reader-panel small").textContent = "";
}
function populateReaders(names, selected = "") {
  readerSelect.replaceChildren(
    new Option("新建参照账号", ""),
    ...names.map((name) => new Option(name, name)),
  );
  readerSelect.value = selected;
  clearReaderForm();
}
readerSelect.onchange = clearReaderForm;
async function updateReader(action) {
  const username = readerSelect.value || $("#reader-name").value.trim();
  const feedback = $("#reader-panel small");
  if (
    action === "delete" &&
    !(await confirmAction(
      "确定删除参照账号「" + username + "」？该账号将无法继续访问笔记。",
    ))
  )
    return;
  busySettings(true);
  try {
    const { readers } = await api("settings/readers", {
      action,
      username,
      password: action === "delete" ? undefined : $("#reader-password").value,
    });
    populateReaders(readers, action === "delete" ? "" : username);
    feedback.textContent = {
      create: "已创建账号",
      reset: "已重置密码",
      delete: "已删除账号",
    }[action];
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    busySettings(false);
  }
}
readerForm.onsubmit = (e) => {
  e.preventDefault();
  updateReader(readerSelect.value ? "reset" : "create");
};
$("#reader-delete").onclick = () => updateReader("delete");
const passwordForm = $("#password-panel");
function clearPasswordForm() {
  passwordForm.reset();
  $("#password-panel small").textContent = "";
}
passwordForm.onsubmit = async (event) => {
  event.preventDefault();
  const password = $("#current-password").value;
  const next = $("#new-password").value;
  const feedback = $("#password-panel small");
  if (Array.from(next).length < 8 || next !== $("#repeat-password").value) {
    feedback.textContent = "新密码至少 8 位，两次输入需一致";
    return;
  }
  busySettings(true);
  feedback.textContent = "正在修改登录密码…";
  try {
    await api("settings/password", { password, next });
    clearPasswordForm();
    feedback.textContent = "登录密码已修改，其他会话需重新登录。";
  } catch (err) {
    feedback.textContent = err.message;
  } finally {
    busySettings(false);
  }
};
function panel(id) {
  const independent = ["password-panel", "reader-panel", "ai-panel"].includes(
    id,
  );
  hide("#settings-form > .actions", independent);
  hide("#settings-message", independent);
  if (id !== "reader-panel") clearReaderForm();
  if (id !== "password-panel") clearPasswordForm();
  for (const tab of preferences.querySelectorAll("[data-panel]")) {
    const current = tab.dataset.panel === id;
    tab.setAttribute("aria-pressed", String(current));
    hide("#" + tab.dataset.panel, !current);
  }
}
for (const tab of preferences.querySelectorAll("[data-panel]"))
  tab.onclick = () => panel(tab.dataset.panel);
$("#pref-reset").onclick = () => editorFields("pine", true, 1500, 266);
$("#host-file").onchange = () => {
  $("#host-token").disabled = $("#host-file").checked;
  if ($("#host-file").checked) $("#host-token").value = "";
};
$("#settings").onclick = run(async () => {
  if (isReader()) return;
  const [info] = await Promise.all([
    api("settings", {}),
    notePlugins.loadPrefs(),
  ]);
  if (!auth || preferences.open) return;
  original = info;
  applyUpload(info);
  settingsForm.reset();
  populateReaders(info.readers);
  noteAI.settings(info.ai);
  notePlugins.settings();
  $("#host-enabled").checked = info.enabled;
  $("#host-private").checked = info.privateUpload;
  $("#provider").value = info.provider;
  for (const key of picFields)
    $("#pic-" + key).value =
      key === "hosts" ? info.pic.hosts.join(", ") : info.pic[key];
  $("#pic-advanced").open = false;
  providerFields();
  $("#host-quality").value = info.quality;
  $("#host-tags").value = info.tags.join(", ");
  initialHost = JSON.stringify(hostFields());
  editorFields(
    themeSelect.value,
    defaultOutline,
    saveDelay,
    sideWidth,
    showExtension,
  );
  message.textContent = info.unreadable
    ? "旧配置无法读取，请重新设置图床令牌。"
    : "";
  panel("host-panel");
  preferences.showModal();
});
$("#settings-close").onclick = $("#settings-cancel").onclick = () =>
  preferences.close();
preferences.onclose = () => {
  noteAI.clearSettings();
  clearReaderForm();
  clearPasswordForm();
  $("#host-token").value = "";
  message.textContent = "";
};
function busySettings(state) {
  for (const b of preferences.querySelectorAll("button,input,select,textarea"))
    b.disabled = state;
  if (!state) $("#host-token").disabled = $("#host-file").checked;
}
preferences.oncancel = (e) => {
  if ($("#settings-close").disabled) e.preventDefault();
};
$("#host-test").onclick = async () => {
  if (JSON.stringify(hostFields()) !== initialHost) {
    message.textContent = "请先保存修改，再测试上传。";
    return;
  }
  if (!original.upload) {
    message.textContent = "请先开启上传并配置令牌。";
    return;
  }
  if (
    !(await confirmAction(
      "将向当前图床上传一张 16 × 16 的测试图，图片会保留在图床中。继续？",
    ))
  )
    return;
  busySettings(true);
  message.textContent = "正在上传测试图…";
  try {
    await api("settings/test", { confirm: true, version: original.version });
    message.textContent = "上传成功，已收到有效图片链接。";
  } catch (err) {
    message.textContent = err.message;
  } finally {
    busySettings(false);
  }
};
settingsForm.addEventListener(
  "invalid",
  (e) => {
    panel(e.target.closest("section").id);
    const details = e.target.closest("details");
    if (details) details.open = true;
  },
  true,
);
settingsForm.onsubmit = async (e) => {
  e.preventDefault();
  if (!notePlugins.validateSettings()) return;
  const next = hostFields();
  let refreshImages = false;
  busySettings(true);
  try {
    await notePlugins.save();
    if (JSON.stringify(next) !== initialHost) {
      message.textContent = "正在保存图床设置…";
      const info = await api("settings/save", next);
      refreshImages = info.imageOrigins.some(
        (origin) => !imageHosts.includes(origin),
      );
      applyUpload(info);
      channel.postMessage({ uploadChanged: true });
    }
    if (themeSelect.value !== $("#pref-theme").value) {
      themeSelect.value = $("#pref-theme").value;
      themeSelect.onchange();
    }
    if (defaultOutline !== $("#pref-outline").checked) {
      defaultOutline = $("#pref-outline").checked;
      if (ready) setOutline(defaultOutline);
    }
    showExtension = $("#pref-extension").checked;
    render();
    saveDelay = Number($("#pref-delay").value);
    const width = Number($("#pref-width").value);
    if (width !== sideWidth) {
      sideWidth = width;
      applyWidth();
    }
    try {
      localStorage.setItem("sidebarWidth", sideWidth);
      localStorage.setItem("saboriman.extension", showExtension);
      localStorage.setItem("saboriman.outline", defaultOutline);
      localStorage.setItem("saboriman.delay", saveDelay);
    } catch {}
    preferences.close();
    tell(
      refreshImages ? "图床已保存，请刷新页面以显示新域名的图片" : "设置已保存",
    );
  } catch (err) {
    message.textContent = err.message;
  } finally {
    busySettings(false);
  }
};
