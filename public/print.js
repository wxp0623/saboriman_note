// Mermaid can place several sub-day ticks with the same date on a short timeline.
function fitTimeline(svg) {
  if (!svg.querySelector(".task")) return;
  const bounds = svg.getBoundingClientRect();
  let edge = bounds.left;
  let previous;
  for (const label of svg.querySelectorAll(".tick text")) {
    const box = label.getBoundingClientRect();
    if (
      label.textContent === previous ||
      box.left < edge ||
      box.right > bounds.right
    ) {
      label.remove();
      continue;
    }
    previous = label.textContent;
    edge = box.right + 6;
  }
}

(async () => {
  const { content, title } = window.printNote;
  delete window.printNote;
  document.title = title;
  const preview = document.getElementById("preview");
  const current = () =>
    preview.isConnected && window.document === preview.ownerDocument;
  try {
    await renderForExport(preview, content, false, current, fitTimeline);
    if (!current()) return;
    // Vditor puts figures in code fences. Remove their code layout before pagination.
    for (const img of preview.querySelectorAll("img.export-chart")) {
      const figure = document.createElement("figure");
      figure.className = "diagram";
      (img.closest("pre") || img).replaceWith(figure);
      figure.append(img);
    }
    const deadline = Date.now() + 8000;
    while (
      current() &&
      Date.now() < deadline &&
      (preview.querySelector(
        "pre > code:not(.hljs):not([class*='language-math']):not(.vditor-reset--error)",
      ) ||
        [...document.querySelectorAll("link[rel=stylesheet]")].some(
          (link) => !link.sheet,
        ))
    )
      await exportDelay(50);
    if (!current()) return;
    await preparePrint(preview);
    if (!current()) return;
    for (const block of preview.querySelectorAll("pre,blockquote,table")) {
      if (block.offsetHeight < 360) block.classList.add("compact");
    }
    window.print();
  } catch (error) {
    console.error(error);
    if (current()) window.parent.tell("PDF 排版失败，请检查图表后重试");
  }
})();
