import json, collections, os
p = r"data\posts.jsonl"
rows = [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
ids = [r["id"] for r in rows]
print("总条数:", len(rows), " 唯一 id:", len(set(ids)), " 重复:", len(ids)-len(set(ids)))
import re
def year(r):
    m = re.search(r"(\d{4})", r["created_at"][-6:]) or re.search(r"\b(20\d\d)\b", r["created_at"])
    return m.group(1) if m else "?"
ys = collections.Counter(year(r) for r in rows)
print("时间范围:", min(r["created_at"] for r in rows), "→", max(r["created_at"] for r in rows))
print("按年份:", dict(sorted(ys.items())))
print("长文:", sum(1 for r in rows if r["is_long"]), " 带图:", sum(1 for r in rows if r["images"]), " 带视频:", sum(1 for r in rows if r["videos"]), " 转发:", sum(1 for r in rows if r["retweet_id"]))
print("文本总字数:", sum(len(r["text"]) for r in rows))
print("文件大小: jsonl %.1f MB, csv %.1f MB" % (os.path.getsize(p)/1e6, os.path.getsize("data\\posts.csv")/1e6))
print("\n--- 最早 2 条 ---")
for r in rows[-2:]:
    print(" ", r["created_at"], "|", r["text"][:60].replace("\n"," "), "|", r["url"])
print("\n--- 最长的一条 ---")
lg = max(rows, key=lambda r: len(r["text"]))
print("  len=%d %s" % (len(lg["text"]), lg["created_at"]))
print("  ", lg["text"][:180].replace("\n"," "))
