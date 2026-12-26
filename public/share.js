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
const narrow = matchMedia("(max-width: 900px)");
const toggle = $("#toggle-outline");
const contents = $("#contents");
const topButton = $("#back-top");
let headings = [],
  active = -1,
  scheduled = false;
function refreshPosition() {
  scheduled = false;
  topButton.hidden = scrollY < 260;
  if (!headings.length) return;
  let low = 0,
    high = headings.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (headings[mid].getBoundingClientRect().top <= 100) low = mid + 1;
    else high = mid;
  }
  const atEnd =
    scrollY > 0 &&
    scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const next = atEnd ? headings.length - 1 : Math.max(0, low - 1);
  if (active === next) return;
  const buttons = $("#sections").children;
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
  $(".reading-layout").classList.toggle("expanded", !contents.hidden);
  if (!contents.hidden) {
    $("#sections [aria-current]")?.removeAttribute("aria-current");
    active = -1;
  }
  schedulePosition();
}
function buildOutline() {
  headings = Array.from(
    $("#document").querySelectorAll("h1,h2,h3,h4,h5,h6"),
  ).filter((h) => h.textContent.trim() && !h.closest("pre,svg,code"));
  toggle.hidden = !headings.length;
  const base = headings.reduce(
    (level, h) => Math.min(level, Number(h.tagName[1])),
    6,
  );
  $("#sections").replaceChildren(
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
toggle.onclick = () => setOutline(contents.hidden);
topButton.onclick = () => {
  if (narrow.matches) setOutline(false);
  window.scrollTo({
    top: 0,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth",
  });
};
window.addEventListener("scroll", schedulePosition, { passive: true });
window.addEventListener("resize", schedulePosition);
narrow.onchange = () => setOutline(!narrow.matches);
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
new ResizeObserver(() => {
  for (const el of $("#document").querySelectorAll(
    ".language-echarts,.language-mindmap",
  ))
    window.echarts?.getInstanceByDom(el)?.resize();
  schedulePosition();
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
    buildOutline();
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
  headings = [];
  $("#sections").replaceChildren();
  $("#filename").textContent = "";
  document.title = "saboriman";
  $("#document").replaceChildren();
  $("#password").value = "";
};
load();
