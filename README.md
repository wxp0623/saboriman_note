# saboriman

自托管的 Markdown 笔记应用。笔记直接保存在一个本地目录，普通文档可用其他编辑器读取。服务端使用 Node.js，编辑器基于 Vditor，无需数据库。

适合个人或互相信任的小组。**全站共用一个登录密码**，登录者都能修改普通笔记和站点设置。对外提供单篇文档时，可生成只读分享链接。

> **个人非商业使用免费，商业使用须事先取得书面授权。** 详见[版权与使用说明](#版权与使用说明)。

[快速部署](#快速部署) · [环境变量](#环境变量) · [使用指南](docs/usage.md) · [备份与迁移](#备份与迁移) · [开发与测试](#开发与测试)

想先试用编辑器，可以打开 [Vditor 官方示例](https://b3log.org/vditor/demo/index.html)。编写笔记时，可查阅 [Markdown 基本语法（中文）](https://markdown.com.cn/basic-syntax/)。

## 功能

- **编辑**　即时渲染、所见即所得、分屏预览、大纲、自动保存、版本冲突提示和八套主题。
- **整理**　切换顶级目录、拖拽移动文件和文件夹、全文搜索、双向链接、最近文档与固定标签。
- **插件**　文档模板、日期时间、图片、表格、提示块等七个内置插件。模板和插件配置跨设备同步。
- **分享**　只读链接、可选访问密码、Markdown 和 HTML 导出、打印为 PDF。
- **私密笔记**　支持单文件或整个目录独立加密。加密内容不参与全文搜索，也不能分享。
- **独立应用**　通过 HTTPS 访问后，可在支持的浏览器中安装 PWA。编辑和读取笔记需要连接服务器。

# preview
## 预览
![xiaohongshu-note-1798116111719.png](https://pichost.saboriman-note.com/2026/12/sxx6Z3pcgiCP.png)
## 导出PDF
![Snipaste_2026-12-28_18-17-14.png](https://pichost.saboriman-note.com/2026/12/eZhve4Pqvcno.png)


## 分享
![Snipaste_2026-12-28_18-17-28.png](https://pichost.saboriman-note.com/2026/12/n9swnnXOHoxB.png)

![Snipaste_2026-12-28_18-18-52.png](https://pichost.saboriman-note.com/2026/12/s4LmpFl1KHy0.png)


## 快速部署

推荐使用 Linux 和 Docker Compose v2 或更新版本。在项目根目录执行以下命令。

### 1. 准备目录和配置

```sh
cp -n .env.example .env
mkdir -p notes secrets
chmod 700 secrets
```

默认使用当前目录下的 `notes/` 和 `secrets/`。如需使用现有笔记，请先备份，然后在 `.env` 中指定宿主机路径。路径必须已存在，两个目录应彼此独立。不要把整个项目或密钥目录挂载为笔记目录。

```dotenv
NOTES_DIR=/srv/saboriman/notes
SECRETS_DIR=/srv/saboriman/secrets
APP_USER=1000:1000
```

默认运行用户是镜像内的 `node`（UID 1000）。如果使用其他用户，可用 `id -u` 和 `id -g` 查看宿主机用户和组编号，按实际权限填写 `APP_USER`。该用户须能读写笔记目录、初始化密钥目录，运行期间密钥目录只读。

### 2. 构建并初始化密码

```sh
docker compose build editor
docker compose run --rm init
```

按提示输入两次至少 8 位的密码，终端不会回显。初始化只创建 `SECRETS_DIR/login_hash`。**已有该文件时跳过第二条命令**，不要重新生成。

### 3. 启动

```sh
docker compose up -d --build
docker compose ps
```

打开 [http://127.0.0.1:8080](http://127.0.0.1:8080)。日常修改密码请使用「设置 → 登录密码」。安装、编辑、分享和插件操作详见[使用指南](docs/usage.md)。

升级时先备份，保留原有 `.env` 和数据目录，对照 [`.env.example`](.env.example) 补齐新参数，再执行 `docker compose up -d --build`。从旧版迁移时，应先把原 Compose 中的挂载目录、端口、访问地址和图床参数写入本机 `.env`。

## 环境变量

以下为 Compose 使用的配置。编辑 `.env` 后运行 `docker compose config -q` 检查语法，再执行 `docker compose up -d`。容器内的端口固定为 8080。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `NOTES_DIR` | `./notes` | 宿主机笔记目录，挂载至 `/data/notes` |
| `SECRETS_DIR` | `./secrets` | 宿主机密钥目录，挂载至 `/run/secrets` |
| `APP_USER` | `node` | 容器运行用户，支持 `UID:GID` |
| `HOST_IP` | `127.0.0.1` | 宿主机监听 IP |
| `HOST_PORT` | `8080` | 宿主机端口 |
| `PUBLIC_ORIGIN` | `http://127.0.0.1:8080` | 浏览器访问来源，协议、主机、非默认端口必须一致。多个来源用英文逗号分隔，不带路径或末尾斜杠 |
| `ALLOW_LAN_HTTP` | `false` | 允许通过局域网私有 IPv4 地址使用 HTTP |
| `ALLOW_PRIVATE_UPLOAD` | `false` | 首次配置时是否允许在加密文档上传图片，后续以网站设置为准 |

### 域名和反向代理

同机反向代理可以保留默认监听地址，将 HTTPS 域名转发到 `http://127.0.0.1:8080`。按实际域名修改配置。

```dotenv
PUBLIC_ORIGIN=https://notes.example.com
ALLOW_LAN_HTTP=false
```

站点部署在域名根路径。代理应保留浏览器的 `Origin` 请求头，允许最大 31 MiB 的请求体，避免记录 Cookie、凭据和文档正文。公网访问请使用 HTTPS。

仅在可信局域网临时使用 HTTP 时，可按下例调整。请把示例 IP 替换为宿主机实际局域网 IP。HTTP 会明文传输密码和内容，局域网 HTTP 地址也不满足 PWA 安装条件。

```dotenv
HOST_IP=192.168.50.10
HOST_PORT=8080
PUBLIC_ORIGIN=http://192.168.50.10:8080
ALLOW_LAN_HTTP=true
```

### 可选图床

不配置图床也可以使用笔记。阿里云 OSS、ImgBB、Cloudinary 可在「设置 → 图片上传」配置。使用自建 PicHost 时，请按服务端接口填写以下变量。

| 参数 | Compose 默认值 | 说明 |
| --- | --- | --- |
| `PICHOST_UPLOAD_URL` | 空 | HTTPS 上传接口地址，不要在 URL 中放密钥 |
| `PICHOST_IMAGE_HOSTS` | 空 | 允许显示的 HTTPS 图片域名，英文逗号分隔，仅填写主机名 |
| `PICHOST_AUTH_HEADER` | `auth-token` | 认证请求头 |
| `PICHOST_AUTH_SCHEME` | 空 | 令牌前缀，例如 `Bearer` |
| `PICHOST_FILE_FIELD` | `image` | 上传文件的表单字段 |
| `PICHOST_URL_POINTER` | `/items/0/url` | 从响应 JSON 中提取图片地址的路径 |

令牌可在网站设置中填写，或单独写入密钥目录中的 `pichost_token`。网站设置优先。请勿将令牌放进公开仓库。图床图片不随笔记加密，导出文档也为明文。

## 备份与迁移

1. 保存编辑内容，执行 `docker compose stop editor`，暂停其他写入程序。
2. 备份完整笔记目录，包含隐藏的 `.vditor-internal/`。其中有分享索引、插件配置、加密登录配置、图床设置和事务恢复文件。
3. 单独保管密钥目录和本机 `.env`。更改登录密码后仍需原始 `login_hash` 解密配置。模板以明文保存，独立加密密码无法找回。
4. 恢复时核对路径和权限，再启动容器。恢复旧备份也可能恢复当时的密码和分享链接。

仅使用可信的本地目录。不要让多个实例同时写入相同目录，也不要在运行中替换目录、链接或文件。删除没有回收站。加密转换出现异常时先保留完整副本，勿手动清理事务文件。

## 开发与测试

建议使用 Node.js 22.12+ 和 npm。从源码直接运行时使用进程环境变量，不会自动读取 Compose 的 `.env`。

```sh
npm ci
node server.mjs hash-password
npm start
```

默认监听 `127.0.0.1:8080`，可用 `BIND_HOST`、`PORT`、`NOTES_ROOT`、`LOGIN_HASH_FILE`、`PICHOST_TOKEN_FILE` 分别指定监听地址、端口、笔记根目录、登录哈希文件和图床令牌文件。直接运行使用的默认笔记目录是 `notes`，默认登录哈希文件是 `secrets/login_hash`。PicHost 协议参数请显式按实际接口设置。直接运行前请停止使用同一目录的容器。

```sh
npm test
CHROME=/path/to/chromium npm test
npm run package:source
```

测试使用临时数据和本机端口 18943、18944。未设置 `CHROME` 时跳过浏览器测试。源码打包命令生成 `dist/saboriman-note.tar.gz`，仅包含脚本列出的源文件、静态资源、文档和示例配置。发布前请检查压缩包内容。

## 常见问题

- **启动报目录不存在或权限不足**　确认挂载路径已创建，核对 `APP_USER`，查看 `docker compose logs --tail=80 editor`。不要用全员可写权限绕过问题。
- **登录时提示检查 PUBLIC_ORIGIN**　与浏览器地址栏逐项核对协议、域名和端口。不要填写容器内部地址或 `0.0.0.0`。
- **升级后看不到笔记**　先停止写入，检查 `NOTES_DIR` 是否指向原数据目录，再查看是否选中了某个子目录。
- **找不到安装应用入口**　使用 HTTPS 或本机回环地址访问，确认浏览器支持网站安装。

## 版权与使用说明

本项目的原创代码和文档由各自的著作权人保留版权。除下述明确许可的用途外，其他权利均予保留。

- **个人非商业使用**　允许个人为学习、研究或非商业自用而复制、修改和部署本项目，包括在个人电脑、服务器或 NAS 上运行。请保留原有版权声明和本说明。
- **商业使用**　将本项目或其修改版本用于商业用途前，须取得相关著作权人的书面授权。商业用途包括销售源码或安装包、提供收费代部署或托管服务、运营收费在线笔记平台，以及将项目集成到商业产品中。更换名称、图标或界面后仍适用此要求。
- **申请授权**　请通过项目维护者的 GitHub 个人主页所列联系方式说明使用场景、部署规模和分发方式。如未列出联系方式，可在仓库 Issues 中询问授权渠道，请勿公开敏感信息。
- **第三方组件**　Vditor 等第三方依赖及其资源遵循各自的许可证。本说明仅适用于本项目有权授权的部分。
