# 渡口 · 私人文件中转站

一个运行在 Node.js 22 上的私人文件与文字中转站。手机、平板和电脑通过浏览器登录后，可以管理服务器受限目录中的文件，也可以保存一段纯文字并在其他设备一键复制。

## 主要特性

- 单密码登录，HttpOnly 会话 Cookie
- scrypt 密码校验、登录失败限流和 CSRF 防护
- 响应式手机、平板与桌面界面
- 多文件选择、拖放上传和上传进度
- 流式上传与下载，大文件不会整体进入内存
- HTTP Range 分段下载
- 文件夹、重命名、移动和递归手动删除
- 跨设备文字中转、一键复制、多条历史和手动删除
- 文字记录只按纯文本渲染，每条最多 100,000 字符
- 拦截目录穿越与符号链接
- 单文件上限、目录总配额与系统磁盘保留空间
- Docker 健康检查和异常自动重启

文件不会按照时间自动删除。网页中的删除是永久删除，执行前会再次确认。

## 本机运行

需要 Node.js 22.13 或更高版本：

```powershell
npm install
$env:FILE_RELAY_PASSWORD="替换为至少12位的长密码"
npm run dev
```

打开 <http://127.0.0.1:8790>。默认文件目录是仓库下的 `storage/`，该目录已被 Git 忽略。

常用配置：

| 环境变量 | 默认值 | 说明 |
|---|---:|---|
| `FILE_RELAY_PASSWORD` | 无 | 必填，至少12位 |
| `FILE_RELAY_HOST` | `127.0.0.1` | 监听地址 |
| `FILE_RELAY_PORT` | `8790` | 监听端口 |
| `FILE_RELAY_ROOT` | `storage` | 唯一允许操作的文件目录 |
| `FILE_RELAY_QUOTA_GB` | `10` | 中转目录总配额 |
| `FILE_RELAY_MAX_FILE_GB` | `5` | 单个文件上限 |
| `FILE_RELAY_RESERVE_GB` | `5` | 必须留给系统的可用磁盘空间 |
| `FILE_RELAY_SESSION_DAYS` | `7` | 登录会话有效天数 |
| `FILE_RELAY_SECURE_COOKIE` | `false` | HTTPS生产环境设为 `true` |
| `FILE_RELAY_TRUST_PROXY` | `false` | 位于Caddy后方时设为 `true` |

## 腾讯云 Docker 部署

公开仓库地址：<https://github.com/the-ghost-in-heart/personal-file-relay>

服务器安装好 Git、Docker 和 Docker Compose 后执行：

```bash
git clone https://github.com/the-ghost-in-heart/personal-file-relay.git
cd personal-file-relay
cp .env.example .env
nano .env
sudo docker compose up -d --build
sudo docker compose logs -f file-relay
```

以后从 GitHub 更新：

```bash
cd personal-file-relay
git pull --ff-only
sudo docker compose up -d --build
```

`.env` 至少应包含：

```dotenv
FILE_RELAY_PASSWORD=使用密码管理器生成的长随机密码
FILE_RELAY_QUOTA_GB=10
FILE_RELAY_MAX_FILE_GB=5
FILE_RELAY_RESERVE_GB=5
```

Compose只把服务发布到服务器本机的 `127.0.0.1:8790`，不会直接暴露应用端口。中转文件保存在 Docker 命名卷 `relay-data` 中，删除或重建容器不会删除该卷。

如果服务器上的 Hermes 或 NewAPI 已经使用 Nginx/Caddy 占用了 `80/443`，请把下面的域名代理规则加入现有反向代理，不要再启动第二个占用相同端口的服务。

查看卷位置：

```bash
docker volume inspect personal-file-relay_relay-data
```

如果需要直接使用宿主机目录，可以把 Compose 中的卷改为：

```yaml
volumes:
  - /srv/file-relay:/data
```

并确保容器中的非 root 用户（通常 UID 1000）能够读写该目录：

```bash
sudo mkdir -p /srv/file-relay
sudo chown 1000:1000 /srv/file-relay
```

## Caddy HTTPS

将 `Caddyfile.example` 中的域名换成自己的域名：

```caddyfile
files.example.com {
    reverse_proxy 127.0.0.1:8790
}
```

域名解析到服务器公网 IP 后，Caddy会自动申请并续期HTTPS证书。腾讯云防火墙只需对公网开放 `80` 和 `443`；不要开放 `8790`。

如果服务器位于中国大陆，通过域名公开提供网页前请确认备案等相关要求。

## 数据与安全边界

- 应用只能访问 `FILE_RELAY_ROOT`，不要把该变量设置为 `/`、`/root` 或项目根目录。
- 密码通过环境变量提供，不写入代码和仓库。
- 密码会在进程内通过 scrypt 派生后再比较；不会写入数据库。
- 会话保存在内存中，服务重启后需要重新登录，但文件不受影响。
- 上传文件始终以附件方式下载，服务器不会执行或在线渲染它们。
- 正式文件不会自动删除；上传中断产生的内部临时文件会立即清理，并在服务重启时再次清理。
- 当前没有回收站，网页确认删除后不可恢复。重要文件仍应另行备份。

## 检查与测试

```powershell
npm run check
npm test
```
