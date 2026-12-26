(async () => {
  const { content, title } = window.printNote;
  delete window.printNote;
  document.title = title;
  const preview = document.getElementById("preview");
  const style = document.createElement("style");
  style.textContent = `
    @page {margin:16mm}
    body {margin:0}
    #preview {width:800px; -webkit-print-color-adjust:exact; print-color-adjust:exact}
    #preview img {max-width:100%;height:auto;break-inside:avoid}
    #preview table th {background:#dce8e3}
    #preview tbody tr:nth-child(odd) td {background:white}
    #preview tbody tr:nth-child(even) td {background:#edf3f0}
    #preview :is(pre,code,.hljs,blockquote) {background-color:#edf3f0!important}
    #preview pre:has(> img) {background:transparent!important}
    #preview pre, #preview pre code {white-space:pre-wrap;overflow-wrap:anywhere;overflow:visible}
    #preview blockquote {padding:4px 16px}
    #preview .vditor-copy {display:none}
    @media print {#preview {width:auto}}
  `;
  document.head.append(style);
  await renderForExport(preview, content, false, () => preview.isConnected);
  await preparePrint(preview);
  if (preview.isConnected) window.print();
})();
