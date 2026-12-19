#!/usr/bin/env bash
# What a Linux machine can tell about a macOS app, which it cannot run: that the archive holds an
# Ataraxia.app whose Info.plist names its executable and version, and that the executable is a
# universal binary (Apple silicon and Intel), signed on the Apple silicon side, and linked against
# the frameworks the app needs, Metal among them (without it the voice model would run on the CPU
# alone).
#
#   scripts/check-macos-app.sh ataraxia-vX.Y.Z-universal-apple-darwin.app.tar.gz [VERSION]
set -euo pipefail

archive="${1:?usage: check-macos-app.sh <the .app.tar.gz> [expected version]}"
expected="${2:-}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tar -xzf "$archive" -C "$work"

python3 -I - "$work" "$expected" <<'PY'
import os
import plistlib
import re
import struct
import sys

work, expected = sys.argv[1:3]
apps = [name for name in os.listdir(work) if name.endswith(".app")]
if len(apps) != 1:
    sys.exit(f"expected one .app in the archive, found {apps}")
app = os.path.join(work, apps[0])
problems = []

with open(os.path.join(app, "Contents/Info.plist"), "rb") as f:
    info = plistlib.load(f)
version = info.get("CFBundleShortVersionString", "")
if not re.fullmatch(r"\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?", version):
    problems.append(f"CFBundleShortVersionString is {version!r}")
if expected and version != expected:
    problems.append(f"the app is version {version}, expected {expected}")
icon = os.path.join(app, "Contents/Resources", info.get("CFBundleIconFile", "-"))
if not os.path.isfile(icon):
    problems.append(f"the icon {icon} is missing")

executable = os.path.join(app, "Contents/MacOS", info.get("CFBundleExecutable", "-"))
if not (os.path.isfile(executable) and os.access(executable, os.X_OK)):
    problems.append(f"{executable} is not an executable file")

LC_CODE_SIGNATURE = 0x1D
LC_BUILD_VERSION = 0x32


def load_commands(data, offset):
    # A 64-bit Mach-O header is 32 bytes; the load commands follow it, each starting with its
    # type and its size.
    ncmds = struct.unpack("<I", data[offset + 16 : offset + 20])[0]
    position = offset + 32
    for _ in range(ncmds):
        cmd, size = struct.unpack("<II", data[position : position + 8])
        yield cmd, position
        position += size


def decode(encoded):
    return f"{encoded >> 16}.{(encoded >> 8) & 0xFF}"


if os.path.isfile(executable):
    data = open(executable, "rb").read()
    magic, count = struct.unpack(">II", data[:8])
    if magic != 0xCAFEBABE:
        problems.append("the executable is not a universal (fat) binary")
    else:
        cpus = set()
        for i in range(count):
            cpu, _, offset, _, _ = struct.unpack(">iiIII", data[8 + 20 * i : 28 + 20 * i])
            cpus.add(cpu)
            if data[offset : offset + 4] != b"\xcf\xfa\xed\xfe":
                problems.append(f"slice {i} is not a 64-bit Mach-O file")
                continue
            commands = dict(load_commands(data, offset))
            if cpu == 0x0100000C and LC_CODE_SIGNATURE not in commands:
                # Apple silicon will not run a binary that has no signature.
                problems.append("the Apple silicon slice has no code signature")
            if LC_BUILD_VERSION not in commands:
                problems.append(f"slice {i} has no build version")
                continue
            at = commands[LC_BUILD_VERSION]
            minos, sdk = struct.unpack("<II", data[at + 12 : at + 20])
            minimum = info.get("LSMinimumSystemVersion")
            if decode(minos) != minimum:
                problems.append(f"slice {i} runs from macOS {decode(minos)}, the Info.plist says {minimum}")
            print(f"slice {i}: macOS {decode(minos)} or newer, linked against the {decode(sdk)} SDK")
        if cpus != {0x0100000C, 0x01000007}:
            problems.append(f"the slices are {sorted(cpus)}, expected arm64 and x86_64")
    for framework in ("AppKit", "WebKit", "Metal", "Accelerate", "Security"):
        if f"/System/Library/Frameworks/{framework}.framework/".encode() not in data:
            problems.append(f"the executable is not linked against {framework}")

if problems:
    sys.exit("the macOS app is wrong:\n  " + "\n  ".join(problems))
print(f"ok: {apps[0]} {version}, universal, signed, linked against Metal")
PY

if command -v rcodesign >/dev/null 2>&1; then
  rcodesign print-signature-info "$work"/*.app/Contents/MacOS/*
fi
