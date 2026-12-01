import json
rows=[json.loads(l) for l in open("data-3540583402/posts.jsonl",encoding="utf-8") if l.strip()]
for r in rows[:5]:
    print(r["created_at"][:25], "|", r["text"][:70].replace("\n"," "))
