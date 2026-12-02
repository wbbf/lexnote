# -*- coding: utf-8 -*-
"""앱 아이콘(1024, 투명 없음)·첫 화면 그림 — 홈페이지 favicon.svg와 같은 'L' 표시(파랑→보라, 하늘색 점)
    python mobile/ios/make_icons.py"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "ios", "App", "App", "Assets.xcassets")


def gradient(n):
    a, b = (0x3B, 0x82, 0xF6), (0x7C, 0x3A, 0xED)
    g = Image.new("RGB", (n, n))
    px = g.load()
    for y in range(n):
        for x in range(n):
            t = (x + y) / (2 * (n - 1))
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    return g


def logo(n):
    """64칸 판(favicon.svg)을 n으로 키운 것 — 모서리는 iOS가 둥글게 깎으니 꽉 채운다"""
    im = gradient(n)
    d = ImageDraw.Draw(im)
    s = n / 64
    d.polygon([(22 * s, 16 * s), (30 * s, 16 * s), (30 * s, 42 * s), (46 * s, 42 * s), (46 * s, 49 * s), (22 * s, 49 * s)], fill="white")
    d.ellipse([(40 * s, 16 * s), (50 * s, 26 * s)], fill=(0x67, 0xE8, 0xF9))
    return im


def main():
    logo(1024).save(os.path.join(ASSETS, "AppIcon.appiconset", "AppIcon-512@2x.png"), optimize=True)
    # 첫 화면: 웹앱 바탕색(#f4f6fa) 가운데에 작은 아이콘(둥근 모서리)
    n = 2732
    bg = Image.new("RGB", (n, n), (0xF4, 0xF6, 0xFA))
    ic = logo(360)
    mask = Image.new("L", (360, 360), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, 359, 359], radius=80, fill=255)
    bg.paste(ic, ((n - 360) // 2, (n - 360) // 2), mask)
    for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
        bg.save(os.path.join(ASSETS, "Splash.imageset", name), optimize=True)
    print("아이콘·첫 화면 그림을 만들었습니다")


if __name__ == "__main__":
    main()
