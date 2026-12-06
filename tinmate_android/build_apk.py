"""构建听伴 Android APK（不依赖 Gradle / Android Studio）。

用法：
    python build_apk.py --jdk <JDK目录> --build-tools <build-tools目录> --android-jar <android.jar>

也可以提前设置环境变量 JAVA_HOME、ANDROID_BUILD_TOOLS、ANDROID_JAR。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / "build"
DIST = ROOT / "dist"
KEYSTORE = ROOT / "keystore" / "tingmate.jks"
# 签名密码从环境变量读取，避免写入仓库；keystore 本身也不入库。
STORE_PASS = os.environ.get("TINGMATE_STORE_PASS", "")
ALIAS = "tingmate"


def run(cmd: list[str], cwd: Path = ROOT) -> None:
    print(">", " ".join(str(part) for part in cmd))
    subprocess.run([str(part) for part in cmd], cwd=str(cwd), check=True)


def tool(base: Path, name: str) -> Path:
    for candidate in (base / name, base / f"{name}.exe", base / f"{name}.bat"):
        if candidate.exists():
            return candidate
    raise SystemExit(f"找不到工具：{base / name}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jdk", default=os.environ.get("JAVA_HOME", ""))
    parser.add_argument("--build-tools", default=os.environ.get("ANDROID_BUILD_TOOLS", ""))
    parser.add_argument("--android-jar", default=os.environ.get("ANDROID_JAR", ""))
    args = parser.parse_args()

    if not args.jdk or not Path(args.jdk).is_dir():
        raise SystemExit("请用 --jdk 指定 JDK 17 目录，或设置 JAVA_HOME")
    if not args.build_tools or not Path(args.build_tools).is_dir():
        raise SystemExit("请用 --build-tools 指定 Android build-tools 目录")
    if not args.android_jar or not Path(args.android_jar).is_file():
        raise SystemExit("请用 --android-jar 指定 android.jar")
    if not STORE_PASS:
        raise SystemExit("请先设置环境变量 TINGMATE_STORE_PASS（keystore 密码），密码不要写入仓库")

    jdk_bin = Path(args.jdk) / "bin"
    bt = Path(args.build_tools)
    android_jar = Path(args.android_jar)
    javac = tool(jdk_bin, "javac")
    java = tool(jdk_bin, "java")
    jar = tool(jdk_bin, "jar")
    keytool = tool(jdk_bin, "keytool")
    aapt2 = tool(bt, "aapt2")
    zipalign = tool(bt, "zipalign")
    d8_jar = bt / "lib" / "d8.jar"
    apksigner_jar = bt / "lib" / "apksigner.jar"
    if not d8_jar.exists() or not apksigner_jar.exists():
        raise SystemExit("build-tools 缺少 lib/d8.jar 或 lib/apksigner.jar")

    if BUILD.exists():
        shutil.rmtree(BUILD)
    (BUILD / "classes").mkdir(parents=True)
    (BUILD / "dex").mkdir(parents=True)
    DIST.mkdir(parents=True, exist_ok=True)

    sources = sorted((ROOT / "src").rglob("*.java"))
    if not sources:
        raise SystemExit("src 下没有 Java 源码")

    # 1. 编译 Java
    run([javac, "-encoding", "UTF-8", "-source", "8", "-target", "8",
         "-classpath", android_jar, "-d", BUILD / "classes", *sources])

    # 2. 打成 class jar
    classes_jar = BUILD / "classes.jar"
    run([jar, "cf", classes_jar, "-C", BUILD / "classes", "."])

    # 3. D8 生成 classes.dex
    run([java, "-cp", d8_jar, "com.android.tools.r8.D8", "--release",
         "--lib", android_jar, "--min-api", "24", "--output", BUILD / "dex", classes_jar])

    # 4. 编译资源
    res_zip = BUILD / "res.zip"
    run([aapt2, "compile", "--dir", ROOT / "res", "-o", res_zip])

    # 5. 链接 APK（含 assets）
    base_apk = BUILD / "base.apk"
    run([aapt2, "link", "-o", base_apk, "-I", android_jar,
         "--manifest", ROOT / "AndroidManifest.xml",
         "-A", ROOT / "assets",
         "--min-sdk-version", "24", "--target-sdk-version", "34",
         "--version-code", "1", "--version-name", "1.0", res_zip])

    # 6. 把 classes.dex 放进 APK
    unsigned = BUILD / "unsigned.apk"
    shutil.copy2(base_apk, unsigned)
    with zipfile.ZipFile(unsigned, "a", zipfile.ZIP_DEFLATED) as zf:
        zf.write(BUILD / "dex" / "classes.dex", "classes.dex")

    # 7. 4 字节对齐
    aligned = BUILD / "aligned.apk"
    run([zipalign, "-f", "4", unsigned, aligned])

    # 8. 签名（首次自动生成长期密钥）
    KEYSTORE.parent.mkdir(parents=True, exist_ok=True)
    if not KEYSTORE.exists():
        run([keytool, "-genkeypair", "-keystore", KEYSTORE,
             "-storepass", STORE_PASS, "-keypass", STORE_PASS,
             "-alias", ALIAS, "-keyalg", "RSA", "-keysize", "2048",
             "-validity", "10000", "-dname", "CN=TingMate Mobile, O=TingMate, C=CN"])

    signed = DIST / "tingmate.apk"
    if signed.exists():
        signed.unlink()
    run([java, "-cp", apksigner_jar, "com.android.apksigner.ApkSignerTool", "sign",
         "--ks", KEYSTORE, "--ks-pass", f"pass:{STORE_PASS}",
         "--key-pass", f"pass:{STORE_PASS}", "--ks-key-alias", ALIAS,
         "--out", signed, aligned])

    # 9. 校验签名
    run([java, "-cp", apksigner_jar, "com.android.apksigner.ApkSignerTool",
         "verify", "--print-certs", signed])

    final = DIST / "听伴.apk"
    if final.exists():
        final.unlink()
    signed.rename(final)

    data = final.read_bytes()
    print("\nAPK:", final)
    print("大小: %.1f MB" % (len(data) / 1024 / 1024))
    print("SHA256:", hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode)
