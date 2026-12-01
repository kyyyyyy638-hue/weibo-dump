# weibo-dump · 微博博主内容归档

基于 **Chrome DevTools Protocol（CDP）** 的微博博主内容抓取工具，直接在登录后的浏览器页面内调用微博移动端接口，将公开可见的微博正文与元数据保存为 **JSONL / CSV**。

提供两条抓取路径：

- **推荐：Node.js + 真实 Chrome**。浏览器负责登录、Cookie 和请求指纹，脚本负责分页、长文展开、去重与落盘。
- **兜底：Python 标准库**。已有可用的 `m.weibo.cn` Cookie 时，通过 HTTP 直接请求，无需第三方 Python 包。

> 当前接口通常要求登录态，访客模式可能只返回第一页。工具默认以“接口实际可见内容”为归档范围，不尝试恢复已删除、仅自己可见或账号未公开的内容。

## 功能

- 按博主 UID 分页抓取微博
- 长文正文自动展开
- 保存正文、发布时间、转赞评、发布来源、地区、图片与视频链接
- 保存被转发微博的 ID 与正文
- JSONL 逐条追加，CSV 使用 UTF-8 BOM，便于 Excel 打开
- 基于微博 ID 去重与断点续抓
- `--rescan` 从第一页重扫，补齐抓取期间因微博增删造成的翻页漂移
- 扫码登录后复用独立 Chrome Profile，无需在命令中传递 Cookie

## 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | 当前脚本按 **Windows** 编写 |
| Node.js | **22+**，使用内置 `fetch` 与 `WebSocket` |
| Chrome | 已安装 Google Chrome |
| Python（可选） | **3.10+**，仅使用标准库 |
| 微博账号 | 推荐使用已登录账号，并完成必要验证 |

Node 脚本当前使用以下 Chrome 默认路径：

```text
C:\Program Files\Google\Chrome\Application\chrome.exe
```

如果 Chrome 装在自定义位置，请修改以下文件中的 `CHROME` 常量：

- `cdp_dump.mjs`
- `login.mjs`
- 其他 `cdp_*.mjs` 探测脚本

项目通过 CDP 使用本地远程调试端口（`9333`–`9339`）。运行抓取器时请保持这些端口空闲，不要同时启动多个抓取任务。

## 安装

```powershell
git clone https://github.com/kyyyyyyy638-hue/weibo-dump.git
cd weibo-dump
```

主抓取路径无需安装 npm 或 pip 依赖：

```powershell
node --version
```

Python 兜底路径也无需安装依赖：

```powershell
python --version
```

登录态、抓取结果与运行环境均不提交到仓库，首次运行时会自动创建。

## 快速开始

### 方式一：Node.js + Chrome（推荐）

在项目目录运行：

```powershell
node cdp_dump.mjs --uid 1234567890 --out data-1234567890
```

首次运行会打开 Chrome 窗口。扫码登录后脚本自动开始抓取，结束后关闭浏览器。后续运行复用项目目录下的 `.chrome-profile/`。

UID 可从博主主页地址获取：

```text
https://weibo.com/u/1234567890
                      ↑ 这就是 UID
```

### 方式二：Python + Cookie

先单独完成登录并导出 Cookie：

```powershell
node login.mjs
```

或者检查已保存的登录态，有效时会刷新 `cookie.txt`：

```powershell
node login.mjs --check
```

退出码：

- `0`：登录态有效
- `3`：需要重新登录
- 其他非零值：执行异常或登录超时

再运行 Python 抓取器：

```powershell
python dump_weibo.py --uid 1234567890 --cookie-file cookie.txt --out data-1234567890
```

也可以通过环境变量读取 Cookie，避免把值写进命令行历史：

```powershell
$env:WEIBO_COOKIE = Get-Content cookie.txt -Raw
python dump_weibo.py --uid 1234567890 --out data-1234567890
```

## 命令行参数

### `cdp_dump.mjs`

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--uid` | `1669879400` | 博主 UID |
| `--out` | `data` | 输出目录 |
| `--since` | 空 | 只保留该日期之后的微博，格式 `YYYY-MM-DD` |
| `--max-pages` | `0` | 最多抓取页数；`0` 表示抓到底 |
| `--expand-long` | `true` | 是否请求长文全文；设为 `false` 关闭 |
| `--delay` | `900` | 每页抓取后的等待毫秒数 |
| `--login-timeout` | `420` | 等待扫码登录的秒数 |
| `--rescan` | 关闭 | 从第一页重扫，以已有 ID 去重补齐 |

示例：

```powershell
# 先抓 5 页，确认数据正常
node cdp_dump.mjs --uid 1234567890 --out data-1234567890 --max-pages 5

# 只归档 2024 年之后的微博
node cdp_dump.mjs --uid 1234567890 --out data-1234567890 --since 2024-01-01

# 从第一页重扫，补齐抓取期间的漂移
node cdp_dump.mjs --uid 1234567890 --out data-1234567890 --rescan

# 放慢请求速度
node cdp_dump.mjs --uid 1234567890 --out data-1234567890 --delay 1500
```

### `dump_weibo.py`

| 参数 | 说明 |
|---|---|
| `--uid` / `--url` | 博主 UID 或博主主页链接 |
| `--cookie` | Cookie 原文 |
| `--cookie-file` | 单行 Cookie 文本文件 |
| `--out` | 输出目录，默认 `data` |
| `--since` | 只保留该日期之后的微博，格式 `YYYY-MM-DD` |
| `--max-pages` | 最多抓取页数；`0` 表示不限 |
| `--delay` | 每页基准等待秒数，默认 `1.5` |
| `--expand-long` / `--no-expand-long` | 开启或关闭长文展开，默认开启 |
| `--visitor` | 无 Cookie 时尝试获取访客 Cookie |
| `WEIBO_COOKIE` 环境变量 | 未传 `--cookie` / `--cookie-file` 时使用 |

示例：

```powershell
python dump_weibo.py --url https://weibo.com/u/1234567890 --cookie-file cookie.txt --delay 1.5
python dump_weibo.py --uid 1234567890 --cookie-file cookie.txt --max-pages 5
python dump_weibo.py --uid 1234567890 --cookie-file cookie.txt --no-expand-long
```

### `login.mjs`

| 参数 | 说明 |
|---|---|
| `--timeout` | 等待扫码登录的秒数，默认 `300` |
| `--check` | 只检查登录态，不打开扫码窗口 |
| `--headless` | 已有登录态时静默启动 Chrome |

## 输出目录

```text
data-1234567890/
├── posts.jsonl    # 一行一条微博记录，UTF-8，适合程序处理
├── posts.csv      # 同样的数据导出为表格，UTF-8 BOM
└── state.json     # UID、下一页、已完成标记、微博 ID、累计数量
```

重新运行时：

1. 读取 `state.json` 中的 `next_page`；
2. 读取已保存的微博 ID；
3. 只追加尚未保存的记录；
4. 每页结束后更新断点。

如果删除 `state.json` 但保留 `posts.jsonl`，Node 脚本会从 JSONL 重建去重集合。若同时删除两者，则会重新开始抓取。

> `state.json` 中的 ID 列表会随归档规模增长。数据量很大时，文件也会相应变大。

## 数据字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 微博数字 ID |
| `bid` | string | 微博短链 ID |
| `created_at` | string | 发布时间，保留接口原始格式 |
| `text` | string | 正文纯文本；开启长文展开时优先保存全文 |
| `is_long` | boolean | 是否为长文 |
| `source` | string | 发布来源，已去除 HTML 标签 |
| `region` | string | 发布地区 |
| `reposts_count` | number | 转发数 |
| `comments_count` | number | 评论数 |
| `attitudes_count` | number | 点赞数 |
| `images` | string[] | 图片直链，优先使用 `large` 尺寸 |
| `videos` | string[] | 视频直链，按可用清晰度依次选取 |
| `retweet_id` | string | 被转发微博的 ID |
| `retweet_text` | string | 被转发微博正文 |
| `url` | string | 微博移动端详情链接 |
| `uid` | string | Python 输出额外包含的博主 UID |

图片与视频保存的是**链接**，工具不会自动下载媒体文件。

## 项目结构

```text
weibo-dump/
├── cdp_dump.mjs        # 主抓取器：Chrome 登录态、分页、去重、断点、导出
├── login.mjs           # 扫码登录、登录态检查、Cookie 导出
├── dump_weibo.py       # Python 标准库 HTTP 抓取器
├── run.ps1             # PowerShell 入口：检查登录后调用 Python 抓取器
├── verify.py           # JSONL/CSV 基础统计检查
├── verify2.py          # 长文截断与空正文抽查
├── verify3.py          # 指定数据目录的字段统计
├── prev.py             # 预览 JSONL 中的前几条记录
├── cdp_probe.mjs       # CDP 接口可达性探测
├── cdp_pages.mjs       # 多页可访问性探测
├── cdp_cards.mjs       # 卡片类型分布检查
├── .gitattributes
├── .gitignore
├── .env.example
├── LICENSE
└── README.md
```

探测脚本主要用于排查接口和浏览器行为，日常抓取只需 `cdp_dump.mjs` 或 `dump_weibo.py`。

## 数据验收

不要只对比接口返回的 `total`。该值可能随可见性、推广卡片和微博增删发生变化。

建议按以下顺序检查：

```powershell
python verify.py
python verify2.py
```

对于自定义输出目录，可修改脚本中的输入路径，或直接运行：

```powershell
python verify3.py
```

重点核对：

1. 唯一微博 ID 数量；
2. 时间范围是否符合预期；
3. 长文、图片、视频和转发记录是否出现；
4. 从第一页执行一次 `--rescan`，确认没有新增遗漏记录；
5. 抽查正文是否以 `…` 或 `...` 结尾，确认长文展开成功。

## 工作原理

### CDP 抓取链路

1. 启动带有独立 `--user-data-dir` 的 Chrome。
2. 通过 `http://127.0.0.1:9338/json/version` 获取浏览器 WebSocket 地址。
3. 使用 Node 内置 `WebSocket` 连接 CDP，创建并附着页面。
4. 访问 `m.weibo.cn`，读取 `MLOGIN=1` 判断登录态。
5. 在页面上下文请求：

   ```text
   /api/container/getIndex?type=uid&value={uid}&containerid=107603{uid}&page={page}
   ```

6. 提取 `card_type === 9` 的 `mblog`，按微博 ID 去重。
7. 遇到长文时请求 `/statuses/extend?id={id}`。
8. 每页写入 JSONL 并更新断点，最终导出 CSV。
9. 通过 CDP `Browser.close` 正常关闭 Chrome，避免强制终止导致登录态未落盘。

页面内请求使用 `credentials: 'include'`，因此主抓取过程不需要把 Cookie 导出到文件。

### Python 抓取链路

`dump_weibo.py` 读取 Cookie 文件或环境变量，向同一移动端接口发送 HTTP 请求。遇到 `432`、`403`、`429` 或部分服务器错误时采用指数退避重试；失败时保存断点，下次从当前页继续。

## 常见问题

### 第一页正常，第二页返回 `ok: -100`

通常是登录态缺失或失效。重新运行扫码登录，或执行：

```powershell
node login.mjs --timeout 420
```

然后重跑抓取器。访客 Cookie 通常也只能访问公开可见的第一部分内容。

### 返回 HTTP 432

该状态码通常来自微博自身的访问频率控制。降低请求频率并稍后重试：

```powershell
node cdp_dump.mjs --uid 1234567890 --delay 2000
```

不要同时运行多个抓取器；遇到拦截时脚本会保留断点。

### Chrome 启动失败或提示端口不可用

确认 Chrome 已安装、路径正确，并检查 `9333`–`9339` 端口是否被旧 Chrome 或 CDP 进程占用。

### 登录后 Cookie 导出失败

确认当前 Chrome 已成功登录 `m.weibo.cn`，并保持网络畅通。`login.mjs --check` 会用第二页是否可访问作为辅助判断。

### Python 直接请求失败，浏览器内却正常

接口可能依赖浏览器 Cookie、请求头或指纹。优先使用 CDP 抓取路径。Cookie 只保留 `.weibo.cn` / `.m.weibo.cn` 域，避免混入 `.weibo.com` 的同名 Cookie。

### 正文显示被截断

确认未传入 `--expand-long false` 或 `--no-expand-long`。工具会同时检查 `isLongText` 标志和正文末尾的省略号。

### 抓取条数与主页显示不一致

先检查唯一 ID 数量，再执行一次 `--rescan`。主页总数与接口实际返回内容可能因可见性过滤、删除微博或翻页期间的内容变化而不同。

### 图片或视频无法下载

当前输出仅包含媒体直链。部分链接可能带时效或访问限制，需要进一步实现媒体下载器。

## 隐私与运行产物

以下内容只保留在本机，已被 `.gitignore` 排除：

- `cookie.txt`、`cookie-reuse.txt`：登录凭据
- `.chrome-profile/`、`.chrome-reuse/`：浏览器配置与登录态
- `.venv/`、`__pycache__/`：Python 环境
- `data/`、`data-*/`：抓取结果
- `.env`：本地环境变量

复制、分享或备份项目时，不要包含这些运行产物。

## 已知限制

- 当前以 Windows 和默认 Chrome 安装路径为主要运行环境。
- 依赖微博移动端接口与页面结构，接口变化时需要同步调整解析逻辑。
- 只保存接口实际可见的微博和媒体链接。
- 不自动下载图片、视频，不采集评论列表。
- 长文展开会增加请求次数，遇到频率限制时可关闭。
- 高频账号在抓取期间持续发博可能造成翻页漂移，`--rescan` 用于补扫。

## 相关项目

- [dataabc/weibo-crawler](https://github.com/dataabc/weibo-crawler)：功能较完整的 Python 微博归档项目，支持多种输出与媒体下载。
- [Praeviso/crawl4weibo](https://github.com/Praeviso/crawl4weibo)：Python 微博采集客户端。
- [cv-cat/WeiboApis](https://github.com/cv-cat/WeiboApis)：微博接口与算法相关项目。

## 许可证

[MIT](LICENSE)。
