// Export from the current authorized text. No second document request is needed.
const documentExport = (() => {
  const dialog = document.createElement("dialog");
  dialog.id = "export-dialog";
  dialog.setAttribute("aria-labelledby", "export-title");
  dialog.innerHTML =
    '<header><h2 id="export-title">导出文档</h2><button type="button" aria-label="关闭">×</button></header>' +
    "<p></p><strong hidden>导出的文件不受密码保护，请妥善保管。</strong>" +
    '<button data-format="md">Markdown 原文 <span>.md</span></button>' +
    '<button data-format="html">HTML 网页 <span>.html</span></button>' +
    '<button data-format="print">打印 / 保存为 PDF <span>打印预览</span></button>' +
    '<small role="status"></small>';
  document.body.append(dialog);
  const status = dialog.querySelector("small");
  const controls = dialog.querySelectorAll("[data-format]");
  let active;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const css = `
  .exported {box-sizing:border-box;color:#22332e;background:white;max-width:860px;margin:auto;
    font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere;padding:32px 5%}
  .exported .file-title {font-size:24px;font-weight:650;border-bottom:1px solid #cedbd5;padding-bottom:14px}
  .exported :is(h1,h2,h3,h4,h5,h6) {font-family:inherit;line-height:1.4;text-align:left;letter-spacing:normal;margin:1.4em 0 .55em;break-after:avoid}
  .exported a {color:#176751}
  .exported img {max-width:100%;height:auto;break-inside:avoid}
  .exported blockquote {margin:1em 0;padding:4px 16px;border-left:4px solid #639984;background:#f2f6f4}
  .exported table {border-collapse:collapse;max-width:100%}
  .exported td,.exported th {border:1px solid #ccd6d1;padding:6px 10px}
  .exported th {background:#f2f6f4}
  .exported tr {break-inside:avoid}
  .exported pre,.exported code {font-family:Consolas,monospace;font-size:14px;background:#f3f6f5;color:#20372e}
  .exported pre {white-space:pre-wrap;padding:12px 16px;border-radius:6px}
  .exported pre code {white-space:inherit;display:block;padding:0;overflow:visible}
  .exported .hljs-keyword {color:#a3223c}
  .exported .hljs-string {color:#135285}
  .exported .hljs-number,.exported .hljs-title {color:#6540b2}
  .exported .hljs-comment {color:#59695f}
  @media print { @page {margin:16mm} .exported {padding:0;max-width:none;font-size:11pt} }
  `;
  function cancel() {
    if (!active) return;
    const { work, print } = active;
    active = null;
    work
      ?.querySelectorAll(".language-echarts,.language-mindmap")
      .forEach((el) => window.echarts?.getInstanceByDom(el)?.dispose());
    work?.remove();
    print?.remove();
    document.body.classList.remove("printing-note");
    dialog.close();
    dialog.querySelector("p").textContent = "";
    status.textContent = "";
  }
  function open(note) {
    cancel();
    active = {
      note,
      title: note.name.replace(/\.(md|markdown)$/i, "") || "文档",
    };
    dialog.querySelector("p").textContent = active.title;
    dialog.querySelector("strong").hidden = !note.sensitive;
    controls.forEach((button) => (button.disabled = false));
    dialog.showModal();
  }
  function download(filename, type, content) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([content], { type: type + ";charset=utf-8" }),
    );
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  async function render(job) {
    const work = (job.work = document.createElement("div"));
    work.className = "export-work";
    work.setAttribute("aria-hidden", "true");
    work.inert = true;
    document.body.append(work);
    const dark = document.body.classList.contains("dark");
    await Vditor.preview(work, normalizePicHostImages(job.note.content), {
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
    const end = Date.now() + 12000;
    while (
      active === job &&
      Date.now() < end &&
      diagrams.some(
        (el) =>
          !el.querySelector("canvas,svg") &&
          !el.classList.contains("vditor-reset--error"),
      )
    )
      await delay(80);
    if (active !== job) return;
    for (const el of diagrams) {
      const chart = window.echarts?.getInstanceByDom(el);
      let src;
      if (chart) {
        src = chart.getDataURL({
          type: "png",
          pixelRatio: 2,
          backgroundColor: dark ? "#202426" : "white",
        });
      } else {
        const svg = el.querySelector("svg");
        if (!svg) continue;
        src =
          "data:image/svg+xml;charset=utf-8," +
          encodeURIComponent(new XMLSerializer().serializeToString(svg));
      }
      const img = new Image();
      img.alt = "图表";
      img.src = src;
      el.replaceWith(img);
    }
    work
      .querySelectorAll(".vditor-copy,script,iframe,button,textarea,form,style")
      .forEach((el) => el.remove());
    const output = document.createElement("div");
    output.className = "exported";
    const heading = document.createElement("div");
    heading.className = "file-title";
    heading.textContent = job.title;
    output.append(
      heading,
      DOMPurify.sanitize(work.innerHTML, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { html: true },
        FORBID_TAGS: [
          "style",
          "script",
          "object",
          "iframe",
          "embed",
          "form",
          "base",
          "meta",
          "link",
          "video",
          "audio",
        ],
        FORBID_ATTR: ["style", "srcset", "contenteditable", "autofocus"],
        ALLOW_DATA_ATTR: false,
      }),
    );
    return output;
  }
  function htmlFile(job, output) {
    const page = document.implementation.createHTMLDocument(job.title);
    page.head.insertAdjacentHTML(
      "afterbegin",
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: https:; base-uri \'none\'; form-action \'none\'">',
    );
    const style = page.createElement("style");
    // Preserve the site's external image allowlist in the downloaded page.
    const policy = page.querySelector("meta[http-equiv]");
    policy.content = policy.content.replace(
      "img-src data: https:",
      "img-src data: " + imageHosts.join(" "),
    );
    style.textContent = css;
    page.head.append(style);
    page.body.append(output);
    return "<!doctype html>\n" + page.documentElement.outerHTML;
  }
  async function printFile(job, output) {
    job.print = output;
    const style = document.createElement("style");
    style.textContent = css;
    output.prepend(style);
    document.body.append(output);
    for (const img of output.querySelectorAll("img")) img.loading = "eager";
    await Promise.race([
      Promise.allSettled(
        [...output.querySelectorAll("img")].map((img) => img.decode()),
      ),
      delay(8000),
    ]);
    if (active !== job) return;
    dialog.close();
    document.body.classList.add("printing-note");
    const previous = document.title;
    const previousURL = location.href;
    if (location.hash)
      history.replaceState(history.state, "", location.pathname);
    document.title = job.title;
    try {
      window.print();
    } finally {
      document.title = previous;
      if (location.href !== previousURL)
        history.replaceState(history.state, "", previousURL);
    }
  }
  async function run(format) {
    const job = active;
    if (!job) return;
    controls.forEach((button) => (button.disabled = true));
    status.textContent = "正在准备文档…";
    try {
      if (format === "md") {
        const { content, bom, newline } = job.note;
        const line = { CRLF: "\r\n", CR: "\r" }[newline] || "\n";
        download(
          job.title + ".md",
          "text/markdown",
          (bom ? "\uFEFF" : "") + content.replace(/\r\n?|\n/g, line),
        );
      } else {
        const output = await render(job);
        if (active !== job) return;
        if (format === "html")
          download(job.title + ".html", "text/html", htmlFile(job, output));
        else await printFile(job, output);
      }
    } catch (err) {
      if (active === job) tell("导出失败，请检查文档后重试");
    } finally {
      if (active === job) cancel();
    }
  }
  dialog.querySelector("header button").onclick = cancel;
  dialog.oncancel = cancel;
  controls.forEach(
    (button) => (button.onclick = () => run(button.dataset.format)),
  );
  return { open, cancel };
})();
