#!/usr/bin/env python3
"""렉스노트 새 판(배포판) 소식을 인스타그램 큐에 얹는다(2026-12-17 대표님 "업데이트 내용을 인스타에 매번 자동으로").

흐름(.github/workflows/insta-update.yml 이 하루 두 번 부른다):
  1) check   : update.lexnote.co.kr/dist/latest.json 과 news.json(둘 다 Ed25519 서명 확인)을 받아
               state.json 의 마지막으로 얹은 판보다 새 판이면 GITHUB_OUTPUT 에 new=true.
  2) prepare : 새 판에서 고객에게 보이는 항목(사무소 전용은 PC 쪽에서 이미 뺌)으로 카드 여러 장 + 스토리 1장을 그리고,
               queue.json 에 오늘 날짜 slot="update" 로 넘겨 보기 1건 + 스토리 1건을 더한 뒤 state.json 을 새 판으로 바꾼다.
  3) 워크플로가 커밋·푸시 → GitHub Pages 에 사진이 뜰 때까지 기다림 → sns/post.py --slot update --catchup 으로 게시.

- news.json 은 배포판 tools/publish_online.py 가 설치 파일과 함께 올린다: {"version", "items":[{v,date,tag,title,text,warn}]}
  (ledger_whatsnew_data.ITEMS 가운데 who 가 both·dist 인 것만. 판 번호·코드 낱말은 원래 글에 없다.)
- 서명이 틀리거나 news.json 판이 latest.json 판과 다르면 아무것도 하지 않는다(옛 배포 스크립트로 올린 판도 건너뜀).
- 피클이 짜 둔 08:00·18:00 몫(morning·evening)과 겹치지 않게 다른 몫 이름(update)을 쓴다.
사용: python3 sns/update/news_post.py check | prepare [--today YYYY-MM-DD] | pending-dates | pending-files
      | render-sample <news.json> <폴더>
"""
import base64
import datetime
import hashlib
import html
import json
import os
import subprocess
import sys
import tempfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SNS = os.path.dirname(HERE)
QF = os.path.join(SNS, "queue.json")
STATE = os.path.join(HERE, "state.json")
BASE = "https://update.lexnote.co.kr/dist/"
SLOT = "update"
MAX_CARDS = 6            # 항목 카드 최대 장수(표지·받는 법까지 8장, 인스타 넘겨 보기 한도 10장)
# 배포판 업데이트 공개 열쇠(PC 프로그램 ledger_sigcheck.PUBLIC_KEYS 와 같은 값). 열쇠를 바꾸면 여기도 더한다.
PUBLIC_KEYS = ["ad2d4129f197d28fda9e964142ebfd63d55cf3c3890a42f630b7a4b30d0e21c1"]
TAGS = "#렉스노트 #업데이트 #법무사 #법무사사무소 #법무사사무원 #법무사프로그램 #사건관리프로그램 #등기 #비용산출 #업무자동화"
HOW = "렉스노트를 켤 때와 쓰는 동안 새 판을 확인해 알려 드리고, 프로그램을 닫을 때 설치할 수 있습니다."


def vt(v):
    """'1.0.794' → (1, 0, 794). 읽지 못하면 ValueError."""
    return tuple(int(p) for p in str(v).strip().split("."))


def vt_or_none(v):
    try:
        return vt(v)
    except (ValueError, TypeError):
        return None


def num(v):
    try:
        return int(v)
    except (ValueError, TypeError):
        return 0


def cut(s, n):
    s = " ".join(str(s or "").split())
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"



# ── 받기·서명 확인 ──────────────────────────────────────────────

def fetch(name):
    req = urllib.request.Request(BASE + name, headers={"User-Agent": "lexnote-insta-update", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def key_id(pub_hex):
    return hashlib.sha256(bytes.fromhex(pub_hex)).hexdigest()[:16]


def verify(data, sig_text):
    """PC 프로그램 ledger_sigcheck 와 같은 형식: 'LexNoteSig1 <열쇠 id> <서명 base64>'. 틀리면 ValueError."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    parts = sig_text.decode("ascii", "replace").strip().split()
    if len(parts) != 3 or parts[0] != "LexNoteSig1":
        raise ValueError("서명 파일 형식이 아님")
    sig = base64.b64decode(parts[2], validate=True)
    for k in PUBLIC_KEYS:
        if key_id(k) != parts[1]:
            continue
        try:
            Ed25519PublicKey.from_public_bytes(bytes.fromhex(k)).verify(sig, data)
            return
        except InvalidSignature:
            pass
    raise ValueError("서명이 맞지 않음")


def signed_json(name):
    data = fetch(name)
    verify(data, fetch(name + ".sig"))
    return json.loads(data.decode("utf-8"))


def load_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def pending_news():
    """새로 얹을 (판, 항목들). 없으면 (None, 이유)."""
    st = load_state()
    last = st.get("queued_version")
    if not last:
        return None, "state.json 에 queued_version 이 없음(처음 판을 정해 두어야 함)"
    try:
        latest = signed_json("latest.json")
    except Exception as e:                     # 서버가 잠깐 안 되면 다음 실행에 다시 본다
        return None, f"latest.json 확인 실패: {str(e)[:150]}"
    ver = latest.get("version", "")
    if not vt_or_none(ver) or not vt_or_none(last):
        return None, f"판 번호를 읽지 못함(서버 {ver!r}, 이미 얹은 판 {last!r})"
    if vt(ver) <= vt(last):
        return None, f"새 판 없음(서버 {ver}, 이미 얹은 판 {last})"
    try:
        news = signed_json("news.json")
    except Exception as e:
        return None, f"news.json 확인 실패(이 판은 옛 배포 스크립트로 올렸을 수 있음): {str(e)[:150]}"
    if not isinstance(news.get("items"), list):          # 서명된 다른 파일(latest.json 등)을 news.json 자리에 둔 경우
        return None, "news.json 에 items 가 없음"
    if news.get("version") != ver:
        return None, f"news.json 판({news.get('version')})이 latest.json 판({ver})과 다름"
    items = [x for x in news["items"] if isinstance(x, dict) and x.get("title")
             and vt_or_none(x.get("v")) and vt(last) < vt(x["v"]) <= vt(ver)]
    return (ver, items), ""


# ── 카드 그리기 ────────────────────────────────────────────────

TONE = {"blue": "#1d4ed8", "purple": "#6d28d9", "green": "#047857", "orange": "#c2410c", "gray": "#475569"}

CSS = """
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1080px;height:%(h)dpx;overflow:hidden}
body{font-family:'Noto Sans CJK KR','Noto Sans KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif;word-break:keep-all;
 color:#16213a;background:linear-gradient(160deg,#fbf9f5 0%%,#f6f1e8 55%%,#f1ebe0 100%%);position:relative}
.pad{position:absolute;inset:0;padding:66px 72px}
.top{display:flex;justify-content:space-between;align-items:center;height:58px}
.chip{display:inline-block;background:#c2410c;color:#fff;font-weight:700;font-size:30px;line-height:58px;padding:0 26px;border-radius:29px}
.chip.o{background:none;border:2px solid #c9a86a;color:#fff;line-height:54px}
.brand{font-size:26px;color:#8a8070;letter-spacing:.5px}
h1{font-weight:700;font-size:%(h1)dpx;line-height:1.22;letter-spacing:-1.5px;margin-top:%(h1top)dpx}
h1 em{font-style:normal;color:#c2410c}
.sub{font-size:31px;color:#5d564a;margin-top:26px}
.foot{position:absolute;left:72px;right:72px;bottom:66px;display:flex;justify-content:space-between;align-items:center}
.logo{display:flex;align-items:center;gap:16px;font-weight:700;font-size:31px}
.logo i{position:relative;width:52px;height:52px;border-radius:13px;background:linear-gradient(135deg,#3b5bdb,#7048e8);
 color:#fff;font-style:normal;font-size:32px;display:flex;align-items:center;justify-content:center}
.logo i:after{content:'';position:absolute;right:8px;top:8px;width:9px;height:9px;border-radius:50%%;background:#66d9e8}
.pg{font-size:28px;color:#9a917f;font-weight:700}
.list{margin-top:56px;display:flex;flex-direction:column;gap:16px}
.row{display:flex;align-items:center;gap:22px;background:#1b2e4e;color:#fff;border-radius:22px;padding:24px 30px;border-left:8px solid #c9a86a}
.row b{flex:none;width:150px;font-size:22px;font-weight:700;color:#e8d3a6;line-height:1.3}
.row span{font-size:31px;font-weight:700;line-height:1.3;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.more{font-size:28px;color:#8a8070;margin-top:20px}
.next{position:absolute;left:72px;bottom:160px;font-size:32px;font-weight:700;color:#c2410c}
.tag{display:inline-block;font-size:26px;font-weight:700;color:#fff;border-radius:10px;padding:6px 18px;margin-top:150px}
.body{font-size:%(body)dpx;line-height:1.62;color:#3f3a31;margin-top:44px}
.line{height:2px;background:#e2dbcd;margin-top:48px}
.warn{margin-top:40px;background:#fff4ec;border:2px solid #f0b48f;color:#9a3412;border-radius:18px;padding:22px 28px;font-size:28px;font-weight:700;line-height:1.45}
.cta{display:inline-block;margin-top:46px;background:#c2410c;color:#fff;font-weight:700;font-size:36px;border-radius:44px;padding:22px 44px}
.dark{color:#fff;background:linear-gradient(170deg,#121a2b 0%%,#0b1527 45%%,#16294a 100%%)}
.dark .brand{color:#fff;font-weight:700}
.dark h1 em{color:#c9a86a}
.dark .row{background:#22314d;border-left:none}
.dark .row b{color:#c9a86a}
.dark .sub{color:#cbd3e1}
"""


def page(body, h=1350, h1=96, h1top=120, size=34):
    return ("<!doctype html><html lang=ko><meta charset=utf-8><style>" + CSS % dict(h=h, h1=h1, h1top=h1top, body=size)
            + "</style><body class='%s'><div class=pad>" % ("dark" if h > 1350 else "") + body + "</div></body></html>")


def foot(n, total):
    return "<div class=foot><div class=logo><i>L</i>렉스노트</div><div class=pg>%d / %d</div></div>" % (n, total)


def e(s):
    return html.escape(str(s or ""))


def pick(items):
    """카드에 실을 순서: '이번에 바뀐 것' 창과 같은 중요도(w) 큰 것 먼저, 같으면 새 판 먼저.
    계산이 달라진 것(warn)은 순서를 바꾸지 않고 카드·글에 확인 안내를 붙인다."""
    return sorted(items, key=lambda x: (-num(x.get("w")), tuple(-p for p in vt(x["v"]))))


def day_text(iso):
    d = datetime.date.fromisoformat(iso)
    return "%d년 %d월 %d일" % (d.year, d.month, d.day)


def cards(ver, items, today):
    """→ [(파일 이름, html, 높이)] : 표지, 항목 카드, 받는 법, 스토리."""
    shown = pick(items)[:MAX_CARDS]
    total = len(shown) + 2
    rows = "".join("<div class=row><b>%s</b><span>%s</span></div>" % (e(x.get("tag")), e(x["title"])) for x in shown[:5])
    rest = len(items) - min(5, len(shown))
    out = [("c00.jpg", page(
        "<div class=top><span class=chip>새 판 소식</span><span class=brand>렉스노트 · 업데이트</span></div>"
        "<h1>렉스노트<br><em>%s 업데이트</em></h1>" % e(ver)
        + "<div class=sub>%s · 바뀐 점 %d가지</div>" % (day_text(today), len(items))
        + "<div class=list>" + rows + "</div>"
        + ("<div class=more>그 밖에 %d가지는 글에 적었습니다</div>" % rest if rest > 0 else "")
        + foot(1, total), h1=92, h1top=90), 1350)]
    for i, x in enumerate(shown):
        title = cut(x["title"], 34)
        h1 = 84 if len(title) <= 14 else 72 if len(title) <= 22 else 62
        text = cut(x.get("text", ""), 170)
        size = 36 if len(text) <= 90 else 33 if len(text) <= 150 else 30
        warn = ("<div class=warn>계산이 달라진 항목입니다. 진행 중인 견적은 한 번 더 확인해 주세요.</div>" if x.get("warn") else "")
        out.append(("c%02d.jpg" % (i + 1), page(
            "<div class=top><span class=chip>바뀐 점 %d</span><span class=brand>렉스노트 %s</span></div>" % (i + 1, e(ver))
            + "<span class=tag style='background:%s'>%s</span>" % (TONE.get(x.get("tone"), "#1b2e4e"), e(x.get("tag")))
            + "<h1 style='margin-top:28px'>%s</h1>" % e(title)
            + "<div class=line></div><div class=body>%s</div>" % e(text) + warn
            + foot(i + 2, total), h1=h1, size=size), 1350))
    out.append(("c%02d.jpg" % (len(shown) + 1), page(
        "<div class=top><span class=chip>받는 방법</span><span class=brand>렉스노트 %s</span></div>" % e(ver)
        + "<h1>새 판은<br><em>저절로 알려 드립니다</em></h1>"
        + "<div class=body style='margin-top:60px'>%s</div>" % e(HOW)
        + "<div class=body style='margin-top:20px'>내려받기 쪽에서 설치 파일을 받아 다시 설치하셔도 됩니다.</div>"
        + "<span class=cta>프로필 링크 → 30일 무료 체험</span>"
        + foot(total, total), h1=84, h1top=150), 1350))
    srows = "".join("<div class=row><b>%s</b><span>%s</span></div>" % (e(x.get("tag")), e(x["title"])) for x in shown[:3])
    out.append(("story.jpg", page(
        "<div class=top><span class='chip o'>새 판 소식</span><span class=brand>렉스노트</span></div>"
        "<h1>렉스노트<br><em>%s 업데이트</em></h1>" % e(ver)
        + "<div class=sub>바뀐 점 %d가지</div>" % len(items)
        + "<div class=list style='margin-top:110px'>" + srows + "</div>"
        + "<div class=foot style='bottom:110px'><span class=cta style='margin:0'>피드에서 자세히 보기</span></div>",
        h=1920, h1=104, h1top=200), 1920))
    return out


def chrome():
    for c in (os.environ.get("CHROME"), "google-chrome", "chromium", "chromium-browser"):
        if c and subprocess.run(["which", c], capture_output=True).returncode == 0:
            return c
    raise SystemExit("크롬을 찾지 못함(CHROME 환경 변수로 지정)")


def render(pages, outdir):
    """html 을 크롬으로 찍어 JPEG 로 저장. → 파일 이름 목록"""
    from PIL import Image
    os.makedirs(outdir, exist_ok=True)
    exe = chrome()
    names = []
    with tempfile.TemporaryDirectory() as tmp:
        for name, doc, h in pages:
            src = os.path.join(tmp, name + ".html")
            png = os.path.join(tmp, name + ".png")
            with open(src, "w", encoding="utf-8") as f:
                f.write(doc)
            subprocess.run([exe, "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
                            "--force-device-scale-factor=1", "--window-size=1080,%d" % h, "--virtual-time-budget=3000",
                            "--screenshot=" + png, "file://" + src], check=True, capture_output=True, timeout=120)
            im = Image.open(png).convert("RGB")
            if im.size != (1080, h):
                raise SystemExit(f"그림 크기가 이상함 {name}: {im.size}")
            im.save(os.path.join(outdir, name), "JPEG", quality=92)
            names.append(name)
    return names


# ── 글 ────────────────────────────────────────────────────────

def caption(ver, items):
    lines = ["렉스노트 %s 업데이트 소식입니다." % ver, ""]
    if any(x.get("warn") for x in items):
        lines += ["계산이 달라진 항목이 있습니다. 진행 중인 견적은 한 번 더 확인해 주세요.", ""]
    lines.append("바뀐 점")
    ps = pick(items)
    lines += ["· " + cut(x["title"], 40) for x in ps[:15]]
    if len(ps) > 15:
        lines.append("· 그 밖에 %d가지" % (len(ps) - 15))
    lines += ["", HOW, "", "새 기능을 먼저 써 보고 싶으시면 저장해 두세요.", "", TAGS]
    text = "\n".join(lines)
    assert len(text) < 2000, "캡션이 너무 김"        # 인스타 한도 2,200자(post.py가 홈페이지 안내를 더함)
    return text


# ── 명령 ──────────────────────────────────────────────────────

def out(k, v):
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"{k}={v}\n")


def cmd_check():
    try:
        got, why = pending_news()
    except Exception as e:                   # 확인이 죽어도 워크플로의 '게시'(밀린 몫 올리기)는 돌게
        got, why = None, f"확인 중 오류: {str(e)[:200]}"
    if not got:
        print(why); out("new", "false"); return
    ver, items = got
    print(f"새 판 {ver}: 고객용 바뀐 점 {len(items)}가지")
    out("new", "true"); out("version", ver)


def cmd_prepare(today):
    got, why = pending_news()
    if not got:
        print(why); out("new", "false"); return
    ver, items = got
    st = load_state()
    if items:
        rel = "update/%s" % ver
        names = render(cards(ver, items, today), os.path.join(SNS, rel))
        feed = [rel + "/" + n for n in names if n != "story.jpg"]
        with open(QF, encoding="utf-8") as f:
            q = json.load(f)
        if any(x.get("kind") == "update" and x.get("version") == ver for x in q):
            raise SystemExit(f"{ver} 소식이 이미 큐에 있음 — state.json 을 확인")
        q.append(dict(type="CAROUSEL", file=feed[0], files=feed, status="pending", caption=caption(ver, items),
                      date=today, slot=SLOT, kind="update", version=ver))
        q.append(dict(type="STORIES", file=rel + "/story.jpg", status="pending", caption="",
                      date=today, slot=SLOT, kind="update", version=ver))
        tmp = QF + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(q, f, ensure_ascii=False, indent=1)
        os.replace(tmp, QF)
        print(f"{ver}: 카드 {len(feed)}장·스토리 1장을 큐에 얹음({today} {SLOT})")
        print("그린 파일:", " ".join(feed + [rel + "/story.jpg"]))
    else:
        print(f"{ver}: 고객용 바뀐 점이 없어 올리지 않고 판만 기록")
    st.update(queued_version=ver, queued_at=today)
    with open(STATE, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
        f.write("\n")
    out("new", "true" if items else "false"); out("version", ver)


def cmd_pending():
    """큐에 남은 update 몫(최근 7일): 'dates' 는 날짜, 'files' 는 사진 경로를 한 줄에 하나씩."""
    kst = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)
    since = (kst - datetime.timedelta(days=7)).strftime("%Y-%m-%d")
    with open(QF, encoding="utf-8") as f:
        q = [x for x in json.load(f) if x.get("slot") == SLOT and x.get("status") == "pending" and x.get("date", "") >= since
             and x.get("date", "") <= kst.strftime("%Y-%m-%d")]
    return sorted({x["date"] for x in q}), [f for x in q for f in (x.get("files") or [x["file"]])]


def main(argv):
    if not argv:
        raise SystemExit(__doc__)
    kst = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)
    today = argv[argv.index("--today") + 1] if "--today" in argv else kst.strftime("%Y-%m-%d")
    if argv[0] == "check":
        cmd_check()
    elif argv[0] == "prepare":
        cmd_prepare(today)
    elif argv[0] in ("pending-dates", "pending-files"):
        dates, files = cmd_pending()
        print("\n".join(dates if argv[0] == "pending-dates" else files))
    elif argv[0] == "render-sample":       # 시안 확인용: 서명 없이 news.json 파일로 그림만
        with open(argv[1], encoding="utf-8") as f:
            news = json.load(f)
        items = [x for x in news["items"] if x.get("title") and vt_or_none(x.get("v"))]
        names = render(cards(news["version"], items, today), argv[2])
        print("\n".join(names)); print(caption(news["version"], items))
    else:
        raise SystemExit("모르는 명령: " + argv[0])


if __name__ == "__main__":
    main(sys.argv[1:])
