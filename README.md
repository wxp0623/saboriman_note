# saboriman

自托管的 Markdown 笔记应用。笔记直接保存在一个本地目录，普通文档可用其他编辑器读取。服务端使用 Node.js，编辑器基于 Vditor，无需数据库。

适合个人或互相信任的小组。管理员 `admin` 可以编辑笔记、管理设置和创建多个参照账号。参照账号可只读浏览全部普通笔记，加密内容仍需独立密码解锁。对外提供单篇文档时，可生成只读分享链接。

> **个人非商业使用免费，商业使用须事先取得书面授权。** 详见[版权与使用说明](#版权与使用说明)。

[快速部署](#快速部署) · [环境变量](#环境变量) · [使用指南](docs/usage.md) · [备份与迁移](#备份与迁移) · [开发与测试](#开发与测试)

想先试用编辑器，可以打开 [Vditor 官方示例](https://b3log.org/vditor/demo/index.html)。编写笔记时，可查阅 [Markdown 基本语法（中文）](https://markdown.com.cn/basic-syntax/)。

## 功能

- **编辑**　即时渲染、所见即所得、分屏预览、大纲、自动保存、版本冲突提示和八套主题。
- **[AI 写作](docs/usage.md#ai-写作)**　管理员可接入 DeepSeek、Ollama、OpenAI（ChatGPT）及兼容接口。右侧助手支持连续对话、选区改写和多项任务合并处理。可以逐段接受或拒绝建议，并撤销本次修改。默认关闭。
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
![Snipaste_2026-12-28_18-17-28.png](https://pichost.saboriman-note.com/2026/12/n9swnnXOHoxB.png)

## 分享
![Snipaste_2026-12-28_18-18-52.png](https://pichost.saboriman-note.com/2026/12/s4LmpFl1KHy0.png)

AI助手
![Snipaste_2026-12-30_18-48-01.png](https://pichost.saboriman-note.com/2026/12/clC6E4S5ufjq.png)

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

打开 [http://127.0.0.1:8080](http://127.0.0.1:8080)。使用 `admin` 和安装时设置的密码登录，升级后沿用原站点密码。通过「设置 → 登录密码」修改管理员密码，通过「设置 → 参照账号」管理只读用户。安装、编辑、分享和插件操作详见[使用指南](docs/usage.md)。

升级时先备份，保留原有 `.env` 和数据目录，对照 [`.env.example`](.env.example) 补齐新参数，再执行 `docker compose up -d --build`。从旧版升级时请保留原挂载目录、端口和访问地址。旧图床参数请按下方说明迁移到网站设置。

## 环境变量

默认部署无需修改环境变量。以下是 Compose 支持的可选配置。编辑 `.env` 后运行 `docker compose config -q` 检查语法，再执行 `docker compose up -d`。容器内的端口固定为 8080。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `NOTES_DIR` | `./notes` | 宿主机笔记目录，挂载至 `/data/notes` |
| `SECRETS_DIR` | `./secrets` | 宿主机密钥目录，挂载至 `/run/secrets` |
| `APP_USER` | `node` | 容器运行用户，支持 `UID:GID` |
| `HOST_IP` | `127.0.0.1` | 宿主机监听 IP |
| `HOST_PORT` | `8080` | 宿主机端口 |
| `PUBLIC_ORIGIN` | `http://127.0.0.1:8080` | 浏览器访问来源，协议、主机、非默认端口必须一致。多个来源用英文逗号分隔，不带路径或末尾斜杠 |
| `ALLOW_LAN_HTTP` | `false` | 允许通过局域网私有 IPv4 地址使用 HTTP |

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

### 可选 AI 写作

管理员进入「设置 → AI 写作」，选择服务，核对模型和基础地址，按需填写 API 密钥。启用后点击「保存 AI 设置」，再点击「测试连接」。配置由服务器加密保存，无需增加环境变量。打开文档，点击编辑器工具栏的星光图标即可使用。

在右侧输入「补充验收标准，整理章节，再写一段摘要」即可一次提出多项要求。默认发送当前全文、要求及最近对话。若只想修改一段，请先选中文字，确认助手显示「仅选区」。加密文档每次发送前都需要确认，上锁后清空对话。详见[接入方法和使用示例](docs/usage.md#ai-写作)。

### 可选图床

图床为可选功能。管理员在「设置 → 图片上传」中选择 PicHost、阿里云 OSS、ImgBB 或 Cloudinary。配置保存到服务器并跨设备生效，无需修改 `.env` 或重启容器。图床图片和导出文档为明文。

PicHost 通常只需填写 HTTPS 上传地址和 API 令牌。如果图片由 CDN 提供，请同时填写图片域名。自定义认证头、令牌前缀、文件字段和响应路径见[使用指南](docs/usage.md#图片上传与编辑器设置)。

**旧版升级**　已在网站保存的令牌和上传地址可继续使用。以前仅通过部署参数或密钥文件配置的值，请先保留副本，升级后在网站填写并核对图片域名及高级设置。验证后可清理旧图床变量。

## 备份与迁移

1. 保存编辑内容，执行 `docker compose stop editor`，暂停其他写入程序。
2. 备份完整笔记目录，包含隐藏的 `.vditor-internal/`。其中有分享索引、插件配置、加密登录配置、参照账号、图床和 AI 设置、普通文档的 AI 对话记录、事务恢复文件。
3. 单独保管密钥目录和本机 `.env`。更改登录密码后仍需原始 `login_hash` 解密配置。模板以明文保存，独立加密密码无法找回。
4. 恢复时核对路径和权限，再启动容器。恢复旧备份也可能恢复当时的密码和分享链接。

仅使用可信的本地目录。不要让多个实例同时写入相同目录，也不要在运行中替换目录、链接或文件。删除没有回收站。加密转换出现异常时先保留完整副本，勿手动清理事务文件。

## 开发与测试

Docker 镜像固定为 Node.js 22.22.0。本地开发可用 `nvm install` 读取 `.nvmrc` 安装同一版本。从源码直接运行时使用进程环境变量，不会自动读取 Compose 的 `.env`。

```sh
npm ci
node server.mjs hash-password
npm start
```

默认监听 `127.0.0.1:8080`，可用 `BIND_HOST`、`PORT`、`NOTES_ROOT`、`LOGIN_HASH_FILE` 分别指定监听地址、端口、笔记根目录、登录哈希文件。直接运行使用的默认笔记目录是 `notes`，默认登录哈希文件是 `secrets/login_hash`。直接运行前请停止使用同一目录的容器。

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
- **第三方组件**　Vditor 等第三方依赖及其资源遵循各自的许可证。本说明仅适用于本项目有权授权的部分。
