#!/usr/bin/env python3
"""자동 게시 기록 합치기: 사용 python3 sns/merge_queue.py <이번 실행 queue.json> <main의 queue.json>
main 쪽에서 아직 pending인 항목 중, 이번 실행에서 게시 기록(posted)이 생긴 것만 옮겨 적는다.
항목은 (date, slot, file)로 맞춘다. 그 밖의 내용(새 예약·수정)은 main 쪽을 그대로 둔다."""
import json, os, sys

def key(x): return (x.get("date"), x.get("slot", "morning"), x.get("file"))

def main():
    mine, theirs = sys.argv[1], sys.argv[2]
    src = {key(x): x for x in json.load(open(mine, encoding="utf-8"))}
    q = json.load(open(theirs, encoding="utf-8"))
    n = 0
    for x in q:
        m = src.get(key(x))
        if not m: continue
        if x.get("status") == "pending" and m.get("status") == "posted":
            for k in ("status", "media_id", "permalink", "posted_at", "note", "creation_id", "fb_id"):
                if k in m: x[k] = m[k]
            n += 1
        elif x.get("status") == "pending" and m.get("creation_id") and not x.get("creation_id"):
            x["creation_id"] = m["creation_id"]; n += 1
    tmp = theirs + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: json.dump(q, f, ensure_ascii=False, indent=1)
    os.replace(tmp, theirs)
    print(f"기록 {n}건 옮김")

if __name__ == "__main__": main()
