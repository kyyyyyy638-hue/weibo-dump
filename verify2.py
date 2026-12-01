import json, re
rows = [json.loads(l) for l in open(r"data\posts.jsonl", encoding="utf-8") if l.strip()]
susp = [r for r in rows if not r["is_long"] and re.search(r"(\.\.\.|…)\s*$", r["text"])]
print("疑似未展开的长文（非 is_long 但以 … 结尾）:", len(susp))
for r in susp[:5]:
    print("  ", r["created_at"][:16], len(r["text"]), r["text"][-40:].replace("\n"," "))
print("空正文条数:", sum(1 for r in rows if not r["text"].strip()))
print("平均字数:", round(sum(len(r["text"]) for r in rows)/len(rows), 1))
# 时间排序是否严格倒序
def ts(r):
    m = re.search(r"(\d{4})$", r["created_at"].strip())
    return r["created_at"]
print("\n最新 3 条:")
for r in rows[:3]:
    print("  ", r["created_at"][:25], "|", r["text"][:50].replace("\n"," "), "|", r["url"])
