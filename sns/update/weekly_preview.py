#!/usr/bin/env python3
"""매주 월요일 15시 '이번 주 수요일 업데이트 예고'를 인스타에 올릴 카드를 그려 큐에 얹는다
(2026-12-21 대표님 "월요일 오후 3시에는 항상 그 주의 업데이트사항 정리해서 인스타그램에 올려줘").

입력 items.json: [{"tag","tone"(blue·purple·green·orange·gray),"title","text","warn"(계산이 달라지는 것만 true)}, ...]
  - 그 주 수요일 배포판(고객 판)에 들어갈 것만. 사무소 판 전용(who="office")·이미 고객에게 나간 판은 뺀다.
  - text 는 '~합니다/고칩니다' 꼴, 두세 문장. 판 번호·코드 낱말 없이.
사용: python3 sns/update/weekly_preview.py items.json --release 2026-12-23 [--today 2026-12-21]
  → sns/update/preview-YYYYMMDD/ 에 카드(c00~)·story.jpg, queue.json 에 slot="update" kind="update_preview" 2건.
게시는 워크플로 '인스타 자동 게시'를 slot=update, date=오늘 로 손 실행(gh api … /dispatches).
"""
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import news_post as N                      # 카드 꼴(CSS·크롬 찍기)은 새 판 소식과 같은 것을 쓴다
from news_post import page, foot, e, TONE, cut

WD = "월화수목금토일"


def short_day(d):
    return "%d월 %d일(%s)" % (d.month, d.day, WD[d.weekday()])


def build(items, rel_day):
    day = short_day(rel_day)
    br = "%s 업데이트 예고" % ("수요일" if rel_day.weekday() == 2 else day)
    head = "수요일 업데이트" if rel_day.weekday() == 2 else "%d월 %d일 업데이트" % (rel_day.month, rel_day.day)
    shown = items[:N.MAX_CARDS]
    total = len(shown) + 2
    rows = "".join("<div class=row><b>%s</b><span>%s</span></div>" % (e(x.get("tag")), e(x["title"])) for x in shown[:5])
    rest = len(items) - min(5, len(shown))
    out = [("c00.jpg", page(
        "<div class=top><span class=chip>업데이트 예고</span><span class=brand>렉스노트 · 업데이트</span></div>"
        "<h1>렉스노트<br><em>%s</em></h1>" % e(head)
        + "<div class=sub>%s 새 판 · 바뀌는 점 %d가지</div>" % (day, len(items))
        + "<div class=list>" + rows + "</div>"
        + ("<div class=more>그 밖에 %d가지는 글에 적었습니다</div>" % rest if rest > 0 else "")
        + foot(1, total), h1=92, h1top=90), 1350)]
    for i, x in enumerate(shown):
        t = cut(x["title"], 34)
        h1 = 84 if len(t) <= 14 else 72 if len(t) <= 22 else 62
        txt = cut(x.get("text", ""), 170)
        size = 36 if len(txt) <= 90 else 33 if len(txt) <= 150 else 30
        warn = ("<div class=warn>계산이 달라지는 항목입니다. 진행 중인 견적은 새 판에서 한 번 더 확인해 주세요.</div>"
                if x.get("warn") else "")
        out.append(("c%02d.jpg" % (i + 1), page(
            "<div class=top><span class=chip>바뀌는 점 %d</span><span class=brand>%s</span></div>" % (i + 1, e(br))
            + "<span class=tag style='background:%s'>%s</span>" % (TONE.get(x.get("tone"), "#1b2e4e"), e(x.get("tag")))
            + "<h1 style='margin-top:28px'>%s</h1>" % e(t)
            + "<div class=line></div><div class=body>%s</div>" % e(txt) + warn
            + foot(i + 2, total), h1=h1, size=size), 1350))
    out.append(("c%02d.jpg" % (len(shown) + 1), page(
        "<div class=top><span class=chip>받는 방법</span><span class=brand>%s</span></div>" % e(br)
        + "<h1>%s부터<br><em>저절로 알려 드립니다</em></h1>" % ("수요일" if rel_day.weekday() == 2 else "%d월 %d일" % (rel_day.month, rel_day.day))
        + "<div class=body style='margin-top:60px'>%s 오전에 새 판이 나옵니다. %s</div>" % (day, e(N.HOW))
        + "<div class=body style='margin-top:20px'>내려받기 쪽에서 설치 파일을 받아 다시 설치하셔도 됩니다.</div>"
        + "<span class=cta>프로필 링크 → 30일 무료 체험</span>"
        + foot(total, total), h1=84, h1top=150), 1350))
    srows = "".join("<div class=row><b>%s</b><span>%s</span></div>" % (e(x.get("tag")), e(x["title"])) for x in shown[:3])
    out.append(("story.jpg", page(
        "<div class=top><span class='chip o'>업데이트 예고</span><span class=brand>렉스노트</span></div>"
        "<h1>렉스노트<br><em>%s</em></h1>" % e(head)
        + "<div class=sub>%s · 바뀌는 점 %d가지</div>" % (day, len(items))
        + "<div class=list style='margin-top:110px'>" + srows + "</div>"
        + "<div class=foot style='bottom:110px'><span class=cta style='margin:0'>피드에서 자세히 보기</span></div>",
        h=1920, h1=104, h1top=200), 1920))
    cap = ["렉스노트 %s 예고입니다." % head, "", "%s 오전에 새 판이 나옵니다." % day, ""]
    if any(x.get("warn") for x in items):
        cap += ["계산이 달라지는 항목이 있습니다. 진행 중인 견적은 새 판에서 한 번 더 확인해 주세요.", ""]
    cap.append("바뀌는 점")
    cap += ["· " + cut(x["title"], 40) for x in items[:15]]
    if len(items) > 15:
        cap.append("· 그 밖에 %d가지" % (len(items) - 15))
    cap += ["", N.HOW, "", "새 기능을 먼저 써 보고 싶으시면 저장해 두세요.", "", N.TAGS]
    return out, "\n".join(cap)


def main(argv):
    if not argv or "--release" not in argv:
        raise SystemExit(__doc__)
    kst = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)
    today = argv[argv.index("--today") + 1] if "--today" in argv else kst.strftime("%Y-%m-%d")
    rel_day = datetime.date.fromisoformat(argv[argv.index("--release") + 1])
    if rel_day < datetime.date.fromisoformat(today):
        raise SystemExit(f"배포일 {rel_day}이 오늘({today})보다 앞 — 지난 예고는 올리지 않음")
    with open(argv[0], encoding="utf-8") as f:
        items = [x for x in json.load(f) if isinstance(x, dict) and x.get("title")]
    if not items:
        raise SystemExit("바뀐 점이 없음 — 이번 주는 올리지 않음")
    ver = "preview-" + rel_day.strftime("%Y%m%d")
    with open(N.QF, encoding="utf-8") as f:
        q = json.load(f)
    if any(x.get("kind") == "update_preview" and x.get("version") == ver for x in q):
        raise SystemExit(f"{ver} 예고가 이미 큐에 있음")
    pages, caption = build(items, rel_day)
    assert len(caption) < 2000, "캡션이 너무 김"
    rel = "update/" + ver
    names = N.render(pages, os.path.join(N.SNS, rel))
    feed = [rel + "/" + n for n in names if n != "story.jpg"]
    q.append(dict(type="CAROUSEL", file=feed[0], files=feed, status="pending", caption=caption,
                  date=today, slot="update", kind="update_preview", version=ver))
    q.append(dict(type="STORIES", file=rel + "/story.jpg", status="pending", caption="",
                  date=today, slot="update", kind="update_preview", version=ver))
    tmp = N.QF + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(q, f, ensure_ascii=False, indent=1)
    os.replace(tmp, N.QF)
    print(f"{ver}: 카드 {len(feed)}장·스토리 1장을 큐에 얹음({today} update)")
    print(caption)


if __name__ == "__main__":
    main(sys.argv[1:])
