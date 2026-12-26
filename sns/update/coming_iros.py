#!/usr/bin/env python3
"""인터넷등기소 자동입력 '업데이트 준비 중' 예고 카드(2026-12-26 대표님 요청).

새 판 소식 카드(news_post.py)와 같은 꼴로 그린다. 큐에는 얹지 않는다 — 대표님 확인 뒤 --queue 로 얹는다.
사용: python3 sns/update/coming_iros.py            → sns/update/coming-iros/ 에 c00~c05·story·thumb
      python3 sns/update/coming_iros.py --queue YYYY-MM-DD  → queue.json 에 slot=update 2건(pending)
공개 날짜가 정해지지 않았으므로 날짜·'지금 쓸 수 있음' 표현을 넣지 않는다.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import news_post as N
from news_post import page, foot, e

VER = "coming-iros"
REL = "update/" + VER
BR = "렉스노트 · 업데이트 준비 중"
N.CSS = N.CSS.replace("font-family:'Noto Sans CJK KR'", "font-family:'Pretendard','Noto Sans CJK KR'") + """
.chip.g{background:#1b2e4e}
.steps{margin-top:54px;display:flex;flex-direction:column;gap:18px}
.step{display:flex;gap:24px;align-items:flex-start;background:#fff;border:2px solid #e6dfd1;border-radius:22px;padding:26px 30px}
.step b{flex:none;width:52px;height:52px;border-radius:50%%;background:#1b2e4e;color:#e8d3a6;font-size:28px;display:flex;align-items:center;justify-content:center}
.step div{font-size:31px;line-height:1.45;font-weight:500}
.step div small{display:block;font-size:25px;color:#7a7264;font-weight:400;margin-top:4px}
.step.me{background:#fff4ec;border-color:#f0b48f}
.step.me b{background:#c2410c;color:#fff}
.box{margin-top:40px;background:#fff;border:2px solid #e6dfd1;border-radius:22px;padding:28px 32px}
.box h3{font-size:27px;color:#c2410c;margin-bottom:14px}
.box p{font-size:31px;line-height:1.55;font-weight:500}
.box.n h3{color:#475569}
.box.n p{color:#5d564a}
"""

TOTAL = 6


def cards():
    out = []
    out.append(("c00.jpg", page(
        "<div class=top><span class=chip>업데이트 준비 중</span><span class=brand>렉스노트</span></div>"
        "<h1>인터넷등기소<br><em>자동입력</em>을<br>준비하고 있습니다</h1>"
        "<div class=sub>렉스노트에 적은 사건 내용을 전자신청서 칸에 채우고<br>임시저장까지 해 두는 기능입니다</div>"
        "<div class=list>"
        "<div class=row><b>렉스노트가</b><span>신청서 칸 채우기 · 임시저장</span></div>"
        "<div class=row><b>사람이</b><span>로그인 · 납부 · 서명 · 제출</span></div>"
        "</div>" + foot(1, TOTAL), h1=96, h1top=80), 1350))
    out.append(("c01.jpg", page(
        "<div class=top><span class='chip g'>이렇게 움직입니다</span><span class=brand>%s</span></div>" % e(BR)
        + "<h1 style='margin-top:60px'>로그인만 하시면<br><em>칸은 렉스노트가</em></h1>"
        "<div class=steps>"
        "<div class=step><b>1</b><div>등기자동화 화면에서 [등기소 브라우저]<small>인터넷등기소 전용 창이 열립니다</small></div></div>"
        "<div class='step me'><b>2</b><div>보안문자를 넣고 직접 로그인<small>로그인은 사람이 합니다</small></div></div>"
        "<div class=step><b>3</b><div>신청서 칸을 채우고 임시저장<small>당사자·부동산·원인·첨부 칸을 렉스노트가 넣습니다</small></div></div>"
        "<div class='step me'><b>4</b><div>확인하고 납부 · 서명 · 제출<small>제출은 자동으로 하지 않습니다</small></div></div>"
        "</div>" + foot(2, TOTAL), h1=74), 1350))
    out.append(("c02.jpg", page(
        "<div class=top><span class='chip g'>사람이 하는 일</span><span class=brand>%s</span></div>" % e(BR)
        + "<h1 style='margin-top:90px'>마지막 확인은<br><em>사무소에서</em></h1>"
        "<div class=line></div>"
        "<div class=body>납세번호 입력, 신청수수료 납부, 작성완료, 전자서명, 제출은 지금처럼 사무소에서 직접 합니다.</div>"
        "<div class=body style='margin-top:26px'>렉스노트는 같은 내용을 두 번 치는 일을 덜어 드리는 데까지만 합니다. 임시저장된 신청서를 열어 칸을 한 번 보시고 제출하시면 됩니다.</div>"
        + foot(3, TOTAL), h1=84, size=34), 1350))
    out.append(("c03.jpg", page(
        "<div class=top><span class='chip g'>써 본 종류</span><span class=brand>%s</span></div>" % e(BR)
        + "<h1 style='margin-top:60px'>사무소에서<br><em>끝까지 넣어 본 신청</em></h1>"
        "<div class=box><h3>부동산</h3><p>매매 · 증여 · 상속 · 근저당권 설정 · 근저당권 말소 · 등기명의인표시변경 · 가등기</p></div>"
        "<div class=box><h3>법인</h3><p>설립(발기설립) · 임원변경 · 목적 · 상호 · 본점 · 자본 · 지점 · 지배인 등</p></div>"
        "<div class='box n'><h3>아직 채우지 않는 것</h3><p>신탁 · 근저당권 변경·이전 · 전세권설정</p></div>"
        + foot(4, TOTAL), h1=74), 1350))
    out.append(("c04.jpg", page(
        "<div class=top><span class='chip g'>지금은</span><span class=brand>%s</span></div>" % e(BR)
        + "<h1 style='margin-top:90px'>실제 사건으로<br><em>다듬는 중입니다</em></h1>"
        "<div class=line></div>"
        "<div class=body>지금은 렉스노트를 만든 사무소에서 실제 사건에 써 보면서 멈추는 곳을 고치고 있습니다. 렉스노트를 쓰시는 사무소에는 아직 켜지 않았습니다.</div>"
        "<div class=body style='margin-top:26px'>여러 PC 환경에서 충분히 확인한 뒤 업데이트로 내보내겠습니다. 날짜가 정해지면 업데이트 소식으로 알려 드립니다.</div>"
        + foot(5, TOTAL), h1=84, size=33), 1350))
    out.append(("c05.jpg", page(
        "<div class=top><span class=chip>소식 받기</span><span class=brand>%s</span></div>" % e(BR)
        + "<h1 style='margin-top:150px'>나오면<br><em>바로 알려 드립니다</em></h1>"
        "<div class=body style='margin-top:60px'>렉스노트를 쓰고 계시면 새 판이 나올 때 프로그램이 알려 드립니다. 이 계정과 네이버 블로그 '렉스노트'에도 업데이트 소식을 올립니다.</div>"
        "<span class=cta>프로필 링크 → 30일 무료 체험</span>"
        + foot(6, TOTAL), h1=84, size=34), 1350))
    out.append(("story.jpg", page(
        "<div class=top><span class='chip o'>업데이트 준비 중</span><span class=brand>렉스노트</span></div>"
        "<h1>인터넷등기소<br><em>자동입력</em><br>준비 중</h1>"
        "<div class=sub>신청서 칸 채우기 · 임시저장까지</div>"
        "<div class=list style='margin-top:110px'>"
        "<div class=row><b>렉스노트가</b><span>칸 채우기 · 임시저장</span></div>"
        "<div class=row><b>사람이</b><span>로그인 · 납부 · 서명 · 제출</span></div>"
        "</div>"
        "<div class=foot style='bottom:110px'><span class=cta style='margin:0'>피드에서 자세히 보기</span></div>",
        h=1920, h1=110, h1top=200), 1920))
    return out


CAPTION = "\n".join([
    "인터넷등기소 자동입력을 업데이트로 준비하고 있습니다.",
    "",
    "렉스노트 등기자동화에 적은 사건 내용을 인터넷등기소 전자신청서 칸에 채우고, 임시저장까지 해 두는 기능입니다.",
    "",
    "· 로그인(보안문자)은 직접 하십니다",
    "· 신청서 칸 채우기와 임시저장은 렉스노트가 합니다",
    "· 납세번호, 수수료 납부, 작성완료, 서명, 제출은 지금처럼 사무소에서 직접 합니다",
    "",
    "사무소에서 끝까지 넣어 본 신청",
    "· 부동산: 매매, 증여, 상속, 근저당권 설정·말소, 등기명의인표시변경, 가등기",
    "· 법인: 설립(발기설립), 임원변경, 목적, 상호, 본점, 자본, 지점, 지배인 등",
    "· 아직 채우지 않는 것: 신탁, 근저당권 변경·이전, 전세권설정",
    "",
    "지금은 실제 사건으로 써 보며 다듬는 중이라 렉스노트를 쓰시는 사무소에는 아직 켜지 않았습니다. 날짜가 정해지면 업데이트 소식으로 알려 드리겠습니다.",
    "",
    "#렉스노트 #인터넷등기소 #전자신청 #등기 #법무사 #법무사사무소 #법무사사무원 #법무사프로그램 #업무자동화 #업데이트",
])


def queue(day):
    with open(N.QF, encoding="utf-8") as f:
        q = json.load(f)
    if any(x.get("version") == VER for x in q):
        raise SystemExit("이미 큐에 있음")
    names = sorted(n for n in os.listdir(os.path.join(N.SNS, REL)) if n.startswith("c") and n.endswith(".jpg"))
    feed = [REL + "/" + n for n in names]
    q.append(dict(type="CAROUSEL", file=feed[0], files=feed, status="pending", caption=CAPTION,
                  date=day, slot="update", kind="update_preview", version=VER))
    q.append(dict(type="STORIES", file=REL + "/story.jpg", status="pending", caption="",
                  date=day, slot="update", kind="update_preview", version=VER))
    tmp = N.QF + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(q, f, ensure_ascii=False, indent=1)
    os.replace(tmp, N.QF)
    print("큐에 얹음", day, len(feed), "장")


def main(argv):
    if "--queue" in argv:
        return queue(argv[argv.index("--queue") + 1])
    assert len(CAPTION) < 2000
    N.render(cards(), os.path.join(N.SNS, REL))
    print(CAPTION)


if __name__ == "__main__":
    main(sys.argv[1:])
