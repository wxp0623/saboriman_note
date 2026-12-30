import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { hash as hashPassword, verify } from "@node-rs/argon2";
import { Encrypter, Decrypter } from "age-encryption";
import tar from "tar-stream";
import { buffer } from "node:stream/consumers";
export function check(ok, status = 400, message = "路径或参数无效") {
  if (!ok) throw Object.assign(new Error(message), { status });
}
const root = fs.realpathSync(process.env.NOTES_ROOT || "notes"),
  dev = fs.statSync(root).dev;
const internal = path.join(root, ".vditor-internal"),
  journal = path.join(internal, "transaction"),
  backup = path.join(internal, "source");
const MB = 1048576,
  md = /\.(md|markdown)$/i,
  reserved = /\.age$/i;
const join = (p, n) => (p ? p + "/" + n : n);
const hash = (b) => '"' + createHash("sha256").update(b).digest("hex") + '"';
function validate(p) {
  check(typeof p === "string" && p.split("/").length <= 32);
  for (const n of p.split("/"))
    check(
      n &&
        n === n.trim() &&
        !/^[.]|[\\/:*?"<>|\p{Cc}]/u.test(n) &&
        !reserved.test(n) &&
        Buffer.byteLength(n) <= 255 &&
        !/^(con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(n) &&
        !n.endsWith(".") &&
        n.isWellFormed(),
    );
}
function stat(f) {
  const s = fs.lstatSync(f);
  check(
    s.dev === dev &&
      !s.isSymbolicLink() &&
      (s.isDirectory() || (s.isFile() && s.nlink === 1)),
    403,
    "不支持链接、跨设备或特殊文件",
  );
  return s;
}
function raw(f, limit = 40 * MB) {
  const s = stat(f);
  check(s.isFile() && s.size <= limit, 413, "文件过大或类型无效");
  const before = fs.lstatSync(f, { bigint: true });
  const fd = fs.openSync(
    f,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    const v = fs.fstatSync(fd, { bigint: true });
    check(
      v.ino === before.ino &&
        (v.dev === before.dev ||
          (process.platform === "win32" && before.dev === 0n)) &&
        v.nlink === 1n,
      409,
    );
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function sync(dir) {
  if (process.platform === "win32") return;
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function write(f, b, tag) {
  const dir = path.dirname(f),
    tmp = path.join(dir, "." + randomUUID());
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, b);
      if (tag) fs.fchmodSync(fd, stat(f).mode & 0o666);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (tag) {
      match(tag, hash(raw(f)));
      fs.renameSync(tmp, f);
    } else {
      if (process.platform === "win32")
        fs.copyFileSync(tmp, f, fs.constants.COPYFILE_EXCL);
      else fs.linkSync(tmp, f);
      fs.unlinkSync(tmp);
    }
    sync(dir);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return hash(b);
}
function match(a, b) {
  check(a, 428, "缺少版本");
  check(a === b, 412, "文件已更新，请合并后保存");
}
function decode(b) {
  check(b.length <= 5 * MB, 413, "文档超过 5 MiB");
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    check(false, 415, "文档不是有效的 UTF-8");
  }
  const lines = new Set(content.match(/\r\n|\r|\n/g));
  return {
    bom: b.subarray(0, 3).equals(Buffer.from([239, 187, 191])),
    newline:
      lines.size > 1
        ? "混合"
        : lines.has("\r\n")
          ? "CRLF"
          : lines.has("\r")
            ? "CR"
            : "LF",
    content: content.replace(/\r\n?/g, "\n"),
  };
}
function node(parent, name, dir, encrypted = false) {
  return { path: join(parent, name), name, dir, encrypted };
}
function list(f, p, strict = false) {
  const items = new Map();
  for (const disk of fs.readdirSync(f)) {
    try {
      const s = stat(path.join(f, disk)),
        folder = s.isDirectory(),
        vault = !folder && disk.endsWith(".tar.age"),
        encrypted =
          vault ||
          (!folder && disk.endsWith(".age") && md.test(disk.slice(0, -4)));
      const name = vault
        ? disk.slice(0, -8)
        : encrypted
          ? disk.slice(0, -4)
          : disk;
      validate(join(p, name));
      check(folder || vault || md.test(name));
      check(!strict || !encrypted);
      const item = node(p, name, folder || vault, encrypted);
      if (items.has(name)) item.conflict = true;
      items.set(name, item);
    } catch {
      check(!strict, 409, "目录含隐藏、独立加密或不支持的项目：" + disk);
    }
  }
  return [...items.values()];
}
function limits(map) {
  let size = 0;
  for (const [key, b] of map) {
    validate(key);
    if (b) {
      check(md.test(key));
      decode(b);
      size += b.length;
    }
    const parent = path.posix.dirname(key);
    check(parent === "." || map.get(parent) === null);
  }
  check(map.size <= 1000 && size <= 32 * MB, 413, "加密目录超过限制");
  return size;
}
async function pack(map) {
  limits(map);
  const stream = tar.pack(),
    out = buffer(stream);
  for (const [name, b] of map)
    stream.entry(
      {
        name,
        type: b ? "file" : "directory",
        mode: b ? 0o600 : 0o700,
        mtime: new Date(0),
      },
      b || Buffer.alloc(0),
    );
  stream.finalize();
  return out;
}
async function unpack(b) {
  const map = new Map(),
    stream = tar.extract();
  stream.end(b);
  for await (const entry of stream) {
    const { name, type, size, pax } = entry.header;
    check(
      ["file", "directory"].includes(type) &&
        !map.has(name) &&
        map.size < 1000 &&
        size <= 5 * MB &&
        !Object.keys(pax || {}).some((k) => k.includes("sparse")),
    );
    validate(name);
    const data = await buffer(entry);
    check(type === "file" || !data.length);
    map.set(name, type === "file" ? data : null);
  }
  limits(map);
  return map;
}
async function seal(data, password) {
  check(
    typeof password === "string" && Array.from(password).length >= 8,
    400,
    "密码至少 8 位",
  );
  const e = new Encrypter();
  e.setScryptWorkFactor(17);
  e.setPassphrase(password);
  return Buffer.from(await e.encrypt(data));
}
async function open(data, password, dir) {
  try {
    const header = data.subarray(0, 512).toString("ascii");
    check(
      /^age-encryption\.org\/v1\n-> scrypt \S+ (?:[1-9]|1[0-8])\n[^\n]+\n--- /.test(
        header,
      ),
    );
    const d = new Decrypter();
    d.addPassphrase(password);
    const b = Buffer.from(await d.decrypt(data));
    if (dir) return await unpack(b);
    decode(b);
    return b;
  } catch {
    check(false, 403, "无法解锁，请检查密码或备份");
  }
}
function snapshot(f, p, dir) {
  if (!dir) {
    const b = raw(f, 5 * MB);
    decode(b);
    return { data: b, size: b.length, count: 1, digest: hash(b) };
  }
  const map = new Map();
  let size = 0;
  function visit(rel) {
    for (const i of list(
      path.join(f, rel),
      join(p, rel).replace(/\/$/, ""),
      true,
    )) {
      const k = join(rel, i.name);
      const data = i.dir ? null : raw(path.join(f, k), 5 * MB);
      size += data?.length || 0;
      check(map.size < 1000 && size <= 32 * MB, 413, "加密目录超过限制");
      map.set(k, data);
      if (i.dir) visit(k);
    }
  }
  visit("");
  return {
    data: map,
    size: limits(map),
    count: map.size,
    digest: hash(
      JSON.stringify([...map].map(([k, b]) => [k, b && hash(b)]).sort()),
    ),
  };
}
export function recover() {
  if (!fs.existsSync(internal)) fs.mkdirSync(internal, { mode: 0o700 });
  check(stat(internal).isDirectory());
  if (!fs.existsSync(journal)) {
    check(!fs.existsSync(backup), 409, "请检查待恢复的原件");
    return;
  }
  const { p, dir, etag, digest } = JSON.parse(raw(journal));
  validate(p);
  let f = root;
  for (const part of p.split("/").slice(0, -1)) {
    f = path.join(f, part);
    check(stat(f).isDirectory());
  }
  f = path.join(root, p);
  const dest = f + (dir ? ".tar.age" : ".age");
  if (fs.existsSync(dest)) {
    check(!fs.existsSync(f) && hash(raw(dest)) === etag, 409, "转换目标异常");
    if (fs.existsSync(backup)) {
      match(digest, snapshot(backup, p, dir).digest);
      fs.rmSync(backup, { recursive: true });
    }
  } else if (fs.existsSync(backup)) {
    check(!fs.existsSync(f));
    fs.renameSync(backup, f);
  } else check(fs.existsSync(f));
  sync(path.dirname(f));
  sync(internal);
  fs.unlinkSync(journal);
  sync(internal);
}
// Only the serialized server request queue accesses this index. Public
// requests never supply the filesystem path, session, or unlock handle.
// 保留只读的初始密钥供图床使用，单独持久化更新后的登录哈希。
const loginFile = path.join(internal, "login-settings.age");
export async function loginSettings(secret, next) {
  check(stat(internal).isDirectory());
  const existing = fs.existsSync(loginFile) ? raw(loginFile, 65536) : null;
  if (next === undefined)
    return existing
      ? (await open(existing, secret, false)).toString("utf8")
      : secret;
  const encrypted = await seal(Buffer.from(next), secret);
  check(stat(internal).isDirectory());
  write(loginFile, encrypted, existing && hash(existing));
}
const settingsFile = path.join(internal, "upload-settings.age");
export function uploadSettings(password, value) {
  return encryptedSettings(settingsFile, password, value);
}
export function aiSettings(password, value) {
  return encryptedSettings(
    path.join(internal, "ai-settings.age"),
    password,
    value,
  );
}
export function readerSettings(password, value) {
  return encryptedSettings(
    path.join(internal, "reader-accounts.age"),
    password,
    value,
  );
}
export function aiHistory(password, value) {
  return encryptedSettings(
    path.join(internal, "ai-history.age"),
    password,
    value,
    5 * MB,
  );
}
async function encryptedSettings(settingsFile, password, value, limit = 65536) {
  check(stat(internal).isDirectory());
  const existing = fs.existsSync(settingsFile)
    ? raw(settingsFile, limit)
    : null;
  if (value === undefined)
    return existing ? JSON.parse(await open(existing, password, false)) : null;
  const encrypted = await seal(Buffer.from(JSON.stringify(value)), password);
  check(encrypted.length <= limit, 400, "设置数据超出容量");
  check(stat(internal).isDirectory());
  write(settingsFile, encrypted, existing && hash(existing));
}
// 单站点共享插件设置，沿用笔记目录的原子写入和版本检查。
const pluginFile = path.join(internal, "plugins.json");
const pluginOptions = {
  format: ["iso", "cn"],
  align: ["left", "center", "right"],
  kind: ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"],
  refs: ["show", "hide"],
  snippets: ["show", "hide"],
};
function validatePlugins(value) {
  check(value && typeof value === "object" && !Array.isArray(value));
  for (const [key, v] of Object.entries(value)) {
    if (
      [
        "templates",
        "date",
        "image",
        "table",
        "callout",
        "links",
        "search",
      ].includes(key)
    )
      check(typeof v === "boolean");
    else if (Object.hasOwn(pluginOptions, key))
      check(pluginOptions[key].includes(v));
    else if (["width", "cols", "rows"].includes(key))
      check(
        Number.isInteger(v) &&
          v >= (key === "width" ? 10 : 1) &&
          v <= (key === "cols" ? 20 : 100),
      );
    else if (key === "templateList") {
      check(Array.isArray(v) && v.length);
      const names = new Set();
      for (const item of v) {
        check(
          item &&
            typeof item.name === "string" &&
            item.name.trim() &&
            typeof item.body === "string" &&
            item.body.trim() &&
            Object.keys(item).length === 2,
        );
        check(!names.has(item.name.trim()), 400, "模板名称不能重复");
        names.add(item.name.trim());
      }
    } else check(false, 400, "未知插件设置，请刷新页面");
  }
}
export function pluginSettings(version, value) {
  check(stat(internal).isDirectory());
  const current = fs.existsSync(pluginFile) ? raw(pluginFile, 5 * MB) : null;
  const tag = current ? hash(current) : null;
  if (value === undefined) {
    if (version === tag) return { version: tag };
    const prefs = current ? JSON.parse(current) : {};
    validatePlugins(prefs);
    return { version: tag, prefs };
  }
  check(version === tag, 409, "其他设备已修改插件配置，请关闭设置后重新打开。");
  validatePlugins(value);
  const bytes = Buffer.from(JSON.stringify(value));
  check(bytes.length <= 5 * MB, 413, "插件设置和模板合计不能超过 5 MB");
  return { version: write(pluginFile, bytes, tag) };
}
const indexFile = path.join(internal, "shares.json");
function shareIndex() {
  check(stat(internal).isDirectory());
  const bytes = fs.existsSync(indexFile) ? raw(indexFile, 5 * MB) : null;
  const records = bytes ? JSON.parse(bytes) : [];
  function commit() {
    const next = Buffer.from(JSON.stringify(records));
    check(next.length <= 5 * MB, 413, "分享数量已达上限");
    write(indexFile, next, bytes && hash(bytes));
  }
  return { records, commit };
}
function snapshotFile(id) {
  check(/^[a-f0-9]{64}$/.test(id));
  return path.join(internal, "share-" + id + ".age");
}
function revokeShares(p, keys = new Set()) {
  const { records, commit } = shareIndex();
  let changed = false;
  for (let i = records.length - 1; i >= 0; i--) {
    const src = records[i].path;
    if (src === p || src?.startsWith(p + "/") || keys.has(records[i].key)) {
      const [record] = records.splice(i, 1);
      if (record.snapshot && fs.existsSync(snapshotFile(record.id)))
        fs.unlinkSync(snapshotFile(record.id));
      changed = true;
    }
  }
  if (changed) commit();
}
export async function readShare(id, password) {
  const record = shareIndex().records.find((r) => r.id === id);
  check(record && !record.snapshot, 404, "分享不存在或已取消");
  if (record.protected && password === undefined)
    return { requiresPassword: true };
  if (record.protected)
    check(await verify(record.digest, password), 403, "分享密码错误");
  try {
    const doc = await operate(
      "read",
      { path: record.path },
      { keys: new Map() },
    );
    return { name: path.posix.basename(record.path), content: doc.content };
  } catch {
    check(false, 404, "分享不存在或已取消");
  }
}
async function manageShare(op, q) {
  const { records, commit } = shareIndex();
  const key = hash(q.path);
  const index = records.findIndex((r) => r.key === key);
  const old = records[index];
  const describe = (r) =>
    r ? { id: r.id, protected: r.protected, snapshot: r.snapshot } : {};
  if (op === "share/status") return describe(old);
  check(
    (old?.id ?? null) === q.previous,
    409,
    "分享已变更，请重新打开分享窗口",
  );
  if (old) records.splice(index, 1);
  let next;
  if (op === "share/create") {
    const pw = q.password ?? "";
    check(
      typeof pw === "string" &&
        pw.length <= 1024 &&
        (!pw || Array.from(pw.trim()).length >= 8),
      400,
      "分享密码至少 8 位",
    );
    const id = randomBytes(32).toString("hex");
    next = { id, key, protected: !!pw, snapshot: false, path: q.path };
    if (pw)
      next.digest = await hashPassword(pw, {
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 1,
        algorithm: 2,
      });
    records.push(next);
  }
  commit();
  if (old?.snapshot) fs.unlinkSync(snapshotFile(old.id));
  return describe(next);
}
// Only walk visible, unencrypted notes. Do not build a persistent plaintext index.
function searchNotes(q, folder, scope) {
  check(typeof q.query === "string" && q.query.length <= 512);
  const needle = q.query.trim().toLowerCase(),
    items = [];
  const backlink = q.backlink;
  if (backlink) validate(backlink);
  let scanned = 0,
    bytes = 0,
    truncated = false;
  function visit(f, base) {
    for (const item of list(f, base)) {
      if (truncated) return;
      if (++scanned > 5000 || items.length >= 100) {
        truncated = true;
        return;
      }
      if (item.encrypted || item.conflict) continue;
      const file = path.join(f, item.name);
      if (item.dir) {
        visit(file, item.path);
        continue;
      }
      const title = item.path.toLowerCase();
      if (q.namesOnly && !backlink) {
        if (title.includes(needle)) items.push({ path: item.path });
        continue;
      }
      let content;
      try {
        const size = stat(file).size;
        if (size > 5 * MB) continue;
        if ((bytes += size) > 64 * MB) {
          truncated = true;
          return;
        }
        content = decode(raw(file, 5 * MB)).content;
      } catch {
        continue;
      }
      let index = content.toLowerCase().indexOf(needle);
      if (backlink) {
        if (item.path === backlink) continue;
        const stem = backlink.replace(md, "");
        const match = [...content.matchAll(/\[\[([^\]\n]{1,512})\]\]/g)].find(
          (m) => {
            const value = m[1].trim();
            return [
              backlink,
              stem,
              path.posix.basename(backlink),
              path.posix.basename(stem),
            ].includes(value);
          },
        );
        if (!match) continue;
        index = match.index;
      } else if (index < 0 && !title.includes(needle)) continue;
      items.push({
        path: item.path,
        snippet: content
          .slice(Math.max(0, index - 36), index + 84)
          .replace(/\s+/g, " "),
      });
    }
  }
  visit(folder, scope);
  return { items, truncated };
}
export async function operate(op, q, session, token, tag) {
  const create = ["files", "folders"].includes(op),
    p = op === "search" ? (q.scope ?? "") : create ? q.parent : q.path;
  if (p !== "") validate(p);
  let f = root,
    base = "",
    dir = true,
    vault,
    map,
    key = "",
    pass,
    etag;
  for (const n of p ? p.split("/") : []) {
    check(dir, 404);
    if (map) {
      key = join(key, n);
      check(map.has(key), 404);
      dir = map.get(key) === null;
      continue;
    }
    const i = list(f, base).find((i) => i.name === n);
    check(i, 404, "项目不存在");
    check(!i.conflict, 409, "名称冲突");
    dir = i.dir;
    base = i.path;
    f = path.join(f, n + (i.encrypted ? (dir ? ".tar.age" : ".age") : ""));
    if (i.encrypted) {
      check(op !== "search", 400, "加密目录不支持全文搜索");
      vault = base;
      const grant = session.keys.get(token),
        unlock = op === "unlock" && p === base;
      check(
        unlock || (grant?.path === base && grant.until > Date.now()),
        423,
        "已锁定，请重新解锁",
      );
      pass = unlock ? q.password : grant.password;
      const b = raw(f);
      etag = hash(b);
      map = await open(b, pass, dir);
      if (dir)
        for (const relative of map.keys()) validate(join(base, relative));
      if (unlock) {
        const id = randomUUID(),
          now = Date.now();
        session.keys.set(id, {
          path: p,
          password: pass,
          until: now + 900000,
          end: now + 7200000,
        });
        return { token: id, etag };
      }
    }
  }
  if (op === "search") {
    check(dir, 404);
    return searchNotes(q, f, p);
  }
  if (op === "rename") {
    check(
      p && typeof q.name === "string" && !q.name.includes("/"),
      400,
      "请输入有效名称",
    );
    check(
      q.dir === dir && q.encrypted === !!vault,
      409,
      "项目已变化，请刷新后重试",
    );
    const name = q.name.normalize();
    validate(name);
    check(dir || md.test(name), 400, "文档扩展名必须是 .md 或 .markdown");
    let destination = path.dirname(f);
    const parent = q.parent ?? p.split("/").slice(0, -1).join("/");
    if (q.parent !== undefined) {
      check(typeof q.parent === "string");
      check(
        !dir || (parent !== p && !parent.startsWith(p + "/")),
        409,
        "不能移入自身或子目录",
      );
      if (parent) validate(parent);
      if (key) {
        check(
          parent === vault ||
            (parent.startsWith(vault + "/") &&
              map.get(parent.slice(vault.length + 1)) === null),
          409,
          "只能在同一加密目录内移动",
        );
      } else {
        destination = root;
        let prefix = "";
        for (const part of parent ? parent.split("/") : []) {
          const folder = list(destination, prefix).find((i) => i.name === part);
          check(
            folder?.dir && !folder.conflict && !folder.encrypted,
            409,
            "目标目录不可用",
          );
          destination = path.join(destination, part);
          prefix = folder.path;
        }
      }
    }
    const target = join(parent, name);
    validate(target);
    if (vault) match(tag, etag);
    if (target === p) return { path: p, etag };
    const conflict = "已有同名文件或文件夹";
    if (key) {
      const newKey = target.slice(vault.length + 1);
      check(!map.has(newKey), 409, conflict);
      const renamed = new Map();
      for (const [k, value] of map) {
        const next =
          k === key || k.startsWith(key + "/")
            ? newKey + k.slice(key.length)
            : k;
        validate(join(vault, next));
        renamed.set(next, value);
      }
      const sealed = await seal(await pack(renamed), pass);
      return { path: target, etag: write(f, sealed, etag) };
    }
    if (dir && target.split("/").length > p.split("/").length) {
      if (vault) {
        for (const relative of map.keys()) validate(join(target, relative));
      } else {
        function checkDepth(folder, before, after) {
          for (const entry of list(folder, before)) {
            const next = join(after, entry.name);
            validate(next);
            if (entry.dir && !entry.encrypted)
              checkDepth(path.join(folder, entry.name), entry.path, next);
          }
        }
        checkDepth(f, p, target);
      }
    }
    const suffix = vault ? (dir ? ".tar.age" : ".age") : "";
    check(Buffer.byteLength(name + suffix) <= 255, 400, "名称过长");
    const dest = path.join(destination, name + suffix);
    const original = stat(f);
    for (const ext of ["", ".age", ".tar.age"]) {
      const candidate = path.join(destination, name + ext);
      const found = fs.lstatSync(candidate, { throwIfNoEntry: false });
      // Case-only changes can resolve to the original on case-insensitive volumes.
      check(
        !found ||
          (candidate === dest &&
            found.ino === original.ino &&
            found.dev === original.dev &&
            candidate.toLowerCase() === f.toLowerCase()),
        409,
        conflict,
      );
    }
    if (vault) match(etag, hash(raw(f)));
    const { records, commit } = shareIndex();
    let changed = false;
    for (const record of records) {
      if (!record.path) continue;
      check(
        record.path !== target && !record.path.startsWith(target + "/"),
        409,
        "新名称下已有分享记录，请使用其他名称",
      );
      if (record.path === p || record.path.startsWith(p + "/")) {
        record.path = target + record.path.slice(p.length);
        record.key = hash(record.path);
        changed = true;
      }
    }
    fs.renameSync(f, dest);
    try {
      if (changed) commit();
    } catch (err) {
      fs.renameSync(dest, f);
      throw err;
    }
    sync(path.dirname(f));
    if (destination !== path.dirname(f)) sync(destination);
    const active = session.keys.get(token);
    if (active && (active.path === p || active.path.startsWith(p + "/")))
      active.path = target + active.path.slice(p.length);
    return { path: target, etag };
  }
  if (op === "delete/inspect" || op === "delete") {
    check(p && typeof p === "string");
    const entries = [],
      keys = new Set();
    // Only remove entries shown in the confirmation, never recursively sweep a mount.
    function collect(file, logical, folder) {
      const s = stat(file);
      check(s.isDirectory() === folder, 409);
      if (folder)
        for (const child of list(file, logical, true).sort((a, b) =>
          a.name < b.name ? -1 : 1,
        ))
          collect(path.join(file, child.name), child.path, child.dir);
      entries.push([file, folder, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
    }
    if (!vault) collect(f, p, dir);
    else {
      if (dir)
        for (const k of map.keys()) {
          if (!key || k.startsWith(key + "/")) keys.add(k);
        }
      if (key) keys.add(key);
    }
    const digest = hash(JSON.stringify([p, dir, vault, etag, entries]));
    const count = vault ? keys.size + (key ? 0 : 1) : entries.length;
    if (op === "delete/inspect") return { digest, count, dir, etag };
    check(q.digest === digest, 412, "项目已变化，请刷新后重新确认删除");
    let next;
    if (vault) {
      const shares = new Set([hash(p)]);
      for (const k of keys) shares.add(hash(join(vault, k)));
      if (key) {
        for (const k of keys) map.delete(k);
        const sealed = await seal(await pack(map), pass);
        match(etag, hash(raw(f)));
        revokeShares(p, shares);
        next = write(f, sealed, etag);
      } else {
        match(etag, hash(raw(f)));
        revokeShares(p, shares);
        fs.unlinkSync(f);
        session.keys.delete(token);
      }
    } else {
      revokeShares(p);
      for (const [file, folder] of entries) {
        if (folder) fs.rmdirSync(file);
        else fs.unlinkSync(file);
      }
    }
    sync(path.dirname(f));
    return { etag: next };
  }
  if (op === "tree") {
    check(dir, 404);
    const items = map
      ? [...map]
          .filter(([k]) => path.posix.dirname(k) === (key || "."))
          .map(([k, b]) => node(p, path.posix.basename(k), b === null))
      : list(f, p);
    return {
      items: items.sort(
        (a, b) =>
          Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "zh"),
      ),
      etag,
    };
  }
  if (create) {
    check(dir && typeof q.name === "string");
    let n = q.name.normalize(),
      folder = op === "folders";
    if (!folder && !path.extname(n)) n += ".md";
    check(!n.includes("/") && (folder || md.test(n)));
    validate(join(p, n));
    const item = node(p, n, folder, !!q.password);
    if (map) {
      match(tag, etag);
      check(!q.password);
      const k = join(key, n);
      check(!map.has(k), 409, "同名项目已存在");
      map.set(k, folder ? null : Buffer.alloc(0));
      item.etag = write(f, await seal(await pack(map), pass), etag);
    } else {
      const target = path.join(f, n),
        suffix = folder ? ".tar.age" : ".age";
      check(
        ![target, target + ".age", target + ".tar.age"].some((x) =>
          fs.existsSync(x),
        ),
        409,
        "同名项目已存在",
      );
      check(!q.password || Buffer.byteLength(n + suffix) <= 255);
      if (q.password)
        write(
          target + suffix,
          await seal(
            folder ? await pack(new Map()) : Buffer.alloc(0),
            q.password,
          ),
        );
      else if (folder) {
        fs.mkdirSync(target, { mode: 0o700 });
        sync(f);
      } else write(target, Buffer.alloc(0));
    }
    return item;
  }
  if (op === "encrypt" || op === "encrypt/inspect") {
    check(
      p &&
        !vault &&
        Buffer.byteLength(path.basename(p) + (dir ? ".tar.age" : ".age")) <=
          255,
    );
    const { data, ...info } = snapshot(f, p, dir);
    if (op.endsWith("inspect")) return info;
    match(q.digest, info.digest);
    const plain = dir ? await pack(data) : data,
      b = await seal(plain, q.password),
      verified = await open(b, q.password, dir);
    check(plain.equals(dir ? await pack(verified) : verified));
    match(info.digest, snapshot(f, p, dir).digest);
    revokeShares(p);
    write(
      journal,
      Buffer.from(
        JSON.stringify({ p, dir, etag: hash(b), digest: info.digest }),
      ),
    );
    try {
      fs.renameSync(f, backup);
      sync(path.dirname(f));
      sync(internal);
      match(info.digest, snapshot(backup, p, dir).digest);
      write(f + (dir ? ".tar.age" : ".age"), b);
    } finally {
      recover();
    }
    return {};
  }
  if (op === "ai/scope") {
    check(!dir);
    return !!vault;
  }
  const sharing = ["share/status", "share/create", "share/revoke"].includes(op);
  check(!sharing || !vault, 403, "加密文档不能分享");
  check(!dir && (sharing || ["read", "save", "images"].includes(op)));
  const bytes = vault ? (key ? map.get(key) : map) : raw(f, 5 * MB),
    doc = decode(bytes);
  etag ??= hash(bytes);
  if (sharing) {
    if (op === "share/create") match(tag, etag);
    return manageShare(op, q);
  }
  if (op === "images") return !!vault;
  if (op === "read") return { ...doc, etag };
  match(tag, etag);
  check(typeof q.content === "string" && q.content.isWellFormed());
  let b = Buffer.from(
    (doc.bom ? "\ufeff" : "") +
      q.content.replace(
        /\r\n?|\n/g,
        { CRLF: "\r\n", CR: "\r" }[doc.newline] || "\n",
      ),
  );
  decode(b);
  if (key) {
    map.set(key, b);
    b = await pack(map);
  }
  return { etag: write(f, vault ? await seal(b, pass) : b, etag) };
}
