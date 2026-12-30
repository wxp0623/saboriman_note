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
  const css = `
  .exported {box-sizing:border-box;color:#22332e;background:white;max-width:860px;margin:auto;
    font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere;padding:32px 5%}
  .exported .file-title {font-size:24px;font-weight:650;border-bottom:1px solid #cedbd5;padding-bottom:14px}
  .exported :is(h1,h2,h3,h4,h5,h6) {font-family:inherit;line-height:1.4;text-align:left;letter-spacing:normal;margin:1.4em 0 .55em;break-after:avoid}
  .exported a {color:#176751}
  .exported img {max-width:100%;height:auto;break-inside:avoid}
  .exported blockquote {margin:1em 0;padding:4px 16px;border-left:4px solid #639984;background:#f2f6f4}
  .exported .callout-info {font-weight:600;color:#26634f}
  .exported table {border-collapse:collapse;max-width:100%}
  .exported td,.exported th {border:1px solid #ccd6d1;padding:6px 10px}
  .exported th {background:#dce8e3}
  .exported tbody tr:nth-child(even) td {background:#edf3f0}
  .exported {-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .exported tr {break-inside:avoid}
  .exported pre,.exported code {font-family:Consolas,monospace;font-size:14px;background:#f3f6f5;color:#20372e}
  .exported pre {white-space:pre-wrap;padding:12px 16px;border-radius:6px}
  .exported pre code {white-space:inherit;display:block;padding:0;overflow:visible}
  .exported .hljs-keyword {color:#a3223c}
  .exported .hljs-string {color:#135285}
  .exported .hljs-number,.exported .hljs-title {color:#6540b2}
  .exported .hljs-comment {color:#59695f}
  @media print {
    @page {margin:16mm}
    .exported {padding:0;max-width:none;font-size:11pt}
    .exported table {width:100%;table-layout:auto}
    .exported tr:not(:has(> :nth-child(11))) > th {box-sizing:border-box;min-width:calc(2em + 22px)}
    .exported :is(th,td) {white-space:normal;overflow-wrap:anywhere}
  }
  `;
  function cancel() {
    if (!active) return;
    const { work, print } = active;
    active.abortPrint?.();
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
    await renderForExport(work, job.note.content, dark, () => active === job);
    if (active !== job) return;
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
  async function printEditor(job) {
    const frame = (job.print = document.createElement("iframe"));
    frame.id = "note-print";
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText =
      "position:fixed;left:-210mm;top:0;width:178mm;height:262mm;border:0";
    document.body.append(frame);
    const doc = frame.contentDocument;
    const page =
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/vditor/dist/index.css">' +
      '<link rel="stylesheet" href="/print.css">' +
      '<script src="/clean.js"></script><script src="/json5.js"></script>' +
      '<script src="/vditor/dist/index.min.js"></script><script src="/render.js"></script>' +
      '<div id="preview"></div><script src="/print.js"></script>';

    // Only trusted static markup goes into the frame. Pass the note as data.
    doc.open();
    const loaded = new Promise((resolve) => {
      job.abortPrint = resolve;
      frame.contentWindow.addEventListener("load", resolve, { once: true });
    });
    doc.write(page);
    doc.close();
    await loaded;
    if (active !== job) return;
    const win = frame.contentWindow;
    await win.prepareNote(job.note.content, job.title);
    if (active !== job) return;
    dialog.close();
    const previous = document.title;
    try {
      document.title = job.title;
      await win.print();
    } finally {
      document.title = previous;
    }
  }
  async function printFile(job, output) {
    job.print = output;
    const style = document.createElement("style");
    style.textContent = css;
    output.prepend(style);
    document.body.append(output);
    output.style.maxWidth = "178mm";
    await preparePrint(output);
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
      } else if (format === "print" && job.note.editorPrint) {
        await printEditor(job);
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
