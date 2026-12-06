# -*- mode: python ; coding: utf-8 -*-
import os

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs

edge_datas, edge_binaries, edge_hidden = collect_all("edge_tts")

datas = [
    ("templates", "templates"),
    ("static", "static"),
    ("demo_data/lessons.json", "demo_data"),
]
if os.path.isdir("demo_data/audio"):
    datas.append(("demo_data/audio", "demo_data/audio"))
datas += collect_data_files("imageio_ffmpeg")
datas += collect_data_files("vosk")
datas += edge_datas
binaries = collect_dynamic_libs("vosk") + edge_binaries

a = Analysis(
    ["app.py"],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=["vosk", "imageio_ffmpeg"] + edge_hidden,
    hookspath=[],
    runtime_hooks=[],
    excludes=["tkinter", "pytest", "playwright", "unittest"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="听伴本地版",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
