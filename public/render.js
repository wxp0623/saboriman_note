// Some exports escape both the opening parenthesis and the protocol colon.
// Leave examples in code blocks and inline code untouched.
function normalizePicHostImages(markdown) {
  if (!markdown.includes("]\\(")) return markdown;
  let fence = "";
  return markdown
    .split("\n")
    .map((line) => {
      const marker = line.match(/^ {0,3}([\x60]{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
        return line;
      }
      if (fence || /^(?: {4}|\t)/.test(line)) return line;
      return line.replace(
        /(\x60+).*?\1|(!\[[^\]\n]*\])\\\(https\\?:\/\/([a-z0-9.-]+)\/([^\s()<>\\]+)\\?\)/gi,
        (match, code, label, host, path) => {
          if (code) return match;
          const origin = "https://" + host.toLowerCase();
          if (!imageHosts.includes(origin)) return match;
          return label + "(" + origin + "/" + path + ")";
        },
      );
    })
    .join("\n");
}
window.renderGraphviz = async (element, dot) => {
  let worker, timer;
  try {
    worker = new Worker("/vditor/dist/js/graphviz/full.render.js");
    const viz = new window.Viz({ worker });
    const svg = await Promise.race([
      viz.renderSVGElement(dot),
      new Promise((_, reject) => {
        worker.onerror = () => reject(new Error("渲染器加载失败"));
        timer = setTimeout(() => reject(new Error("渲染超时")), 15000);
      }),
    ]);
    if (!element.isConnected) return;
    element.replaceChildren(
      DOMPurify.sanitize(svg.outerHTML, {
        USE_PROFILES: { svg: true },
        FORBID_TAGS: ["style", "foreignObject", "image"],
        RETURN_DOM_FRAGMENT: true,
      }),
    );
  } catch (error) {
    element.textContent = "Graphviz 渲染失败：" + (error.message || error);
    element.classList.add("vditor-reset--error");
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
};

// Vditor's inline copy handlers are blocked by the site's script policy.
function bindCodeCopy(code, menu) {
  const button = menu.querySelector("span");
  const source = menu.querySelector("textarea");
  button.removeAttribute("onmouseover");
  button.removeAttribute("onclick");
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(source.value);
      } else {
        // The LAN HTTP deployment does not have the secure Clipboard API.
        source.select();
        const copied = document.execCommand("copy");
        source.blur();
        if (!copied) throw Error();
      }
      tell("代码已复制");
    } catch {
      tell("浏览器未允许复制，请选中代码手动复制");
    }
  });
}
function youtubeEmbed(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  )
    return null;
  let id;
  if (url.hostname === "youtu.be") id = url.pathname.slice(1);
  else if (
    [
      "youtube.com",
      "www.youtube.com",
      "m.youtube.com",
      "www.youtube-nocookie.com",
    ].includes(url.hostname)
  ) {
    id =
      url.pathname === "/watch"
        ? url.searchParams.get("v")
        : url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})\/?$/)?.[1];
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const embed = new URL("https://www.youtube-nocookie.com/embed/" + id);
  embed.searchParams.set("autoplay", "1");
  return embed.href;
}
const playButtons = new WeakMap();
const previewVisibility = new MutationObserver(([{ target }]) => {
  if (target.style.display !== "none") return;
  for (const frame of target.querySelectorAll("iframe.youtube-player")) {
    const button = playButtons.get(frame);
    if (button) frame.replaceWith(button);
  }
});
function renderYouTube(preview) {
  previewVisibility.observe(preview, {
    attributes: true,
    attributeFilter: ["style"],
  });
  for (const link of preview.querySelectorAll(".vditor-reset a[href]")) {
    const src = youtubeEmbed(link.href);
    if (!src || link.closest("pre,code")) continue;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "youtube-play";
    button.textContent = "▶ 播放 YouTube 视频";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const frame = document.createElement("iframe");
      frame.className = "youtube-player";
      frame.title = link.textContent || "YouTube 视频";
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.allowFullscreen = true;
      frame.src = src;
      playButtons.set(frame, button);
      button.replaceWith(frame);
    });
    link.after(button);
  }
}
const cleanMarkdown = (html) =>
  DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "style",
      "form",
      "iframe",
      "object",
      "embed",
      "video",
      "audio",
      "base",
      "meta",
      "link",
    ],
    FORBID_ATTR: ["style", "srcset"],
  });

const exportDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function renderForExport(work, content, dark, isCurrent, prepareSvg) {
  await Vditor.preview(work, normalizePicHostImages(content), {
    cdn: "/vditor",
    lang: "zh_CN",
    icon: "",
    mode: dark ? "dark" : "light",
    markdown: { sanitize: true },
    render: { media: { enable: false } },
    hljs: { enable: true, style: dark ? "github-dark" : "github" },
    theme: {
      current: dark ? "dark" : "light",
      path: "/vditor/dist/css/content-theme",
    },
    transform: cleanMarkdown,
  });
  // Diagram plugins render asynchronously after Vditor.preview resolves.
  const diagrams = [
    ...work.querySelectorAll(
      ".language-echarts,.language-mindmap,.language-graphviz,.language-mermaid,.language-flowchart,.language-wavedrom,.language-markmap",
    ),
  ];
  const end = Date.now() + 16000;
  while (
    isCurrent() &&
    Date.now() < end &&
    diagrams.some(
      (el) =>
        !el.querySelector("canvas,svg") &&
        !el.classList.contains("vditor-reset--error"),
    )
  )
    await exportDelay(80);
  if (!isCurrent()) return;
  for (const el of diagrams) {
    const chart = window.echarts?.getInstanceByDom(el);
    let src;
    if (chart) {
      // A canvas exists before ECharts finishes animating the series.
      const options = chart.getOption();
      options.animation = false;
      for (const series of options.series || []) series.animation = false;
      chart.setOption(options, { notMerge: true, silent: true });
      src = chart.getDataURL({
        type: "png",
        pixelRatio: 2,
        backgroundColor: dark ? "#202426" : "white",
      });
    } else {
      const svg = el.querySelector("svg");
      if (!svg) continue;
      prepareSvg?.(svg);
      src =
        "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(new XMLSerializer().serializeToString(svg));
    }
    const img = new Image();
    img.className = "export-chart";
    img.alt = "图表";
    img.src = src;
    chart?.dispose();
    el.replaceWith(img);
  }
}
// 用浏览器按整列内容测量自然宽度。短列保留原宽，较长列按需求分配余量。
function fitPrintTables(output) {
  const tables = [...output.querySelectorAll("table")].filter(
    (table) =>
      table.rows.length && !table.querySelector("table, [colspan], [rowspan]"),
  );
  for (const table of tables) {
    table.style.maxWidth = "none";
    table.style.width = "max-content";
  }
  const layouts = tables.map((table) => {
    const cells = [...table.rows[0].cells];
    // 为折叠边框和打印时的像素取整预留少量空间。
    const widths = cells.map(
      (cell) => Math.ceil(cell.getBoundingClientRect().width) + 4,
    );
    const available = table.parentElement.clientWidth - 2;
    const total = widths.reduce((sum, w) => sum + w, 0);
    if (available <= 0 || total <= available) return null;
    const base = widths.map((w) => Math.min(w, available / cells.length));
    const reserved = base.reduce((sum, w) => sum + w, 0);
    const scale = (available - reserved) / (total - reserved);
    return widths.map((w, i) => (base[i] + (w - base[i]) * scale) / available);
  });
  tables.forEach((table, i) => {
    table.style.removeProperty("max-width");
    table.style.width = "100%";
    layouts[i]?.forEach((ratio, column) => {
      table.rows[0].cells[column].style.width = ratio * 100 + "%";
    });
  });
}
async function preparePrint(output) {
  for (const img of output.querySelectorAll("img")) img.loading = "eager";
  await Promise.race([
    Promise.allSettled(
      [...output.querySelectorAll("img")].map((img) => img.decode()),
    ),
    exportDelay(8000),
  ]);
  await document.fonts.ready;
  fitPrintTables(output);
}

// 分享页滚动整个窗口，参照模式仅滚动正文区域。
function createPreviewOutline(
  toggle,
  layout,
  scrollport = window,
  topButton = null,
) {
  const narrow = matchMedia("(max-width: 900px)");

  const contents = $("#contents");
  const sections = $("#sections");
  let headings = [],
    active = -1,
    scheduled = false;
  function refreshPosition() {
    scheduled = false;
    if (topButton) topButton.hidden = scrollY < 260;
    if (!headings.length) return;
    const threshold =
      scrollport === window ? 100 : scrollport.getBoundingClientRect().top + 32;
    let low = 0,
      high = headings.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (headings[mid].getBoundingClientRect().top <= threshold) low = mid + 1;
      else high = mid;
    }
    const scroller =
      scrollport === window ? document.documentElement : scrollport;
    const atEnd =
      scroller.scrollTop > 0 &&
      scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    const next = atEnd ? headings.length - 1 : Math.max(0, low - 1);
    if (active === next) return;
    const buttons = sections.children;
    buttons[active]?.removeAttribute("aria-current");
    active = next;
    const current = buttons[next];
    current.setAttribute("aria-current", "location");
    if (!contents.hidden) {
      const box = current.getBoundingClientRect(),
        panel = contents.getBoundingClientRect();
      if (box.top < panel.top || box.bottom > panel.bottom)
        contents.scrollTop += box.top - panel.top - panel.height / 2;
    }
  }
  function schedulePosition() {
    if (!scheduled) requestAnimationFrame(refreshPosition);
    scheduled = true;
  }
  function setOutline(open) {
    contents.hidden = !open || !headings.length;
    toggle.setAttribute("aria-expanded", String(!contents.hidden));
    layout.classList.toggle("expanded", !contents.hidden);
    if (!contents.hidden) {
      $("#sections [aria-current]")?.removeAttribute("aria-current");
      active = -1;
    }
    schedulePosition();
  }
  function build(view) {
    active = -1;
    observer.disconnect();
    observer.observe(view);
    headings = Array.from(view.querySelectorAll("h1,h2,h3,h4,h5,h6")).filter(
      (h) => h.textContent.trim() && !h.closest("pre,svg,code"),
    );
    toggle.hidden = !headings.length;
    const base = headings.reduce(
      (level, h) => Math.min(level, Number(h.tagName[1])),
      6,
    );
    sections.replaceChildren(
      ...headings.map((h) => {
        const b = document.createElement("button");
        b.textContent = h.textContent.trim();
        b.style.paddingLeft = 12 + (Number(h.tagName[1]) - base) * 12 + "px";
        // The URL fragment holds the share token, so never navigate by heading ID.
        b.onclick = () => {
          if (narrow.matches) setOutline(false);
          h.scrollIntoView({ block: "start" });
        };
        return b;
      }),
    );
    setOutline(!narrow.matches);
  }
  toggle.addEventListener("click", () => {
    if (headings.length) setOutline(contents.hidden);
  });
  if (topButton)
    topButton.onclick = () => {
      if (narrow.matches) setOutline(false);
      window.scrollTo({
        top: 0,
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    };
  scrollport.addEventListener("scroll", schedulePosition, { passive: true });
  window.addEventListener("resize", schedulePosition);
  narrow.onchange = () => {
    if (headings.length) setOutline(!narrow.matches);
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !contents.hidden) {
      setOutline(false);
      toggle.focus();
    }
  });
  document.addEventListener("click", (e) => {
    if (
      narrow.matches &&
      !contents.hidden &&
      !contents.contains(e.target) &&
      !toggle.contains(e.target)
    )
      setOutline(false);
  });

  const observer = new ResizeObserver(schedulePosition);
  function clear() {
    observer.disconnect();
    headings = [];
    active = -1;
    sections.replaceChildren();
    setOutline(false);
  }
  return { build, clear };
}
