"""post.py 넘겨 보기 게시 점검(인터넷·토큰 없이). 실행: python3 sns/test_carousel.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import post

calls = []
def fake(method, path, **p):
    calls.append((method, path, p))
    if method == "POST" and path.endswith("/media"): return {"id": "k%d" % sum(1 for c in calls if c[1].endswith("/media"))}
    if method == "POST" and path.endswith("/media_publish"): return {"id": "M1"}
    if "fields" in p and "status_code" in p["fields"]: return {"status_code": "FINISHED"}
    return {"permalink": "https://www.instagram.com/p/X/"}
post.call = fake
item = {"type": "CAROUSEL", "file": "lexmemo/c1.jpg", "files": ["lexmemo/c1.jpg", "lexmemo/c2.jpg"], "caption": "글\n\nlexnote.co.kr\n\n#렉스메모"}
mid, link = post.publish(item)
posts = [(path, p) for m, path, p in calls if m == "POST"]
assert [p.get("is_carousel_item") for _, p in posts[:2]] == ["true", "true"], posts
assert posts[0][1]["image_url"].endswith("lexmemo/c1.jpg") and "caption" not in posts[0][1]
parent = posts[2][1]
assert parent["media_type"] == "CAROUSEL" and parent["children"] == "k1,k2", parent   # 장 순서대로
assert parent["caption"] == item["caption"]           # 홈페이지 주소가 이미 있으면 안내를 덧붙이지 않는다
assert posts[3][0].endswith("/media_publish") and posts[3][1]["creation_id"] == "k3"
assert (mid, link) == ("M1", "https://www.instagram.com/p/X/")
print("넘겨 보기 게시 점검 통과")

# 한 장 게시는 예전 그대로: 컨테이너 하나 → 게시
calls.clear()
post.publish({"type": "IMAGE", "file": "w3/c.jpg", "caption": "글"})
posts = [(path, p) for m, path, p in calls if m == "POST"]
assert len(posts) == 2 and "is_carousel_item" not in posts[0][1] and posts[1][0].endswith("/media_publish"), posts
print("한 장 게시 점검 통과")
