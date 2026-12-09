#!/usr/bin/env python3
"""렉스노트 인스타그램 자동 게시. queue.json에서 오늘(한국 시각) 몫을 찾아 올린다.
종류: REELS, STORIES, IMAGE(한 장), CAROUSEL(넘겨 보는 여러 장: "files"에 2~10장, "file"은 첫 장).
사용: python3 sns/post.py [--date YYYY-MM-DD] [--slot morning|evening] [--dry] [--check] [--redo]
오전 몫은 slot 없음 또는 "morning", 저녁 몫(생활 법률상식)은 slot "evening".
토큰: 환경 변수 INSTAGRAM_ACCESS_TOKEN (시스템 사용자 토큰, 만료 없음)
페이스북: 올리지 않는다(사용자 2026-11-22 결정). --fb 를 줄 때만 페이지에도 올린다.
사진·영상은 GitHub Pages 공개 주소에서 인스타그램이 가져간다(먼저 push 되어 있어야 함)."""
import json, os, sys, time, urllib.request, urllib.parse, datetime
IG = "17841461039387412"          # lex__note
API = "https://graph.facebook.com/v21.0"
BASE = "https://wbbf.github.io/lexnote/sns/"
HERE = os.path.dirname(os.path.abspath(__file__))
QF = os.path.join(HERE, "queue.json")
# 홈페이지 안내(사용자 2026-11-26 요청). 캡션 속 주소는 눌리지 않으므로 프로필 링크로 안내.
SITE = "▶ 렉스노트 30일 무료 체험: lexnote.co.kr\n프로필 링크를 누르면 홈페이지로 바로 갑니다."

def with_site(caption):
    """캡션의 해시태그 묶음 바로 앞에 홈페이지 안내를 넣는다. 이미 있으면 그대로."""
    if not caption or "lexnote.co.kr" in caption: return caption
    i = caption.rfind("\n\n#")
    if i < 0: return caption.rstrip() + "\n\n" + SITE
    return caption[:i] + "\n\n" + SITE + caption[i:]

def call(method, path, **params):
    tok = os.environ.get("INSTAGRAM_ACCESS_TOKEN", "").strip().strip('"').strip("'")
    data = urllib.parse.urlencode(params).encode()
    url = f"{API}/{path}"
    if method == "GET":
        url += "?" + data.decode(); data = None
    req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"API 오류 {e.code}: {e.read().decode()[:500]}")

def fb_page():
    """시스템 사용자에게 연결된 페이스북 페이지(id, 페이지 토큰). 없으면 None."""
    try:
        d = call("GET", "me/accounts", fields="id,name,access_token").get("data", [])
    except SystemExit:
        return None
    return (d[0]["id"], d[0]["access_token"], d[0]["name"]) if d else None

def fb_publish(page, item):
    """같은 미디어·글을 페이스북 페이지에도 올린다. 실패해도 인스타 게시는 유지."""
    pid, ptok, _ = page
    url = BASE + urllib.parse.quote(item["file"])
    if item["type"] == "REELS":
        params = dict(file_url=url, description=with_site(item["caption"]), access_token=ptok); path = f"{pid}/videos"
    else:
        params = dict(url=url, message=with_site(item["caption"]), access_token=ptok); path = f"{pid}/photos"
    req = urllib.request.Request(f"{API}/{path}", data=urllib.parse.urlencode(params).encode(), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=300) as r: return json.load(r).get("id")
    except urllib.error.HTTPError as e:
        print(f"페이스북 게시 실패 {e.code}: {e.read().decode()[:300]}"); return None

def wait(cid):
    for _ in range(60):                       # 최대 10분 처리 대기
        s = call("GET", cid, fields="status_code,status")
        if s.get("status_code") == "FINISHED": return
        if s.get("status_code") in ("ERROR", "EXPIRED"): raise SystemExit(f"처리 실패: {s}")
        time.sleep(10)
    raise SystemExit("처리 시간 초과")

def publish(item):
    url = BASE + urllib.parse.quote(item["file"])
    if item["type"] == "CAROUSEL":             # 넘겨 보기: 장마다 컨테이너를 만든 뒤 하나로 묶는다(글은 묶음에)
        kids = []
        for f in item["files"]:
            k = call("POST", f"{IG}/media", image_url=BASE + urllib.parse.quote(f), is_carousel_item="true")["id"]
            wait(k); kids.append(k)
        c = call("POST", f"{IG}/media", media_type="CAROUSEL", children=",".join(kids), caption=with_site(item["caption"]))
    elif item["type"] == "REELS":
        c = call("POST", f"{IG}/media", media_type="REELS", video_url=url, caption=with_site(item["caption"]), share_to_feed="true" if item.get("feed") else "false",
                 thumb_offset=str(item.get("thumb_ms", 10000)))   # 표지: 내용이 다 나온 10초 지점
    elif item["type"] == "STORIES":            # 스토리: 세로 이미지 한 장(글 없음)
        c = call("POST", f"{IG}/media", media_type="STORIES", image_url=url)
    else:
        c = call("POST", f"{IG}/media", image_url=url, caption=with_site(item["caption"]))
    cid = c["id"]
    wait(cid)
    try:
        mid = call("POST", f"{IG}/media_publish", creation_id=cid)["id"]
    except (SystemExit, Exception) as e:      # HTTP 오류뿐 아니라 응답 시간 초과 때도 실제 게시 여부 확인
        # 인스타그램이 '행동 차단(403, code 4)'을 돌려주면서도 실제로는 게시하는 일이 있다(2026-12-01~02 확인).
        # 실패로 두면 다음 실행이 같은 글을 또 올리므로, 컨테이너가 실제 게시됐는지 확인한다.
        mid = published_id(cid, item)
        if not mid: raise
        print("게시 응답은 오류였지만 실제로 게시됨:", str(e)[:120])
    try: info = call("GET", mid, fields="permalink,timestamp")
    except (SystemExit, Exception) as e: print("주소 조회 실패(게시는 됨):", e); info = {}   # 게시된 건은 반드시 기록되게
    return mid, info.get("permalink")

def published_id(cid, item):
    """게시 요청이 오류로 끝났을 때: 컨테이너 상태가 PUBLISHED면 방금 올라간 게시물 id를 찾아 돌려준다. 아니면 None."""
    time.sleep(20)
    try:
        if call("GET", cid, fields="status_code").get("status_code") != "PUBLISHED": return None
        since = time.time() - 900               # 최근 15분 안에 올라간 것만
        if item["type"] == "STORIES":
            rows = call("GET", f"{IG}/stories", fields="id,timestamp").get("data", [])
        else:
            rows = call("GET", f"{IG}/media", fields="id,timestamp,caption,media_product_type", limit="10").get("data", [])
            want = "REELS" if item["type"] == "REELS" else "FEED"
            head = with_site(item.get("caption") or "")[:40]
            rows = [r for r in rows if r.get("media_product_type") == want and (r.get("caption") or "").startswith(head)]
        for r in rows:
            t = datetime.datetime.strptime(r["timestamp"], "%Y-%m-%dT%H:%M:%S%z").timestamp()
            if t >= since: return r["id"]
    except (SystemExit, Exception) as e:
        print("게시 여부 확인 실패:", str(e)[:120])
    return None

def save(q):                                  # 임시 파일에 쓴 뒤 바꿔치기: 쓰다 죽어도 queue.json이 깨지지 않게
    tmp = QF + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: json.dump(q, f, ensure_ascii=False, indent=1)
    os.replace(tmp, QF)

def main():
    args = sys.argv[1:]
    if "--check" in args:                    # 토큰 점검: 값은 출력하지 않고 계정 조회만
        tok = os.environ.get("INSTAGRAM_ACCESS_TOKEN", "").strip().strip('"').strip("'")
        print(f"토큰 길이 {len(tok)}, 형태 {'정상(EA로 시작)' if tok.startswith('EA') else '이상'}")
        r = call("GET", IG, fields="username")
        print("토큰 정상: 계정", r.get("username"))
        print("페이스북: 게시 안 함(--fb 줄 때만)"); return
    today = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)).strftime("%Y-%m-%d")
    if "--date" in args: today = args[args.index("--date") + 1]
    slot = args[args.index("--slot") + 1] if "--slot" in args else "morning"
    q = json.load(open(QF, encoding="utf-8"))
    todo = [x for x in q if x["date"] == today and x["status"] == "pending"
            and x.get("slot", "morning") == slot]
    if "--redo" in args: todo = [x for x in todo if x.get("redo")]   # 다시 만든 영상만 먼저
    if not todo:
        left = [x["date"] for x in q if x["status"] == "pending" and x.get("slot", "morning") == slot]
        print(f"{today} {slot}: 올릴 것 없음. 남은 예약 {len(left)}건 {left[:3]}"); return
    page = fb_page() if ("--fb" in args and "--dry" not in args) else None
    for n, x in enumerate(todo):
        if "--dry" in args: print("올릴 예정:", x["type"], ", ".join(x.get("files") or [x["file"]])); continue
        if n: time.sleep(60)                   # 연달아 올리면 인스타그램이 스팸으로 보고 막는다: 1분 간격
        mid, link = publish(x)
        x.update(status="posted", media_id=mid, permalink=link,
                 posted_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
        save(q)   # 건마다 저장: 중간 오류 때 중복 게시 방지
        print("게시 완료:", x["file"], link)
        if page and x["type"] not in ("STORIES", "CAROUSEL"):   # 페이스북에는 넘겨 보기를 올리지 않는다
            fid = fb_publish(page, x)
            if fid: x["fb_id"] = fid; print("페이스북 게시 완료:", fid); save(q)
    save(q)
    left = sum(1 for x in q if x["status"] == "pending")
    print(f"남은 예약 {left}건")

if __name__ == "__main__": main()
