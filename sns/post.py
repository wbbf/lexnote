#!/usr/bin/env python3
"""렉스노트 인스타그램 자동 게시. queue.json에서 오늘(한국 시각) 몫을 찾아 올린다.
종류: REELS, STORIES, IMAGE(한 장), CAROUSEL(넘겨 보는 여러 장: "files"에 2~10장, "file"은 첫 장).
사용: python3 sns/post.py [--date YYYY-MM-DD] [--slot morning|evening] [--dry] [--check] [--redo]
몫은 하루 두 번(2026-12-16 대표님 결정): morning 08:00 · evening 18:00(KST). 몫마다 피드/릴스(또는 캐러셀) 1 + 스토리 1.
slot을 주지 않으면 "morning". 예약이 없는 몫(예: 옛 lunch)은 아무것도 올리지 않고 정상 종료한다.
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

RETRY_PAUSES = (45, 90, 180, 300, 300)   # 인스타 내부 오류(500) 때 다시 해 보는 간격. 다 합쳐 15분 남짓

def call(method, path, **params):
    tok = os.environ.get("INSTAGRAM_ACCESS_TOKEN", "").strip().strip('"').strip("'")
    data = urllib.parse.urlencode(params).encode()
    url = f"{API}/{path}"
    if method == "GET":
        url += "?" + data.decode(); data = None
    # 컨테이너 만들기(POST .../media)는 다시 불러도 컨테이너가 하나 더 생길 뿐이라 안전하다 → 500이면 잠시 뒤 다시 해 본다.
    # 게시(media_publish)는 다시 부르면 중복 게시 위험이 있어 여기서 재시도하지 않는다(publish()가 실제 게시 여부를 따로 확인).
    retry_ok = method == "POST" and path.endswith("/media")
    for n in range(len(RETRY_PAUSES) + 1):
        req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": f"Bearer {tok}"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r: return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read().decode()[:500]
            if retry_ok and e.code >= 500 and n < len(RETRY_PAUSES):
                pause = RETRY_PAUSES[n]
                print(f"인스타 내부 오류 {e.code}, {pause}초 뒤 다시 시도: {body[:120]}", flush=True)
                time.sleep(pause); continue
            raise SystemExit(f"API 오류 {e.code}: {body}")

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

def publish(item, keep=None):
    url = BASE + urllib.parse.quote(item["file"])
    if item["type"] == "CAROUSEL":             # 넘겨 보기: 장마다 컨테이너를 만든 뒤 하나로 묶는다(글은 묶음에)
        kids = []
        for f in item["files"]:
            k = call("POST", f"{IG}/media", image_url=BASE + urllib.parse.quote(f), is_carousel_item="true")["id"]
            wait(k); kids.append(k)
        c = call("POST", f"{IG}/media", media_type="CAROUSEL", children=",".join(kids), caption=with_site(item["caption"]))
    elif item["type"] == "REELS":
        c = call("POST", f"{IG}/media", media_type="REELS", video_url=url, caption=with_site(item["caption"]), share_to_feed="true" if item.get("feed", True) else "false",
                 thumb_offset=str(item.get("thumb_ms", 10000)))   # 표지: 내용이 다 나온 10초 지점
    elif item["type"] == "STORIES":            # 스토리: 세로 이미지 한 장(글 없음)
        c = call("POST", f"{IG}/media", media_type="STORIES", image_url=url)
    else:
        c = call("POST", f"{IG}/media", image_url=url, caption=with_site(item["caption"]))
    cid = c["id"]
    wait(cid)
    if keep: keep(cid)                        # 게시 요청 전에 컨테이너 id를 기록: 응답을 못 받아도 다음 실행이 정확히 확인
    try:
        if item["type"] == "STORIES":
            box = [cid]                        # 새 컨테이너로 바뀌면 바깥 확인(published_id)도 그것을 보게
            try: mid = story_publish(box, url, keep)
            finally: cid = box[0]
        else:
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

NOT_READY = "2207006"     # '미디어를 찾을 수 없음'(2026-12-12 hf_08 스토리, 다음 실행의 새 컨테이너로는 게시됨)

def story_publish(box, url, keep=None):
    """스토리 게시. 2207006이면 30초 뒤 같은 컨테이너로 한 번 더, 그래도 안 되면 새 컨테이너를 만들어 한 번.
    기다린 사이 컨테이너가 PUBLISHED면 다시 요청하지 않는다(바깥의 published_id 가 id를 찾음). box[0] = 지금 컨테이너."""
    cid = box[0]
    for step in ("same", "new", None):
        try:
            return call("POST", f"{IG}/media_publish", creation_id=cid)["id"]
        except SystemExit as e:
            if NOT_READY not in str(e) or step is None: raise
            print("게시 준비 안 됨(2207006):", cid, "→", "30초 뒤 다시" if step == "same" else "새 컨테이너로 다시")
            time.sleep(30)
            if call("GET", cid, fields="status_code").get("status_code") == "PUBLISHED": raise
            if step == "new":
                old = cid
                cid = box[0] = call("POST", f"{IG}/media", media_type="STORIES", image_url=url)["id"]
                wait(cid)
                if call("GET", old, fields="status_code").get("status_code") == "PUBLISHED":
                    box[0] = old; raise e       # 그사이 옛 것이 늦게 올라감 → 새 것은 게시하지 않음(중복 방지)
                if keep: keep(cid)

def recent_match(item, hours, used=()):
    """최근 hours시간 안에 같은 종류·같은 캡션 머리로 올라간 게시물 id. 없으면 None(스토리는 캡션이 없어 확인 못 함)."""
    if item["type"] == "STORIES": return None
    rows = call("GET", f"{IG}/media", fields="id,timestamp,caption,media_product_type", limit="50").get("data", [])
    want = "REELS" if item["type"] == "REELS" else "FEED"
    head = with_site(item.get("caption") or "")[:40]
    if len(head.strip()) < 10: return None     # 캡션이 없거나 짧으면 다른 글과 헷갈리므로 확인하지 않음
    since = time.time() - hours * 3600
    for r in rows:
        if r["id"] in used: continue           # 다른 예약에 이미 기록된 게시물은 제외(같은 글을 일부러 다시 올리는 경우)
        if r.get("media_product_type") != want or not (r.get("caption") or "").startswith(head): continue
        if datetime.datetime.strptime(r["timestamp"], "%Y-%m-%dT%H:%M:%S%z").timestamp() >= since: return r["id"]
    return None

def published_id(cid, item):
    """게시 요청이 오류로 끝났을 때 실제로 올라갔는지 확인해 게시물 id를 돌려준다. 아니면 None.
    403 '요청 한도'(code 4) 직후엔 조회도 한동안 막히므로 20초·1분·2분·3분 간격으로 다시 본다(2026-12-10)."""
    for pause in (20, 60, 120, 180):
        time.sleep(pause)
        try:
            # 403 뒤엔 실제로 게시됐는데도 컨테이너가 ERROR('Media upload has failed')로 나온다(2026-12-10 확인).
            # 그래서 피드·릴스는 상태와 상관없이 최근 게시물에서 같은 캡션을 찾는다.
            if item["type"] == "STORIES":
                st = call("GET", cid, fields="status_code").get("status_code")
                if st != "PUBLISHED": continue
                since = time.time() - 900               # 최근 15분 안에 올라간 스토리
                for r in call("GET", f"{IG}/stories", fields="id,timestamp").get("data", []):
                    if datetime.datetime.strptime(r["timestamp"], "%Y-%m-%dT%H:%M:%S%z").timestamp() >= since: return r["id"]
            else:
                mid = recent_match(item, 0.25)
                if mid: return mid
        except (SystemExit, Exception) as e:
            print("게시 여부 확인 실패(다시 봄):", str(e)[:120])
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
    now_kst = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9)
    today = now_kst.strftime("%Y-%m-%d")
    days = [today]
    if "--date" in args: days = [args[args.index("--date") + 1]]
    slot = args[args.index("--slot") + 1] if "--slot" in args else "morning"
    if "--date" not in args and "--catchup" in args:   # 예약 실행: 어제 같은 몫이 빠졌으면 같이 올린다(실행 지연·실패 대비)
        days = [(now_kst - datetime.timedelta(days=1)).strftime("%Y-%m-%d"), today]
        # GitHub 예약이 몇 시간씩 늦게 돌면(12-12 점심 몫이 새벽 5시에 올라감) 오늘 몫은 제 시각이 지난 뒤에만 올린다
        start = {"morning": (7, 45), "late_morning": (10, 45), "afternoon": (13, 45), "evening": (16, 45), "night": (20, 15)}.get(slot)
        if start and (now_kst.hour, now_kst.minute) < start: days = days[:1]
    q = json.load(open(QF, encoding="utf-8"))
    todo = [x for x in q if x["date"] in days and x["status"] == "pending"
            and x.get("slot", "morning") == slot]
    todo.sort(key=lambda x: x["date"])
    if "--redo" in args: todo = [x for x in todo if x.get("redo")]   # 다시 만든 영상만 먼저
    if not todo:
        left = [x["date"] for x in q if x["status"] == "pending" and x.get("slot", "morning") == slot]
        print(f"{'·'.join(days)} {slot}: 올릴 것 없음. 남은 예약 {len(left)}건 {left[:3]}"); return
    page = fb_page() if ("--fb" in args and "--dry" not in args) else None
    failed = []
    for n, x in enumerate(todo):
        if "--dry" in args: print("올릴 예정:", x["date"], x["type"], ", ".join(x.get("files") or [x["file"]])); continue
        if n: time.sleep(150)                  # 연달아 올리면 인스타그램이 스팸으로 보고 막는다: 2분 30초 간격(403 code 4 완화)
        try:
            dup = already(x, q)                # 지난 실행이 게시는 하고 기록을 못 했으면 또 올리지 않고 기록만
        except (SystemExit, Exception) as e:   # 확인을 못 하면 올리지 않는다(중복 게시 방지). 다음 실행이 다시 본다
            print("중복 확인 실패, 이번엔 건너뜀:", x["file"], str(e)[:120]); failed.append(x["file"]); continue
        if dup:
            mid, ts = dup
            try: link = call("GET", mid, fields="permalink").get("permalink")
            except (SystemExit, Exception): link = None
            x.update(status="posted", media_id=mid, permalink=link, posted_at=ts, note="이미 올라가 있어 기록만")
            save(q); print("이미 올라가 있음(기록만):", x["file"], link); continue
        def keep(cid, x=x): x["creation_id"] = cid; save(q)
        try:
            mid, link = publish(x, keep)
        except (SystemExit, Exception) as e:   # 한 건이 실패해도 같은 몫의 나머지는 올린다
            print("게시 실패:", x["file"], str(e)[:300]); failed.append(x["file"]); continue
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
    if failed: raise SystemExit(f"못 올린 것 {len(failed)}건: {', '.join(failed)}")

def already(x, q):
    """이미 올라갔는데 기록이 없는 게시물이면 (id, 시각), 아니면 None. 확인 자체가 안 되면 예외.
    1) 스토리: 지난 실행이 남긴 컨테이너(creation_id)가 PUBLISHED면 게시됨 → 최근 스토리에서 찾는다.
    2) 피드·릴스는 컨테이너 상태를 믿을 수 없어(403 뒤 ERROR인데 실제 게시) 항상 최근 72시간 안 같은 종류·같은 캡션 머리(다른 예약에 기록된 id 제외). redo 항목은 확인 안 함."""
    if x.get("redo"): return None
    used = {y.get("media_id") for y in q if y is not x and y.get("media_id")}
    cid = x.get("creation_id")
    if cid and x["type"] == "STORIES":         # 스토리는 캡션이 없어 컨테이너 상태로만 판단
        st = call("GET", cid, fields="status_code").get("status_code")
        if st != "PUBLISHED": return None
        for r in call("GET", f"{IG}/stories", fields="id,timestamp").get("data", []):
            if r["id"] not in used: return r["id"], r["timestamp"]
        raise SystemExit("스토리는 게시됐는데 id를 못 찾음")
    for _ in range(3):
        try:
            mid = recent_match(x, 72, used)
            break
        except (SystemExit, Exception):
            time.sleep(60)
    else:
        raise SystemExit("최근 게시물 조회 실패")
    if mid:
        ts = call("GET", mid, fields="timestamp").get("timestamp")
        return mid, ts
    if cid and len(with_site(x.get("caption") or "")[:40].strip()) < 10:   # 캡션으로 확인할 수 없는데 지난 시도가 있었음
        raise SystemExit("지난 시도가 게시됐는지 확인할 수 없음(캡션 짧음)")
    return None

if __name__ == "__main__": main()
