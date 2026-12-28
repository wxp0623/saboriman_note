const installButton = document.querySelector("#install");
if (window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(console.error);
}
window.addEventListener("beforeinstallprompt", (event) => {
  if (matchMedia("(display-mode: standalone)").matches) return;
  event.preventDefault();
  installButton.hidden = false;
  installButton.onclick = () => {
    installButton.hidden = true;
    event.prompt();
  };
});
window.addEventListener("appinstalled", () => {
  installButton.hidden = true;
});
