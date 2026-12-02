# -*- coding: utf-8 -*-
"""휴대폰 웹앱(mobile/app) → 아이폰 앱 안 화면(ios/App/App/public)

맥에 Node가 없어도 되게 'npx cap copy ios'가 하는 일을 이 파일이 한다:
  mobile/app/* + native.js + www/demo.json → www/ → ios/App/App/public/ (+ capacitor.config.json)
웹앱(app.js 등)을 고친 뒤 아이폰 앱 새 판을 낼 때마다 돌린다(둘러보기 자료를 새로 하려면 make_demo.py 먼저).
    python mobile/ios/build_www.py
"""
import json
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(os.path.dirname(HERE), "app")
WWW = os.path.join(HERE, "www")
PUBLIC = os.path.join(HERE, "ios", "App", "App", "public")
KEEP = ("demo.json",)                        # www에서 지우지 않는 것(make_demo.py가 만듦)
CONFIG_XML = """<?xml version='1.0' encoding='utf-8'?>
<widget version="1.0.0" xmlns="http://www.w3.org/ns/widgets" xmlns:cdv="http://cordova.apache.org/ns/1.0">
  <access origin="*" />
</widget>
"""
CORDOVA = ("cordova.js", "cordova_plugins.js")   # Capacitor가 찾는 빈 파일


def main():
    os.makedirs(WWW, exist_ok=True)
    for n in os.listdir(WWW):
        if n not in KEEP:
            p = os.path.join(WWW, n)
            shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
    for n in os.listdir(APP):
        if n == "manifest.webmanifest":       # 홈 화면 웹앱용 — 앱에는 필요 없음
            continue
        src = os.path.join(APP, n)
        if os.path.isfile(src):
            shutil.copy2(src, WWW)
    shutil.copy2(os.path.join(HERE, "native.js"), WWW)
    if not os.path.isfile(os.path.join(WWW, "demo.json")):
        raise SystemExit("www/demo.json이 없습니다 — 먼저 python mobile/ios/make_demo.py")
    p = os.path.join(WWW, "index.html")
    with open(p, encoding="utf-8") as f:
        html = f.read()
    html = html.replace('<link rel="manifest" href="manifest.webmanifest">\n', "")
    tag = '<script src="app.js"></script>'
    assert html.count(tag) == 1, "index.html에 app.js 줄이 하나여야 합니다"
    html = html.replace(tag, '<script src="native.js"></script>\n' + tag)
    with open(p, "w", encoding="utf-8") as f:
        f.write(html)
    for n in CORDOVA:
        with open(os.path.join(WWW, n), "w", encoding="utf-8") as f:
            f.write("")
    if os.path.isdir(PUBLIC):
        shutil.rmtree(PUBLIC)
    shutil.copytree(WWW, PUBLIC)
    for root, _dirs, files in os.walk(PUBLIC):       # 윈도에서 복사하면 권한이 좁게 붙을 수 있음 → 앱 안 파일은 읽기 가능하게
        for n in files:
            os.chmod(os.path.join(root, n), 0o644)
    with open(os.path.join(HERE, "capacitor.config.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    cfg["packageClassList"] = []              # 앱 안 플러그인(LexNative)은 LexBridgeViewController가 직접 등록
    with open(os.path.join(HERE, "ios", "App", "App", "capacitor.config.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    with open(os.path.join(HERE, "ios", "App", "App", "config.xml"), "w", encoding="utf-8") as f:   # Xcode 프로젝트가 찾는 빈 Cordova 설정
        f.write(CONFIG_XML)
    print("앱 화면을 넣었습니다:", ", ".join(sorted(os.listdir(PUBLIC))))


if __name__ == "__main__":
    main()
