#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""로아 공식 직업 엠블럼 PNG → 다크 테마용 은은한 실버 아이콘으로 가공해
   Firebase RTDB(emblems.json)에 올릴 JSON 을 만든다.

   사용:
     python3 tools/build_emblems.py <엠블럼 PNG 폴더> [출력.json]

   · 원본은 512x512 RGBA, 한 가지 색(#222222) + 알파만 있는 실루엣 그림이다.
     알파(모양)만 남기고 색을 밝은 실버(#dfe7f4)로 바꾼다.
   · 알파 경계 상자로 잘라 여백을 없애고 정사각으로 다시 앉혀(92%) 64px 로 줄인다.
     그래야 배지 안에서 직업마다 크기가 들쭉날쭉하지 않다.
   · 64px 팔레트 PNG(32색) + base64 data URI 로 담는다. 30개 합쳐 약 37KB.
"""
import base64
import io
import json
import os
import sys

from PIL import Image

SIZE = 64
FILL = (223, 231, 244, 255)   # --txt(#e9eef8) 보다 한 톤 가라앉은 실버
SCALE = 0.92                  # 정사각 안에서 그림이 차지하는 비율
COLORS = 32                   # 팔레트 색 수(단색+안티에일리어싱이라 충분)


def one(path):
    im = Image.open(path).convert('RGBA')
    alpha = im.getchannel('A')
    box = alpha.getbbox()
    if box:
        im = im.crop(box)
    w, h = im.size
    side = max(w, h) / SCALE
    canvas = Image.new('RGBA', (int(round(side)), int(round(side))), (0, 0, 0, 0))
    canvas.alpha_composite(im, (int((side - w) / 2), int((side - h) / 2)))
    canvas = canvas.resize((SIZE, SIZE), Image.LANCZOS)
    flat = Image.new('RGBA', (SIZE, SIZE), FILL)
    flat.putalpha(canvas.getchannel('A'))
    q = flat.quantize(colors=COLORS, method=Image.FASTOCTREE)
    buf = io.BytesIO()
    q.save(buf, 'PNG', optimize=True)
    raw = buf.getvalue()
    return 'data:image/png;base64,' + base64.b64encode(raw).decode('ascii'), len(raw)


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else 'emblems-src'
    out = sys.argv[2] if len(sys.argv) > 2 else 'emblems-out.json'
    files = sorted(f for f in os.listdir(src) if f.lower().endswith('.png'))
    if not files:
        print('PNG 가 없습니다:', src)
        return 2
    emap, total = {}, 0
    for f in files:
        name = os.path.splitext(f)[0]
        uri, n = one(os.path.join(src, f))
        emap[name] = uri
        total += n
        print('%-8s %5d B' % (name, n))
    payload = {
        'v': 1,
        'updated_at': __import__('datetime').datetime.now(
            __import__('datetime').timezone.utc).isoformat(timespec='seconds'),
        'fill': '#dfe7f4',
        'size': SIZE,
        'count': len(emap),
        'map': emap,
    }
    with open(out, 'w', encoding='utf-8') as fp:
        json.dump(payload, fp, ensure_ascii=False, separators=(',', ':'))
    size = os.path.getsize(out)
    print('직업 %d개 · PNG 합계 %d B · JSON %d B' % (len(emap), total, size))
    return 0


if __name__ == '__main__':
    sys.exit(main())
