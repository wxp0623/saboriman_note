// 只打包清单内的文件，即使本地另有挂载目录、密钥或旧提交也不会递归收集。
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";

const files = [
  ".dockerignore",
  ".env.example",
  ".gitignore",
  ".nvmrc",
  "Dockerfile",
  "compose.yaml",
  "README.md",
  "docs/usage.md",
  "package.json",
  "package-lock.json",
  "scripts/package-source.mjs",
  "server.mjs",
  "ai.mjs",
  "public/ai.js",
  "images.mjs",
  "providers.mjs",
  "storage.mjs",
  "test.mjs",
  "public/app.js",
  "public/export.js",
  "public/index.html",
  "public/install.js",
  "public/icon.svg",
  "public/icon-192.png",
  "public/icon-512.png",
  "public/manifest.webmanifest",
  "public/plugins.js",
  "public/print.css",
  "public/print.js",
  "public/render.js",
  "public/share.html",
  "public/share.js",
  "public/style.css",
  "public/sw.js",
];
const pack = tar.pack();
const output = buffer(pack);
for (const file of files) {
  if (!lstatSync(file).isFile()) throw Error("不是普通文件：" + file);
  pack.entry(
    { name: "saboriman-note/" + file, mode: 0o644, mtime: new Date(0) },
    readFileSync(file),
  );
}
pack.finalize();
mkdirSync("dist", { recursive: true });
const archive = "dist/saboriman-note.tar.gz";
writeFileSync(archive, gzipSync(await output));
console.log(archive, files.length, "个文件");
