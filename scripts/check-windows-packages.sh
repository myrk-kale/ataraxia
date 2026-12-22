#!/usr/bin/env bash
# What a Linux machine can tell about the Windows packages, which it cannot run: that the compiled
# executable is a 64-bit Windows GUI PE with embedded resources (icon/manifest/version), that the
# NSIS installer is a valid PE executable, and that the MSI carries the expected product name,
# version, UpgradeCode and main binary.
#
#   scripts/check-windows-packages.sh EXE SETUP_EXE MSI [EXPECTED_VERSION]
set -euo pipefail

exe="${1:?usage: check-windows-packages.sh <ataraxia.exe> <*-setup.exe> <*.msi> [expected version]}"
setup="${2:?missing NSIS setup exe}"
msi="${3:?missing MSI package}"
expected="${4:-}"

python3 -I - "$exe" "$setup" "$msi" "$expected" <<'PY'
import os
import struct
import subprocess
import sys
import uuid

exe_path, setup_path, msi_path, expected = sys.argv[1:5]
problems = []


def read_pe_info(path):
    with open(path, "rb") as f:
        data = f.read()
    if len(data) < 0x100 or data[:2] != b"MZ":
        return None
    pe_offset = struct.unpack_from("<I", data, 0x3C)[0]
    if pe_offset + 24 > len(data) or data[pe_offset : pe_offset + 4] != b"PE\x00\x00":
        return None
    machine, sections, _, _, _, opt_size, _ = struct.unpack_from("<HHIIIHH", data, pe_offset + 4)
    opt_offset = pe_offset + 24
    opt_magic = struct.unpack_from("<H", data, opt_offset)[0]
    subsystem = struct.unpack_from("<H", data, opt_offset + 68)[0] if opt_size >= 70 else 0
    sec_offset = opt_offset + opt_size
    section_names = []
    for i in range(sections):
        start = sec_offset + i * 40
        raw_name = data[start : start + 8].split(b"\x00", 1)[0]
        section_names.append(raw_name.decode("ascii", errors="replace"))
    return {
        "machine": machine,
        "opt_magic": opt_magic,
        "subsystem": subsystem,
        "sections": section_names,
    }


info = read_pe_info(exe_path)
if info is None:
    problems.append(f"{exe_path} is not a valid PE executable")
else:
    if info["machine"] != 0x8664 or info["opt_magic"] != 0x20B:
        problems.append(
            f"{exe_path} is not a 64-bit x86_64 PE32+ executable "
            f"(machine={info['machine']:#x}, magic={info['opt_magic']:#x})"
        )
    if info["subsystem"] != 2:
        problems.append(f"{exe_path} has subsystem {info['subsystem']}, expected Windows GUI (2)")
    if ".rsrc" not in info["sections"]:
        problems.append(f"{exe_path} has no .rsrc section (Windows icon/manifest missing)")

setup_info = read_pe_info(setup_path)
if setup_info is None:
    problems.append(f"{setup_path} is not a valid PE executable")
elif os.path.getsize(setup_path) < 1024 * 1024:
    problems.append(f"{setup_path} is unexpectedly small ({os.path.getsize(setup_path)} bytes)")

with open(msi_path, "rb") as f:
    msi_magic = f.read(8)
if msi_magic != b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
    problems.append(f"{msi_path} is not a valid MSI compound file")
else:
    props = {}
    out = subprocess.check_output(["msiinfo", "export", msi_path, "Property"], text=True)
    for line in out.splitlines()[3:]:
        parts = line.split("\t")
        if len(parts) >= 2:
            props[parts[0]] = parts[1]

    product = props.get("ProductName", "")
    if product != "Ataraxia":
        problems.append(f"MSI ProductName is {product!r}, expected 'Ataraxia'")

    expected_upgrade = str(uuid.uuid5(uuid.NAMESPACE_DNS, "Ataraxia.exe.app.x64")).upper()
    got_upgrade = props.get("UpgradeCode", "").strip("{}").upper()
    if got_upgrade != expected_upgrade:
        problems.append(f"MSI UpgradeCode is {got_upgrade!r}, expected {expected_upgrade!r}")

    if expected:
        expected_msi_version = expected.split("-", 1)[0]
        got_version = props.get("ProductVersion", "")
        if got_version != expected_msi_version:
            problems.append(
                f"MSI ProductVersion is {got_version!r}, expected {expected_msi_version!r}"
            )

    # What `wixl` cannot say by itself, or an installed app would silently miss.
    for table, needle, meaning in (
        ("File", "ataraxia.exe", "the program"),
        ("MsiShortcutProperty", "app.ataraxia.desktop", "the notification identifier"),
        ("CustomAction", "MicrosoftEdgeWebview2Setup.exe", "the WebView2 download"),
    ):
        exported = subprocess.run(
            ["msiinfo", "export", msi_path, table], capture_output=True, text=True
        )
        if needle not in exported.stdout:
            problems.append(f"MSI {table} table lacks {meaning} ({needle})")

if problems:
    sys.exit("the Windows packages are wrong:\n  " + "\n  ".join(problems))

print(f"ok: Windows x64 PE GUI + NSIS + MSI ({expected or 'any version'}) verified")
PY
