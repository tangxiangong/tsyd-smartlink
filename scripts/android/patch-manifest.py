#!/usr/bin/env python3
"""向 NSH 生成的 AndroidManifest.xml 注入 SmartLink 需要的权限与权限转发 Activity。

nsh 只从 capabilities 生成 INTERNET/POST_NOTIFICATIONS/RECORD_AUDIO/CAMERA，
蓝牙、位置与 Wi-Fi 控制权限以及我们的 PermissionActivity 由本脚本在打包后补入。
清单中引用应用资源（如图标）的 @type/name 由第二个参数的资源表替换为原始资源 ID，
这样编译出的二进制清单可以继续使用原 APK 的 resources.arsc。
"""
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

PERMISSIONS = """    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30"/>
    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30"/>
    <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation"/>
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT"/>
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>
    <uses-permission android:name="android.permission.NEARBY_WIFI_DEVICES"/>
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
    <uses-permission android:name="android.permission.INTERNET"/>
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE"/>
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE"/>
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
    <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE"/>
    <uses-feature android:name="android.hardware.bluetooth_le" android:required="false"/>
"""

ACTIVITY = (
    '        <activity android:name="com.tsydmed.smartlink.PermissionActivity"'
    ' android:exported="false"'
    ' android:theme="@android:style/Theme.Translucent.NoTitleBar"'
    ' android:excludeFromRecents="true"/>\n'
)


def main(path: str, resource_map_path: str | None) -> None:
    with open(path, encoding="utf-8") as stream:
        text = stream.read()
    android = "http://schemas.android.com/apk/res/android"
    ET.register_namespace("android", android)
    name_key = "{%s}name" % android
    manifest = ET.fromstring(text)
    app = manifest.find("application")
    if app is None:
        raise SystemExit("清单缺少 application")
    existing = {(node.tag, node.get(name_key)) for node in manifest}
    additions = ET.fromstring(f'<entries xmlns:android="{android}">{PERMISSIONS}</entries>')
    for node in additions:
        if (node.tag, node.get(name_key)) not in existing:
            manifest.insert(list(manifest).index(app), node)
    if not any(node.get(name_key) == "com.tsydmed.smartlink.PermissionActivity" for node in app.findall("activity")):
        app.append(ET.fromstring(ACTIVITY.replace("<activity ", f'<activity xmlns:android="{android}" ', 1)))
    provider = "com.tsydmed.smartlink.SmartLinkProvider"
    if not any(node.get(name_key) == provider for node in app.findall("provider")):
        ET.SubElement(app, "provider", {
            name_key: provider,
            "{%s}authorities" % android: manifest.attrib["package"] + ".smartlink-init",
            "{%s}exported" % android: "false",
        })
    text = ET.tostring(manifest, encoding="unicode")
    if resource_map_path:
        with open(resource_map_path, encoding="utf-8") as stream:
            mapping = dict(line.rsplit("=", 1) for line in stream.read().splitlines() if "=" in line)
        work = Path(resource_map_path).parent
        placeholders = ET.Element("resources")
        stable_ids = []
        for kind, key in sorted(set(re.findall(r"@(?!android:)([a-z0-9_]+)/([A-Za-z0-9_.]+)", text))):
            name = f"{kind}/{key}"
            if name not in mapping:
                raise ValueError(f"原 APK 缺少清单资源 {name}")
            # Link symbolic references using the original resource IDs. Only the
            # resulting manifest is copied back, so placeholder values never ship.
            ET.SubElement(placeholders, "item", type=kind, name=key).text = "@null"
            stable_ids.append(f'{manifest.attrib["package"]}:{name} = {mapping[name]}')
        values = work / "res" / "values"
        values.mkdir(parents=True, exist_ok=True)
        ET.ElementTree(placeholders).write(values / "manifest_refs.xml", encoding="utf-8")
        (work / "ids.txt").write_text("\n".join(stable_ids) + "\n", encoding="utf-8")
    with open(path, "w", encoding="utf-8") as stream:
        stream.write(text)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
