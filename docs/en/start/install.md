---
title: Download and install
nav_title: Install
description: Installers for macOS, Windows, and Linux, plus what to do when the OS blocks them.
order: 1
---

# Download and install

The desktop installer includes the runtime, the CLI engine and ripgrep for file search. You can use the desktop app without installing Bun, Node.js, Python or Claude Code separately.

For development or packaging from source on Windows, use **Bun 1.5.0** and follow the [contributor guide](../internals/contributing.md).

## Pick the right package

Find published installers on [GitHub Releases](https://github.com/tripodxu/cloudspire/releases/latest). Match the operating system and processor to the files available for that release.

| Your system | Download |
|---|---|
| macOS, Apple Silicon (M series) | `cloudspire-<version>-macOS-Apple-Silicon.dmg` |
| macOS, Intel | `cloudspire-<version>-macOS-Intel.dmg` |
| Windows x64 | `cloudspire-<version>-Windows-x64-Setup.exe` |
| Windows ARM64 | `cloudspire-<version>-Windows-arm64-Setup.exe` |
| Linux x64 | `cloudspire-<version>-Linux-x64.AppImage`, `.deb` or `.rpm` |
| Linux ARM64 | `cloudspire-<version>-Linux-arm64.AppImage`, `.deb` or `.rpm` |

Not sure which architecture you have? On macOS check the chip listed in "About This Mac"; on Windows check the system type under Settings → System → About. Don't guess from the brand of the machine.

Files ending in `-update.zip` and the `latest*.yml` files are used by the app's own updater. You don't need to download them. v0.7.6 and earlier used older names such as `mac-arm64`, `win-x64` and `linux-x86_64`.

## macOS

1. Open the DMG.
2. Drag cloudspire into Applications.
3. Launch it from Applications.

### If macOS says the app is damaged

Nothing is actually damaged. macOS quarantines anything downloaded from the web and refuses to launch it without an Apple signature — but it words the error as "damaged", which is thoroughly misleading. Releases are signed and notarized and skip this entirely; if you have an unsigned development build, use one of the two routes below.

**Option 1: the script that ships with the build**

Unsigned development builds include `install-macos-unsigned.sh`. Put it in **the same folder as the DMG** (Downloads, for example), then run:

```bash
cd ~/Downloads
bash install-macos-unsigned.sh
```

The script picks the DMG matching your architecture, mounts it, installs the app into `/Applications`, strips the quarantine attribute, and launches it. Any existing install is moved to the Trash first rather than overwritten in place.

**Option 2: clear the quarantine flag yourself**

If the app is already in Applications:

```bash
xattr -dr com.apple.quarantine "/Applications/cloudspire.app"
```

Only do this for packages you have confirmed came from this repository's Releases. Never bypass Gatekeeper for software of unknown origin.

## Windows

1. Check the source and architecture of the installer. For example, a local x64 build displayed as `1.01` uses the filename `cloudspire-1.0.1-Windows-x64-Setup.exe`. The filename and update metadata use the three-part version.
2. Quit the previous version completely, including its tray icon. Double-click the `.exe` as the current user. Avoid running the installer as administrator.
3. Check the version under **Settings → About**. If an upgrade reports that the app is still running, wait for background services, terminals and messaging adapters to exit and retry. Keep the old installation directory intact.

SmartScreen may flag an unsigned build. If a local build includes `SHA256SUMS.txt`, open PowerShell in the installer directory and compare the digest below with the entry for that filename. Stop if the source is unknown or the digest differs.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\cloudspire-1.0.1-Windows-x64-Setup.exe'
```

## Linux

**AppImage** (no installation, just run it):

```bash
chmod +x cloudspire-<version>-Linux-x64.AppImage
./cloudspire-<version>-Linux-x64.AppImage
```

If it fails with a FUSE-related error, install the runtime: `sudo apt install libfuse2` on Ubuntu 22.04 and earlier, `libfuse2t64` on 24.04 and later.

**deb** (Ubuntu, Debian and similar; installs into your application menu):

```bash
sudo apt install ./cloudspire-<version>-Linux-x64.deb
```

**rpm** (Fedora, openSUSE and similar):

```bash
sudo dnf install ./cloudspire-<version>-Linux-x64.rpm
```

On ARM64 machines, use the corresponding `Linux-arm64` file.

## Running from source

To use the CLI in a terminal, install Git and [Bun](https://bun.sh/docs/installation), then run the following commands.

```sh
git clone https://github.com/tripodxu/cloudspire.git
cd cloudspire
bun install --frozen-lockfile
bun run cloudspire
```

See [Command line](../cli/index.md) for CLI options and [Contributing](../internals/contributing.md) for desktop development and Windows x64 packaging.

## Updating

**In-app updates (recommended).** Open Settings → About → App Updates and click "Check now". It compares your installed version against the latest GitHub Release, downloads the new build, and offers "Install and restart".

Before updating, stop any running sessions and save uncommitted work.

If the download stalls, you probably can't reach GitHub. The same panel has an "Advanced update proxy" setting where you can switch to the system proxy or enter a local HTTP proxy address (`http://127.0.0.1:7890`, for instance). This proxy only affects the app's own update downloads — it has no effect on model requests.

**Manual replacement.** Download the new installer from Releases and repeat the steps for your platform. Sessions, provider configuration, skills, agents, and memory live under `~/.claude`, not in the application directory, so installing over the top doesn't touch them.

:::warning
The installer's data protection is not a backup. Keep your own copy of anything you can't afford to lose.
:::

## Code signing policy

See the [Code signing policy](./code-signing.md) for the Windows signing scope, manual approval, responsible roles, and verification steps. Until SignPath Foundation onboarding is complete, Windows releases remain explicitly identified as unsigned. See [Privacy and network access](./privacy.md) for network and local-data behavior.

## Next

- **Try a local calculation.** Check 24-hour rainfall and forecast errors in the [weather research example](../cases/weather-research.md) without a model or API key.
- **Start a conversation.** [Connect a model](./models.md), then [run your first session](./first-session.md).

If it won't install or won't open, see [Won't install, won't open, won't connect](./troubleshooting.md).
