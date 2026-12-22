#!/usr/bin/env bash
# Builds Ataraxia for Windows (`x86_64-pc-windows-msvc`) on a Linux machine, with no Windows runner
# involved: the binary, the NSIS installer (via Tauri's bundler and `makensis`), and the MSI package
# (via `wixl`, and `msibuild` from `msitools`). The files end up where `tauri build --target x86_64-pc-windows-msvc`
# leaves them, so scripts/collect-release-files.sh reads them the same way:
#
#   src-tauri/target/x86_64-pc-windows-msvc/release/ataraxia.exe
#   src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe
#   src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/*.msi
#
# Needs the windows-cross action (cargo-xwin, XWIN_* env), clang, lld, llvm, cmake, ninja-build,
# libclang-dev, nsis, wixl, msitools, jq, python3 and pnpm with the JS workspace installed.
set -euo pipefail

cd "$(dirname "$0")/.."

target="x86_64-pc-windows-msvc"
conf="src-tauri/tauri.conf.json"
product="$(jq -r .productName "$conf")"
binary="$(jq -r .mainBinaryName "$conf")"
version="$(jq -r .version "$conf")"

# Tauri's CLI runs `beforeBuildCommand`, builds the release binary with `custom-protocol` through
# `cargo-xwin`, and packages the NSIS installer using `makensis` on Linux.
(cd src-tauri && ../apps/desktop/node_modules/.bin/tauri build --ci \
  --runner cargo-xwin --target "$target" --bundles nsis)

release="src-tauri/target/${target}/release"
exe="${release}/${binary}.exe"
test -s "$exe" || { echo "missing ${exe}" >&2; exit 1; }

# Tauri's WiX bundler only runs on Windows, so the per-machine x64 MSI is built here with `wixl`,
# reproducing what Tauri's template puts in it: the same UpgradeCode (UUIDv5 of
# `<productName>.exe.app.x64`) and manufacturer, so an earlier MSI is replaced in place; upgrades and
# downgrades; the previous install folder; the shortcuts; and the WebView2 download when the machine
# has none. `wixl` has no wizard with a folder page, so `msiexec` shows only its progress window
# (another folder: `msiexec /i … INSTALLDIR=…`).
msi_dir="${release}/bundle/msi"
rm -rf "$msi_dir"
mkdir -p "$msi_dir"
msi="${msi_dir}/${product}_${version}_x64_en-US.msi"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
wxs="${work}/main.wxs"
aumid="${work}/MsiShortcutProperty.idt"
homepage="$(cargo metadata --no-deps --format-version 1 --manifest-path src-tauri/Cargo.toml |
  jq -r '.packages[0].homepage // empty')"

python3 -I - "$conf" "$exe" "$(realpath src-tauri/icons/icon.ico)" "$homepage" "$work" <<'PY'
import json
import sys
import uuid
import xml.sax.saxutils as saxutils
from pathlib import Path

conf_path, exe_path, icon_path, homepage, work = sys.argv[1:6]
conf = json.loads(Path(conf_path).read_text())

product = conf["productName"]
binary = conf["mainBinaryName"]
identifier = conf["identifier"]
# Windows Installer ProductVersion accepts numeric major.minor.patch only.
version = conf["version"].split("-", 1)[0]
manufacturer = conf.get("bundle", {}).get("publisher") or identifier.split(".")[1]
upgrade_code = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{product}.exe.app.x64")).upper()
namespace = uuid.UUID(upgrade_code)
exe_name = f"{binary}.exe"
reg_key = f"Software\\{manufacturer}\\{product}"

# The binary says how it was installed, for the updater. The NSIS bundler marks it and then restores
# the unmarked one, so the MSI's copy is marked here, as Tauri's MSI bundler does.
unmarked, marked = b"__TAURI_BUNDLE_TYPE_VAR_UNK", b"__TAURI_BUNDLE_TYPE_VAR_MSI"
program = Path(exe_path).read_bytes()
if unmarked not in program:
    sys.exit(f"{exe_path} has no {unmarked.decode()} marker to mark as an MSI install")
msi_exe = Path(work) / exe_name
msi_exe.write_bytes(program.replace(unmarked, marked, 1))

# What Tauri's MSI runs when the machine has no WebView2 runtime (it comes with Windows 11).
webview_arguments = (
    r"-NoProfile -windowstyle hidden try [\{] [\[]Net.ServicePointManager[\]]::SecurityProtocol = "
    r"[\[]Net.SecurityProtocolType[\]]::Tls12 [\}] catch [\{][\}]; "
    r'Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" '
    r'-OutFile "$env:TEMP\MicrosoftEdgeWebview2Setup.exe" ; '
    r'Start-Process -FilePath "$env:TEMP\MicrosoftEdgeWebview2Setup.exe" '
    r"-ArgumentList ('/silent', '/install') -Wait"
)
webview_client = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

esc = saxutils.quoteattr


def guid(name):
    return str(uuid.uuid5(namespace, name)).upper()


def registry_marker(name):
    return (
        f'<RegistryValue Root="HKLM" Key={esc(reg_key)} Name={esc(name)} '
        'Type="integer" Value="1" KeyPath="yes" />'
    )


links = "".join(
    f"\n    <Property Id={esc(name)} Value={esc(homepage)} />"
    for name in ("ARPURLINFOABOUT", "ARPHELPLINK", "ARPURLUPDATEINFO")
    if homepage
)

wxs = f"""<?xml version="1.0" encoding="UTF-8"?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
  <Product Id="*" Name={esc(product)} Language="1033" Version={esc(version)}
           Manufacturer={esc(manufacturer)} UpgradeCode={esc(upgrade_code)}>
    <Package InstallerVersion="450" Compressed="yes" InstallScope="perMachine" />
    <Media Id="1" Cabinet="app.cab" EmbedCab="yes" />
    <MajorUpgrade AllowDowngrades="yes" AllowSameVersionUpgrades="yes" />

    <Icon Id="ProductIcon" SourceFile={esc(icon_path)} />
    <Property Id="ARPPRODUCTICON" Value="ProductIcon" />
    <Property Id="ARPNOREPAIR" Value="yes" />
    <Property Id="ARPNOMODIFY" Value="1" />
    <Property Id="REINSTALLMODE" Value="amus" />{links}

    <!-- Where an earlier install went: the NSIS installer's key, an older MSI's, then this one's.
         The last search that finds something wins. `wixl` drops a search without a Name, so the
         NSIS key's default value is asked for with an empty one. -->
    <Property Id="INSTALLDIR">
      <RegistrySearch Id="PreviousNsisDir" Root="HKCU" Key={esc(reg_key)} Name="" Type="raw" />
      <RegistrySearch Id="PreviousUserDir" Root="HKCU" Key={esc(reg_key)} Name="InstallDir" Type="raw" />
      <RegistrySearch Id="PreviousMachineDir" Root="HKLM" Key={esc(reg_key)} Name="InstallDir" Type="raw" />
    </Property>
    <Property Id="INSTALLED_WEBVIEW2_VERSION">
      <RegistrySearch Id="WebView2Machine64" Root="HKLM" Key={esc(chr(92).join(["SOFTWARE", "WOW6432Node", webview_client]))} Name="pv" Type="raw" />
      <RegistrySearch Id="WebView2Machine32" Root="HKLM" Key={esc(chr(92).join(["SOFTWARE", webview_client]))} Name="pv" Type="raw" />
      <RegistrySearch Id="WebView2User" Root="HKCU" Key={esc(chr(92).join(["SOFTWARE", webview_client]))} Name="pv" Type="raw" />
    </Property>

    <CustomAction Id="SetInstallLocation" Property="ARPINSTALLLOCATION" Value="[INSTALLDIR]" />
    <CustomAction Id="SetPowerShell" Property="POWERSHELL"
                  Value="[System64Folder]WindowsPowerShell\\v1.0\\powershell.exe" />
    <CustomAction Id="InstallWebView2" Property="POWERSHELL" Execute="deferred" Impersonate="yes"
                  Return="check" ExeCommand={esc(webview_arguments)} />
    <InstallExecuteSequence>
      <Custom Action="SetInstallLocation" After="CostFinalize" />
      <Custom Action="SetPowerShell" After="SetInstallLocation" />
      <Custom Action="InstallWebView2" Before="InstallFinalize">NOT(REMOVE OR INSTALLED_WEBVIEW2_VERSION)</Custom>
    </InstallExecuteSequence>

    <Directory Id="TARGETDIR" Name="SourceDir">
      <Directory Id="ProgramFiles64Folder">
        <Directory Id="INSTALLDIR" Name={esc(product)}>
          <Component Id="MainExecutable" Guid={esc(guid("MainExecutable"))} Win64="yes">
            <File Id="Path" Name={esc(exe_name)} Source={esc(str(msi_exe))} KeyPath="yes" />
          </Component>
          <Component Id="RegistryEntries" Guid={esc(guid("RegistryEntries"))} Win64="yes">
            <RegistryValue Root="HKLM" Key={esc(reg_key)} Name="InstallDir" Type="string"
                           Value="[INSTALLDIR]" KeyPath="yes" />
          </Component>
          <Component Id="UninstallShortcutComponent" Guid={esc(guid("UninstallShortcut"))} Win64="yes">
            <Shortcut Id="UninstallShortcut" Name={esc(f"Uninstall {product}")}
                      Description={esc(f"Uninstalls {product}")}
                      Target="[System64Folder]msiexec.exe" Arguments="/x [ProductCode]" />
            <RemoveFolder Id="INSTALLDIR" On="uninstall" />
            {registry_marker("Uninstaller Shortcut")}
          </Component>
        </Directory>
      </Directory>
      <Directory Id="ProgramMenuFolder">
        <Directory Id="ApplicationProgramsFolder" Name={esc(product)}>
          <Component Id="StartMenuShortcut" Guid={esc(guid("StartMenuShortcut"))} Win64="yes">
            <Shortcut Id="ApplicationStartMenuShortcut" Name={esc(product)}
                      Description={esc(f"Runs {product}")} Target={esc(f"[INSTALLDIR]{exe_name}")}
                      WorkingDirectory="INSTALLDIR" Icon="ProductIcon" />
            <RemoveFolder Id="ApplicationProgramsFolder" On="uninstall" />
            {registry_marker("Start Menu Shortcut")}
          </Component>
        </Directory>
      </Directory>
      <Directory Id="DesktopFolder" Name="Desktop">
        <Component Id="DesktopShortcut" Guid={esc(guid("DesktopShortcut"))} Win64="yes">
          <Shortcut Id="ApplicationDesktopShortcut" Name={esc(product)}
                    Description={esc(f"Runs {product}")} Target={esc(f"[INSTALLDIR]{exe_name}")}
                    WorkingDirectory="INSTALLDIR" />
          {registry_marker("Desktop Shortcut")}
        </Component>
      </Directory>
    </Directory>

    <Feature Id="MainProgram" Title={esc(product)} Level="1">
      <ComponentRef Id="MainExecutable" />
      <ComponentRef Id="RegistryEntries" />
      <ComponentRef Id="UninstallShortcutComponent" />
      <ComponentRef Id="StartMenuShortcut" />
      <ComponentRef Id="DesktopShortcut" />
    </Feature>
  </Product>
</Wix>
"""
(Path(work) / "main.wxs").write_text(wxs, encoding="utf-8")

# Windows notifications are matched to the app by the identifier on its Start menu shortcut.
# `wixl` cannot write that table, so it is imported into the finished MSI.
rows = [
    ["MsiShortcutProperty", "Shortcut_", "PropertyKey", "PropVariantValue"],
    ["s72", "s72", "l0", "l0"],
    ["MsiShortcutProperty", "MsiShortcutProperty"],
    ["StartMenuAppUserModelId", "ApplicationStartMenuShortcut", "System.AppUserModel.ID", identifier],
]
(Path(work) / "MsiShortcutProperty.idt").write_bytes(
    "".join("\t".join(row) + "\r\n" for row in rows).encode()
)
PY

wixl --arch x64 -o "$msi" "$wxs"
msibuild "$msi" -i "$aumid"
test -s "$msi" || { echo "wixl produced no MSI at ${msi}" >&2; exit 1; }

echo "built ${msi}"
