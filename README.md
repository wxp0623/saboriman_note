# saboriman · saboriman_note

单站点、自托管 Markdown 编辑器。使用 Node.js、原生浏览器 JavaScript 和本地 Vditor 4。普通文件直接保存在笔记目录，无需数据库。建议先用笔记副本试运行。

## 在本机运行

在项目目录打开终端，使用 Node.js 22.12 或更新的 22.x 版本。

```powershell
npm.cmd ci
node server.mjs hash-password
npm.cmd start
```

第二步在终端输入两次至少 8 位的站点密码，输入时不显示字符。只需初始化一次，命令不会覆盖已有哈希。请限制 secrets 目录访问权限。打开 http://127.0.0.1:8080 ，访问地址必须是 PUBLIC_ORIGIN 中列出的地址之一。默认自动创建 notes 目录，放入 UTF-8 编码的 .md 或 .markdown 后刷新。若需指定已有目录，在启动前设置 `$env:NOTES_ROOT='D:\笔记副本'`。不要把源码目录或 secrets 放进笔记根目录。

## Docker Compose

在 Linux 上使用本地文件系统。确保运行用户 UID 1000 能写入 notes 和初始化密码时的 secrets。

```sh
mkdir -p notes secrets
chmod 700 secrets
docker compose build
docker run --rm -it -v "$PWD/secrets:/out" local/saboriman-note node server.mjs hash-password --output /out/login_hash
docker compose up -d
```

已有 secrets/login_hash 时跳过生成步骤。当前 Compose 绑定 NAS 的 http://192.168.1.193:8044，挂载 /vol1/1000/myfiles/note/markdown。迁移时同步调整 ports、PUBLIC_ORIGIN 和挂载路径。ALLOW_LAN_HTTP 仅用于可信局域网，HTTP 不加密。要远程使用，请关闭 ALLOW_LAN_HTTP，将端口映射改为 127.0.0.1:8044:8080，配置 HTTPS 反向代理转发到 127.0.0.1:8044，在项目 .env 中设置 `PUBLIC_ORIGIN=https://notes.example.org`（替换为实际域名，不含末尾斜杠）后执行 docker compose up -d。代理需保留 Origin，允许编辑请求体至 31 MiB，不记录正文、Cookie 或请求凭据。PUBLIC_ORIGIN 可用英文逗号分隔多个地址（每个地址含协议、不含末尾斜杠），同时保留局域网访问时把 `http://192.168.1.193:8044` 追加进去并保持 ALLOW_LAN_HTTP=true；从哪个地址访问就用哪个地址登录，Cookie 的 Secure 标记按该地址的协议设置。站点只有一个共享密码，所有登录者都能改写全部普通笔记。当前限流按直连地址计数，代理后的用户共用额度。

## 编辑与加密

- 选择目录后新建，点击“全部笔记”返回根目录。无扩展名自动补 .md。筛选只查已加载名称。支持即时渲染、所见即所得、分屏、标题大纲和八套主题。侧栏底部切换主题后，编辑器与 Markdown 预览同步更新，浏览器记住选择。站点和独立加密密码至少 8 位，已有密码保持有效。
- 停止输入约 1.5 秒后保存，Ctrl/Cmd+S 立即保存。遇到版本冲突可查看服务器内容，在下方手动合并。统一换行和 BOM 保留，Vditor 在编辑时可能规范化 Markdown。单篇上限 5 MiB。
- 新建时勾选设置密码，或选择现有文件或目录后点击加密。转换前备份并暂停其他写入。加密成功后删除原明文，无法清除历史备份、快照或 SSD 残留。独立密码无法找回。外层名称可见，单文件存成 .age，目录存成 .tar.age，每次保存重写整个容器。目录只接受 Markdown 和子目录，最多 1000 项、32 MiB。内部条目继承密码。当前标签页一次解锁一个入口，空闲 15 分钟或累计 2 小时后锁定。上锁前务必确认已保存，强制锁定会丢弃未保存内容。
- 停服后备份整个 notes（含 .vditor-internal）和 secrets。转换异常时保留整个目录，先复制备份再启动恢复。检测到不一致会拒绝操作，需人工核对原件和密文。勿手动清理事务目录。

## 文件栏与删除

在桌面端拖动文件栏右边缘调整宽度，双击恢复默认值。宽度保存在当前浏览器中。也可以将焦点移到分隔线上，用左右方向键调整。

右键点击文件或文件夹，在菜单中选择「删除」，核对路径和项目数后确认。删除会直接移除挂载目录中的对应内容并取消相关分享，没有回收站。加密项目须先解锁。普通文件夹中如有隐藏文件、非 Markdown 文件、链接或独立加密项目，需要先单独处理。

## 导出文档

编辑页和分享页的「导出」菜单支持 Markdown、HTML 和打印。在打印对话框中选择「另存为 PDF」即可生成 PDF。编辑页使用「分享」旁的独立导出按钮，打印固定采用松林白主题和 A4 纵向排版。编辑页导出当前内容，包括尚未保存的修改。分享页仅导出已获准查看的版本。所有导出文件均为明文，取消分享无法收回已经下载的文件。

Markdown 保留源码。HTML 将已渲染的常用图表转为静态图片，图床图片仍使用外部链接，离线时可能无法显示。视频保留链接。打印前请确认图片已成功加载。

## 分享只读文档

打开文档，点击「加密」旁的「分享」。生成链接前会先保存文档。普通文档可以选择「需要分享密码」，设置至少 8 位的独立密码。访客无需登录站点，每次打开受保护的链接都要重新验证。请单独发送密码，并复制包含井号和后续字符的完整链接。

- 普通链接指向当前路径的已保存版本，刷新后显示最新内容。在 NAS 上移动、删除或替换同名文件前，请先取消分享，以免公开同路径的新内容。通过应用加密文件或目录会撤销其普通分享。
- 加密文件及加密目录内的文档即使解锁也不能分享，旧的加密快照链接同样失效。
- 每篇文档保留一个链接。重新生成或取消分享后，旧链接不能再次读取。已被阅读、复制或下载的内容无法收回。分享索引和加密副本存放在笔记根目录的 `.vditor-internal`，重启后仍然有效，恢复旧备份也会恢复当时的分享记录。
- 链接使用当前访问地址。默认 NAS 局域网链接仅适用于能访问该地址的设备，HTTP 不加密传输。对外分享前请配置 HTTPS 和相应的 PUBLIC_ORIGIN。

## 可选 PicHost

Compose 已配置好 PicHost 接口，上传图片自动添加 note 标签。将个人 API 令牌单独一行写入 `secrets/pichost_token`，不要添加引号或 Bearer 前缀。限制文件读取权限并确保容器用户 UID 1000 可读。刷新网页后生效，无需重启。未配置令牌时仍可查看图片。所有能登录笔记站点的人都可以通过服务端使用该上传额度。

在编辑区粘贴截图、拖入本地图片或使用工具栏选择图片。上传成功后自动插入 Markdown 图片链接并触发自动保存。上传过程中请勿切换文档或编辑模式，若正文发生变化，已上传的图片会留在图床，编辑器不会插入错误位置。

```yaml
PICHOST_UPLOAD_URL: https://pichost.saboriman-note.com/api/images/upload
PICHOST_TOKEN_FILE: /run/secrets/pichost_token
PICHOST_IMAGE_HOSTS: pichost.saboriman-note.com
PICHOST_AUTH_HEADER: auth-token
PICHOST_AUTH_SCHEME: ""
PICHOST_FILE_FIELD: image
PICHOST_URL_POINTER: /items/0/url
```

替换为实例参数。只允许配置的 HTTPS 图片域名，多个主机用逗号分隔。每批最多 5 张，每张最多 10 MiB、2500 万像素。静态 PNG、JPEG、WebP 转为 WebP 上传。私密文档默认禁止上传，开启 ALLOW_PRIVATE_UPLOAD 后须逐批确认，图床上的图片为明文。超时先检查图床再重试。

## 测试与运行边界

```powershell
$env:CHROME='C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd test
```

未设置 CHROME 时跳过浏览器测试。测试使用临时目录，浏览器测试占用本机 18943 端口。图床测试使用模拟请求。

采用单进程串行文件操作，Docker 通过 flock 独占目录，直接运行时请确保仅一个实例。目录按层加载，无分页。路径检查使用 lstat、文件标识、设备和链接检查，未实现 Linux openat2。仅使用可信的本地挂载目录，不允许其他进程同时替换目录、链接或文件。Windows 供本地试用，新建使用独占复制，不具备 Linux 同等的断电持久性保证。请勿直接暴露到公网或导入不可信 Markdown。上线前需要在目标环境验证容器、备份恢复、断电、空间不足、预览安全和真实图床。
