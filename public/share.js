const $ = (s) => document.querySelector(s);
function tell(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  setTimeout(() => ($("#toast").hidden = true), 2500);
}
const id = location.hash.slice(1);
const theme = $("#theme");
const themeKey = "saboriman.reader.theme";
const contentThemes = "/vditor/dist/css/content-theme";
try {
  const saved =
    localStorage.getItem(themeKey) || localStorage.getItem("saboriman.theme");
  if ([...theme.options].some((option) => option.value === saved))
    theme.value = saved;
} catch {}
function applyTheme() {
  const dark = theme.selectedOptions[0].hasAttribute("data-dark");
  document.body.dataset.theme = theme.value;
  document.body.classList.toggle("dark", dark);
  const current = dark ? "dark" : "light";
  const code = dark ? "github-dark" : "github";
  Vditor.setContentTheme(current, contentThemes);
  Vditor.setCodeTheme(code, "/vditor");
  return { current, code };
}
theme.onchange = () => {
  applyTheme();
  try {
    localStorage.setItem(themeKey, theme.value);
  } catch {}
};
const initial = applyTheme();
const outline = createPreviewOutline(
  $("#toggle-outline"),
  $(".reading-layout"),
  window,
  $("#back-top"),
);
new ResizeObserver(() => {
  for (const el of $("#document").querySelectorAll(
    ".language-echarts,.language-mindmap",
  ))
    window.echarts?.getInstanceByDom(el)?.resize();
}).observe($("#document"));
async function load(password) {
  $("#error").textContent = "";
  $("#gate button").disabled = true;
  try {
    const response = await fetch("/api/v1/shared", {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, password }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.message);
    if (data.requiresPassword) {
      $("#message").textContent = "这篇文档已设置访问密码";
      $("#gate").hidden = false;
      $("#password").focus();
      return;
    }
    $("#password").value = "";
    const title = data.name.replace(/\.(?:md|markdown)$/i, "");
    $("#filename").textContent = title;
    document.title = title;
    $("#login").hidden = true;
    $("#reader").hidden = false;
    await Vditor.preview($("#document"), normalizePicHostImages(data.content), {
      cdn: "/vditor",
      lang: "zh_CN",
      markdown: { sanitize: true },
      mode: initial.current,
      hljs: { enable: true, style: initial.code, renderMenu: bindCodeCopy },
      render: { media: { enable: false } },
      transform: cleanMarkdown,
      theme: { current: initial.current, path: contentThemes },
    });
    renderYouTube($("#editor"));
    outline.build($("#document"));
    const sensitive = !!password;
    $("#export").onclick = () =>
      documentExport.open({
        name: data.name,
        content: data.content,
        sensitive,
      });
    $("#export").hidden = false;
  } catch (err) {
    $("#reader").hidden = true;
    $("#login").hidden = false;
    $("#message").textContent = "无法打开文档";
    $("#error").textContent = err.message;
    $("#password").select();
  } finally {
    $("#gate button").disabled = false;
  }
}
$("#signin").onsubmit = (e) => {
  e.preventDefault();
  load($("#password").value);
};
window.onhashchange = () => location.reload();
window.onpageshow = (e) => {
  if (e.persisted) location.reload();
};
window.onpagehide = () => {
  documentExport.cancel();
  $("#export").onclick = null;
  $("#export").hidden = true;
  $("#reader").hidden = true;
  outline.clear();
  $("#filename").textContent = "";
  document.title = "saboriman";
  $("#document").replaceChildren();
  $("#password").value = "";
};
load();
