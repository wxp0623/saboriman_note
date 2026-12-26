const $ = (s) => document.querySelector(s);
function tell(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  setTimeout(() => ($("#toast").hidden = true), 2500);
}
const id = location.hash.slice(1);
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
      hljs: { enable: true, style: "github", renderMenu: bindCodeCopy },
      render: { media: { enable: false } },
      transform: cleanMarkdown,
      theme: { current: "light", path: "/vditor/dist/css/content-theme" },
    });
    renderYouTube($("#editor"));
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
  $("#reader").hidden = true;
  $("#filename").textContent = "";
  document.title = "saboriman";
  $("#document").replaceChildren();
  $("#password").value = "";
};
load();
