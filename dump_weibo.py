#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dump_weibo.py — 微博博主全量微博抓取（纯标准库，无第三方依赖）

用法:
  python dump_weibo.py --uid 1669879400
  python dump_weibo.py --uid 1669879400 --cookie-file cookie.txt --out data
  python dump_weibo.py --url https://weibo.com/u/1669879400 --media
  python dump_weibo.py --uid 1669879400 --since 2020-01-01 --max-pages 0

设计要点:
  * 数据源 m.weibo.cn 容器接口（移动端），containerid = 107603{uid} = 全部微博
  * 断点续传：out/state.json 记录已完成页与已抓 id，重跑自动接着爬
  * 长文全文化：isLongText 的微博额外请求 statuses/extend 拿 longTextContent
  * 432 风控：指数退避 + 换访客 cookie 重试；连续失败则落盘退出（数据不丢）
  * 落盘：posts.jsonl（一行一条原始 mblog）+ posts.csv（表格）+ state.json

注意: 无 cookie 时只能拿到公开可见的部分，>2000 条的账号会缺尾部。要全量必须带登录态。
"""

import argparse
import csv
import html
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Windows 控制台默认 GBK，中文日志会乱码
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

UA_MOBILE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) "
             "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")
API_CONTAINER = "https://m.weibo.cn/api/container/getIndex"
API_EXTEND = "https://m.weibo.cn/statuses/extend"
API_VISITOR_GEN = "https://passport.weibo.com/visitor/genvisitor"
API_VISITOR_INC = "https://passport.weibo.com/visitor/visitor"


# ---------------------------------------------------------------- 基础设施
def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, file=sys.stderr, flush=True)


def http_get(url, cookie="", timeout=25, retries=3, backoff=2.0):
    """返回 (status, body_text)。432/403 重试，不抛异常。"""
    last = (0, "")
    for i in range(retries):
        req = urllib.request.Request(url, headers={
            "User-Agent": UA_MOBILE,
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://m.weibo.cn/",
            "X-Requested-With": "XMLHttpRequest",
            "MWeibo-Pwa": "1",
            **({"Cookie": cookie} if cookie else {}),
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", "replace")
            except Exception:
                pass
            last = (e.code, body)
            if e.code in (432, 403, 418, 429, 500, 502, 503):
                wait = backoff ** i + random.uniform(0, 1.2)
                log(f"  ! HTTP {e.code} → {wait:.1f}s 后重试 ({i+1}/{retries})")
                time.sleep(wait)
                continue
            return last
        except Exception as e:
            last = (0, f"{type(e).__name__}: {e}")
            wait = backoff ** i + random.uniform(0, 1.0)
            log(f"  ! {last[1]} → {wait:.1f}s 后重试 ({i+1}/{retries})")
            time.sleep(wait)
    return last


def visitor_cookie():
    """拿一组访客 cookie（SUB/SUBP）。只能看公开内容，聊胜于无。"""
    fp = json.dumps({"os": "1", "browser": "Safari17.5", "fonts": "undefined",
                     "screenInfo": "390*844*24", "plugins": ""}, separators=(",", ":"))
    data = urllib.parse.urlencode({"cb": "gen_callback", "fp": fp}).encode()
    req = urllib.request.Request(API_VISITOR_GEN, data=data, headers={
        "User-Agent": UA_MOBILE,
        "Referer": "https://passport.weibo.com/visitor/visitor",
        "Content-Type": "application/x-www-form-urlencoded",
    })
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            tid = re.search(r'"tid":"([^"]+)"', r.read().decode("utf-8", "replace"))
        if not tid:
            return ""
        url = (f"{API_VISITOR_INC}?a=incarnate&t={tid.group(1)}&w=2&c=095&gc="
               f"&cb=cross_domain&from=weibo&_rand={random.random():.6f}")
        _, body = http_get(url, retries=2)
        sub = re.search(r'"sub":"([^"]+)"', body)
        subp = re.search(r'"subp":"([^"]+)"', body)
        if sub:
            return f"SUB={sub.group(1)}; SUBP={subp.group(1) if subp else ''};"
    except Exception as e:
        log(f"  ! 访客 cookie 获取失败: {e}")
    return ""


# ---------------------------------------------------------------- 数据清洗
TAG_RE = re.compile(r"<[^>]+>")


def strip_html(s):
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", s)
    s = TAG_RE.sub("", s)
    return html.unescape(s).strip()


def pick_media(mblog):
    """图片 / 视频 / Live Photo 链接。"""
    imgs, videos = [], []
    for p in (mblog.get("pics") or []):
        u = (p.get("large") or {}).get("url") or p.get("url")
        if u:
            imgs.append(u)
    pi = mblog.get("page_info") or {}
    if pi.get("type") == "video" and pi.get("media_info"):
        mi = pi["media_info"]
        best = None
        for k in ("mp4_720p_mp4", "mp4_hd_url", "mp4_sd_url", "stream_url_hd", "stream_url"):
            if mi.get(k):
                best = mi[k]
                break
        if best:
            videos.append(best)
    for it in (pi.get("page_pic") or {}).get("url", "") and [pi["page_pic"]["url"]] or []:
        imgs.append(it)
    return imgs, videos


def flatten(mblog, uid, longtext=""):
    imgs, videos = pick_media(mblog)
    text = longtext or strip_html(mblog.get("text", ""))
    retweet = mblog.get("retweeted_status") or {}
    return {
        "uid": uid,
        "id": str(mblog.get("id", "")),
        "bid": mblog.get("bid", ""),
        "created_at": mblog.get("created_at", ""),
        "text": text,
        "is_long": bool(mblog.get("isLongText")),
        "source": strip_html(mblog.get("source", "")),
        "reposts_count": mblog.get("reposts_count"),
        "comments_count": mblog.get("comments_count"),
        "attitudes_count": mblog.get("attitudes_count"),
        "region": mblog.get("region_name", ""),
        "topic": strip_html(mblog.get("topic", "")),
        "images": imgs,
        "videos": videos,
        "retweet_id": str(retweet.get("id", "")) if retweet else "",
        "retweet_text": strip_html(retweet.get("text", "")) if retweet else "",
        "url": f"https://m.weibo.cn/detail/{mblog.get('id')}" if mblog.get("id") else "",
    }


# ---------------------------------------------------------------- 主流程
def load_state(path):
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"next_page": 1, "done": False, "ids": [], "count": 0, "updated": ""}


def save_state(path, st):
    st["updated"] = time.strftime("%Y-%m-%d %H:%M:%S")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description="抓取某个微博博主的全部微博")
    ap.add_argument("--uid", help="博主 uid（数字）")
    ap.add_argument("--url", help="博主主页链接，脚本自己抽 uid")
    ap.add_argument("--cookie", default="", help="登录态 cookie 原文")
    ap.add_argument("--cookie-file", help="cookie 文本文件（一行）")
    ap.add_argument("--out", default="data", help="输出目录")
    ap.add_argument("--since", help="只保留该日期之后的微博 yyyy-mm-dd（本地过滤）")
    ap.add_argument("--max-pages", type=int, default=0, help="最多翻多少页，0=不限")
    ap.add_argument("--delay", type=float, default=1.5, help="每页间隔基准秒数")
    ap.add_argument("--expand-long", action="store_true", default=True,
                    help="长文请求 extend 拿全文（默认开）")
    ap.add_argument("--no-expand-long", dest="expand_long", action="store_false")
    ap.add_argument("--visitor", action="store_true", help="无 cookie 时自动取访客 cookie 兜底")
    args = ap.parse_args()

    uid = (args.uid or "").strip()
    if not uid and args.url:
        m = re.search(r"(?:/u/|uid=|m\.weibo\.cn/profile/)(\d{6,})", args.url)
        if m:
            uid = m.group(1)
    if not uid:
        sys.exit("需要一个 uid：--uid 1234567890 或 --url https://weibo.com/u/1234567890")

    cookie = args.cookie.strip()
    if not cookie and args.cookie_file and os.path.exists(args.cookie_file):
        cookie = open(args.cookie_file, encoding="utf-8").read().strip()
    if not cookie:
        cookie = os.environ.get("WEIBO_COOKIE", "").strip()
    if not cookie and args.visitor:
        log("未提供 cookie，尝试访客 cookie…")
        cookie = visitor_cookie()
        log(f"访客 cookie: {'拿到了' if cookie else '失败'}")

    os.makedirs(args.out, exist_ok=True)
    state_path = os.path.join(args.out, "state.json")
    jsonl_path = os.path.join(args.out, "posts.jsonl")
    csv_path = os.path.join(args.out, "posts.csv")
    st = load_state(state_path)
    seen = set(st["ids"])
    page = max(1, st["next_page"])

    log(f"uid={uid} 起始页={page} 已抓={st['count']} cookie={'有' if cookie else '无'}")

    new_rows = 0
    empty_streak = 0
    while True:
        if args.max_pages and page > args.max_pages:
            log(f"到达 --max-pages {args.max_pages}，停。")
            break
        url = (f"{API_CONTAINER}?type=uid&value={uid}"
               f"&containerid=107603{uid}&page={page}")
        status, body = http_get(url, cookie=cookie)
        if status != 200:
            log(f"第 {page} 页失败 HTTP {status}，已抓 {st['count']} 条，落盘退出（重跑会接着爬）")
            st["next_page"] = page
            save_state(state_path, st)
            break
        try:
            js = json.loads(body)
        except Exception:
            log(f"第 {page} 页返回非 JSON，落盘退出：{body[:120]}")
            st["next_page"] = page
            save_state(state_path, st)
            break
        if js.get("ok") in (-100, 0) and "cardlist" not in body:
            log(f"接口拒绝 ok={js.get('ok')} url={js.get('url', '')[:80]} — cookie 失效或需要登录")
            st["next_page"] = page
            save_state(state_path, st)
            break

        cards = (js.get("data") or {}).get("cards") or []
        mbblogs = []
        for c in cards:
            if c.get("card_type") == 9 and c.get("mblog"):
                mbblogs.append(c["mblog"])
            elif c.get("card_type") == 11:      # 有时「卡片微博」里也塞着 mblog
                for sub in (c.get("card_group") or []):
                    if sub.get("mblog"):
                        mbblogs.append(sub["mblog"])
        if not mbblogs:
            empty_streak += 1
            log(f"第 {page} 页没有微博（第 {empty_streak} 次）")
            if empty_streak >= 2:
                log("连续空页，判定到底。")
                st["done"] = True
                break
        else:
            empty_streak = 0

        for mb in mbblogs:
            wid = str(mb.get("id", ""))
            if wid in seen:
                continue
            longtext = ""
            if args.expand_long and (mb.get("isLongText") or len(mb.get("text", "")) > 130):
                s2, b2 = http_get(f"{API_EXTEND}?id={wid}", cookie=cookie)
                if s2 == 200:
                    try:
                        longtext = strip_html((json.loads(b2).get("data") or {}).get("longTextContent", ""))
                    except Exception:
                        pass
                time.sleep(random.uniform(0.4, 1.0))
            row = flatten(mb, uid, longtext)
            if args.since and row["created_at"]:
                ymd = re.sub(r"^(\d{4})年(\d{2})月(\d{2})日.*", r"\1-\2-\3", row["created_at"])
                m2 = re.match(r"(\d{4})-(\d{2})-(\d{2})", ymd)
                if m2 and ymd < args.since:
                    continue
            with open(jsonl_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            seen.add(wid)
            new_rows += 1
            st["count"] += 1
            log(f"  + {row['created_at'][:16]:<18} {wid:<18} {(row['text'][:34] or '[无文本]').replace(chr(10),' ')}")

        st["ids"] = sorted(seen)
        st["next_page"] = page + 1
        save_state(state_path, st)
        page += 1
        time.sleep(args.delay + random.uniform(0, 1.0))
    else:
        pass

    # 导出 CSV
    if os.path.exists(jsonl_path):
        rows = []
        with open(jsonl_path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except Exception:
                        pass
        cols = ["created_at", "id", "bid", "text", "reposts_count", "comments_count",
                "attitudes_count", "source", "region", "topic", "is_long",
                "images", "videos", "retweet_id", "retweet_text", "url"]
        with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            for r in rows:
                r = dict(r)
                r["images"] = " ".join(r.get("images") or [])
                r["videos"] = " ".join(r.get("videos") or [])
                w.writerow(r)
        log(f"CSV: {csv_path}（{len(rows)} 行）")

    log(f"结束：本轮新增 {new_rows} 条，累计 {st['count']} 条 → {args.out}")
    if st.get("done"):
        log("已抓到底（isLast/空页）")


if __name__ == "__main__":
    main()
