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
async function preparePrint(output) {
  for (const img of output.querySelectorAll("img")) img.loading = "eager";
  await Promise.race([
    Promise.allSettled(
      [...output.querySelectorAll("img")].map((img) => img.decode()),
    ),
    exportDelay(8000),
  ]);
  await document.fonts.ready;
}
