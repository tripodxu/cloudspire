# Cloudspire Desktop

桌面应用使用 Electron 和 React。只想使用应用，请看[下载与安装](../docs/start/install.md)。从源码构建前，按[开发环境准备](../docs/internals/contributing.md#环境准备)安装依赖，准备原生工具和本地缓存。

## 本地开发

在仓库根目录执行以下命令，启动包含主进程和渲染进程的开发版。

```sh
bun run --cwd desktop electron:dev
```

只调试渲染页面时，可运行 `bun run --cwd desktop dev`。需要桌面桥接、文件选择器或原生助手的功能请用 Electron 验证。

## Windows x64

本地使用 **Bun 1.5.0**。在 PowerShell 中确认 `bun` 和 `bunx` 的路径并核对 Bun 版本，再从仓库根目录打包。

```powershell
Get-Command bun, bunx | Select-Object Name, Source
if ((bun --version) -ne '1.5.0') { throw 'Use Bun 1.5.0 on Windows' }
bun run --cwd desktop build:windows-x64
```

构建会清理旧输出。请提前留存需要的包。NSIS 安装器位于 `desktop/build-artifacts/windows-x64/cloudspire-<版本>-Windows-x64-Setup.exe`。例如，界面版本 `1.01` 对应安装包版本 `1.0.1`。本地脚本默认检查包内文件，不会运行安装器或上传产物。

## macOS Apple 芯片

在 macOS 的仓库根目录执行 `bun run --cwd desktop build:macos-arm64`。构建输出在 `desktop/build-artifacts/` 下。遇到系统拦截时，先核实来源，再按 [macOS 安装说明](../docs/start/install.md#macos)处理。

## 验证

在仓库根目录运行 `bun run check:impact` 查看检查范围，运行 `bun run verify` 执行选中的检查。验证报告与 Windows 安装包分别生成。详细步骤见[贡献指南](../CONTRIBUTING.md)。
