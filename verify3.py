import json, re, collections
rows = [json.loads(l) for l in open("data-3540583402/posts.jsonl", encoding="utf-8") if l.strip()]
print("条数:", len(rows), "唯一 id:", len({r["id"] for r in rows}))
noyear = [r for r in rows if not re.search(r"\d{4}\s*$", r["created_at"].strip())]
print("created_at 缺年份:", len(noyear), "/", len(rows))
if noyear:
    print("  样例:", [r["created_at"] for r in noyear[:5]])
    print("  这些最后落在:", noyear[0]["text"][:50])
yrs = collections.Counter(re.search(r"(\d{4})\s*$", r["created_at"].strip()).group(1) if re.search(r"(\d{4})\s*$", r["created_at"].strip()) else "?" for r in rows)
print("按年份:", dict(sorted(yrs.items())))
print("长文:", sum(1 for r in rows if r["is_long"]), "带图:", sum(1 for r in rows if r["images"]), "视频:", sum(1 for r in rows if r["videos"]), "转发:", sum(1 for r in rows if r["retweet_id"]))
print("最新:", rows[0]["created_at"], "|", rows[0]["text"][:40].replace("\n"," "))
print("最旧:", rows[-1]["created_at"], "|", (rows[-1]["text"][:40].replace("\n"," ") or "[无正文]"))
