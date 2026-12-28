#!/usr/bin/env bash
# 可选的 VS Code Remote SSH 启动器。示例：bash open-remote-front.sh my-host /srv/notes-app
set -eu
host=${1:-${REMOTE_SSH_HOST:-}}
folder=${2:-${REMOTE_PROJECT_DIR:-}}
if [[ ! $host =~ ^[a-zA-Z0-9._-]+$ || $folder != /* ]]; then
  echo "用法: bash open-remote-front.sh <SSH 主机别名> <远程项目绝对路径>" >&2
  exit 2
fi
exec code --remote "ssh-remote+$host" "$folder"
