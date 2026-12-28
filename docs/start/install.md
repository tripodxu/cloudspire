---
title: 下载与安装
nav_title: 下载与安装
description: macOS、Windows、Linux 三个平台的安装包，以及系统拦截时的处理办法。
order: 1
---

# 下载与安装

桌面安装包已包含运行时、CLI 内核和文件搜索工具 ripgrep。使用桌面应用无需另装 Bun、Node.js、Python 或 Claude Code。

如果要在 Windows 上从源码开发或打包，请使用 **Bun 1.5.0**，按[贡献指南](../internals/contributing.md)准备环境。

## 挑对安装包

已发布的安装包见 [GitHub Releases](https://github.com/tripodxu/cloudspire/releases/latest)。根据系统和 CPU 架构查找文件，以该版本实际提供的下载项为准。

| 你的系统 | 下载 |
|---|---|
| macOS，Apple 芯片（M 系列） | `cloudspire-<版本>-macOS-Apple-Silicon.dmg` |
| macOS，Intel 芯片 | `cloudspire-<版本>-macOS-Intel.dmg` |
| Windows x64 | `cloudspire-<版本>-Windows-x64-Setup.exe` |
| Windows ARM64 | `cloudspire-<版本>-Windows-arm64-Setup.exe` |
| Linux x64 | `cloudspire-<版本>-Linux-x64.AppImage`、`.deb` 或 `.rpm` |
| Linux ARM64 | `cloudspire-<版本>-Linux-arm64.AppImage`、`.deb` 或 `.rpm` |

不确定自己是哪种架构：macOS 看「关于本机」里的芯片型号，Windows 看「设置 → 系统 → 系统信息」里的系统类型。别只凭机器牌子猜。

名字以 `-update.zip` 结尾的文件和 `latest*.yml` 是应用自动更新用的，不用手动下载。v0.7.6 及更早的版本用的是 `mac-arm64`、`win-x64`、`linux-x86_64` 这类旧文件名。

## macOS

1. 双击 DMG。
2. 把 cloudspire 拖进「应用程序」。
3. 从「应用程序」打开。

### 如果提示「已损坏，无法打开」

这不是文件坏了。macOS 会给从网上下载的安装包打一个隔离标记（quarantine），遇到没有 Apple 签名的应用就直接拒绝启动，报错文案偏偏写成「已损坏」。Releases 里的正式版本都经过签名和公证，不会有这一步；如果你拿到的是未签名的开发构建，用下面两种办法之一放行。

**办法一：用构建附带的脚本**

未签名的开发构建会附带 `install-macos-unsigned.sh`。把它和 DMG 放在**同一个文件夹**（比如「下载」），然后在终端里跑：

```bash
cd ~/Downloads
bash install-macos-unsigned.sh
```

脚本会自动挑对架构的 DMG、挂载、把应用装进 `/Applications`、清掉隔离标记再打开。已有的旧版本会先移到废纸篓，不会直接覆盖。

**办法二：手动清隔离标记**

已经把应用拖进「应用程序」了，就直接执行：

```bash
xattr -dr com.apple.quarantine "/Applications/cloudspire.app"
```

只对你确认来自本仓库 Release 的安装包这么做。来路不明的应用不要绕过 Gatekeeper。

## Windows

1. 核对安装包来源和架构。比如，界面显示 `1.01` 的本地 x64 构建使用文件名 `cloudspire-1.0.1-Windows-x64-Setup.exe`。文件名和更新元数据使用三段式版本号。
2. 完全退出旧版本，包括系统托盘里的图标。双击 `.exe`，按当前用户安装，避免用管理员身份启动。
3. 打开「设置 → 关于」核对版本。如果升级时提示仍有程序在运行，等后台服务、终端和消息适配器退出后再试，保留原安装目录。

未签名的构建可能触发 SmartScreen。若拿到本地包和对应的 `SHA256SUMS.txt`，在文件所在目录用 PowerShell 计算摘要，与清单中同名文件的值核对。来源不明或摘要不一致时，先停止安装。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\cloudspire-1.0.1-Windows-x64-Setup.exe'
```

## Linux

**AppImage**（免安装，下载即用）：

```bash
chmod +x cloudspire-<版本>-Linux-x64.AppImage
./cloudspire-<版本>-Linux-x64.AppImage
```

启动失败并提示 FUSE 相关错误时，装一下运行库：Ubuntu 22.04 及更早用 `sudo apt install libfuse2`，24.04 及以后用 `libfuse2t64`。

**deb**（Ubuntu、Debian 等，装进系统菜单）：

```bash
sudo apt install ./cloudspire-<版本>-Linux-x64.deb
```

**rpm**（Fedora、openSUSE 等）：

```bash
sudo dnf install ./cloudspire-<版本>-Linux-x64.rpm
```

ARM64 机器换成对应的 `Linux-arm64` 文件。

## 从源码跑

如果只想在终端使用 CLI，准备 Git 和 [Bun](https://bun.sh/docs/installation)，在终端执行以下命令。

```sh
git clone https://github.com/tripodxu/cloudspire.git
cd cloudspire
bun install --frozen-lockfile
bun run cloudspire
```

更多参数见[命令行](../cli/index.md)。桌面开发和 Windows x64 打包步骤见[贡献指南](../internals/contributing.md)。

## 升级

**应用内更新（推荐）。** 打开「设置 → 关于 → 应用更新」，点「检查更新」。它会比对当前版本和 GitHub Releases 上的最新版本，有新版就下载，下载完提示「安装并重启」。

更新前先把正在跑的会话停掉，未提交的代码存好。

下载卡住不动，多半是网络到不了 GitHub。同一个面板里有「高级更新代理」，可以切成系统代理或填一个本地 HTTP 代理地址（例如 `http://127.0.0.1:7890`）。这个代理只管应用自己的更新下载，不影响模型请求。

**手动换包。** 从 Releases 下新版安装包，按上面各平台的步骤重装一遍即可。会话、服务商配置、技能、Agent、记忆都存在 `~/.claude` 下，不在应用目录里，覆盖安装不会动它们。

:::warning
安装器的数据保护不等于备份。真正重要的东西请自己另存一份。
:::

## Code signing policy

Windows 安装包的签名范围、人工审批、责任角色和验证方法见 [Code signing policy](./code-signing.md)。在 SignPath Foundation 接入完成前，Windows Release 仍会明确标注为未签名；软件联网和本地数据处理方式见[隐私与联网说明](./privacy.md)。

## 装完之后

- **先试本机复算**。用[气象研究示例](../cases/weather-research.md)核对 24 小时降水量和预报误差，无需模型或 API Key。
- **开始对话**。先[连接模型服务](./models.md)，再[跑通第一条会话](./first-session.md)。

装不上或者打不开，看 [装不上 / 打不开 / 连不上](./troubleshooting.md)。
