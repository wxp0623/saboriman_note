// AI 写作：仅管理员使用，审阅后写入。
const noteAI = (() => {
  const provider = $("#ai-provider"),
    key = $("#ai-key"),
    clear = $("#ai-clear"),
    feedback = $("#ai-panel small");
  const dock = $("#ai-dock"),
    prompt = $("#ai-instruction"),
    result = $("#ai-result"),
    status = $("#ai-status"),
    generate = $("#ai-generate");
  let config, initial, testRequest;
  function settings(info) {
    config = info;
    provider.value = info.provider;
    $("#ai-enabled").checked = info.enabled;
    profile();
    initial = JSON.stringify(fields());
    if (info.unreadable)
      feedback.textContent = "无法读取原 AI 配置，请重新配置。";
  }
  function profile() {
    const name = provider.value,
      p = config.profiles[name];
    $("#ai-model").value = p.model;
    $("#ai-base").value = p.base;
    key.value = "";
    key.disabled = clear.checked = false;
    key.placeholder = p.saved
      ? "已保存，留空保留"
      : name === "ollama" || name === "custom"
        ? "可留空"
        : "请输入 API 密钥";
    hide("#ai-clear-row", !p.saved);
    feedback.textContent = "";
    $("#ai-hint").textContent = {
      deepseek: "使用 DeepSeek API 密钥。可按需更换模型。",
      openai: "使用 OpenAI API 密钥，请填写可用的 API 模型名称。",
      ollama:
        "填写已下载的模型名。Docker 部署时使用容器可访问的宿主机地址，基础地址以 /v1 结尾。",
      custom:
        "使用兼容 OpenAI Chat Completions 的服务，基础地址通常以 /v1 结尾。",
    }[name];
  }
  provider.onchange = profile;
  clear.onchange = () => {
    key.disabled = clear.checked;
    if (clear.checked) key.value = "";
  };
  function fields() {
    return {
      version: config.version,
      provider: provider.value,
      enabled: $("#ai-enabled").checked,
      model: $("#ai-model").value.trim(),
      base: $("#ai-base").value.trim(),
      key: key.value.trim(),
      clearKey: clear.checked,
    };
  }
  $("#ai-panel").onsubmit = async (e) => {
    e.preventDefault();
    const data = fields();
    busySettings(true);
    try {
      const info = await api("ai/save", data);
      if (!preferences.open) return;
      if (current) detach();
      settings(info);
      feedback.textContent = "AI 设置已保存";
    } catch (err) {
      feedback.textContent = err.message;
    } finally {
      busySettings(false);
      key.disabled = clear.checked;
    }
  };
  $("#ai-test").onclick = async () => {
    if (!config.enabled || JSON.stringify(fields()) !== initial) {
      feedback.textContent = "请先启用并保存 AI 设置";
      return;
    }
    if (
      !(await confirmAction(
        "将向当前模型发送一条简短测试消息，可能产生费用。继续？",
      ))
    )
      return;
    const controller = (testRequest = new AbortController());
    feedback.textContent = "正在测试连接…";
    $("#ai-test").disabled = true;
    try {
      const response = await api(
        "ai/generate",
        {
          version: config.version,
          action: "test",
          instruction: "",
          content: "",
        },
        null,
        controller.signal,
      );
      feedback.textContent = response.text;
    } catch (err) {
      if (!controller.signal.aborted) feedback.textContent = err.message;
    } finally {
      if (controller === testRequest) {
        testRequest = null;
        $("#ai-test").disabled = false;
      }
    }
  };
  function clearSettings() {
    testRequest?.abort();
    testRequest = null;
    $("#ai-test").disabled = false;
    key.value = "";
    config = null;
  }
  // 在编辑器副本上标记选区边界，避免重复文字定位到错误段落。
  function selectedRange() {
    const mode = editor.getCurrentMode(),
      v = editor.vditor,
      field = v[mode].element;
    if (mode === "sv") {
      if (field.selectionStart === field.selectionEnd) return null;
      return { start: field.selectionStart, end: field.selectionEnd };
    }
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!field.contains(r.commonAncestorContainer) || !r.toString())
      return null;
    const clone = field.cloneNode(true);
    function mirror(node) {
      const path = [];
      while (node !== field) {
        path.push(
          Array.prototype.indexOf.call(node.parentNode.childNodes, node),
        );
        node = node.parentNode;
      }
      return path.reverse().reduce((parent, i) => parent.childNodes[i], clone);
    }
    const range = document.createRange(),
      marker = "AICURSOR" + Date.now() + "X";
    range.setStart(mirror(r.startContainer), r.startOffset);
    range.setEnd(mirror(r.endContainer), r.endOffset);
    const end = range.cloneRange();
    end.collapse(false);
    end.insertNode(document.createTextNode(marker));
    range.collapse(true);
    range.insertNode(document.createTextNode(marker));
    const parts = (
      mode === "ir"
        ? v.lute.VditorIRDOM2Md(clone.innerHTML)
        : v.lute.VditorDOM2Md(clone.innerHTML)
    )
      .replaceAll("\u00a0", " ")
      .split(marker);
    if (parts.length !== 3 || parts.join("") !== editor.getValue() || !parts[1])
      return { invalid: true };
    return { start: parts[0].length, end: parts[0].length + parts[1].length };
  }

  // 保留共同的行。长文只对变化区域做有界比较，避免二次方内存增长。
  function changes(before, after) {
    const a = before.split("\n"),
      b = after.split("\n"),
      parts = [];
    let left = 0,
      m = a.length,
      n = b.length;
    while (left < m && left < n && a[left] === b[left]) left++;
    while (m > left && n > left && a[m - 1] === b[n - 1]) {
      m--;
      n--;
    }
    function same(lines) {
      if (lines.length) parts.push({ same: lines });
    }
    function change(old, next) {
      if (!old.length && !next.length) return;
      if ((!old.length || !next.length) && parts.length < 600) {
        const lines = old.length ? old : next;
        let start = 0;
        for (let i = 1; i < lines.length; i++) {
          if (lines[i] !== "" || parts.length >= 600) continue;
          const block = lines.slice(start, i + 1);
          parts.push(
            old.length ? { old: block, next: [] } : { old: [], next: block },
          );
          start = i + 1;
        }
        if (start < lines.length)
          parts.push(
            old.length
              ? { old: lines.slice(start), next: [] }
              : { old: [], next: lines.slice(start) },
          );
      } else if (
        parts.length + old.length < 600 &&
        old.length === next.length &&
        old.length > 1
      ) {
        for (let i = 0; i < old.length; i++)
          parts.push({ old: [old[i]], next: [next[i]] });
      } else parts.push({ old, next });
    }
    same(a.slice(0, left));
    const width = n - left + 1,
      size = (m - left + 1) * width;
    if (size > 1500000 || (!left && m + n > 8000)) {
      change(a.slice(left, m), b.slice(left, n));
    } else {
      const lengths = new Uint32Array(size);
      for (let i = m - 1; i >= left; i--)
        for (let j = n - 1; j >= left; j--) {
          const k = (i - left) * width + j - left;
          lengths[k] =
            a[i] === b[j]
              ? 1 + lengths[k + width + 1]
              : Math.max(lengths[k + 1], lengths[k + width]);
        }
      let i = left,
        j = left;
      while (i < m || j < n) {
        const x = i,
          y = j;
        while ((i < m || j < n) && !(i < m && j < n && a[i] === b[j])) {
          const k = (i - left) * width + j - left;
          if (j === n || (i < m && lengths[k + width] >= lengths[k + 1])) i++;
          else j++;
        }
        change(a.slice(x, i), b.slice(y, j));
        const start = i;
        while (i < m && j < n && a[i] === b[j]) {
          i++;
          j++;
        }
        same(a.slice(start, i));
      }
    }
    same(a.slice(m));
    return parts;
  }
  const feed = $("#ai-feed"),
    chat = $("#ai-chat"),
    scope = $("#ai-scope"),
    undo = $("#ai-undo");
  const tasks = {
    write: "编写文档",
    append: "续写并补充内容",
    organize: "整理结构和格式",
    polish: "润色文字",
    summary: "总结要点",
  };
  let current,
    request,
    restore = false,
    loading = 0;
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function live(c) {
    return (
      c &&
      c === current &&
      ready &&
      !opening &&
      doc === c.doc &&
      editor === c.editor &&
      (!c.private || inside(doc.path))
    );
  }
  function busy(on) {
    hide("#ai-stop", !on);
    hide("#ai-generate", on);
    for (const b of dock.querySelectorAll(
      "#ai-actions button,#ai-clear-chat,#ai-retry,#ai-scope,#ai-preview button",
    ))
      b.disabled = on;
    prompt.disabled = on;
    undo.disabled = on || !current?.undo;
  }
  function stop() {
    request?.abort();
    request = null;
    busy(false);
  }
  const reopen = $("#ai-reopen");
  let collapsed = false,
    motion;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function stopMotion() {
    motion?.cancel();
    motion = null;
    dock.classList.remove("sliding");
  }
  function slide(show) {
    const previous = motion ? getComputedStyle(dock) : null;
    const from = previous
      ? { marginRight: previous.marginRight, opacity: previous.opacity }
      : null;
    stopMotion();
    reopen.hidden = true;
    dock.hidden = false;
    dock.inert = !show;
    function finish() {
      stopMotion();
      dock.hidden = !show;
      reopen.hidden = show;
    }
    if (reducedMotion.matches || !dock.animate) return finish();
    // 保持面板自身宽度不变，让正文随面板边缘同步伸缩。
    const closed = { marginRight: -dock.offsetWidth + "px", opacity: 0.35 };
    const opened = { marginRight: "0px", opacity: 1 };
    dock.classList.add("sliding");
    const animation = dock.animate(
      [from ?? (show ? closed : opened), show ? opened : closed],
      {
        duration: show ? 240 : 190,
        easing: show ? "cubic-bezier(.2,.8,.25,1)" : "cubic-bezier(.4,0,.6,1)",
        fill: "both",
      },
    );
    motion = animation;
    animation.onfinish = () => {
      if (motion === animation) finish();
    };
  }
  function reveal() {
    resize();
    collapsed = false;
    slide(true);
    if (current.unread) {
      current.unread = false;
      reopen.classList.remove("unread");
      scrollToLatest();
    } else feed.scrollTop = current.scrollTop || 0;
  }
  function detach(keep = false) {
    loading++;
    stopMotion();
    restore = keep && !collapsed && !dock.hidden;
    if (!keep) collapsed = false;
    reopen.hidden = true;
    reopen.classList.remove("unread");
    current = null;
    stop();
    hide("#ai-dock");
    chat.replaceChildren();
    $("#ai-diff").replaceChildren();
    hide("#ai-preview");
    for (const el of [scope, status, $("#ai-model-name"), $("#ai-notice")])
      el.textContent = "";
    prompt.value = result.value = "";
  }
  function collapse() {
    if (!current) return;
    current.scrollTop = feed.scrollTop;
    collapsed = true;
    editor?.focus();
    slide(false);
  }
  $("#ai-close").onclick = collapse;
  reopen.onpointerdown = (e) => e.preventDefault();
  reopen.onclick = run(() => open());
  document.addEventListener("keydown", (e) => {
    if (
      e.code !== "KeyK" ||
      !e.altKey ||
      !e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.repeat ||
      e.isComposing ||
      !ready ||
      isReader() ||
      document.querySelector("dialog[open]")
    )
      return;
    e.preventDefault();
    run(() => open())();
  });
  $("#ai-stop").onclick = () => {
    stop();
    status.textContent = "已停止";
  };
  // AI 回复仅渲染静态 Markdown，禁止模型输出的表单、脚本和页面控件。
  function renderAnswer(view, text) {
    const html = editor.vditor.lute.Md2HTML(normalizePicHostImages(text));
    const fragment = DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS:
        "p br hr h1 h2 h3 h4 h5 h6 strong b em i u del s mark sup sub a img ul ol li blockquote pre code table thead tbody tr th td input".split(
          " ",
        ),
      ALLOWED_ATTR: [
        "href",
        "title",
        "alt",
        "src",
        "start",
        "type",
        "checked",
        "align",
      ],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    });
    for (const el of fragment.querySelectorAll("input")) {
      if (el.type === "checkbox") el.disabled = true;
      else el.remove();
    }
    for (const link of fragment.querySelectorAll("a")) {
      if (!/^https?:|^mailto:/i.test(link.getAttribute("href") || ""))
        link.removeAttribute("href");
      else {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
    }
    for (const img of fragment.querySelectorAll("img")) {
      if (!imageHosts.some((origin) => img.src.startsWith(origin + "/")))
        img.replaceWith(img.alt);
      else img.loading = "lazy";
    }
    view.replaceChildren(fragment);
  }
  function log() {
    chat.replaceChildren();
    for (const turn of current.turns) {
      const details = node("details", ""),
        answer = node("div", "", "ai-answer");
      const summary = node("summary", "");
      const excerpt = turn.answer
        .slice(0, 120)
        .replace(/^[#>*\s-]+/, "")
        .replace(/\s+/g, " ");
      summary.append(
        node("span", excerpt || "AI 回复", "ai-excerpt"),
        node("span", "展开", "ai-expand"),
        node("span", "收起", "ai-fold"),
      );
      details.append(summary, answer);
      const show = () => {
        if (!details.open || answer.hasChildNodes() || !details.isConnected)
          return;
        try {
          renderAnswer(answer, turn.answer);
        } catch {
          answer.textContent = turn.answer;
        }
      };
      details.ontoggle = show;
      chat.append(node("p", turn.question), details);
      if (turn === current.turns.at(-1)) {
        details.open = true;
        show();
      }
    }
    if (collapsed) {
      current.unread = true;
      reopen.classList.add("unread");
    } else scrollToLatest();
  }
  function scrollToLatest() {
    const latest = chat.lastElementChild;
    if (latest)
      feed.scrollTop +=
        latest.getBoundingClientRect().top -
        feed.getBoundingClientRect().top -
        48;
  }
  // 宽度仅保存在当前浏览器，窄屏切换为覆盖显示，不挤压正文。
  const handle = $("#ai-splitter"),
    article = $("main > article"),
    widthKey = "saboriman.aiWidth";
  let preferred = 0,
    drag;
  try {
    preferred = Number(localStorage.getItem(widthKey)) || 0;
  } catch {}
  function resize(width = preferred) {
    const available = article.clientWidth;
    if (!available) return;
    const overlay = innerWidth <= 1020 || available < 660;
    dock.classList.toggle("overlay", overlay);
    const max = overlay ? available : available - 360,
      min = Math.min(max, 300);
    const fallback = overlay
      ? 390
      : Math.max(330, Math.min(460, innerWidth * 0.29));
    const value = Math.round(Math.min(max, Math.max(min, width || fallback)));
    dock.style.width = value + "px";
    handle.setAttribute("aria-valuemin", min);
    handle.setAttribute("aria-valuemax", max);
    handle.setAttribute("aria-valuenow", value);
    return value;
  }
  function rememberWidth(width) {
    preferred = width ? resize(width) : 0;
    if (!preferred) resize();
    try {
      localStorage.setItem(widthKey, preferred);
    } catch {}
  }
  new ResizeObserver(() => resize()).observe(article);
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    drag = { id: e.pointerId, x: e.clientX, width: dock.offsetWidth };
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
  };
  handle.onpointermove = (e) => {
    if (drag?.id === e.pointerId) resize(drag.width + drag.x - e.clientX);
  };
  handle.onlostpointercapture = (e) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    handle.classList.remove("dragging");
    if (!dock.hidden) rememberWidth(dock.offsetWidth);
  };
  handle.ondblclick = () => rememberWidth(0);
  handle.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    rememberWidth(dock.offsetWidth + (e.key === "ArrowLeft" ? 16 : -16));
  };
  function task(name) {
    current.task = name;
    for (const b of dock.querySelectorAll("[data-task]"))
      b.setAttribute("aria-pressed", String(b.dataset.task === name));
    prompt.placeholder = tasks[name]
      ? tasks[name] + "，可补充具体要求"
      : "例如，补充验收标准，整理章节，再写一段摘要";
    const selected = current.selection;
    scope.hidden = !selected;
    scope.textContent = selected?.invalid
      ? "无法定位选区，请改用源码模式重选 · 取消选区 ×"
      : selected
        ? "仅选区 · " + current.selectedText.slice(0, 36) + " ×"
        : "";
    $("#ai-notice").textContent =
      current.host +
      " · " +
      (selected
        ? "仅发送选区和要求"
        : name === "write"
          ? "仅发送写作要求"
          : "发送当前全文、要求及最近对话") +
      (current.private ? " · 上锁后清空" : "");
  }
  function capture() {
    if (!live(current) || request) return;
    notePlugins.remember();
    const selection = selectedRange();
    current.selection = selection;
    current.selectionSource =
      selection && !selection.invalid ? editor.getValue() : null;
    current.selectedText =
      current.selectionSource?.slice(selection.start, selection.end) ?? "";
    task(current.task);
  }
  for (const event of ["pointerup", "keyup", "select"])
    $("#editor").addEventListener(
      event,
      (e) => {
        if (collapsed || dock.hidden || !live(current)) return;
        const field = editor.vditor[editor.getCurrentMode()].element;
        if (field.contains(e.target)) capture();
      },
      true,
    );
  scope.onclick = () => {
    current.selection = null;
    task(current.task);
  };
  for (const button of dock.querySelectorAll("[data-task]"))
    button.onclick = () => {
      task(current.task === button.dataset.task ? "chat" : button.dataset.task);
      prompt.focus();
    };
  async function open(automatic = false) {
    if (!ready || opening || isReader()) return;
    if (!dock.hidden && !collapsed) {
      collapse();
      return;
    }
    if (current?.stale) detach();
    if (live(current)) {
      reveal();
      if (!current.selection || editor.getSelection()) capture();
      if (!mobile()) prompt.focus({ preventScroll: true });
      return;
    }
    const id = ++loading,
      target = doc;
    const info = await api("ai/info", {});
    if (id !== loading || target !== doc || !ready) return;
    if (!info.enabled) {
      if (
        !automatic &&
        (await confirmAction("尚未启用 AI 写作。现在打开 AI 设置？"))
      ) {
        await $("#settings").onclick();
        if (preferences.open) panel("ai-panel");
      }
      return;
    }
    const priv = !!inside(doc.path);
    const history = priv
      ? (grant.chats?.get(doc.path) ?? { turns: [] })
      : await api("ai/thread", { path: doc.path, action: "load" });
    if (id !== loading || target !== doc || !ready || opening) return;
    const profile = info.profiles[info.provider];
    current = {
      doc,
      editor,
      private: priv,
      host: new URL(profile.base).host,
      version: info.version,
      turns: history.turns,
      tag: history.version,
      task: "chat",
    };
    $("#ai-model-name").textContent = profile.model;
    hide("#ai-retry", true);
    capture();
    reveal();
    log();
    busy(false);
    if (!automatic) prompt.focus({ preventScroll: true });
  }
  async function record(c, turn) {
    if (c.private) {
      c.turns = turn ? [...c.turns, turn].slice(-12) : [];
      (grant.chats ??= new Map()).set(c.doc.path, { turns: c.turns });
    } else {
      const response = await api("ai/thread", {
        path: c.doc.path,
        action: turn ? "add" : "clear",
        turn,
        version: c.tag,
      });
      c.turns = response.turns;
      c.tag = response.version;
    }
  }
  $("#ai-clear-chat").onclick = run(async () => {
    const c = current;
    if (
      !(await confirmAction(
        "清空这篇文档的对话和待审阅建议？正文保持不变。",
      )) ||
      !live(c)
    )
      return;
    busy(true);
    try {
      await record(c, null);
      if (!live(c)) return;
      c.review = c.last = null;
      prompt.value = status.textContent = "";
      hide("#ai-retry");
      renderReview();
      log();
    } finally {
      if (c === current) busy(false);
    }
  });
  function renderReview() {
    const review = current.review,
      container = $("#ai-diff");
    container.replaceChildren();
    hide("#ai-result");
    $("#ai-edit").textContent = "编辑草稿";
    hide("#ai-preview", !review);
    hide("#ai-diff", false);
    if (!review) {
      result.value = "";
      return;
    }
    const pending = review.parts.filter((p) => !p.same && !p.choice);
    if (!pending.length) {
      current.review = null;
      hide("#ai-preview");
      result.value = "";
      return;
    }
    $("#ai-count").textContent = pending.length + " 处修改";
    hide("#ai-insert", !!review.partial || !!review.selection);
    hide("#ai-edit", !!review.partial);
    hide("#ai-decisions", false);
    for (const part of pending) {
      const card = node("div", "", "ai-change");
      for (const [lines, cls, prefix] of [
        [part.old, "remove", "− "],
        [part.next, "add", "+ "],
      ]) {
        if (lines.length)
          card.append(node("pre", prefix + (lines.join("\n") || "空行"), cls));
      }
      const row = node("div", "", "ai-row");
      for (const [label, yes] of [
        ["拒绝", false],
        ["接受", true],
      ]) {
        const button = node("button", label);
        button.onclick = () => decide(yes, part);
        row.append(button);
      }
      card.append(row);
      container.append(card);
    }
  }
  function proposal(c, target, text) {
    const before = target.content,
      after = target.append
        ? before + (before.endsWith("\n") ? "\n" : "\n\n") + text
        : text;
    const normalized =
      before.endsWith("\n") && !after.endsWith("\n") ? after + "\n" : after;
    c.review = { ...target, text, parts: changes(before, normalized) };
    renderReview();
    status.textContent = c.review
      ? "请审阅修改，正文尚未改变"
      : "没有需要修改的内容";
  }
  function valid(review) {
    if (!live(current) || editor.getValue() !== review.expected) {
      status.textContent = "正文已变化，请重新生成建议";
      return false;
    }
    return true;
  }
  function write(review, next) {
    if (!review.applied) current.undo = { before: review.expected };
    editor.setValue(next, false);
    changed();
    review.applied = true;
    current.undo.after = review.expected = editor.getValue();
    undo.disabled = false;
    current.selection = null;
    task("chat");
  }
  async function decide(yes, part) {
    const c = current,
      r = c?.review;
    if (!r || request) return;
    if (yes && !valid(r)) return;
    if (
      yes &&
      !part &&
      !r.selection &&
      !r.append &&
      r.content.trim() &&
      !(await confirmAction(
        "接受所有待审阅修改并自动保存？可在助手中撤销本次修改。",
      ))
    )
      return;
    if (!live(c) || c.review !== r || (yes && !valid(r))) return;
    for (const p of r.parts)
      if (!p.same && !p.choice && (!part || p === part))
        p.choice = yes ? "accept" : "reject";
    r.partial = true;
    if (yes) {
      const text = r.parts
        .flatMap((p) => p.same ?? (p.choice === "accept" ? p.next : p.old))
        .join("\n");
      write(r, r.prefix + text + r.suffix);
    }
    status.textContent = yes ? "已接受修改，可撤销" : "已拒绝建议";
    renderReview();
  }
  $("#ai-apply").onclick = () => decide(true);
  $("#ai-reject").onclick = () => decide(false);
  undo.onclick = () => {
    if (!live(current) || !current.undo) return;
    if (editor.getValue() !== current.undo.after) {
      status.textContent = "正文已手动修改，无法安全撤销";
      return;
    }
    editor.setValue(current.undo.before, false);
    changed();
    current.undo = current.review = null;
    undo.disabled = true;
    renderReview();
    status.textContent = "已撤销上次 AI 修改";
  };
  $("#ai-edit").onclick = () => {
    const r = current.review;
    if (result.hidden) {
      result.value = r.text;
      result.hidden = false;
      hide("#ai-diff");
      hide("#ai-decisions");
      $("#ai-edit").textContent = "更新对比";
      result.focus();
    } else {
      if (!result.value.trim()) return;
      hide("#ai-diff", false);
      proposal(current, r, result.value);
    }
  };
  $("#ai-insert").onclick = run(() => {
    const r = current.review;
    if (!valid(r)) return;
    const text = result.hidden ? r.text : result.value;
    if (!text.trim()) return;
    notePlugins.insert(text);
    current.undo = { before: r.expected, after: editor.getValue() };
    undo.disabled = false;
    current.review = null;
    renderReview();
    status.textContent = "已插入草稿";
  });
  function recent(turns) {
    const items = [];
    for (const t of turns.slice(-6).reverse()) {
      if (JSON.stringify([...items, t]).length > 32000) break;
      items.unshift(t);
    }
    return items;
  }
  async function send(retry = false) {
    const c = current;
    if (!live(c) || request) return;
    const selection = c.selection,
      source = editor.getValue();
    if (selection && (selection.invalid || source !== c.selectionSource)) {
      status.textContent = "请重新选择要编辑的文字，或取消选区";
      return;
    }
    if (retry && c.last.selection !== selection) {
      status.textContent = "选区已变化，请重新输入要求";
      return;
    }
    const mode = retry ? c.last.mode : c.task;
    const instruction = retry ? c.last.instruction : prompt.value.trim();
    if (!instruction && (mode === "chat" || mode === "write")) {
      prompt.focus();
      status.textContent = "请输入要求或选择快捷指令";
      return;
    }
    const question = [tasks[mode], instruction].filter(Boolean).join(" · ");
    const action = selection
      ? mode === "summary"
        ? "summary"
        : "selection"
      : mode;
    const content = selection ? c.selectedText : source;
    if (!["chat", "write"].includes(action) && !content.trim()) {
      status.textContent = "请先提供正文或使用编写";
      return;
    }
    const sent = mode === "write" && !selection ? "" : content;
    const history = selection || mode === "write" ? [] : recent(c.turns);
    if (
      c.private &&
      !(await confirmAction(
        "当前文档已加密。" +
          (selection
            ? "选区和要求"
            : mode === "write"
              ? "写作要求"
              : "解密后的全文、要求和最近对话") +
          "将发送给 " +
          c.host +
          "，是否继续？",
      ))
    )
      return;
    if (!live(c) || editor.getValue() !== source) return;
    const controller = (request = new AbortController());
    busy(true);
    status.textContent = "正在生成…";
    const target = {
      expected: source,
      content,
      selection,
      prefix: selection ? source.slice(0, selection.start) : "",
      suffix: selection ? source.slice(selection.end) : "",
      append: action === "append",
    };
    try {
      const response = await api(
        "ai/generate",
        {
          path: doc.path,
          version: c.version,
          action,
          instruction: selection ? question : instruction || tasks[mode],
          content: sent,
          history,
          confirm: c.private,
        },
        null,
        controller.signal,
      );
      if (request !== controller || !live(c)) return;
      const answer = response.text
        .replace(/^\[\[回答\]\]\s*/, "")
        .replace(/\r\n?/g, "\n");
      const turn = { question, answer };
      let warning = "";
      try {
        await record(c, turn);
      } catch (err) {
        if (request !== controller || !live(c)) return;
        if (err.code === 409) c.stale = true;
        warning = " 对话未保存，" + err.message;
        c.turns = [...c.turns, turn].slice(-12);
      }
      if (request !== controller || !live(c)) return;
      c.last = { mode, instruction, selection };
      hide("#ai-retry", false);
      prompt.value = "";
      task("chat");
      c.review = null;
      hide("#ai-diff", false);
      if (
        action === "summary" ||
        response.text.startsWith("[[回答]]") ||
        editor.getValue() !== source
      ) {
        renderReview();
        status.textContent =
          editor.getValue() === source
            ? "已回复，正文未修改"
            : "正文已变更，仅保留本次回复";
      } else {
        proposal(c, target, answer);
      }
      status.textContent += warning;
      log();
    } catch (err) {
      if (err.code === 409) c.stale = true;
      if (request === controller) status.textContent = err.message;
    } finally {
      if (request === controller) {
        request = null;
        busy(false);
      }
    }
  }
  $("#ai-form").onsubmit = (e) => {
    e.preventDefault();
    send();
  };
  $("#ai-retry").onclick = () => send(true);
  prompt.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
    if (e.key === "Escape") collapse();
  };
  return {
    settings,
    clearSettings,
    detach,
    mounted() {
      reopen.hidden = !collapsed;
      if (restore) {
        restore = false;
        run(() => open(true))();
      }
    },
    moved(move) {
      if (grant?.chats)
        grant.chats = new Map(
          [...grant.chats].map(([path, value]) => [move(path), value]),
        );
    },
    toolbar: () => ({
      name: "ai",
      tip: "AI 助手 (Alt + Shift + K)",
      icon: lucide.createElement(lucide.icons.Sparkles).outerHTML,
      click: run(() => open()),
    }),
  };
})();
