# 动漫手账更新日志

整理范围：2026-10-01 之后至 2026-10-25。
依据：本次对话、项目说明、源码归档和部署包记录。没有 Git 提交历史；部分早期改动无法精确定位到某一天，单独列为阶段汇总，不以文件修改时间代替实际完成时间。

## 2026-12-10（修「快捷键召唤不出写记录窗口」：换成 Qt 窗口壳）

用户反馈：快捷键设成「任何地方」后也弹不出写记录界面。

### 排查发现的四个问题（都是真问题）
1. **WebView2 在这台机器上画不出东西**：pywebview 窗口能创建，但连
   `data:text/html,<h1>HELLO</h1>` 都只显示白框；DOM 层 `readyState=complete`，
   所以基于 DOM 的健康检查也识别不出。换成 **PySide6 + QtWebEngine**（Qt 自带 Chromium）
   后同一页面正常渲染——这是根因。
2. **`localhost` 连接失败**：服务只监听 IPv4，而 `localhost` 在部分环境先解析到 `::1`，
   URL 改用 `127.0.0.1`。
3. **白屏进程不退 → 占住单实例锁**：之后每次按热键都静默退出，表现就是「怎么按都没反应」。
   现在：互斥量被占但端口 ping 不通 → 按 pid 文件接管（杀掉僵死进程、重新占锁）。
4. **页面模式没隐藏主界面**：之前只写了 `main > *` 的直接子元素，收藏页那层没被隐藏，
   窗口里显示的其实是收藏首页。改为 `body.quick-window main { display:none }`
   （弹窗是 `<body>` 子节点，在 `</main>` 之后，不受影响）。

### 现在的窗口
- PySide6 无边框窗口：`FramelessWindowHint | WindowStaysOnTopHint | Tool`，右下角 `QSizeGrip` 可缩放；
- 顶部一条**原生拖动栏**（浅色，左「写记录」右 ×），只有它能拖窗口，网页里照常选字；
- 页面 `?window=quick&chrome=qt`：隐藏 `main` 与侧栏、去掉 `::backdrop` 遮罩、隐藏页面内重复的 ×；
- 关闭：原生栏 × 或页面 `window.close()` → `windowCloseRequested` → 退出进程；
- 单实例：命名互斥量 + 43131 端口唤醒；主程序退出后窗口自行退出（父进程探活）。

### 验证
- `POST /api/quick-record/open` 返回 `{"ok":true,"spawn":{"mode":"native","pid":…}}`；
- 截图确认：独立无标题栏窗口、浅色拖动栏、只有写记录表单、背景不模糊；
- 连续触发两次，窗口进程始终 1 个（第二次是把已有窗口叫到前面）。

## 2026-12-10（手机周表改版：变体 B，默认停在今天，APK v1.0.57）

### 问题
7 个日期从周一铺到周日，今天只是加个高亮，每次进来都要手动往下滑。

### 改成
- **顶部一行**：周表标题 + 「全部新番 / 只看在追」胶囊 + 刷新 ↻（筛选不再单独占两行）；
- **星期条**：7 个日签横向排，今天默认选中并自动滚到中间；翻到别的周时默认停周一；
- **单日列表**：时间 / 番名 / 状态（在追 · 9/12 或 未收藏）/ 行尾 `›` 或 `＋`；
- **点击行为**：收藏里的番 → 直接进详情；没收藏的 → 进「找番」并把番名填好；
- 底部「周五 · 22 部 ›」跳到下一个有番的日子。

### 说明
- 进度（9/12）是拿 `bm`（本地番剧 id）去本地收藏里查的，本地没有就只显示「在追」；
- 星期条上原本想显示每天部数，实测会挤压「一/二/三」这些标签，已去掉，改由标题的「在追 32 部」和底部跳转承担。

### 验证（Playwright，390×844）
- 默认选中「今天 10」，星期条 7 个日签；
- 点胶囊 → 标签变「只看在追」，列表只剩 3 条在追；
- 点「在追」行 → 打开番剧详情（`.dt-hero` 出现）；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-10（独立「写记录」窗口：不再借浏览器）

需求：热键/入口弹出的应是独立应用窗口，可拖动、背景清晰无模糊遮罩，功能与原来一致。

### 做法
- 新增 `handbook/quick_record_window.py`：pywebview 无边框窗口（`frameless` + `on_top`），
  加载 `/?window=quick#quick-record`，记完或按 Esc 自己退场。
- `global_hotkey.open_quick_record_window()` 改为拉起这个进程；没装 pywebview 才退回浏览器。
- `desktop.trigger_quick_record()` 不再「页面开着就发 SSE」——**任何界面下都弹独立窗口**。
- 新增 `POST /api/quick-record/open`，设置 → 快捷键里加「打开写记录窗口」按钮，主界面也能唤起。
- 页面侧：`?window=quick` 时给 body 加 `.quick-window`，隐藏侧栏/顶栏，记录框铺满，
  **`::backdrop` 去掉遮罩与 blur**；顶部 32px 拖动条（`.quick-drag-handle`）只让它能拖，
  文本框里照常选字（`easy_drag=False` + `DRAG_REGION_SELECTOR`）。
- 单实例：Windows 命名互斥量（`Local\AnimeHandbookQuickRecord`）；重复触发只把窗口叫到前面。
  一开始用端口 bind 做锁，Windows 上 `SO_REUSEADDR` 允许重复绑定，锁形同虚设——已改。

### 已知问题（必须说明）
这台机器的会话里 **WebView2 渲染不出任何内容**：连 `data:text/html,<h1>HELLO</h1>` 都只显示白框，
DOM 能加载（`readyState=complete`）但画面空白，所以基于 DOM 的健康检查也识别不出来。
判断是环境限制（远程桌面/合成器），不是代码问题，但**无法在这里验证真实外观**。
因此保留两条兜底：
1. `ANIME_HANDBOOK_QUICK_WINDOW=browser` 环境变量强制走浏览器 `--app` 无边框窗口；
2. 页面 9 秒内没加载出来（DOM 层面失败）→ 自动关窗并开 `--app` 窗口。

`--app` 兜底已实测：无地址栏、写记录表单正常、背景不模糊（截图确认）。

## 2026-12-10（使用指南加图：四张实机示意图）

指南原本是纯文字，11 章读起来费劲。这次给最容易卡住的几处配了真机截图。

### 做了什么
- 用 Playwright 打开真实的电脑版界面截图，**截图前把番名、封面、壁纸、原名全部换成示例数据**
  （`示例番剧 01`、纯色封面、浅色底、`サンプルアニメ`），避免把私人收藏写进公开仓库；
- 裁剪到只保留有信息的部分；同步工具只收代码/文本（不收图片），所以压成 jpg 后**内联为 data URI** 写进 guide.html：
  单张 17–68KB，整页 213KB，指南自身就是自包含的；仍带 `loading="lazy"` + 显式宽高防跳动；
- 四张图分别插在：收藏夹与导入、详情（弹窗 + ⋯ 菜单）、周表；
- 样式 `.guide-shot`：细边框 + 圆角 12px + 灰色图注，图注里用加粗点出「这张图在看什么」。

### 踩坑记录
- 卡片封面是 `<img src="/api/covers/…">` 不是背景图，第一次只改了标题，海报全都还在；
- 页面背景是自定义壁纸（真实动画画面），必须连同 `has-custom-background`、`.app-shell` 一起清掉；
- 详情弹窗的壁纸层与日文原名是另一处泄漏点，单独处理；
- 周表是切视图后才渲染的，必须在切换后**再跑一次匿名**，否则抓到的还是真名。

### 未做
播放器控制栏、设置页、看番记录这三处还没配图，等下一轮补。

## 2026-12-10（磁力/种子下载前挑文件：不再整包几十 GB 全下）

用户选了这条路：下载器继续用 qBittorrent，只补「挑文件」这一步。

### 流程
```
点「下载」→ 暂停着加入 qB → 读文件树 → 勾选 → 设优先级 → 开始
                        └─ 取消 → 删掉这条暂停任务（不留孤儿）
```

### 后端
- `qbittorrent.Client` 新增 `files(hash)`（`/torrents/files`）与
  `set_file_priorities(hash, indexes, priority)`（`/torrents/filePrio`，id 用 `|` 拼）。
- `OfflineService.preview_torrent()`：`mikan.fetch_torrent` 拿到种子 → 按 infohash 查重 →
  `add_torrent(..., paused=True)` → 轮询文件列表（最多 20 秒，.torrent 很快，磁力要等 DHT）。
- `OfflineService.commit_torrent()`：先给未选中的设 0、再给选中的设 1，然后 `resume` 并登记任务。
- `OfflineService.discard_preview()`：取消时 `delete(delete_files=True)`，避免 qB 里留一条暂停任务。
- 三个接口：`/api/offline/torrent/preview`、`/commit`、`/discard`。

### 前端
- 新模块 `static/modules/torrent-picker.js`：`window.pickTorrentFiles(url, meta)`。
  面板列出文件（名称 / 目录 / 大小），默认只勾视频且排除 `sample/广告/特典/NCOP/NCED` 之类噪音；
  支持「只选视频 / 全选 / 全不选」，底部实时显示「已选 N 个 · 约 X GB」。
- `library-view.js`（媒体库资源列表）与 `offline.js`（找资源面板）两处下载入口都改成先挑文件。

### 验证
- 新增 `tests/test_torrent_pick.py` 5 例：暂停加入、优先级拆分（跳过 [2] / 选中 [0,1]）、
  resume 顺序、空选择报错、元数据缺失报错、取消即删除 → 全通过；
- Playwright 桩测：面板渲染 4 行、默认勾选 0/1（广告与说明文件被排除）、
  提示「已选 2 个 · 约 2.4 GB」、提交体 `{"anime_id":88,"files":[0,1]}` 正确；
- 三个接口实测有响应：空 `torrent_url` → 「种子地址无效」，空 `files` → 「没有选中任何文件」。

### 说明
- 这个环境里 qB 未必在跑，端到端只用桩验证过；真机首次使用要保证 qBittorrent 已安装并在运行。
- `test_retry_web_batch_requeues_failed_jobs_in_order` 与我的用例同批跑时偶发超时（它 5 秒轮询等线程），
  单独跑通过，属于用例本身对时序敏感。

## 2026-12-10（线路系统：同集多线路 + 失败自动换线；下载前体积估算接口）

### ① 同集多线路：规则模型里本来就有，只是下载只用了当前一条
`playback_rules.catalogue()` 返回的 `sources` 就是站点的「线路一/线路二/线路三」，
但入队时只记了当前 `source_id`，失败了就死在这一条上。

新增 `playback_rules.alternative_lines(rule_id, rule, provider, source_id, episode_id, limit=3)`：
按**同一下标**在其它线路取同一集，跳过没解析出来的集、跳过集数不够的线路。

`/api/offline/web-download-batch` 入队时把候选写进 `ref.fallbacks`。

### ② 下载失败自动换线（offline_service）
`_run_web_item` 改成按「解析计划」循环：
```
第一优先：调用方给的解析器（整批重试用，每集可能来自不同规则）
之后：入队时算好的备用线路（web_resolver）
每条失败 → 清掉残留分片 → 下一条
全失败 → 失败原因写「已试 N 条线路都失败：<最后一条的原因>」
```
换线成功后把实际线路写回 `source_ref`，以后「原地重试」直接从能用的那条开始。
跨源不续传（不同线路的分片不是同一套），每条都从 0 下。

### ③ 下载前体积估算（后端接口）
新增 `handbook/media_probe.py` + `POST /api/offline/probe`：
- 直链：HEAD 取 `Content-Length`，不支持 HEAD 就 `Range: bytes=0-0` 读 `Content-Range`；
- HLS 主列表：`BANDWIDTH × 时长`；媒体列表：累加 `#EXTINF` + 首片体积外推；
- 返回 `{bytes, estimated, note}`，估算值带 `estimated=true`。
实测（本地样本）：mp4 300000B 精确、媒体 m3u8 240000B、主 m3u8 按码率 2.4MB。

### 测试
- 新增 `tests/test_web_lines.py`（同下标映射 / 跳过不可播与越界 / limit）3 例通过；
- `test_offline_web_download` 20 例通过（`test_segment_workers_setting_is_applied_before_start` 仍是机器核数导致的既有失败）。

### 待接
- 前端还没用上 probe：批量下载的真实地址在服务端解析，客户端不知道，
  要显示「下载前总大小」得先逐集解析（成本接近下载本身）。下一步打算只对
  「当前正在播的这一集」做预估，显示在下载面板标题下。

## 2026-12-10（安卓端：周表导航点了没反应 + 收藏/记录卡顿，APK v1.0.56）

### ① 点「周表」没反应：函数根本不存在
控制台报 `schedule is not defined`。追查发现周表整段代码（`schedule / renderSchedule / loadSchedule /
scheduleDayBlock / isoWeekKey / WEEKDAY_NAMES` 等）在某次改统计页时被整块切掉了：
那次我用 `s[:start] + 新代码 + s[end:]` 替换区间，而周表块正好落在被替换的范围内。
`showPage('schedule')` 把 `page` 设成 schedule 后调 `render()`，`render()` 抛异常，
`syncNav()` 没执行 —— 表现就是"点了没反应、导航高亮也不动"。

修复：整段补回（含后来的「只看在追」「记住上次的周」「缓存上限 20 周」「有缓存时不弹错误」）。
以后改大段代码要先用函数名 `grep -c` 确认没误删邻居。

### ② 收藏 / 记录卡顿：两处该批量化的地方没做
用 500 部番 + 4000 条记录压测（`showPage` 计时）：

| 页面 | 改前 | 改后 |
|---|---|---|
| 记录 | **487 ms** | **27 ms** |
| 收藏（500 张卡） | 63 ms（+500 个封面请求） | **17 ms**（首屏 90 张） |
| 统计 | 25–37 ms | 不变（本来就够快） |
| 设置 | 36–42 ms | 不变 |

原因与改法：
- **记录页**：每条记录都 `animes().find(...)` 全表扫一遍（4000×500 = 200 万次比较），
  `eventEpisodeText` 里又扫一遍。改成先建 `Map(id → 番)` 并把它传进 `eventEpisodeText`；
  再加「显示更多」分批（60 条一批），避免一次插入几千个 DOM 节点。
- **收藏页**：一次画 500 张卡 = 3000+ 节点 + 500 个封面请求。改成首屏 90 张 +
  `IntersectionObserver` 哨兵滚到底自动补下一批；搜索时不分页（否则搜不到未加载的卡）。

### 验证（Playwright）
- 四个导航逐一点击：页面与高亮都正确切换，周表能渲染出 `.week-bar` 与 7 天分组；
- 记录页 200 条：首屏 60 条，点「显示更多」→ 120 条，按钮文案变「还剩 80 条」；
- 收藏页 500 部：首屏 90 张，滚到底变 180 张，无报错；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-10（清掉最后一条死样式，APK v1.0.55）

上一版漏了一处：暗色主题里 `[data-theme="dark"] .detail-cover` 和新版详情页无关了，
但仍和 `.anime .cover` 写在同一条选择器里，扫描时按精确选择器没匹配上。已移除。

### 校验
APK 内 `.play-fab / .detail-cover / .status-row / .bgm-link / .detail-summary / .hero-text / .hero-meta`
出现次数全部为 0；`.dt-hero / .dt-cover / .ep-grid / .quick` 均在。回归通过。

## 2026-12-10（层叠问题复查：⋯ 菜单矮窗口被裁 + 清理死样式，APK v1.0.54）

起因：修完「角标盖住 ⋯ 菜单」后，用户要求把同类问题全面查一遍。

### 查出并修掉
**① 电脑端 ⋯ 菜单在矮窗口被弹窗裁掉**
`max-height: min(360px, 55dvh)` 只是限制菜单自身，没考虑触发按钮离弹窗底边还有多少空间。
实测 600px 高的窗口里菜单底部 593 > 弹窗底 586，被 `dialog` 的 `overflow:hidden` 切掉 7px。
改成打开时测量上下可用空间：不够 220px 且上方更宽裕就加 `.opens-up` 往上弹，
同时把 `max-height` 收到可用高度（140–360px 之间），内容多时菜单内部滚动。

**② 手机端详情页改版留下的死样式**
`.detail-cover` / `.hero-text*` / `.status-row*` / `.bgm-link*` / `.detail-summary*` 共 14 条规则，
新详情页（`.dt-*` / `.ep-grid`）已不再引用，删掉以免以后改样式被旧规则干扰。

### 复查过、确认没问题的
- 手机：`#mobilePlayer` z=20 > `nav` z=15，播放时导航不会浮上来；`.tool-sheet` z=40、`#appToast` z=60 顺序正确；
- 电脑：`.collect-menu` z=90 实测压在集数格子之上；排序/筛选 `.sort-picker-menu` z=20 正常；
- 电脑：播放器超分覆盖层用了 `z-index: 2147483647`，但父级 `.pc-video-surface` 有 `isolation: isolate` + `z-index: 0`，
  最大层级被关在视频层里，顶栏/控制栏不受影响（这条是本项目里正确的示范写法）；
- 电脑：弹窗右上角关闭键用手动 `getBoundingClientRect` 跟随，滚动 200px 后实测偏移 0px，无漂移；
- 手机：全量扫了一遍 `!xxx?.prop` 形式的空值判断，除已修的 `handleBack` 外没有第二处。

### 遗留（低风险，未改）
- `.pc-tooltip` z=1 低于 `.pc-menu` z=10：tooltip 只在悬停控件时出现，与菜单不会同时出现在同一位置；
- `.toast-region` z=20 低于 `.collect-menu` z=90：两者位置一上一下，实际不会重叠；
- `details.js:1304` 的批注气泡按按钮位置估算，极端贴底时可能贴边，但有 12px 兜底。

## 2026-12-10（手机首页三个入口改成横向胶囊，APK v1.0.53）

用户选定「方案一·横向胶囊」：三个入口视觉重量一致、扫一眼就完事。

### 改动
- 去掉每个卡片的副标题（「手账离线媒体库」「按番名搜站点」「搜索并加入收藏」），
  文案缩成 `本机视频 / 找片源 / 找番`；
- 卡片从「竖排 图标在上」改成「横排 图标+文字居中」，高度 42px、圆角 12px、去掉阴影；
- 图标容器 34→18px、内部 svg 18→11px，三个入口同一尺寸。

### 验证（Playwright，360 / 390 两档宽度）
- 三个胶囊等宽（360 下 105px / 390 下 115px）、高 42px；
- 文案 `scrollWidth <= clientWidth`，最长「本机视频」也不截断；
- 截图确认：一行三胶囊、图标与文字垂直居中，与下方「在看」标题间距正常。

### 顺带
- 回归脚本里 `hasText: "规则找片源"` 改为 `"找片源"`（文案变了，选择器要跟着改）。

## 2026-12-10（电脑版：⋯ 菜单被集数角标盖住）

用户指出「单集右上角的下载角标会遮住三个点弹出的菜单」。

### 根因（层叠上下文，不是简单的 z-index 不够）
- `.progress-hero > :is(#progressCover, .progress-hero-info)` 给信息区设了 `z-index: 1`，
  于是 info 形成**独立层叠上下文**，里面的 `.modern-detail-menu-body`（z-index 5）只在其中生效；
- 下方 `.detail-panel` 是 static、z auto，但集数角标 `.episode-cell-badge` 是 `z-index: 1`，
  与 info 的 1 打平 → 同层比 DOM 顺序，`.detail-panel` 更靠后，角标就画在菜单上面。
- 窄窗口（≈1024）最明显，宽窗口菜单位置错开所以看不出来。

### 改法
把原来那条 `:is()` 拆成两条独立规则：
```css
.progress-hero > #progressCover { position: relative; z-index: 1; }
.progress-hero > .progress-hero-info { position: relative; z-index: 3; }
```
菜单自身 z-index 5 → 20（同一上下文内更保险）。

**踩坑提醒**：不要在 `:is()` 里放 ID 选择器——`:is()` 会把整套选择器抬到 ID 优先级（1,1,0），
后面再写 `.progress-hero > .progress-hero-info { z-index: 3 }`（0,2,0）压不住，
第一次改就是这样失效的，必须拆开写。

### 验证（Playwright，1024 / 1150 / 1440 三档宽度）
- 给全部集数格子加上 `downloaded` 角标后打开 ⋯：角标全部退到菜单下方；
- 1024 截图确认：05/06 的绿色角标被白色菜单完全遮住，菜单完整可读。

## 2026-12-10（手机详情页按返回键没反应，APK v1.0.52）

### 现象
进详情页后按手机返回键没有反应，页面停在原地。

### 根因（很隐蔽的一个空判断）
```js
if(!document.querySelector('#filterSheet')?.hidden){ closeFilterSheet(); return true; }
```
筛选/排序/状态弹层**只在首页渲染**，进详情页时 `app.innerHTML` 被整体替换，
这些节点就不在 DOM 里了。此时 `querySelector` 返回 `null`，`null?.hidden` 是 `undefined`，
取反成 `true` → 每次返回都走进「关闭筛选弹层」分支，直接 `return true`，
原生收到 true 便不再做任何事。

`#statusSheet` 恰好一直在 DOM 里（隐藏），所以只有筛/排两个会命中；三个弹层里坏掉两个。

### 修法
抽出存在性判断，先确认元素在、再判断 hidden：
```js
const sheetOpen = sel => { const n = document.querySelector(sel); return Boolean(n) && n.hidden === false; };
```

### 验证（Playwright）
- 详情页按返回 → 回到收藏列表（原来纹丝不动）；
- 打开筛选弹层后按返回 → 先关弹层，仍停在列表（两级返回正确）；
- 无 JS 报错，播放器/规则回归通过。

## 2026-12-09（统计柱图底部被日期挤掉 + 页面底部被导航遮挡，APK v1.0.51）

用户看出根因：日期压在柱子底部。

### 原因
柱子是**像素定高**（最大 100px），而一列里还要放「数值(11px) + 间距 + 柱子 + 日期(14px)」，
加起来超过 `.chart` 的固定高度。列用 `justify-content: flex-end`，溢出的部分就往下跑，
正好压住日期标签——看起来像柱子被日期盖住了。

### 改法
- `.chart` 高度 132 → 150px，给标签留出空间；
- `.bar-stack` 加 `min-height: 0`，允许它正确压缩而不是把内容顶出去；
- 日期标签定高 `flex: 0 0 14px`（行高同步），四段高度可预测；
- 柱高上限 104 → 100px，留出余量。

### 顺带修的另一个遮挡
底部导航是 `position: fixed`，长页面滚动到底时最后一张卡会被压在导航下面。
`main` 的底部内边距从 6px 改成 `calc(env(safe-area-inset-bottom) + 92px)`，
现在滚到底能看到完整内容（也兼顾了刘海屏的安全区）。

### 验证（Playwright）
- 逐列测量「柱子底边 − 日期顶边」= **−4px**（即始终留 4px 间隙），不再重叠；
- 截图确认 14 根柱子底部同一条基线、日期整齐、最后一张卡不被导航压住。

## 2026-12-09（详情页改版：左封面右信息 + 状态胶囊 + 数字格子，APK v1.0.50）

按用户选定的样例三 + 封面右上角跳转箭头实现。

### 结构
- `‹ 收藏` 收成细行；封面 112×150 左置，**右上角圆形 ↗** 直跳 Bangumi（正文不再有文字链接）；
- 右侧：标题 / `★评分 · 首播` / 大号进度数字 + `/ N 集已看` / 细进度线 / `状态胶囊 ⌄` + `播放`；
- 简介保留 3 行折叠；分集按 `本篇 / OP / ED` 分组**全部展开**，6 列；
- 每格只写数字（去掉「本篇 25」「OP 01」前缀，前导零也去掉），组标题右侧显示 `已看 x / y`；
- 移除右下角悬浮播放键（与新播放按钮重复，且会压住分集）。

### 交互修复
- 点格子后顶部进度原先不动（只更新了组计数）→ `updateEpisodeButtons()` 现在同步更新
  大数字、`/ N 集已看` 与进度条宽度；
- 状态胶囊只传 anime id 再查库（番名带引号时不会拼坏 HTML）。

### 验证（Playwright）
- 12 集番：1–12 数字格子、已看 0/12、点一格 → 进度 0→1、条宽 7%；
- 造 12 本篇 + OP2 + ED1 的番：三组分别 1–12 / 1–2 / 1，组计数各自正确；
- 封面箭头存在、悬浮 FAB 已消失；回归测试（`.play-fab` 改为 `.dt-play`）通过。

## 2026-12-09（统计柱状图修正 + 日/周/月切换，APK v1.0.49）

用户反馈柱状图看着像有 bug，且想像电脑版那样能看周/月。

### 图表 bug 的真实原因
`.bar-value` 是 flex 列的第一个子项、`.bar-track` 用 `flex:1` 撑开，
于是**数字被钉在列的最顶端**，跟柱子的实际高度没关系 —— 看着就是「数字飘在空中、柱子各长各的」。
另外 0 值柱子按 `min-height:2px` 画了一条横线，像渲染残留。

### 改法
- 柱高改成**按像素算**（`104px` 基准），结构换成 `.bar-stack`（底部对齐的列）：
  数字紧贴柱顶，`0` 值干脆不画柱。
- 柱宽加 `max-width: 34px`：周/月视图只有 3–5 根柱子时不会胖成一块。
- 周/月视图自动去掉前面连续的空桶（只保留第一个非空前的一格），避免「10 根空柱」。

### 新增日/周/月切换（对齐电脑版）
- 顶部 `日 / 周 / 月` 分段：日 = 近 14 天、周 = 近 12 周、月 = 近 12 个月；
- 图表标题与副标题随之变化（近 14 天 / 近 12 周 / 近 12 个月）；
- 选择存 `mobile-player:stats-period`，下次进来保持。

### 验证（Playwright）
- 日视图 14 根：数值 4/1/2/0…，柱高 104/26/52/0px 与数值严格成比例，0 值无柱；
- 周视图 12 → 去空桶后 6 根（14/18/13/15/8），标签为周一日期；
- 月视图 12 → 3 根（49/19），柱宽受 34px 限制；
- 切换立即生效并持久化；无 JS 报错。

## 2026-12-09（周表收尾修补：单例化周表服务、离线不弹错、记住上次的周、缓存上限，APK v1.0.48）

用户让复查这一轮更新有没有漏的，查出并修了四处：

1. **电脑端每次请求都新建 `AnimeScheduleService`** → 各起一套缓存与刷新线程，手机连点几下会打架。
   改成模块级单例 `_AS_SERVICE` + `_AS_CALENDAR`。
2. **离线打开周表会顶一条红色错误**（明明有缓存）。改为只在没有缓存时才显示错误。
3. **改收藏状态的 JS 超时 9 秒**，而电脑可能要顺带去 Bangumi 取条目（原生超时 25 秒）→
   会出现「PC 其实成功了、手机却提示失败并排队」。JS 超时提到 20 秒。
4. 周表没记住用户翻到的周（下次进来跳回本周）→ 存 `mobile-player:schedule-week`；
   缓存也没上限 → 超过 20 周时按 `at` 删最旧的。

### 验证
- 回归 `verify_mobile_player.js` 通过；APK 内确认含上述四处改动。

### 仍未做（等确认）
- 整季 13 周预取：会触发 13 次上游刷新，有被 AnimeSchedule 限流的风险，暂只预取下一周。
- 集数（第几集）未显示：`release` 是首播日期，逐周推算易错。

## 2026-12-09（手机版新增「周表」：电脑算、手机缓存整季，APK v1.0.47）

### 方案（按讨论定的）
电脑算好一周 → 手机拉精简版 → 每周单独缓存 → 断网也能看。

### 电脑端
- 新增 `desktop.schedule_week(week)`：取 `ASCalendar.get()` 后**过一遍 `attach_collection`**，
  把「这条番在不在我的收藏」贴到每条上；再精简成 `{day,date,items:[{t,title,bgm,mine,delayed}]}`
  （丢掉了简介/标签/评分等富文本）。
- 局域网端口 43128 新增 `GET /<token>/api/schedule?week=YYYY-Www`（`mobile_gallery` 注入
  `schedule_week` provider）。
- 实测：同一周原始文档 216 KB → 精简 **12.8 KB**（128 条，其中 32 条在收藏里）。

### 手机端
- 原生新增 `pcGet(id, apiPath)`：和 `pcPost` 同一套限制（地址由配对信息拼、只允许 `api/`、校验 host:port）。
- 底部导航加第 4 项「周表」（收藏 / **周表** / 记录 / 统计 / 设置）。
- 页面：周切换条（‹ 2026 第 50 周 ›）、`全部新番 / 只看在追` 切换、按天分组、今天高亮、
  每条显示「时间 + 番名 + 在追徽章」，延期番标「延期」。
- 缓存：`mobile-player:schedule:<week>`，头部显示「数据截至 12-09 20:03」，超过 7 天提示连电脑刷新；
  打开时顺手预取下一周。

### 验证（Playwright）
- 导航 5 项；周表页 7 天分组（11/11/14/9/22/31/30 条），今天=周三高亮；
- 在追 32 条带徽章；切「只看在追」后 128 → 32 条且全部带徽章；
- 切下一周会重新拉取；缓存键出现 2 个；无 JS 报错。

### 说明
- 集数（第几集）没有放进手机版：原文档里 `release` 是「这一集的首播日期」，
  逐周推算容易算错，宁可先不显示，等确认口径再加。

## 2026-12-09（手机改收藏改走电脑：写库+排队回写 Kazumi，离线补发，APK v1.0.46）

### 背景（上一条记忆里发现的真问题）
电脑端每次启动都会 `SYNC.start_background()` → `import_kazumi()`，用 Kazumi 的收藏列表
**整表覆盖** `collection_type`，只有 `kazumi_outbox` 里排队中的 id 在「加入时间」上特殊处理。
所以手机只改本地会出两种事故：
1. 改的状态被改回去；
2. 手机「找番」新加的番被 `UPDATE anime SET active = 0` 抹掉。

### 改法
- **电脑（局域网端口 43128）**新增 `POST /<token>/api/collection-status`：
  只收 `application/json`、只允许局域网/Tailscale（`client_may_act`），转给
  `desktop.set_collection_status()` —— 内部走 `change_collection_status` / `save_collection`，
  这两条本来就会写 `kazumi_outbox`，等于「和电脑上点换收藏夹同一条路」；
  本机没有这条番时先去 Bangumi 取条目再入库（顺带解决「找番」在电脑上不存在的问题）。
- **手机原生**新增 `pcPost(id, apiPath, body)`：地址由本地保存的配对信息拼出来，
  JS 只能传 `api/...` 路径，且再校验 host:port 与配对的电脑一致 —— 规则页拿不到内网能力。
  为此把原来的 `httpPostJson` 拆成「域名校验 + `httpPostRaw`」两层；电脑写收藏可能顺带取 BGM，超时给到 25s。
- **手机端**：`applyAnimeStatus` 本地先落地（界面立刻变），随后异步 `POST api/collection-status`；
  成功 → toast「已同步到电脑：看过」；失败 → 写 `mobile-player:pending-status` 队列 + toast
  「已保存在手机：X，连上电脑后自动同步」。启动 1.2s 后与打开「找番」页时各补发一次，
  成功补发会提示「已补同步 N 条收藏状态到电脑」。

### 测试
- 接口实测（43128）：非 JSON → 415；`status=9` → 400；同状态请求 → `ok:true` 返回番剧；
- 前端三条路径（Playwright + 预览桩）：成功 / 失败入队 / 队列补发，toast 与队列状态均正确；
- `tests/test_cloud_state.py`：**同步字段加 summary/air_date/bgm_score/episode_count 后契约变了**，
  两个用例按新契约更新（并把 seed 里 `'一段很长的简介' * 50` 这句写进 SQL 的错误改成参数绑定，
  之前它被 SQLite 求值成 `0`）。

### 已知未修
- `test_hardening` 并发写、`test_offline_web_download` 分片并发（期望 7 实际 6）两条失败与本轮无关；
  前者是记忆里的 K1（sqlite 并发），后者依赖机器核数。

## 2026-12-09（手机版新增「统计」页，底部导航第四项，APK v1.0.45）

### 页面（纯前端，数据全部来自 events）
- **三个概览**：累计集数 / 近 30 天 / 连续天数（今天没看不算断签，从昨天起算）；
- **近 14 天柱状图**：每天看的集数，今天高亮；14 根柱子的日期标签隔一个显示，避免糊成一片；
- **收藏分布**：在看/想看/搁置/看过/抛弃 的条数与占比；
- **观看时段**：凌晨/上午/下午/晚上 四段（按记录开始时间）；
- **看得最多**：按集数前 5 部。
- 无数据时给空态提示，不显示空图表。

### 导航
- 底部导航改为 收藏 / 记录 / **统计** / 设置（4 项，flex 均分）；
- `render()` 增加 `page==='stats'` 分支；回归测试里的导航断言同步更新。

### 验证（Playwright）
- 导航 = [home, records, stats, settings]；
- 概览 `68 / 68 / 3`（演示数据 30 天、每 7 天跳过一天，连续 3 天符合构造）；
- 柱状 14 根、今天 12/9 高亮；分布 4/2/0/1/0；时段 0/0/1/67；Top4 与数据一致；
- 截图确认：日期标签不重叠、时段标签不换行、卡片间距统一；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-09（详情页加「在 Bangumi 查看详情与评论」，APK v1.0.44）

用户确认需要，且不担心被墙——外链交给系统浏览器，用户自己开梯子。

### 实现
- 详情页收藏状态下方加一个弱化样式的外链按钮（紫字 + 外链箭头 + 浅底 pill）；
- `openBgmPage(id)` 拼 `https://bgm.tv/subject/{id}` 走 `AndroidPlayer.external()`（ACTION_VIEW 交给系统浏览器），
  无原生桥时退回 `window.open`；id 非正整数时提示「这条番没有 Bangumi 编号」。
- 番剧主键就是 Bangumi 编号（此前用 image_url 里的 `/237/`、`/707667/` 验证过），所以不需要额外映射表。

### 验证（Playwright）
- 详情页出现该链接，点击后捕获到的 URL 为 `https://bgm.tv/subject/9001`；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-09（手机版：记录编辑 + 收藏页筛选，APK v1.0.43）

### 记录编辑
- 记录卡片右上角出现「编辑」（只对有正文的记录显示，观看记录没有正文不显示）；
- 点开进入「编辑记录」页，内容预填、光标在末尾；保存时**保留 `record_uid` 与 `created_at`**，
  只把 `updated_at` 推新 → 电脑端合并时同一条记录取较新版本，不会变成两条。
- 修了两个坑：
  1. 保存后直接跳转会触发 `mayLeave()` 的「尚未保存」确认框 → 先清空输入框再跳；
  2. 不要给老记录补造 `record_uid`，否则和电脑端那条对不上会被当成两条。

### 收藏页筛选
- 工具栏新增漏斗按钮（顺序：筛选 / 排序 / 搜索 / 布局三档）；
- 底部弹层两组 chips：**首播年份**（全部 + 数据里出现的年份 + 未知年份）、
  **Bangumi 评分**（全部 / 8 分以上 / 7–8 分 / 7 分以下 / 暂无评分），另有「清除全部筛选」；
- 条件存 `localStorage['mobile-player:collection-filter']`，漏斗按钮在有筛选时高亮；
- 筛到空时提示「没有符合筛选的番剧」并给一键清除。

### 验证（Playwright）
- 筛选：选 2023 → 只剩 2 部；再叠 8 分以上 → 只剩「葬送的芙莉莲」；
- 记录编辑：预填原文、保存后列表显示新内容、`record_uid` 不变、`updated_at` 变化、回到记录页无弹窗；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-09（详情页补简介/首播/评分：字段原来根本没同步，APK v1.0.42）

用户质疑「summary 字段早已同步下来」这句——**是我说错了**。查证：
`CLOUD_ANIME_FIELDS` 里只有 14 个字段，`summary` / `air_date` / `bgm_score` / `episode_count`
**都不在其中**，所以手机端这些列一直是空的，详情页才只剩封面、标题和分集。

### 改动
- `database.py`：`CLOUD_ANIME_FIELDS` 增补 `summary`、`air_date`、`bgm_score`、`episode_count`
  （535 条番剧简介合计约 150 KB，换来手机端离线可看简介；导出体积 1048 KB）；
- 手机端 `detail()`：元信息改为 `已看/总集数 · 首播 · ★评分`（评分取 `bgm_score`，回退 `bgm_rating`）；
  新增简介卡片，默认 3 行截断，超过 90 字显示「展开全部/收起」。

### 验证
- 导出校验：535 行中 518 行带简介，样例「CLANNAD」简介 210 字、首播 2007-10-04、评分 8.4、集数 23；
- 手机端（Playwright）：详情页显示 `0 / 12 集 · 2023-09-29 · ★ 8.6`、简介 3 行（高 64px）、
  点「展开全部」变 107px 且按钮变「收起」；无 JS 报错。

### 注意
电脑端已重启（导出字段变了）；手机要同步一次（或等自动同步）之后，旧番才有简介，
新加入的番（找番）本来就在本地写了这些字段。

## 2026-12-09（手机版「找番」+ 改收藏状态：直连 Bangumi，与 Kazumi 同路线，APK v1.0.41）

用户确认：实现「收藏状态修改」和「搜索加入收藏」，删除记录不做；路线选 Kazumi 那条（手机直连 BGM）。

### 原生
- `MobilePlayerHost` 新增 `httpPostJson()`（POST + JSON，UA 固定为 `AnimeHandbook/1.0 (Android)`，
  Bangumi 要求能识别应用；仍保留「不许访问内网/IP」的校验）与桥接方法 `bgmPost(id, path, body)`。

### 页面
- 新增全屏子页 `#findPage`（返回箭头 + 搜索框 + 搜索按钮 + 结果列表），
  入口是收藏页第三个快捷卡「找番」；`handleBack` 优先关状态弹层 → 关找番页。
- 结果行：封面 48×64 + 中文名 + 「日期 · ★评分 · N 集」+ 右侧按钮；
  已收藏的显示状态文字（在看/想看…），未收藏的显示「加入」。

### 交互
- 点「加入」→ 底部弹层选 5 种状态（标题显示番名）→ 写本地行（id = bgm 编号）→ toast → 结果行变状态标签。
- 详情页封面下方新增 5 个状态 chip，当前状态高亮，点击即改并 `detail()` 重渲染。
- toast 区分「已加入」/「已改为」。

### 关键取舍
- 只写本地、靠现有坚果云同步推到电脑（与用户选择的路线一致）。
- **已知风险**：电脑端 `kazumi_writeback.py` 会用 Kazumi 的库回写 `collection_type`，
  若只在手机改、Kazumi 那边没变，电脑下次扫描可能把它改回去。要不要补「连上电脑时补发
  /api/collection-status」由用户决定。

### 验证（Playwright）
- 收藏页三个快捷入口，第三张为「找番」；
- 搜索「芙莉莲」返回 2 条（stub 数据），点「加入」→ 选「在看」→ 该番进入 `tables().anime`、状态 1、行内显示「在看」；
- 详情页 chips：在看 → 点「搁置」→ 状态变 3、`updated_at` 刷新、高亮迁移；
- 回归 `verify_mobile_player.js` 通过。

## 2026-12-09（底部导航去掉「规则」，规则页降级为收藏页的二级页，APK v1.0.40）

### 用户反馈
导航栏「规则」进去后出不来——因为规则页是 `position:fixed; z-index:20` 的全屏层，
底部导航 z-index 15 被盖住，点不到。加上同一功能在收藏页有「规则找片源」入口，属于重复入口。

### 改动
- 删掉 `nav` 里的「规则」按钮，导航只剩 **收藏 / 记录 / 设置**（flex:1，自动均分）；
- `openRulesPage()` 不再 `syncNav('rules')`，改为保持当前页高亮——规则页是二级页，不是一级 tab；
- 关闭规则页仍走 `HandbookRules.close()` → `HandbookMobile.syncNav()`，回到收藏且高亮正确。

### 验证（Playwright）
- 导航项 = `["home","records","settings"]`，三项均分、收藏高亮；
- 从「规则找片源」进入 → 规则页打开、导航仍高亮收藏；
- 点返回箭头 → 规则页关闭、收藏页可见、高亮不变；
- 回归测试 `verify_mobile_player.js` 原用导航「规则」进入，已改为点收藏页的「规则找片源」，
  并新增断言「底部导航应只有三项」。

## 2026-12-09（收藏页工具栏：排序 / 搜索 / 布局，参考 Kazumi，APK v1.0.39）

用户希望把原来「N 部」那一行做成 Kazumi 那样的工具条：排序、搜索、卡片布局。

### 改动
- 区块头右侧改为 `.list-tools`：排序（≡）→ 搜索（🔍）→ 布局三档（大/小/列表）；
- **排序**：点开底部弹层（遮罩 + 卡片），6 个排序方式按 3 列排、下方升序/降序，
  选中项高亮；选完立刻重排并 toast，写入 `mobile-player:collection-sort`；
- **搜索**：点搜索按钮展开输入框，输入即过滤；只在网格上切 `hidden`，不整页重渲染（保输入焦点）；
  无结果时显示「没有匹配的番剧」；再点按钮收起并清空。

### 踩到的坑
`.anime{display:block}` 把 `hidden` 属性覆盖了：过滤断言（DOM 属性）通过，但卡片仍然显示。
补 `.grid .anime[hidden]{display:none!important}` 后，用 `getComputedStyle` 复验才真的消失。

### 验证（Playwright）
- 工具条顺序 sort/search + 3 个布局按钮；
- 排序弹层 6 项 + 2 方向，选「评分」后顺序变为 迷宫饭 / 药屋少女 / 孤独摇滚 / 葬送的芙莉莲；
- 搜索「迷宫」只剩 1 张卡；搜「不存在的番」只剩空态提示，卡片 0 张；
- 无 JS 报错。

## 2026-12-09（手机设置新增「收藏夹排序方式」，APK v1.0.38）

### 需求
手机设置里加「收藏夹排序方式」，选项与电脑版一致，选完立即生效、重开保持。

### 实现
- 设置页新增「收藏夹」分组（ICON.film），两行：
  - 排序方式：名称 / 评分 / 热度 / 首播 / 加入时间 / 自定义
  - 排序方向：升序 / 降序
- 选择存 `localStorage['mobile-player:collection-sort'] = {mode,direction}`；
- `collectionComparator()` 改为「手机偏好优先，没选过才用电脑端按分类的排序」；
- 说明里写清楚：「自定义」沿用电脑端拖好的顺序（`custom_sort_order`）；
  这里选过之后手机不再跟随电脑端按分类的排序。

### 与电脑版的差异（有意）
电脑版还有「最新一集」，按最近一集正片的播出时间排。手机同步下来的分集是紧凑三元组
`[key, label, type]`，不含播出时间，硬做会用错数据，所以这一档先不提供。

### 验证（Playwright）
- 设置页出现「收藏夹」分组，6 个选项、方向默认升序；
- 改选项写入 localStorage；返回收藏页顺序随之变化；
- 注入排名数据验证：名称序 / 评分升序 / 评分降序三种结果各不相同且方向正确；
- 刷新页面后顺序保持；无 JS 报错。

## 2026-12-09（收藏页右上角：去掉重复的「N 部」，换成卡片布局切换，APK v1.0.37）

用户指出「32 部」和下面的「在看 32」信息重复，希望这里放功能按钮：能切换卡片大小/形式。

### 改动
- 区块头 `.section-title` 右侧的 `<span>N 部</span>` 删除；
- 换成三档布局切换（沿用列表页的分段控件风格，`aria-pressed` 标当前档）：
  - **大卡片**（默认，2 列，和原来一致）
  - **小卡片**（3 列，标题一行，隐藏集数说明）
  - **列表**（左 62px 封面 + 右标题/进度，一屏能扫更多）
- 选择存 `localStorage['mobile-player:layout']`，下次打开保持；
- 图标用内联 SVG，与现有 ICON 一致，不引外部依赖。

### 验证（Playwright，390px）
- 区块头只剩「在看」，右侧三个按钮；
- 依次切换：`grid layout-large` / `grid layout-small` / `grid layout-list`，`aria-pressed` 跟随；
- 三种布局截图确认：三列不挤、列表行距正常、大卡片与改动前一致；
- 无 JS 报错。

## 2026-12-09（手机规则仓库只列维护中的规则，改由电脑代理取，APK v1.0.36）

用户反馈：手机「规则仓库」把已废弃的规则也列出来了，电脑版只显示仓库里登记过的那批；
截图里还有 `Failed to connect to raw.githubusercontent.com/0.0.0.0:443`。

### 原因
手机端直接列 `api.github.com/.../contents/` 目录 → 目录里 94 个文件全出来（1ANI、233dm…都早已废弃），
安装又走 `download_url`（raw.githubusercontent.com），国内常被解析到 0.0.0.0，必然失败。

### 改法：电脑代理，只给 index.json 里登记的那批
- 电脑端新增（走 api.github.com，电脑这边能连）：
  - `GET /<口令>/api/rules/index` → 读仓库 `index.json`，返回 [{name, version, updated}]（缓存 30 分钟）；
  - `GET /<口令>/api/rules/raw?name=X` → 取单条规则原文（base64 解码后回传，缓存 30 分钟）；
  - 名字做白名单校验（长度 ≤ 64、不许路径分隔符），避免被当成任意文件读取。
- 手机端 `rules.js`：`pcBase()` 取已保存的电脑地址，有电脑就优先用它；没有才退回 GitHub 目录。
  缓存里记 `source`，来源变了自动重读，避免旧的 GitHub 列表（含废弃规则）残留。
- 列表副标题从「1 KB」改成「版本 1.6」这类真实信息。

### 验证
- 真实接口：索引返回 **12 条**（7sefun / AGE / bnl / dalvdm / DM84 …），1ANI、233dm、295yhw、9ciyuan 均不出现；
- 单条：`api/rules/raw?name=AGE` 返回完整规则 JSON；
- 预览（桩数据）：列表只显示 2 条、副标题「版本 1.6 / 2.0」、状态提示「来自电脑，只含仍在维护的」；
  点安装能取到规则并走校验（fixture 字段不全被拒，属测试数据问题）；
- 无 JS 报错。

## 2026-12-09（安卓：本机视频补删除入口，顺带修好 WebView 确认框从未生效，APK v1.0.35）

用户反馈：本机视频列表没有删除入口。

### 1) 删除（本次要求）
- 扫描结果给每个文件补 `source`（saf / download / pc）和 `target`（文档 URI 或绝对路径）；
- 新增 `AndroidPlayer.deleteLocalMedia(source, target)`：SAF 走 `DocumentsContract.deleteDocument`，
  私有目录走递归删除（HLS 下载是一个目录）；
- 页面头部加「管理」，进入后每集一行「集号 + 删除」，每部番加「删除这一部（N 集）」；
- 删除流程：`confirm` → 原生删除 → toast「已删除 / N 个文件没删掉」→ 重新 `scanMedia()` 刷新。

### 2) 顺带发现的真问题：确认框从来没生效
`MobilePlayerHost` 继承 `WebChromeClient` 却没实现 `onJsConfirm`，
WebView 里 `confirm()` 直接返回 false —— 也就是说「清除播放进度」「清除视频线路」
「记录未保存是否离开」「配置未保存是否离开」这四处在安卓上一直是**点了没反应**。
补上 `onJsConfirm` / `onJsAlert`（AlertDialog，确定/取消）。

### 3) 电脑视频库：看不到「已下载」，容易重复下
- `PcVideosActivity` 加 `downloadedNames()`（读私有目录文件名）；
- 页面渲染按钮前先取名单，已下载的显示灰底「已下载」并禁用；下载成功即时标灰；
- 头部加「刷新」，重新拉列表并同步名单。

### 4) 踩坑记录
- 单集删除误删整部：两类按钮都带 `data-del-folder`，绑定用了属性选择器 → 改成 `.offline-folder-delete`；
- 「已下载」不生效：`loadSavedNames()` 写在渲染循环之后 → 移到循环之前；
- 预览测试数据 target 冲突（不同番同名集共用一个路径），导致看起来像删多了 → 测试数据加番剧前缀。

### 验证
- 管理态：3 部 6 集 → 单集删除后 5 集（toast「已删除」）；整部删除后该卡片消失，剩 2 部；
- 弹窗文案正确：「删除「第 1 集」？」「删除这一部的 2 集？」；
- 电脑视频库：标记已下载后按钮禁用并显示「已下载」，刷新按钮存在；
- APK v1.0.35 校验：dex 含 deleteLocalMedia / onJsConfirm / downloadedNames，assets 含管理态样式。

## 2026-12-08（看番记录里贴不进去：内联编辑框是动态创建、没绑粘贴）

用户实测：快捷键召唤的记录面板能贴图，看番记录页贴不进去。

### 原因
时间线里每条记录的「编辑」会**动态创建**一个 `.inline-event-editor`（含新 textarea 和插入图片按钮），
代码只绑了 `bindRecordImageInput(...)`，**没有绑 `bindRecordImagePaste(...)`**；
而快捷键面板用的是页面里那个静态 `#noteContent`，早就绑好了。所以两个入口表现不一致。

### 改法
- 时间线内联编辑框补 `bindRecordImagePaste(textarea, ...)`，成功后 `fitRecordEditor` 自适应高度；
- 番剧评论框 `#animeCommentContent` 一并补上（评论正文本来就支持 `recordImageMatches` 渲染图片，
  但之前既没绑粘贴也没有插入按钮，等于图片功能对它是关闭的）。

### 验证（Playwright）
- 切到「看番记录」→ 点某条记录的「编辑」→ 在编辑框里粘贴 PNG：
  插入成功 `![粘贴图片-...](/api/record-images/record-...png)`（修复前无任何反应）；
- 番剧评论框粘贴同样成功；
- 无 JS 报错。

## 2026-12-08（同类排查：记录「关联番剧」的四处残留读取全部收口）

上一轮只修了「插入图片」。这次把同类问题一起查了——凡是 `$("#noteAnime").value`
在动作发生时才读的地方，都可能把草稿/上次残留的值当成这条记录的关联。

### 修掉的四处
| 位置 | 症状 | 现在 |
|---|---|---|
| 插入图片 | 打开上一篇番剧的图片库 | `currentNoteAnime()` |
| 保存 `anime_id` | 「其他记录」被存到某部番下面 | 同上 |
| `raw_directives` 番剧名 | 记录正文里多出 `▶ 番剧：xxx` | `currentNoteAnimeRecord()` |
| 分享标题 | 分享文本自动加 `《某番》` | 同上 |

统一判定：`noteAnimeExplicit`（只在本次记录里手动改过下拉才为真），
`openQuickRecord()` 每次打开重置；`saveNoteDraft()` 也只记录显式关联，
草稿不再把残留番剧传给下一条记录。

### 顺手修的界面不一致
取消后重开面板，下拉框还显示上次那部番（实际保存却不关联）——现在打开时就清空，
做到「看到的 = 会存下的」。

### 查过但没问题的
- 番剧评论框：`renderDetail` 每次都 `value=""` + 隐藏，切换番剧不会串；
- 番剧图片选择器：每次打开 `choices.replaceChildren()` + 新建 selection；
- 搜索框、媒体库设置：都按打开重置或读后端最新值。

### 有意保留的
主题（`state.noteThemes`）仍沿用上次选择——它不是关联错误，是「上次用什么主题」的偏好；
如果你希望新记录一律回到「其他」，说一声。

### 验证（Playwright，拦截 /api/notes 看真实请求体）
- 残留值不选：`anime_id = null`、正文无 `▶ 番剧`；
- 手动选择：`anime_id = 679496`、分享标题带《番名》；
- 插入图片：残留值不打开图片库，手动选择才打开；
- 粘贴三种来源回归通过，无 JS 报错。

## 2026-12-08（插入图片错误关联到上一篇番剧：只在本次手动选择时才算关联）

用户反馈：写一条「其他记录」，点「插入图片」却打开了大理寺日志的图片库。

### 原因
`bindRecordImageInput(..., () => $("#noteAnime").value)` 直接读下拉框。
这个值会被 `restoreNoteDraft()` 从草稿里恢复，也会在面板关掉后留在 DOM 里，
所以上一条记录选过的番剧会「粘」到下一条记录上——插入图片就去找那部番的图片库。

### 改法
新增 `noteAnimeExplicit`：只有用户在**本次记录里手动改过下拉框**才置真，
`openQuickRecord()` 每次打开都重置为假。图片按钮的取值改为
`(newRecordDefaultsToOther() || !noteAnimeExplicit) ? null : 下拉值`。
没有关联时走普通文件选择器，不再打开番剧图片库。

### 验证（Playwright）
- 下拉里残留一个番剧但不触发 change → 点插入图片：**不打开**番剧图片库（修复前会打开）；
- 手动选择该番剧（触发 change）→ 点插入图片：正常打开该番的图片库；
- 无 JS 报错。

## 2026-12-08（QQ 截图粘贴：支持 file:// 路径，认不出时不再静默）

用户反馈「不弹任何提醒，就是贴不进去」。原来 `clipboardImageFiles` 返回空就静默 `return`，
用户只能看到「Ctrl+V 没反应」；而 QQ 截图的剪贴板常只给 `text/html` + `<img src="file:///C:/...">`，
浏览器读不了 file://，所以两条路都断了。

### 补的三件事
1. **诊断提示**：剪贴板看着是图片（types 含 image/Files 或 html 里有 `<img>`）却认不出来时，
   弹出一条带内容的提示：`没认出剪贴板里的图片（类型 [...]，条目 [...], 文件 N 个）`。
   纯文字粘贴不受影响，也不会被 preventDefault 拦掉。
2. **file:// 路径导入**：新增 `POST /api/record-images/from-path`（只收绝对路径 + 图片扩展名，
   存在且 ≤ 8MB），前端从 `text/html` 里解析出路径交给它读，绕开浏览器的 file:// 限制。
3. **统一入口** `handlePasteImages()`：文件对象 → data URI → 本地路径依次尝试，
   记录框、面板空白处、页面其它位置三处监听都走它。

### 验证（Playwright）
- 文件式 / text·html data URI / file:// 路径三种来源均插入成功；
- file:// 用例：`![qq_path_test.png](/api/record-images/record-...png)`；
- 焦点在 body 上粘贴同样能进正文框。

## 2026-12-08（整季下载把机器打满导致页面卡死：加并发闸门）

用户反馈「所有操作卡顿，进首页卡很久」。实测：`/api/bootstrap` 45 秒超时、进程 CPU 103%、
线程 91 个；py-spy 看到 44 个 `WebTask._download_segments` 分片线程，`media/_incoming`
下同时存在 `.web-52` ~ `.web-63` 共 14 个未完成任务（各几百个分片）。

### 根因
`web_download.start()` 每来一个任务就立刻起线程，每个任务再开 `_SEGMENT_WORKERS`（上限 10）
个分片线程，**没有全局上限**。一次「下载整季」就是十几个任务 × 10 线程：CPU 打满、
GIL 争抢让 HTTP 线程饿死，页面连首屏接口都拿不到。

### 改法
- `MAX_RUNNING_TASKS = 2` + `BoundedSemaphore`：任务线程先排队（状态保持 `queued`），
  拿到名额才置 `running`；结束/异常/取消都在 finally 归还名额。
- 单任务分片线程上限 10 → 6：两个任务同时跑也只有 12 个下载线程。
- 新增 `tests/test_web_download_concurrency.py`：5 个任务同时 start，实测峰值并发 ≤ 2。

### 验证
重启后：`/api/bootstrap` 0.21s、CPU 0%、线程 16、内存 62MB（此前 45s 超时 / 103% / 91 线程）。

### 遗留
`media/_incoming` 里被杀掉的任务留下 2072 个临时分片 / 1.32 GB，可清理（不影响已完成的下载）。

## 2026-12-08（记录框 Ctrl+V 贴图：补三种剪贴板形态 + 一个手动按钮）

用户反馈「剪贴板里的图片还是没办法 Ctrl+V 进记录框」。查下来绑定本身是好的
（合成 paste 事件能上传并插入 `![...](...)`），问题在真实剪贴板的内容形态：

| 剪贴板给的东西 | 之前 | 现在 |
|---|---|---|
| `DataTransferItem` 里的 PNG 文件 | 能用 | 能用 |
| 只有 `text/html`，内含 `<img src="data:image/png;base64,...">`（微信、部分网页） | **静默失败** | 解析出来转成 File 再上传 |
| BMP（部分截图工具/旧剪贴板） | 提示不支持 | 用 canvas 转 PNG |
| 焦点在面板空白处（没点进输入框） | 完全没反应 | 面板级 paste 转交给正文框 |

另外加了一个「粘贴图片」按钮（`navigator.clipboard.read()`），Ctrl+V 被输入法或浏览器
吞掉时的退路；读不到会给明确提示而不是没反应。

### 验证（Playwright 合成事件 + 真实剪贴板写入）
- 文件式粘贴：上传 201，插入成功；
- 只有 text/html 的粘贴：现在同样插入成功（修复前无任何反应）；
- 面板空白处粘贴：插入成功；
- 「粘贴图片」按钮：写一张 PNG 到剪贴板后点击，插入成功；
- 工具栏在 1280 宽度下换行但不溢出（scrollWidth == clientWidth）。

## 2026-12-08（设置页保存按钮统一：媒体库不再单独一套）

用户问：为什么媒体库有一个单独的「保存媒体库设置」，而不是和其他栏一样用「保存设置」。

### 原因（原本是设计，不是 bug，但确实割裂）
媒体库设置存在另一份配置（`data/offline.json`，走 `/api/offline/settings`），
和 app settings（`settings` 表，PATCH `/api/settings`）是两套后端：
目录要校验可写、qB 要能连、截图目录要能建。所以它自带草稿状态和独立保存按钮，
CSS 里还有一条显式规则在媒体库栏把全局页脚 `display:none` 掉。

### 改法：位置统一，文案随栏变
- 把 `#offlineSaveSettings` 搬进统一页脚 `.modal-actions`，与 `#saveSettings` 同位置、同层级；
- `switchSettingsTab()` 按栏切换：媒体库显示「保存媒体库设置」，其余栏显示「保存设置」；
- 删掉「媒体库激活就隐藏页脚」的 CSS 规则（搜索态仍收起，避免挡结果）；
- 草稿状态 `#offlineSettingsDraftStatus` 一并移入页脚，放在按钮左侧——不用再滚到面板底部找；
- 面板底部那条只剩错误行和「重新读取」，没内容时用 `:has()` 收起，不留空条。

### 验证
Playwright 实测：媒体库栏只有 `保存媒体库设置`（无改动时 disabled）、播放设置栏只有 `保存设置`；
改一个端口后页脚显示「有 1 项修改待保存」且按钮解禁；截图确认页脚一行、无多余分隔线。

## 2026-12-08（修同步 WinError 10061；本机视频页收编「从电脑下载」，APK v1.0.34）

### 同步报 10061 的真因
手机截图里那句「无法连接坚果云：[WinError 10061] 目标计算机积极拒绝」不是坚果云挂了：
应用进程带了失效的 `HTTP(S)_PROXY`（连本机代理被拒），而坚果云直连一直是通的
（同网段新进程 test() 成功、注册表里也没有系统代理）。
`webdav._request` 现在遇到 refused/10061 会**绕过代理重试一次**；
用 `HTTP_PROXY=http://127.0.0.1:1` 模拟坏代理验证：`test()` 依然成功。
重启后手机端同步恢复：200 `uploaded`。

### 下载到手机的视频找不到入口
原因：DownloadManager 存进 `getExternalFilesDir(Movies)/pc/`，属于应用私有目录，
而「本机视频」只扫用户用 SAF 授权的目录，所以永远看不到。
- `MobilePlayerHost.scanPcVideos()`：扫 `pc/`，按「番名 + 第 N 集」分组，`registerFile` 出可播地址；
- `runScan()` 不再「没设目录就直接 notSet」：没授权也照样扫「下载本集」和「从电脑下载」，
  两边都空才提示去选目录；
- 页面说明改为三部分（下载本集 / 电脑下载 / 手动拷贝的目录）。

### 验证
- WebDAV 测试 11 passed / 14 subtests；
- APK v1.0.34：`assets/app.js` 含「包含三部分」，dex 含 `scanPcVideos`；
- 同步实测 200 `uploaded`（Kazumi 副本按预期跳过）。

## 2026-12-08（手机远程触发电脑同步到坚果云，APK v1.0.33）

需求：在手机上点一下，让电脑把本地手账数据同步到坚果云；不涉及手机端编辑。

### 电脑端（复用已有的手机端口，不新开服务）
- `POST /<口令>/api/sync`：唯一允许的写动作。
  - 必须带 `X-Action: sync`（挡跨站表单/图片顺手触发）；
  - **只允许本机 / 局域网 / Tailscale**：Funnel 的请求虽从 127.0.0.1 反代进来，
    但带 `X-Forwarded-For`，识别到就 403「公网只能看图」；
  - 限流 10 次/分钟，超了 429；
  - 未配置坚果云 → 400 `not_configured`；冲突 → 409，**不在手机上做冲突决策**。
- `GET /<口令>/api/sync-status`：可公网读，返回 configured / last_synced_at / last_error。
- 结果透传 `WEBDAV.sync()` 的 `action`（uploaded / downloaded / merged / unchanged）和 Kazumi 副本推送结果。

### 安卓端
- 设置 › 电脑内容 增加一行：左边「上次同步 12-08 16:25 / 同步范围…」，右边「立即同步」。
- 走原生桥接 `syncNow()/syncStatus()`（HttpURLConnection）：应用内页面是 https，
  不能直接 fetch 电脑的 http 接口（混合内容），必须由原生发请求。
- 点完显示「已同步到坚果云」并 toast；1.5 秒后回读状态，避免刚成功就被旧时间盖回去。

### 实测
- 状态读取：`{"configured":true,"last_synced_at":"2026-12-07T11:51:05+08:00"}`。
- 局域网触发：200 `{"action":"uploaded","message":"已将本机最新数据上传到坚果云"}`，
  Kazumi 副本按预期跳过（云端与本机不同，不覆盖）。
- 缺 `X-Action`：400；公网触发：403「公网链接只能看图，触发同步请用局域网或 Tailscale」；公网读状态：200。
- 预览页：同步行排版修正（`.group-body` 里按钮默认 width:100%，把文字挤成竖排，已单独约束）。

### 同步范围（未改）
9 张表：anime / events / settings / custom_collections / custom_collection_items /
ranking_boards / ranking_templates / ranking_tiers / ranking_items + 白名单设置键；
不含封面缓存、视频、截图、弹幕文件。

## 2026-12-08（安卓 v1.0.31：自动发现电脑、设置升级不丢、入口重排）

### 不用再手填地址：电脑在局域网里喊话
- 电脑端 `mobile_gallery.start_beacon()`：每 3 秒向 255.255.255.255:43130 广播
  `{app, name, port, token, mode, urls:{lan,tailscale,funnel}}`（同时发一份到 127.0.0.1 便于本机自测）。
  只广播地址和口令，不含任何内容；随服务启动，退出时停。
- 安卓端 `PcDiscovery`：只听广播（UDP 43130，最多 3.5 秒），优先 lan → tailscale → funnel；
  不做网段扫描（慢、吵、像扫描器）。
- `savedPcUrl()`：没存过地址就自动找一次并记住；设置页首次进入也会自动找一次。

### 设置里重排「电脑内容」
- 状态卡：绿点 +「已找到 DESKTOP-2BF4R3B · 局域网」+ 地址；
- 两个等宽主按钮：**图片库 / 视频库**（原来是两个不同权重的按钮）；
- 说明压成一句；「自动查找电脑」降级成小号绿色文字按钮；
- 手动填地址收进 `<details>`，默认不占版面。

### 升级不丢设置
`applicationId` 未变、`versionCode` 递增（32），SharedPreferences 里的
`pc_gallery_url` 和内置 state 文件都在，覆盖安装即可保留；只有卸载才清。

### 验证
- 广播实测：本机 UDP 监听收到 `DESKTOP-2BF4R3B / both / 三个地址 / 口令前缀`。
- APK v1.0.31 校验：`assets/app.js` 含 findPc/pc-card/discoverPc，dex 含 `PcDiscovery`。
- 预览页（390px）：进入设置自动查到设备、状态变绿、两个按钮可点；无 JS 报错。

## 2026-12-08（电脑视频库：手机只看封面、下载到应用私有目录，v1.0.30）

需求：手机上能看到电脑媒体库里有哪些视频、能把某一集下到手机，但**不在线播放电脑上的视频**。

### 和图片库比，多出来的地方
- 单个文件 150–220 MB（图片 8–12 MB），不能整块读内存 → 下载接口改成 **Range 分块流式**（206），
  手机端可断点续传；
- 列表不再扫盘：直接查 `local_files`（番剧、集号、大小、`resume_ms`），比遍历目录准；
- 封面用 `covers/<id>.img` 现缩 360px 缓存，手机上只加载小图。

### 电脑端（handbook/mobile_library.py + mobile_gallery.py）
- `GET /<口令>/v`：手机端视频页（封面卡片 → 分集列表 → 下载按钮）
- `GET /<口令>/api/videos`：分组清单（番名、集数、体积、观看进度、下载用文件名）
- `GET /<口令>/cover?anime=`：封面缩略图
- `GET /<口令>/video?file=`：**Range 流式**下载，支持 `bytes=0-` 与断点续传，断连不报错
- 分集按集号排序（原来按下载顺序，看着像乱序）；进度 < 1 分钟不显示「看到 0 分」

### 安卓端（v1.0.30）
- 设置 › **电脑内容**（原「电脑图片库」）：一个地址框 + 「打开图片库」「打开视频库」两个按钮
- 新增 `PcVideosActivity`（独立 WebView，进度条、失败提示同图片库）
- 页面下载走 `AndroidVideos.download(url, name)` → DownloadManager：
  通知栏进度、锁屏继续、系统级断点续传；落到 `getExternalFilesDir(Movies)/pc/`，
  **应用私有目录，相册和其它应用看不到**
- 下载 URL 用 `location.origin` 拼绝对地址（相对路径 DownloadManager 直接失败，实测踩到）

### 没做的
- 应用内播放已下载的视频（用户只要求下载；下一步可以接 `LocalMediaServer.registerFile`）
- 公网 Funnel 下传视频（带宽不划算，也更容易被扫），建议只走局域网 / Tailscale

### 验证
- 接口：列表 2 部 14 集 2.47 GB；封面 200/45KB；`Range: bytes=0-1048575` → 206 + 精确 1 MB。
- 页面（390px）：封面卡片正常、分集 01→12 有序、点下载传出绝对 URL 与中文文件名。
- APK v1.0.30 校验：`assets/app.js` 含「电脑内容/openPcVideos」，dex 含 `PcVideosActivity`。

## 2026-12-08（公网入口实测打通：Funnel + 专用回环端口 + 重置口令）

### Funnel 打开后的坑
`tailscale funnel --bg --https=8443 http://127.0.0.1:43128` 公网返回 500，正文是
`Host header is specified and is not an IP address or localhost.`——查下来
**127.0.0.1:43128 被 Edge 占着**（psutil 看到 owner 是 msedge.exe），Funnel 转到了浏览器上。
改法：本机改用专用回环端口 `LOCAL_PORT = 43129`（`_bind(..., visible=False)`），
Funnel 指到 43129；`funnel_url()` 改成按「实际绑定的本地端口集合」匹配。

### 公网验证
- 首页 200；`/api/groups` 返回真实 JSON（5 组 12 张）；缩略图 200 / 22.8 KB JPEG。
- 弹窗三条链接：局域网 / Tailscale / 公网（`https://desktop-2bf4r3b.tail28ed71.ts.net:8443/<口令>/`）。
- 关闭手机查看时不再显示公网那条（`_MODE != "off"` 才拼）。

### 新增「重置口令」
`reset_token()` + `POST /api/offline/mobile-token/reset` + 弹窗底部「重置口令」按钮（带确认）。
链接一旦发错人，换口令即可让所有旧链接立刻 403；代价是手机上已粘的地址要重新粘一次。

### 验证
单测 9 条全过（双绑定用例已 patch 掉 funnel，避免依赖本机是否开着 Funnel）。

## 2026-12-08（公网入口：Tailscale Funnel 支持，手机不装任何东西）

### 为什么不把 Tailscale 打进 APK
要在 Android 里跑 Go 写的 VPN 客户端（libtailscale + gomobile + VpnService + 登录授权 + DNS/路由接管），
等于在 App 里再造一个 Tailscale，收益只是「少装一个 App」，不划算。

### 改用 Funnel：电脑公开，手机什么也不装
- 每种非 off 模式都额外绑 `127.0.0.1`（`_bind(..., visible=False)`），Funnel 转发目标固定可用；
  回环不进手机链接列表。
- 新增 `funnel_url()`：读 `tailscale funnel status --json`，找到代理到 43128 的 Web 入口，
  拼成 `https://<机器名>.<tailnet>.ts.net[:端口]/`，缓存 20 秒；CLI 不在/没开就当没有。
- `status().links` 会在末尾追加一条「公网」链接，弹窗直接可复制。

### 还差一步（账号级，需要你在浏览器点一下）
`tailscale funnel --bg --https=8443 http://127.0.0.1:43128` 返回：
**Funnel is not enabled on your tailnet**，需要先访问
`https://login.tailscale.com/f/funnel?node=n399MUE5wT11CNTRL` 打开开关，
然后再执行上面的命令，公网地址即 `https://desktop-2bf4r3b.tail28ed71.ts.net:8443/<口令>/`。

### 验证
- 单测 9 条全过，新增 `test_funnel_url_is_parsed_from_cli`（含端口不匹配的负例）。
- 重启后 43128 三个地址都在听（10.x / 100.x / 127.0.0.1），回环取图 200 / 12 张。

## 2026-12-08（安卓版内置「电脑图片库」入口，v1.0.29）

需求：不想在手机上多装一个 Tailscale，也不想专门开浏览器——直接在手账安卓版里翻电脑的截图。

### 先厘清的事实
安卓版是「手机播放器 + 坚果云同步（只同步状态 JSON）」，媒体文件不同步，所以电脑的
`media/截图` 在安卓端原本完全不可见。这不是缺开关，是缺通道。

### 做法
- 新增 `PcGalleryActivity`：一个独立 WebView 的只读页面，专门打开电脑那个端口。
  用独立 Activity 而不是让主 WebView 跳转——跳走会把播放器和当前页整页卸载，回来要重载。
  带加载进度条；打不开时给一句人话（检查同 Wi-Fi / 手机查看是否开着 / 地址是否粘全）。
- `AndroidManifest.xml`：注册该 Activity；`usesCleartextTraffic` 由 false 改为 true
  （电脑端是明文 HTTP 端口，不改连不上；作用范围仅限本应用）。
- `MainActivity.Bridge` 增加 `pcGalleryUrl / savePcGalleryUrl / openPcGallery`，
  地址存在 SharedPreferences，二次打开不用再粘。
- 安卓设置页新增分组「电脑图片库」：说明 + 地址输入框 + 「打开电脑图片库」按钮，
  与既有分组同一套卡片样式。

### 构建
`打包安卓版.cmd` 走 gradle（Java 17 / Gradle 8.9 / 临时英文路径）：
`anime-handbook-v1.0.29-debug.apk`（560 KB）。校验过 APK 内 `assets/app.js` 含新分组、
`classes2.dex` 含 `PcGalleryActivity`。

### 验证与限制
- `node tests/verify_mobile_player.js` 通过；预览页用桩桥接验证分组渲染、按钮回调。
- 本机没有连接 adb 设备，**真机首次安装即验证**；若 WebView 报错先看是不是地址没粘全。

## 2026-12-08（Tailscale 入口打通；单实例锁改成命名互斥量）

### Tailscale 没有登录页是正常的
`tailscale up` 无输出 = 复用了已保存的凭据，直接连上：
设备 `desktop-2bf4r3b`（账号 Luo-guard@），地址 `100.82.22.92`。
设置里切到「局域网 + Tailscale」后两条地址都实测可用（各取到 12 张截图）：
- http://10.128.4.215:43128/<口令>/
- http://100.82.22.92:43128/<口令>/

### 单实例锁的 bug（重要）
上一版用 `data/.instance.lock` + `msvcrt.locking`：先加锁、再 `truncate()` 写 pid，
而**截断会把刚锁上的区间释放掉**，实测两个进程都能拿到锁。改成 Windows 命名互斥量
（`CreateMutexW` + `ERROR_ALREADY_EXISTS`），进程退出自动释放，不依赖文件内容。
实测：连启两次只剩 1 个 app.py；两个探针进程一个 locked、一个 blocked。

### 期间观察到的一次异常
15:26–15:30 之间主程序退出过一次（Windows 事件日志里没有崩溃记录，计划任务结果是
0x41301「正在运行」）。已重启；若再出现需要单独查。
## 2026-12-08（手机查看双入口：局域网 / Tailscale 可选，附单实例锁）

### 两种入口，按网卡分开绑
`mobile_gallery` 从「一个 0.0.0.0 端口」改成按模式起停，每种模式只绑对应网卡：

| 模式 | 监听 | 手机上用的地址 |
|---|---|---|
| 关闭 | 不监听 | — |
| 仅局域网 | 本机 LAN 地址:43128 | http://10.x.x.x:43128/<口令>/ |
| 仅 Tailscale | 100.64/10 地址:43128 | http://100.x.x.x:43128/<口令>/ |
| 局域网 + Tailscale | 两块网卡同端口 | 两个地址都给 |

Tailscale 地址靠扫描 100.64.0.0/10 判断，服务没开就给出明确提示而不是静默失败。

### 设置项
设置 › 媒体库 › **手机查看**：下拉「关闭 / 仅局域网 / 仅 Tailscale / 局域网 + Tailscale」，
**即时生效**（不用保存）。下面一行状态实时显示可用地址，失败显示红字原因。

### 弹窗
「手机查看」弹窗改成多链接列表：每条一个「局域网 / Tailscale」标签 + 地址 + 复制按钮，
标签等宽所以两行地址左对齐；没有可用地址时显示原因。

### 顺带修的三个坑
1. **回包顺序**：`save_settings` 先回包再切模式，前端收到成功立刻查状态会撞上中间态
   （表现为时好时坏）。加 `after_save` 钩子，切换做完再回包。
2. **端口重绑**：切模式时旧监听刚关，Windows 可能还没释放端口；绑定重试 4 次。
3. **单实例锁**：Windows 的 SO_REUSEADDR 允许两个进程绑同一端口，健康检查又是「先查后用」，
   两次启动撞在一起会双实例，请求被随机分走（设置改了不生效、这边判失败那边还在下，
   12-06 那次「15 集同时失败」很可能也是它）。用 `data/.instance.lock` + `msvcrt.locking`
   做独占锁，第二次启动直接退出。实测连启两次只有 1 个 app.py。

### 验证
- 单测 8 条：分组/缩略图/口令/路径穿越/关闭模式/双网卡绑定（patch 成 127.0.0.1 + 127.0.0.2）/
  Tailscale 缺失告警/口令稳定。
- 实机连切 12 次（lan → off → tailscale → lan 循环）：lan 每次 1 条链接、off 提示关闭、
  tailscale 提示未运行，无一次失败。
- 390px 与 1280px 截图：设置行长链接折行不再被裁；两条链接左边缘对齐。

### 环境备注
- 这台机器 Tailscale 服务在跑但后端是 Stopped，需要 `tailscale up` 登录后才会出现 100.x 网卡。
- 主服务仍然只监听 127.0.0.1，局域网只放开这个只读端口。

## 2026-12-07（手机看图片库：局域网只读，能看能存）

需求是「手机上能看到图片库、能把图存下来」，不需要电脑看手机。所以不做双向同步，
改成**单开一个只读端口**给手机：主服务仍然只监听 127.0.0.1，安全边界不变。

### 服务端（新模块 `handbook/mobile_gallery.py`）
- 监听 `0.0.0.0:43128`，路由全在 `/<口令>/` 下，口令随机生成存在 `data/mobile.json`，
  改这个文件就能让旧链接失效；口令不对一律 403。
- 接口：`api/groups`（分组 + 图片清单）、`thumb?p=`（520px JPEG，按「路径+修改时间」缓存）、
  `img?p=`（原图）、`download?p=`（附件下载，中文名走 RFC 5987）、`zip?g=`（整组打包，临时文件写完就发）。
- 只读：没有任何 DELETE/POST 路由；路径统一过 `screenshots.image_path()`，`../` 进不去。
- `desktop.py` 启动时拉起、退出时收掉；端口被占或没有网卡就跳过，不影响主程序。

### 为什么一定要缩略图
真实截图是 4K 超分后的 8–12 MB 一张，12 张就是 100 MB。手机直接拉原图会卡死；
缩略图 520px 约 20 KB，点开才加载原图。

### 界面
媒体库 › 图片库 顶部新增「手机查看」按钮（和「选择」同一套 `.lib-text-button`），
点开弹窗显示带口令的地址 + 「复制链接」。实测地址：`http://10.128.22.165:43128/<口令>/`。

### 验证
- `tests/test_mobile_gallery.py`（5 条）：分组清单、缩略图是 JPEG 且变小、错口令 403、
  `../` 路径穿越 404、口令稳定。**注意**：截图根目录是「媒体库/截图」，测试里要先把媒体库
  指到临时目录，否则会读到用户真实截图。
- 手机宽度（390px）实测：5 组 12 张、缩略图 520px 正常加载、点开全屏、下载与打包可用。
- 电脑端弹窗：链接折行正常、复制可用。

### 已知限制
- 校园网/公共 Wi-Fi 常有 AP 隔离，手机连不上；同一路由器的家用 Wi-Fi 正常。
- 防火墙：`D://Python//Python312//python.exe` 已有入站放行（Public 配置），
  WHU-WLAN 属于 Public，所以能连；换到 Private 配置的网络可能需要再放行一次。
- 机器上装了 Tailscale（100.82.22.92，当前已停止）：手机也装 Tailscale 后，
  用这个地址访问可以跨网络，且不暴露在校园网里，比 LAN 更稳。

## 2026-12-07（批量下载补完：启动自动续排 + 并发可配）

### 3. 启动/切账号时自动续排
以前重启后，排队中的网站任务只能等 90 秒被判失败、让用户一集一集点。
现在 `OfflineService.resume_queued_web_jobs()` 会把这些任务按入队顺序重新排一批，
源信息（规则 + 片源 + 线路 + 集 ID）直接取自任务行：
- 心跳首次启动时同步跑一次（`start_background_worker`，早于 `serve_forever`，
  否则第一次状态轮询就可能把超过 90 秒的排队判成孤儿），之后每个心跳兜一次（切账号会换库）；
- 有批次在跑时不动；成功的续排会写一条 `offline resume: {...}` 日志。

**过程中发现并修掉的真 bug**：批次线程在「解析」阶段就把任务从活名单里摘掉，
而这时状态还是「排队」且 `updated_at` 是旧的，另一个请求一同步就会按「排队太久」
秒杀。实测 resume 后 1 秒内就被判失败。改成「任务归批次持有，直到交出去为止」：
名单在解析、起下载期间都保留，`finally` 才摘；`_sync` 只要看到它在名单里
（无论 queued 还是 downloading）就不判死，久到 15 分钟才算僵尸。
顺带把下载器自己的失败原因写进任务行，不再显示笼统的「下载已中断」。

### 5. 并发可配（对齐 Kazumi 的下载设置）
新增两个离线配置项，设置 › 媒体库 › 网站资源下载：
- **同时下载集数** 1–5，默认 **1**（保持原串行行为；调高后按工人池并行取任务）；
- **分片并发数** 1–10，**默认 4**（原常量，运行时可调）。

### 一并修掉：并行写库撞 sqlite
并行下载时多个线程同时 `set_status`，触发 `attempt to write a readonly database`
（并行用例第一次跑就撞上了）。给 `OfflineStore.set_status` 加模块级 `RLock`，
写入很短，串起来比在每个调用点加重试简单。

### 验证
- 单测 70 个离线用例全过，新增：`test_resume_requeues_orphaned_web_jobs`、
  `test_parallel_episodes_setting_runs_two_downloads_at_once`（栅栏证明两集同时在跑）、
  `test_segment_workers_setting_is_applied_before_start`。
- 实机：把一集置成 queued（时间戳推旧 200 秒）→ 重启 → 日志 `offline resume: {'resumed': 1}`
  → 状态 downloading → 最终 **ready 100%**（自动下载并归档完成）。
- 界面：390 / 1280 两个宽度截图确认两行与同页设置一致；改成 2 集 / 6 分片保存后
  `/api/offline/settings` 读到 2/6，草稿提示「有 2 项修改待保存」。

## 2026-12-07（批量下载：修掉「15 集同时失败」，补整批重试）

### 线上现象（12-06 19:13）
16 集一次入队，18 秒后 15 集同时变 failed，错误全是我们自己的
「程序重启过，这个排队没接上」，进度 0%、没有任何 HTTP 错误码；
同批的第 1 集一直正常下载到完成。**不是限流，也不是并发过高。**

### 根因
1. 服务端每个 HTTP 请求都 `OfflineService(self.database)` 新建实例，而批次名单
   `self._web_batch_pending` 是**实例属性**。媒体库 3 秒一次轮询用的是另一个实例，
   看到空名单，就把还在排队的集当成重启遗留的孤儿，一次同步全部判失败。
2. 判孤儿没有宽限期：`not queued_live` 立刻 `set_status(failed)`。
   测试用同一个 `self.service` 实例，所以一直是绿的，掩盖了问题。

### 改动
- **批次状态提到模块级**：`_BATCH_LOCK / _WEB_BATCH_PENDING / _BATCH_THREADS / _BATCH_EPOCH`，
  `stop_web_batches()` 变成模块函数；`OfflineService` 用只读属性转接，老测试不用改。
- **孤儿判定加 90 秒宽限**：名单里没有也要先看 `updated_at`，超时才判失败；
  错误文案统一成「排队太久没有开始，可能被打断了」。
- **用户点击可接管**：`_web_job_for` 遇到「queued 但不在活名单里且已放 >5 秒」的任务，
  这次点击直接接管重排，不用等宽限期走完。
- **整批重试**：新增 `retry_web_batch(anime_id, resolve_item)` 与
  `POST /api/offline/web-retry-batch`，把这一部失败的网站任务按入队顺序重新排一个批次
  （仍串行下载）；媒体库详情顶部新增「全部重试 N」按钮（与「批量」同一套 pill 样式）。
- 单集重试与整批重试共用新的 `_web_resolver(ref)`，不再各写一份解析逻辑。

### 验证
- 单测：`test_batch_state_is_shared_across_requests`（跨实例名单共享）、
  `test_orphaned_queued_job_gets_a_grace_period`（新鲜时间戳保持 queued，120 秒后失败）、
  `test_submitting_a_new_batch_lets_queued_jobs_be_taken_over`（10 秒后可被接管）、
  `test_retry_web_batch_requeues_failed_jobs_in_order`（按 id 升序串行重试）。
  离线相关 67 个用例全过。
- 实机：把一条 failed 改成 queued（updated_at=now）后连续轮询 3 次，状态保持 queued；
  改回旧时间戳则按预期在超时后判失败。
- 接口：对没有失败任务的番剧返回「这一部没有失败的下载任务」；
  媒体库详情实测出现「全部重试 15」，状态行「1 集可播放 · 15 集失败」。

## 2026-12-06（新增「自动连播」开关，顺带修窄屏设置布局）

### 功能
设置 › 播放设置 › 播放下方新增 **自动连播**（`player_autoplay_next`，默认开）：
当前视频 `ended` 时自动播放播放列表里的下一集。

- 复用现成的 `pcPlaylist()` / `pcStep(1)`，本地播放和在线播放都适用；
- 最后一集不循环，停住；
- 本地文件缺失（`exists === false`）不硬跳，免得弹「文件找不到了」；
- 关掉后仍是原来行为：只保存观看位置。

### 一处排查记录
第一次截图发现开关没勾上，以为初始化没生效；实际是我直接调 `showModal()` 绕过了
`openHandbookSettings()`，`renderSettingsPanels()` 没跑。走真实入口就正常回显。

### 顺带修：窄窗口设置布局
390px 宽时左侧分类栏固定 145px，右侧设置项只剩 117px，任何一行都排不开。
原因是响应式断点写在 `max-width: 380px`，381–560 这段没覆盖。
补了一段 `@media (max-width: 560px)`：分类栏改成横向 3 列网格、设置项占满整行，
只作用于设置页，不牵连其它弹窗。实测 390px 下行宽 276px、1280px 下 597px。

### 验证
新增 `tests/verify_autoplay_next.cjs`：开→切下一集（16→27）、关→停在原地、末集→不循环。
另在 390 / 520 / 1280 三个宽度截图确认行高、对齐、开关位置与相邻行一致。

## 2026-12-06（按住 → 加速：补失焦边界，重做设置弹窗）

### 现状核查
这个功能本来就有（`pcForwardPress/pcForwardRelease`）：按下 220ms 后提到 `holdSpeed`，
松手还原；轻点则跳 5 秒。快捷键走 设置 → 快捷键 的绑定表，可改键、可禁用。

### 发现的问题：按住不足 220ms 就失焦会误跳 5 秒
失焦/隐藏标签页/关播放器都会调用同一个 `pcForwardRelease()`，而它把「没提到档」
一律当成轻点 → `pcSeekBy(5)`。实测：按下 80ms 后切窗口，进度条凭空前进 5.36 秒。

改法：`pcForwardRelease(canceled)`，失焦、`visibilitychange`、关闭播放器三个入口
传 `true`，只还原倍速、不跳转。

### 设置弹窗（长按播放器快进按钮打开）重做
- 标题「跳过秒数」→「快进与加速」，说明压成两句；
- 数字框原来占满整行、下拉框套了 `secondary-button`（变成按钮外观、高 42px），
  两者宽度和高度都不一致。改成两行同构：左侧说明、右侧 104×38 的控件，
  右边对齐；数字框加了「秒」单位并右对齐。
- 删掉 `.pc-skip-row` 旧样式，新增 `.pc-skip-field / .pc-skip-control`。

### 验证
`tests/verify_player_hold_forward.cjs` 增两条边界：按住 <220ms 失焦、提速中失焦，
都断言「不跳转 + 倍速还原」。实测：
```
按住 400ms → 2x，提示「快进中 · 2x」；松开 → 1x
轻点 → 前进 5 秒
按住中失焦 → 1x，进度只前进 0.4 秒（正常播放）
按住 80ms 失焦 → 不跳转（修复前 5.36 秒）
holdSpeed=3 → 3x，弹窗回显 3
```

## 2026-12-04（说明文案第三批：重复的「三套周表独立」、快捷键、坚果云）

### 9. 周表筛选：「三套周表互相独立」原来出现 4 次
- 设置 › 配置哪一套周表 ← **只保留这一处**，并压短：
  「三套周表的排序与筛选相互独立：先在这里选来源，下面的设置只作用于选中的这一套。」
- 设置 › 隐藏哪些番剧：删掉重复的「三套周表各自独立，只影响当前这一套」。
- 筛选弹窗顶部那段解释（`data-help="tables"`）：**整段删除**。弹窗副标题本来就会显示
  「正在配置：長門番堂」，说清楚在改哪一套，不需要再解释一遍独立性。
- 筛选弹窗「隐藏的番剧」说明：删掉重复，只留操作步骤。
- 顺手把 `setupScheduleFilterHelp()` 上方的注释同步成新分工。

### 10. 快捷键：四件事压成两句
原句把「怎么录 / 校验规则 / 翻页边界行为 / 侧键后果」全塞在一起。改为：
「点按键框再按新组合键或鼠标侧键；退格清空，Esc 取消，与已启用按键重复的不能保存。
侧键绑定后不再触发浏览器自身的前进／后退。」
（翻页到底不再移动、系统保留键可能无效这两条属于边界情况，删去）

### 11. 坚果云同步：三层拆成两句
原句混了「能干什么 / 传什么不传什么 / 怎么填」。改为：
「把当前账号同步到坚果云，换台电脑填同一个「云端账号标识」就能接着用。
默认只传手账数据，不含封面、角色资料等缓存；密码只保存在本机。」
「怎么填」交给字段本身的标签（WebDAV 地址 / 账号 / 应用密码）。

### 验证
- 全库 grep「相互独立 / 各自独立 / 互相独立」：改动后只剩 1 处；
- 筛选弹窗截图确认删掉说明后版面自然，副标题「正在配置：長門番堂」仍在；
- 标题问号展开后内容为「这些选项会记住，并与“设置 → 周表”保持一致」，没有空提示。

## 2026-12-04（滚动条遮挡二：集数网格与详情分栏）

上一条修的是「播放来源」弹窗。这一条先把怀疑的四处实测了一遍：

| 容器 | 实测 | 结论 |
|---|---|---|
| `.episode-grid` | 会滚动，格子距右缘只剩 3px | **确认有问题** |
| `.detail-panel`（定高后内部滚动） | 窗口压矮后滚动，内容贴着右缘（0px） | **确认有问题** |
| `.settings-side-nav` | 实际不滚动（内容撑不满） | 无问题，未改 |
| `#scheduleFilterModal .sd-scroll` | 会滚动，但右侧有 32px 内边距 | 滚动条落在内边距里，未改 |

### 改法
前两处不再依赖 `::-webkit-scrollbar` 是否生效（在部分内核里对普通 div 不起作用，
实测写了 20px 仍然量到 0），改成**直接给右侧留出一条滚动条的宽度**：

- `.episode-grid { padding: 3px 16px 3px 3px; }`
- `#progressModal.is-height-fixed .detail-panel { padding-right: 16px; }`

这样无论滚动条是覆盖式还是占位式，内容都不会被压在下面；不滚动时也不会多出空隙。

### 验证
改后实测：集数网格内容距右缘 16px、记录分栏 16px（改前分别是 3px 和 0px）；
截图确认最右一列集数方块、记录卡片都完整，右侧留白不显突兀。

## 2026-12-04（播放来源弹窗：滚动条不再压住卡片）

「播放来源」弹窗里，右侧滚动条是覆盖式的，卡片又铺满内容宽度，于是滚动条直接盖在
卡片右缘上，圆角和「检索」按钮看着像被裁掉一截。

### 改法
- 弹窗本身：`scrollbar-gutter: stable both-edges` 预留滚动条位置，并用 `::-webkit-scrollbar`
  把滚动条收窄成 15px 圆角细条（和设置、详情两个弹窗同一套样式）；
  预留出来的缝自己上底色 `#fbfcf9`，否则会透出后面的页面；
- 弹窗内的「管理规则」列表（`.online-playback-results`）是另一个滚动容器，卡片同样贴右缘，
  一起处理：10px 细条 + `scrollbar-gutter: stable`。

### 验证（实测尺寸）
```
弹窗   内容宽 620 → 590，滚动条占 15px，卡片右缘距弹窗右边 51px（36 内边距 + 15 滚动条）
规则表 内容宽 796 → 786，卡片右缘 786 < 容器右缘 796，不再重叠
```
截图确认：卡片圆角完整，检索/重命名/移除按钮全部可见，右侧不再有被切掉的一刀。

## 2026-12-04（详情分栏开关补齐：评论也能彻底隐藏）

详情标签栏有「人物 / 记录 / 评论」三个分栏。原来「人物」「记录」各自有开关，但「评论」只有
「评论使用独立分栏」——关掉只是把评论挪回概览集数下方，没法真正隐藏。

### 改法
新增设置项 **设置 › 番剧详情 › 显示评论**（`detail_comments_visible`，默认开）：

- 关闭时，「评论」分栏和概览里的评论区一起收起，已写的评论数据不动；
- 分栏本身的开关仍然由「评论使用独立分栏」控制，两个条件同时满足才出现分栏；
- 后端 `settings_service` 允许字段与布尔校验、`database.py` 默认值同步加上。

### 验证
新增 `tests/verify_detail_tab_visibility.cjs`：把人物 / 记录 / 评论三个开关一起关掉，
断言三个分栏和概览评论区都隐藏；再全部打开，确认恢复。实测三段状态：

```
初始  {"characters":false,"records":false,"comments":false,"commentsSection":false}
全关  {"characters":true, "records":true, "comments":true, "commentsSection":true}
恢复  {"characters":false,"records":false,"comments":false,"commentsSection":false}
```

顺带说明：`tests/test_hardening.py` 里的并发写测试当前是失败的（12 线程打 120 次帖子，
sqlite `OperationalError`）。把本次后端改动临时回退后它照样失败，属于既有问题，与这次无关。

## 2026-12-04（设置说明去掉免责句与废话）

继续清理「说了等于没说」的说明文字，这轮删的是免责声明和显而易见的补充：

| 位置 | 去掉的部分 |
|---|---|
| 详情 › 隐藏放送数据缺失提示 | “已知的播出状态、更新时间和已播集数仍会显示。” |
| 外观 › 打开时随机主题 | “方案本身的内容不会被改动。只有一套方案时就是它。” |
| 启动 › 显示关闭后台按钮 | “设置中的关闭按钮始终保留。” |
| 规则仓库 › 从规则仓库添加链接 | “只做跳转，不使用规则里的解析配置，也不下载任何内容。” |
| 启动 › 开机自启 | “只对绑定本机 Kazumi 路径的账号生效……首次开启时会绑定当前本机路径。” |

判断标准只有一条：看完这句能不能改变用户的操作。不能，就删。
开机自启那条同时把“省去每次手动双击”改成“不用每次手动双击”，少一点书面味。

## 2026-12-04（站点卡片悬停只亮一半）

设置 › 数据来源里，鼠标移到「Bangumi 官方」这类卡片上时只有上半截变色。

原因是悬停底色挂在了卡内那个 `<button class="theme-card-main">` 上，
而下半截「编辑」那一行在按钮外面，露的是卡片自己的白底，于是出现一道分界；
而且鼠标移到「编辑」上时整卡毫无反应。

改为整卡响应：`.bgm-source-card:hover { background: var(--green-50) }`，
内部按钮悬停保持透明。实测整卡（含说明行与「编辑」行）统一为同一底色。

## 2026-12-04（番剧图片背景改用主题色：去掉写死的紫色）

### 现象
换主题后，详情页在「番剧图片」背景下，「确认记录」按钮、当前集数、页签下划线、
「继续播放」按钮仍是浅紫色，其它背景方案都正常跟着主题变。

### 原因
`#progressModal[data-detail-background="artwork"]` 里把强调色写死了：
`--detail-cinema-accent: #e9d5ff`，而这个变量在同一作用域里又被赋给 `--accent`，
于是所有走 `--accent` 的地方（保存按钮底色、当前集数文字、页签下划线、相关番剧悬浮边）
统统变成紫色。另外还有两处单独写死的紫：`--detail-play-ink: #362450`（继续播放的文字）、
`#detailOnlinePlay { background: #f1e4ff }`（继续播放的底色）。

### 改法
- 强调色改成按主题色混白：`color-mix(in srgb, var(--green-500) 58%, #ffffff)`，
  深色底上保持浅一档，同时保留主题色相；
- 播放按钮文字：`color-mix(in srgb, var(--green-900) 84%, #1a1310)`；
- 播放按钮底色：`color-mix(in srgb, var(--green-100) 88%, #ffffff)`；
- 悬浮态同步改成主题色混合，不再用 `#fff4ff`。

### 验证
另写了一个「紫相扫描」脚本：切到 forest 主题后遍历页面所有可见元素，
按色相 248–305°、饱和度 > 0.18 判定为紫色残留。
实测首页、番剧详情（番剧图片背景）、设置、周表、媒体库、统计、时间线、排名、收藏夹
全部为 0 个（设置页仅剩主题选择器里的紫色缩略图，那是紫罗兰主题的预览，属于应该保留的）。
三套主题（amber / ocean / rose）实测保存按钮底色分别为浅棕 / 浅蓝 / 浅粉。

## 2026-12-03（设置搜索：搜索框固定在顶部，跳转不再看不见）

### 现象
在设置里输入「6」命中 7 项，点搜索框旁的下箭头跳到第 5 个时，整块标题连同搜索框被一起滚出视野——
人还在翻匹配项，控件却没了。

### 原因
1. 设置弹窗本身是滚动容器，标题行和搜索框都在流里，滚下去自然跟着走；
2. 跳转用的是 `scrollIntoView({block:"center"})`：顶部被固定栏遮住时居中会算错，
   靠近底部的行也会因为没余量而滚不到位。

### 改法
- 把「PREFERENCES + 手账设置 + 搜索框 + 关闭按钮」包进 `.settings-sticky-head`，
  `position: sticky` 固定在卡片顶部，左右用负外边距铺满卡片（否则滚动时两侧会露出内容）；
- 跳转改成手算滚动：让目标行首落在粘性头部下方 14px，行太长也至少露出开头；
  已经完整可见时不再动，连续按「下一个」不会来回抖。

### 验证
`tests/verify_settings_search_nav.cjs` 末尾新增一段：搜「6」后逐个点「下一个」，
每一步都断言搜索框仍在可视区内、当前匹配露在头部下方。
同时把一处本来就失效的断言（命中行文本已包含说明，不能用全等匹配）改成前缀匹配。

## 2026-12-03（详情弹窗：切分栏不再缩成小卡片）

### 现象
在番剧详情里点「记录」「评论」，卡片高度会缩成和内容一样大，和「概览」判若两态。
集数多的番尤其明显：概览撑满一屏，切过去只剩一小块。

### 原因
弹窗高度本来就是「按内容自适应」的，概览里有集数网格所以高，记录/评论内容少就矮。

### 改法
- 第一次切换分栏时，把**整个弹窗**当时的高度量下来固定住（`is-height-fixed` + 内联 height），
  之后哪个栏变矮都不收；内容更长的栏在**卡片内部**滚动；
- 同时把表单改成纵向 flex：立绘/标题/标签栏固定，`detail-panel` 占据剩余空间并自己滚动，
  底部「取消 / 确认记录」始终可见（不这么做，固定高度会把按钮推出可视区）；
- 集数很少的番（概览面板 < 200px）**不锁**：那种情况切栏是变高不是缩，
  硬锁会把记录塞进一条缝里；
- 窗口缩放时自动放开固定高度，下一次从概览切栏时重新量。

### 踩的坑
1. 一开始把高度锁在 `.detail-panel` 上，结果 101px 的面板里塞 983px 的记录，滚动条细到没法用；
2. 锁定阈值写成 `< 120`，而集数少的番概览只有 101px，等于永远不生效；
3. 只顾着锁高度，没管底部按钮，1 集的番里「确认记录」被顶到滚动区外。

### 验证
新增 `tests/verify_detail_tab_height.cjs`：自动挑一部集数够多的番，依次切「记录 / 人物 / 评论」
再切回概览，断言四次高度一致、且底部按钮始终在可视区内。
《航海王》实测四栏都是 872px。`verify_app_boot`、`frontend_source`、`verify_detail_records` 均通过。

## 2026-12-02（QQ 空间分享：改成真实按键输入）

### 现象
分享到 QQ 空间后提示「正文已填入」，页面上却是空的；点一下别处字又冒出来、再点又没了。

### 定位过程（走了弯路，记下来免得重犯）
1. 先怀疑选择器过期（`#tgb`、`#emotion_publisher` 是旧版 id），换了几轮识别规则，无效；
2. 加诊断输出，才发现「写进的节点」和「页面上的发布框」不是同一个；
3. 用 Playwright 做对照实验，一次说清：
   - 脚本改 DOM + `execCommand` → 被抹掉
   - CDP `Input.insertText` → 被抹掉
   - CDP 逐字 `dispatchKeyEvent` → **留住了**

结论：QQ 空间的编辑器只认带 `keydown` 的真实输入，任何脚本级插入都会被它按自己的状态重渲染掉。
另外 `importScripts` 有缓存，改完脚本必须换文件名或彻底重装，否则「版本对了、行为还是旧的」。

### 改法
- **真实按键输入**：新增 `typeIntoQzone()`，用 `chrome.debugger` 发真实鼠标点击 + 逐字键盘事件，
  填完回读校验；`manifest` 增加 `debugger` 权限；
- **回车要带 `text:"\r"`**：否则浏览器当成提交，正文会被拼成一整行；
- **校验去空白比对**：换行会被编辑器转成 `<div>`，逐字比对必然误判；
- **识别优先级**：先认「旁边有发表按钮」的编辑区，其次占位文案像说说的，
  「评论/回复/搜索」框除非旁边有发表按钮，一律排除（否则会把评论框当发布框写）；
- **脚本改名 `share-qzone2.js`** 绕开缓存，版本升到 1.4.3，提示右下角显示「v1.4.3 · 按键版」；
- 失败时提示里带诊断：可见编辑区清单（尺寸、字数、是否带发表按钮）。

### 验证
- 对照实验：脚本写入 / CDP 插入均被抹掉，逐字按键留存（3 个换行原样保留）；
- 多行文本完整输入实验：`换行数 3（原文 3 个）`，去空白比对通过；
- `tests/verify_record_share_adapters.cjs` 按新行为更新断言，三个适配器用例通过。

### 已知限制
- QQ 空间的配图仍需手动选择（图片面板在另一个 frame，容易被拦）；
- 输入期间浏览器会显示「正在调试此浏览器」提示条，输入完成后扩展会断开。

## 2026-12-01（幽灵任务不再挡住重新下载）

### 背景
库里留着一批「状态已完成、但没有任何文件」的历史任务（检查时 15 条）。
它们是以前删本地文件只删了文件和文件行、没删任务行留下的。

### 危害
不只是难看。`_web_job_for()`（网站资源按「番 + 集」复用的地方）见到
`ready` 就直接复用并跳过下载，于是：
- 你点某一集的下载，界面回一句「选中的集都已经在下载或已入库了」；
- 实际上媒体库里一个文件都没有，点了等于没点。

### 改法
`ready` 只有在**确实存在文件行且文件在磁盘上**时才算完成；
否则按未完成处理——复用同一个任务号、清掉上次残留的半截分片、重新下载。
这样既不会重复下载真文件，也不会被空壳任务卡住。

### 验证
`tests/test_offline_state.py` 新增两条用例：
- 空壳 ready 任务必须允许重新下载（fresh=True）；
- 真有文件的 ready 任务仍然跳过（fresh=False）。
下载 / 状态 / 归档 / 重试相关 73 passed。

## 2026-12-01（媒体库：已入库被当成归档失败）

### 现象
12 集都能正常播放，媒体库却挂着「1 集失败」：
`归档失败：这一集已入库，已保留原文件：…第 01 集.mp4（已自动重试 5 次仍未成功，
自动重试已停止…）`。

### 根因（三处叠在一起）
1. `_check_archive_targets()` 里防重复写的守卫用的是普通 `OfflineError`，
   「文件已经在媒体库里」这件好事被当成失败上报；
2. `_sync()` 对以「归档失败」开头的任务一律自动重试，这条错误永远不可能变好，
   于是空转 5 次，提示还升级成「自动重试已停止」；
3. 任务表和文件表各说各话：任务写失败、文件能播，界面分别渲染，
   就成了「一边列着第 01 集、一边说 1 集失败」。

### 改法
- 新增 `ArchiveAlreadyInLibrary`，守卫改抛它，并带上文件行 id 与**归属任务号**；
- 归档流程接住它，按归属分两种：
  - 文件行挂在**另一条还活着的任务**上（同一天重下同一集）→ 本条是重复任务，
    直接删掉；**绝不把文件行抢过来**，否则原来那条任务的卡片会失去文件；
  - 文件行没有归属、或归属的任务已经不存在 → 接回本条，计成「已入库」；
- `_sync()` 增加自愈：失败但已有自己文件的任务 → 直接置 ready；
  留着「这一集已入库」错误、又没有自己文件的僵尸任务 → 删掉；
- 自动重试加黑名单 `_ARCHIVE_ERRORS_NO_RETRY`（归档冲突、目录占用、认不出集数、
  封装失败）：这些重试也不会变好，不再空转 5 次；
- 顺手修：删除单集文件后，若任务下已没有任何成品，把 `ready` 的任务一起收掉
  （全库扫描时发现积了 15 条「已完成但没有任何文件」的幽灵任务）。

### 验证
- 实机：大理寺日志 贰 的 13 条任务里那条幽灵失败已清掉，12 条全部 ready、
  12 个文件，媒体库不再出现「1 集失败」，卡片显示「已收 12 / 全 12 集」。
- 全库扫描：文件行指向缺失文件 0 条、失败但实际有文件 0 条、同集重复文件行 0 条。
- 测试：`test_offline_archive` 新增「重复任务不能抢文件行」用例，并更新
  「legacy 文件不被覆盖」用例为「任务应判 ready」；离线组 99 passed；
  `test_app.py` 67 passed。

## 2026-12-01（番剧详情新增「记录」分栏）

### 需求
想在番剧详情里看到这一部番的所有关联记录，按 A 方案（独立分栏）做；
经典 / 现代 / 立绘三种详情布局都要能用；设置里能关掉这个入口。

### 后端
- `database.timeline()` 增加 `anime_id` 过滤，只取这一部的事件；
- 新接口 `GET /api/anime/records?anime=<id>`：返回该番的观看 / 感想 / 评论，
  按真实时间倒序，并跟随「看番记录」里的显示开关（`show_watch_events` 等）。

### 前端
- 详情分栏加「记录」，条数直接显示在分栏上；打开详情时静默预取一次，不用等点进来；
- 卡片复用时间线那一套：主题 chip 和内容（含图片、集数 pill）都交给
  `renderRecordContent`，不再自己拼集数（否则会出现「本篇 11」显示两遍）；
- 左侧时间显示「月-日 / 时:分」两行——详情列表不按天分组，只给时刻会分不清是哪天；
- 三种布局都验过：立绘布局下 `--surface` 是半透明纸色，卡片会透出背景图，
  单独给它压了一层更实的底 + 5px 模糊。

### 设置
- 新增 `detail_records_tab`（默认开启），设置页「详情」里一行开关；关掉即隐藏分栏，
  已打开的分栏会自动退回概览；保存后立刻生效，不用重开详情。

### 验证
- 新增 `tests/verify_detail_records.cjs`：接口 12 条 → 分栏显示 12 → 卡片 12 张 →
  关闭设置后分栏消失 → 重新开启恢复；另验接口不会带出别的番剧的记录。
- 三种布局各截图确认排版与文字对比度。
- 回归：`verify_app_boot`、`frontend_source` 通过；后端 `pytest tests/test_app.py`
  67 passed（5 subtests）。

## 2026-11-30（设置项排版：把新加的那行改回常规样式）

### 问题
新增的「快速写记录的生效范围」自成一派：用 `switch-row` 包了一个 `secondary-button` 的
`select`（看着像按钮），状态还单独用 `<p>` 起了一行夹在两个设置行之间，
和上下「启用快捷键」「单集鼠标手势」的节奏完全对不上。

### 改法
- 改回标准结构：`.setting-row` + `<span><strong>标题</strong><small>说明</small></span>` + 裸 `<select>`
  （沿用全局 `select` 皮肤），去掉多余包装层和按钮类；
- 说明文字**不带 id**，交给 `settings-help.js` 收进标题右侧的「?」，行里只剩「标题 + ? + 控件」；
- 运行时状态单独用一个带 id 的 `<small id="hotkeyStatus" hidden>`，只在「任何地方」时出现，
  登记失败加 `.is-error` 变红；顺便补了 `.setting-row small[hidden]{display:none}`，
  否则会被 `.setting-row small{display:block}` 顶掉、隐藏不生效；
- 交互对齐同类项：选完**立即** `PATCH /api/settings` 并重新登记热键，不再等底部「保存设置」；
  同时把 `hotkey_scope` 从批量保存 payload 里移除，避免两处写同一个值。

### 验证
- 截图对比：三个相邻行行高、左对齐、控件右对齐一致；全局模式下多一行灰色状态小字，其余不变。
- 切换 app / global 后 `/api/hotkey/state` 与页面文案同步，文案为「已登记为全局快捷键：Ctrl + Shift + Enter」。
- 回归：`verify_app_boot`、`verify_global_hotkey`、`verify_quick_record_window`、`frontend_source` 全过。

## 2026-11-30（快捷键小窗：置顶卡片，记完自走）

### 现象
手账页面没开着时按全局快捷键，弹出来的是一个普通 Chrome 窗口：进任务栏、
会被别的窗口盖住、记完还得手动关，看着就是个浏览器窗口。

### 改法
`handbook/global_hotkey.py`：
- 窗口出现后套 `WS_EX_TOOLWINDOW`（不进任务栏、不参与 Alt+Tab），
  用 `SetWindowPos(HWND_TOPMOST)` 置顶，按鼠标位置定位并夹进工作区，尺寸 880×480；
- Chrome 建完窗还会自己摆一次位置，会把刚设的属性盖掉，所以隔 0.35s、0.9s 再补两遍；
- `--app` 交给已在运行的浏览器时窗口由别的进程创建，子进程 PID 靠不住，
  按「启动之后新出现的浏览器窗口」来认（`_dress_when_ready`）。

`static/modules/keyboard.js`：带 `#quick-record` 落地时记一个标记，
记录框关闭（保存或 Esc 取消）后 120ms 调 `window.close()` 自己退场，不用手动关。

顺带修一个误开窗口的 bug：SSE 每 25 秒主动断开一次再重连，那 1–2 秒空档里
`HUB.clients()` 是 0，正好按键就会莫名多开一个窗口。新增 `HUB.seen_recently()`，
4 秒内还有页面连过就仍走「复用页面」分支。

### 验证
- 独立小窗实测：不进任务栏 = True，置顶 = True，位置 (462,328) 与鼠标锚点一致，880×480。
- 新增 `tests/verify_quick_record_window.cjs`：带 hash 落地自动弹卡片、hash 清空、
  关闭后请求关窗；普通打开页面不受影响、不会误调 `window.close`。
- 分支判断：页面连着 → 只切前台；刚断开 0.x 秒 → 仍不开窗；完全没页面 → 才开小窗。
- 回归：`verify_app_boot.cjs`、`verify_global_hotkey.cjs`、`frontend_source.cjs` 全过。

## 2026-11-30（播放器：按住方向键快进）

### 需求
播放器的「快进 5 秒」只能一下一下点，按住没有任何反应。Kazumi 是按住临时提速。

### 参考 Kazumi 的实现
`lib/pages/player/player_keyboard_shortcuts.dart` 把按键分成三种事件：
KeyDown 触发普通动作并记下「这个键可以长按」，KeyRepeat 反复调 `onRepeat`，
KeyUp 调 `onRelease`。落到快进上是：
- `handleShortcutForwardDown`：记下当前速度；
- `handleShortcutForwardRepeat`：把速度提到 `defaultShortcutForwardPlaySpeed` 并显示 HUD；
- `handleShortcutForwardUp`：**如果提过速就还原**；没提过速（只是轻点）才跳
  `arrowKeySkipTime` 秒。

即：**轻点跳一档，按住提速，松手还原**。

### 改法
`static/modules/offline.js`：
- 快进键单独走 `pcForwardPress` / `pcForwardRelease`：按下 220ms 后进入提速档，
  系统连发（`event.repeat`）不重置计时，否则一直按也进不了提速；
- 松手时若进过提速档就还原倍速并**跳过**跳转，否则按原来的逻辑跳 5 秒；
- 加速倍率存 `handbook.player.prefs.holdSpeed`（默认 2x），在「跳过秒数」对话框里
  可选 1.5x / 2x / 3x；
- 画面顶部新增 `#pcHoldHint` 提示（「快进中 · 2x」），只在提速期间显示；
- 窗口失焦、切到后台、关闭播放器都会兜底还原倍速，避免松手事件丢失后卡在加速档。

其余播放器动作仍然一次一下，不受影响。

### 验证
新增 `tests/verify_player_hold_forward.cjs`：
- 按下 80ms 内不提速；320ms 后到 2x 且提示出现；
- 系统连发时倍速不抖动；
- 松手回到 1x、提示消失、且不额外跳转；
- 轻点只跳 5 秒、不改倍速；
- 按住期间窗口失焦会还原。

另跑 `frontend_source.cjs`、`verify_app_boot.cjs` 通过；纯前端改动，刷新页面即可生效。

## 2026-11-30（全局快捷键：在手账界面外也能唤起记录）

### 需求
快速写记录原先只在手账页面有焦点时生效。希望后台开着就能在任何地方按，
并且能选「只在手账页面」还是「任何地方」。

### 改法
后端新增 `handbook/global_hotkey.py`：
- 用 `RegisterHotKey` 登记组合键（ctypes，零依赖），独立线程跑消息循环；
- 触发时先 `bring_browsers_to_front()` 把浏览器窗口叫到前面，再通过 `HUB`
  把 `quick-record` 推给已连接页面；一个页面都没连上时用 `chrome --app=`
  开一个只带记录框的小窗；
- 键位解析支持 Ctrl/Alt/Shift/Win + 字母/数字/F1–F12/Enter/Space 等；
  不带修饰键直接拒绝（否则会把该键从所有程序手里抢走），并用
  `MOD_NOREPEAT` 防连发。

推送通道：`GET /api/hotkey/events`（SSE，25 秒主动断开、靠 EventSource 重连，
避免非 daemon 线程卡住关后台）；`GET /api/hotkey/state` 返回登记状态与错误原因。

设置项 `hotkey_scope`（`app` / `global`）：设置页「快捷键」下加了下拉框与状态行，
保存后由 `desktop.refresh_hotkey_scope()` 重新登记或撤销。多个绑定键只登记第一个。

前端 `applyHotkeyScope()` 在启动和设置保存后挂/摘 SSE；带 `#quick-record`
落地会直接弹记录框（小窗兜底用）。

### 已知限制（系统层面，无解）
前台是管理员权限窗口时不投递（UIPI 隔离）；UAC 提示与锁屏不投递；
独占全屏游戏可能吞键；组合键被别的软件占用时登记失败，状态行会显示原因。

### 验证
- 新增 `tests/verify_global_hotkey.cjs`：页面**不聚焦**时注入 Ctrl+Shift+Enter →
  记录框自动弹出；设置页下拉显示「任何地方」，状态行「全局快捷键已生效」。
- 切回「只在手账页面」：后台 `active=false`，全局注入按键无反应，
  页面内按 Ctrl+Shift+Enter 仍能弹出。
- 回归：`verify_app_boot.cjs` 通过；`pytest tests/test_app.py` 67 passed。

## 2026-11-30（片源站点证书链：按 Kazumi 的做法放行）

### 现象
AGE 片源检索报「证书有问题 · 这个站点的 HTTPS 证书无法验证」，
提示语断言「站点少发了中间证书，证书链不完整」。

### 排查
站点（`www.agedm.io`）实际下发了 3 张证书：叶子 + 两张**同主体**的交叉签名中间证书，
分别指向 Comodo 的 `AAA Certificate Services` 和 `SSL.com TLS RSA Root CA 2022`。
- `openssl verify -CAfile SSL.com根 -untrusted c2` → **OK**，备用链本身有效；
- 但 `c1 + c2` 一起给时 OpenSSL 报 `error 20` —— 它沿第一张（AAA 那条）找根，
  找不到就不回退到第二张；
- curl（Windows schannel）返回 200，node（OpenSSL）同样失败，交叉印证这是
  **OpenSSL 的链构建策略**问题，不是站点少发证书，也不是网络问题。

### 改法
`handbook/playback_network.py` 新增 `tls_context()`：片源请求统一使用
`CERT_NONE` 上下文，等价于 Kazumi 的
`badCertificateCallback = (cert, host, port) => true`。
要恢复严格校验：设环境变量 `ANIME_HANDBOOK_VERIFY_PLAYBACK_CERT=1`。

### 顺带修的误判
放行证书后 AGE 页面能拿到了，却被 `_is_challenge()` 判成拦截页 ——
因为站点登录框带 `id="captcha-image"`，而它被列在强信号里。
把 `captcha-image` / `sgcaptcha` 降级为弱信号（需同时满足「页面很小、链接很少」）。

### 验证
- 模块级：`request_public('https://www.agedm.io/')` → HTTP 200；
  设 `ANIME_HANDBOOK_VERIFY_PLAYBACK_CERT=1` → 仍报 `error 20`（开关有效）。
- 线上实例（重启后）：
  `GET /api/playback/search?rule=age&title=大理寺日志` →
  `{"items":[{"id":"http://www.agedm.io/detail/20200195","title":"大理寺日志","playable":true}]}`。
- 注：AGE 站自身搜索不索引「大理寺日志 贰」，只返回第一季条目，属站点数据问题。

## 2026-11-30（Ctrl+V 直接贴图）

### 现象
记录输入框只能点「插入图片」按钮选文件，从截图工具复制的图没法直接粘。
后端 `/api/record-images`（PNG/JPEG/WebP，8 MB 上限）和前端
`insertRecordImageFiles()` 早就有了，缺的只是「把剪贴板里的图捞出来交给上传」这一环。

### 改法
`static/modules/events.js` 纯新增 63 行、零删除零修改：

- `pastedImageName(blob, index, total)`：截图工具给的是无名 Blob（`name` 为空或
  `image.png`），补成 `粘贴图片-MMDD-HHMMSS[-N].png`，多张带序号，避免插入后分不清；
- `clipboardImageFiles(event, onError)`：从 `clipboardData.items` 里取
  `kind === 'file'` 且 `type` 为 `image/*` 的项；`items` 为空时回退读
  `clipboardData.files`（少数输入法只填 files）。非 PNG/JPEG/WebP 的跳过并提示；
- `bindRecordImagePaste(textarea, {...})`：绑 `paste`。**没有图片就直接 return、
  不 preventDefault**，纯文字粘贴仍走浏览器默认行为；有图时拦截，若剪贴板同时带
  `text/plain`，先把文字 `setRangeText` 补到光标处再插图。

挂载在 `#noteContent` 上，紧跟原有的 `bindRecordImageInput(...)`。

### 验证
- 新增 `tests/verify_record_paste.cjs`（Playwright 真实整页 + 存根后端），4 项断言全过：
  粘贴 PNG 被接管、发起上传、markdown 图片语法正确插入；纯文字粘贴
  `defaultPrevented === false`；GIF 不上传不插图但出现「只支持」提示。
  期间修正过一处错误断言：GIF 被过滤成空集合后不拦截才是对的行为
  （图文混排时文字部分才能正常粘贴），原断言写反了。
- 真实实例 `127.0.0.1:43127` 探针：线上下发 events.js 53799 字节含新函数，
  写作框文字粘贴未被误拦截，页面零未捕获错误。
- 回归：`tests/verify_app_boot.cjs` 整页冒烟通过；
  `pytest tests/test_app.py`（隔离数据目录）67 passed。
- 直接跑 `pytest tests/` 会因真实实例占用数据库报
  `attempt to write a readonly database`，属既有 K1 现象，
  用 `ANIME_HANDBOOK_DATA_DIR=$(mktemp -d)` 隔离即可。

### 范围
只有 `#noteContent`（快速记录）挂了粘贴。`#animeCommentContent`（番剧评论）和
`#recordShareText`（分享文字）本身没有图片上传入口，若也要支持需另接后端。

## 2026-11-27（封面一直空白：取图没走代理）

### 现象
老番的封面一直是空白，新番却有图。本地 `data/covers/` 里 530 部番只有 400 张缓存，
缺的几乎全是早期入的番（CLANNAD、银魂、攻壳、进击的巨人这些）。

### 查到的事实
- 530 部番在库里**都有** `image_url`，全部指向 `lain.bgm.tv` / `api.bgm.tv`，
  所以不是「没有地址」的问题；
- 这些图片**本身都还在**：用系统代理（`127.0.0.1:17891`）直取，
  238 攻壳、247 银魂、51 CLANNAD 全部 200 + 正常 jpeg；
- 但真实实例拿不到——因为 `SyncService.cover()` 里是裸 `urllib.request.urlopen`，
  **只走直连，不读系统代理**。bgm 的图片域名在很多网络里直连超时；
- 对比之下周表、番剧资料、角色信息一直是好的，因为它们走
  `ScheduleService.fetch()` 的「直连 ⇄ 系统代理」回退链。
  同一个站点的数据，两套传输，这才是最别扭的地方。

### 改法
把图片取回也接到同一条回退链上：

- 新增 `SyncService.fetch_image(url)` + `_read_image(request, timeout, proxy)`；
  先按已学到的偏好试（`ScheduleService._prefer_system_proxy`），失败换另一条，
  成功就记住，下次省掉必然失败的那次；
- `cover()` 与 `character_cover()` 都改成调它，删掉原来的裸 `urlopen`；
- 加 `MAX_IMAGE_BYTES = 12 MB` 上限，超过当失败，不把错误页/超大文件写进缓存。

### 验证
- **实测修复**：238（首访 30.8s，先探直连失败再换代理）、247 / 51（0.4s，已记住偏好
  且已落盘）全部 200；随后把剩下的 125 张一次性补齐，缓存从 400 → 525；
- 仅剩 398965、332655 两张拿不到，是 **bgm 侧真 404**（图片已被删），与代码无关；
- 新增 `tests/test_cover_transport.py` 9 例：直连成功不碰代理、直连失败回落代理并记住偏好、
  学过之后不再浪费直连、代理挂了回退直连、无代理时返回 None 不抛、超大响应拒绝、
  `cover()` 失败返回 None 供路由 404、成功才写缓存、角色头像共用同一条传输；
- 相关回归 107 例，1 例失败是 `test_hardening` 里 120 并发 + 0.3s 超时的既有 K1 现象，
  单独跑通过，与本次改动无关。

## 2026-11-27（重启后排队中的集：立即报错，不再静默等 15 分钟）

### 原来的行为

批量下载靠**进程内的批次线程**一集一集处理。程序重启后线程没了，剩下的
「排队中」任务永远没人接手——要等 900 秒超时逻辑慢慢把它判成失败。这期间
用户看着「排队中」干等，而且**同一集重新点下载会被「已在队列」挡住**。

### 改法

- 服务里维护一份「活批次正在排的集」名单（提交批次登记、轮到处理时移出、
  删任务/停批次时清掉）；
- 同步时发现一个「排队中」的任务**不在名单里**（= 重启后的孤儿）→ 立即判失败，
  报错写明「程序重启过，这个排队没接上，请回到播放器重新点下载」；
- 活批次里还没轮到的照旧等待（900 秒兜底保留）；
- 立即判失败还顺带解锁了重下：失败状态允许同集重新排队。

### 验证

- `tests/test_offline_state.py` 新增 3 例：重启后孤儿排队立即失败；活批次里的
  排队保持等待；孤儿判失败后同集能重新进队列；
- 离线全量 **183 例**通过；4 个相关前端验证脚本通过；后端已重启。

## 2026-11-27（全库卡片显示「N 集失败」，meta 拆成两行）

### 改了什么

- `library()` 给每张卡片算一个 `failed_count`（status=failed 的任务数；重试是原地
  翻状态，所以数的就是「还没修好的失败」）；
- 卡片 meta 拆成两行：
  - 第一行（灰色）：`已收 N / 全 M 集 · 已看 N`
  - 第二行（下载动态）：`正在下载 N 集 · 3 集失败`——「N 集失败」红字加粗，悬停
    提示「点开详情可以重试」；没有下载动态时整行不出；
- 失败的集有且只在详情页能重试（卡片点击仍是进详情，避免网格误触）。

### 验证

- `verify_offline_library_downloading.cjs` 更新：meta 双行断言 + 失败红字断言 +
  「下完的番只有一行」断言；6 个相关回归全过；
- 真实实例核对（注入三张示例卡）：下载中+失败、纯失败、无失败三种卡片均按设计
  显示；重启后接口逐卡带回 `failed_count`（当前真实库无失败，均为 0）。

## 2026-11-27（单集标记重做：下载中进详情格子，徽章统一圆形）

### 改了什么

**状态徽章化**（以前是数字下方挤两个 11px 图标，现在统一为 18px 圆形徽章浮在格角）：

- **已下载**：绿色徽章（右上角），下载图标（箭头入托盘），静态；
- **下载中**：琥珀色徽章，**同一个下载图标**，靠背景色和动画区分——箭头从顶部
  下落到托盘线、淡出、循环（`episode-dl-drop`），替代了原来的旋转效果；
  悬停显示「下载中 62%」；排队中/正在整理/已暂停各有文案；
- **有评论记录**：紫色气泡徽章——单独出现时占右上角，与下载徽章同时出现时
  让出右上、占左上，两颗互不打架；
- 数字永远居中，删掉了原来「数字上移 6px 给图标让位」的补丁。

**「下载中」接进详情格子**（审计 #1）：

- `syncEpisodeDownloadMarks` 从只认已入库文件，扩展为同时消费
  `/api/offline/state` 的 `jobs`——排队/下载中/整理中的集在详情格子上挂
  琥珀徽章；面板开着且有在跑的任务时每 4 秒刷新一次进度；
- 下载/入库完成后的角标刷新（原有链路）不变；同一集既有文件又在重新下载时
  以「下载中」为准，不两态打架。

### 验证

- 真实实例：已入库番详情 04/05 集绿徽章正确显示；注入下载中/排队中状态后
  变琥珀徽章并运行 `episode-dl-drop` 动画，title 分别为「下载中 62%」「排队中」；
- 9 个相关前端验证脚本全过。

## 2026-11-27（播放来源：两个规则入口改名字，不再撞车）

「规则管理 ▾ / 管理规则」字面几乎一样，分不清谁是谁。改成：

- **管理规则 ▾**：就在本面板展开操作区（新增 / 检查更新 / 移除等，日常都用它）；
- **更多设置 ↗**：跳去设置页完整管理（规则仓库搜索、默认片源等），箭头示意会离开本面板；
- 播放器工具栏里同功能的那个「管理规则」入口也统一改成「更多设置 ↗」，
  同一个动作不再有两个名字；悬停有提示「跳到设置页完整管理规则」。

## 2026-11-26（超分时控件也会按时收起；来源面板里直接管理规则）

### 一、修复：进度条/按钮有时收不回去（两个原因叠加）

**原因一（用户实际遇到的）**：控件上有键盘焦点就不收。用 Tab 选中过某个按钮、
或点过按钮后焦点留在上面时，`pcHoldControls` 里「焦点在控件上就保持显示」这条
规则会让 2.6 秒的收起永远不触发。
**修法**：删掉这条保持规则；收起时先把焦点从控件上拿掉（否则回车/空格会触发
一个看不见的按钮），blur 顺带唤醒的那一拍会压掉；收起状态下按 Tab 会把控制栏
叫回来，键盘操作不丢。

**原因二（弱显卡/软件渲染时叠加）**：超分画一帧能占住主线程一两秒，计时器被
一帧帧拖晚。
**修法**：超分按单帧耗时自动降频（一帧超过 120ms 就跳过等长时间，正常显卡行为
不变）；每帧画完后顺手补一次「该不该收起」的检查；播放中的 `timeupdate` 也检查。
另外 `player-idle` 时控件加 `visibility: hidden`，过渡没跑完也不会留一层看得见、
点得着的控件。

**验证**（真实实例、有焦点场景）：Tab 把焦点移进控件（`:focus-visible` 命中）→
3.5 秒后照样收起（`player-idle`）且焦点已交还、控件 `pointer-events: none` →
收起状态按 Tab 控制栏唤醒。连测三轮收起耗时 2.6–2.75 秒；菜单打开时控件照旧
保持；超分画布持续工作。

### 二、新增：播放来源面板里直接管理规则

面板顶部新增「规则管理 ▾」入口，点开/收起一个内联操作区，不用进设置页：

- **新增规则**：直接打开「新增自定义规则」编辑器；
- **检查更新**：与设置页同一个逻辑，提示「N 条规则可更新」；
- **已安装 / 规则仓库**筛选 + 规则列表：每条带 重命名 / 移除 / 下载 / 编辑规则 /
  更新 按钮，和设置页同一套操作；
- 每次展开都从「已安装」看起，不沿用上次在设置页留下的筛选；
- 「管理规则」（跳设置页完整管理）保留，两个入口并存。

实现：设置页与面板共用一套渲染（`renderRuleCatalogue` 同时渲染两处容器）、
共用状态提示（`setRuleManagerStatus`）与按钮禁用（`[data-rule-check]`）；
规则编辑器是对话框，从面板打开直接置顶。

**验证**：`verify_online_rules.cjs` 新增展开/收起、列表内容、新增规则打开编辑器、
aria-expanded 断言；真实页面核对 5 条规则的操作区排版与滚动。

## 2026-11-26（退出播放器，回到「播放来源」）

### 改了什么
以前关闭播放器（叉号 / 点背景 / Esc）会一路退回番剧详情，想换条线路得重新点一次「播放」。
现在关掉播放器会**原路回到「播放来源」**，并且：

- 刚播过的那条来源自动展开、自动重新检索，位置和退出前一致；
- 面板已经在下面一层时会被重新提到最上层（否则会被其它弹窗压住、点不到）；
- 点「切换规则」不会再多开一次（它本来就会打开面板）；
- 切到本地文件播放时不会把来源面板拉起来；
- 从粘贴链接直接播、没有对应番剧的，关闭后照旧（不强行开面板）。

实现上：`play()` 时记住「哪一部 / 哪一集 / 哪条规则」，`closeOfflinePlayer()` 在关闭在线播放后
调用 `resumePicker()` 重开面板；`openAnime()` 支持 `focusRule`，展开即检索。

### 验证
- 真实流程：来源面板选 baimao → 播放 → 点叉号 → 面板重新出现，标题「播放来源」，
  baimao 展开并显示「1 个结果」。
- `tests/verify_playback_errors.cjs` 新增：`focusRule` 会自动展开并检索、`resumePicker` 存在。
- `tests/verify_online_download.cjs` 增加接线断言（关闭后回到面板 / 切本地播放不拉起）。
- 前端 12 个验证脚本全部通过；顺带修好 `verify_online_rules.cjs` 里「切换规则后面板被
  历史弹窗压住」的失败（面板已打开时重开一次置顶）。

## 2026-11-26（播放来源：点站点名直接打开原网页）

### 改了什么
播放来源面板里，每个来源的名字变成链接，后面带一个小箭头「↗」——和播放器里的
「打开原网页 ↗」是同一个意思，不再多一个按钮：

- 有搜索页的站点：打开该站点对这一部的**搜索结果**（带上当前番名）；
- 没有搜索页（接口型规则/自定义规则）：打开站点首页；
- 新标签打开（`target="_blank"` + `rel="noopener noreferrer"`），不会把播放面板顶掉；
- 点站点名不会顺带展开/收起这一条来源（在 `<summary>` 里拦了事件）。

规则列表接口相应多返回 `base` / `search` 两个字段（都是规则文件里本来就有的公开地址）。

### 验证
- `tests/verify_playback_errors.cjs` 新增：站点名是带 ↗ 的链接、href 带上编码后的番名、
  `target=_blank`、没有站点地址时退回普通文字、点它不改变展开状态。
- `tests/test_xifan_preview.py` 断言规则列表带回 `base` / `search`。
- 真实页面核对：稀饭/AGE/baimao/DM84 的箭头链接分别指向各自搜索页，sorani 指向站点首页；
  前端 7 个验证脚本通过。

## 2026-11-26（「站点连不上」分清楚：证书问题 / 真的连不上）

### 现象
播放来源里稀饭和 AGE 同时显示「站点连不上：检查网络后重试」，看着像网络或代码坏了。

### 查到的事实
- **AGE**：站点的 HTTPS 证书只发了叶子证书，缺 SSL.com 的中间证书。浏览器和 curl 会自动
  补链，Python 的 `ssl` 不会，于是握手报 `CERTIFICATE_VERIFY_FAILED: unable to get local
  issuer certificate`。这是站点侧的配置问题，和这次改动无关（之前的审计里 AGE 就一直是「连不上」）。
- **稀饭**：接口偶发重置连接（前几天也遇到过一次），当时那一拍失败；复测 7 次全部正常。

### 改法
- 证书校验失败单列一个原因码 `site_certificate`，界面说「这个站点的 HTTPS 证书无法验证：
  换一个站点试试（不是你的网络问题）」，不再让人去查自己的网；
- 连接被重置 / 中途断开时**自动重试一次**（间隔 0.25 秒），偶发抖动不再显示成失败；
- 证书失败不重试（重试也没用，只会多等两秒）。

### 验证
- `tests/test_playback_error_codes.py` 新增 2 例：证书失败归到 `site_certificate` 且只请求一次；
  连接重置会重试一次并成功。
- 真实接口：AGE 返回证书提示；稀饭搜索 7/7 正常返回。
- 页面核对：稀饭 1 个结果、AGE「证书有问题」、baimao 1 个结果、sorani 1 个结果、DM84 无结果。

## 2026-11-26（换媒体库目录前先确认没有任务在跑）

### 原因
迁移只复制 `local_files` 里已入库的文件，但复制期间下载可能刚好完成、归档把新文件写进
**旧目录**：要么切换时的文件列表比对失败、白复制一遍，要么新文件留在旧目录里，界面显示
「已迁移 N 集」而媒体库实际多出/少了内容。

### 改法
- 迁移全程持有一个「换目录中」的互斥标记；
- 开始前检查：还有 `排队/下载中/整理中` 的任务就**直接拒绝**，并说清「还有 N 集在下载或整理，
  等它们完成后再换目录」；有归档线程正在跑也拒绝；
- 归档线程在换目录期间**等待**（最多 120 秒），等完再读配置、按新目录算路径——不会写回旧媒体库；
- 无论成功、失败还是被拒绝，标记都会在 `finally` 里释放，不会把后续归档永久卡住。

### 验证
- `tests/test_offline_migrate.py` 新增 3 例：下载中拒绝、归档中拒绝、归档等待迁移结束；
  原有迁移用例（复制/回滚/失败不动库/字体）全部保持通过（16 例）。
- 离线模块 **180 例**通过；接口实测同目录/空目录两个错误分支提示正常。

## 2026-11-25（状态不再被旧快照倒回去）

### 原因
同一个任务有好几处在写状态：进度轮询（每 3 秒）、批量队列、归档线程、用户点暂停。
以前都是「读出来 → 改 → 整行写回」，谁后写谁赢。于是：

- 一集刚入库，下一拍拿的是**旧快照**，又把它写回「下载中 / 正在整理」；
- 失败原因刚写进去，下一拍用 `error=""` 清掉；
- 批量下载完成那一刻，`_await_web_task` 把已经 ready 的任务改回 processing，归档线程再跑一遍。

### 改法：状态写入带「只允许从哪些状态改」
`OfflineStore.set_status(..., allow_from=(...))` 把判断和写入放进**同一条 SQL**
（`UPDATE ... WHERE id=? AND status IN (...)`），不是先读再写，天然没有竞态。
后台写入全部改成条件推进：

| 写入点 | 只允许从 |
|---|---|
| 进度轮询 → 下载中 | 排队 / 下载中（不再从整理中、已入库往回推） |
| 进度轮询 → 失败 | 排队 / 下载中 / 整理中（已入库不会被判失败） |
| 归档开始 → 整理中 | 排队 / 下载中 / 失败 / 整理中；写之前发现已是 ready 就直接收工 |
| 归档失败 | 排队 / 下载中 / 整理中 / 失败（不覆盖 ready） |
| 自动重试归档 | 仅失败（并发两拍只会生效一次，计数不会翻倍） |
| 批量等待完成 → 整理中 | 排队 / 下载中；没写成才排归档，已经 ready 的不再重跑 |
| 暂停 / 继续 | 排队 / 下载中 |
| 手动重试 | 仅失败（已入库会明确拒绝：「这一集已经入库了」） |

### 一并修的同类问题
1. **重启后卡在「正在整理」**：进程重启后归档线程没了，任务永远停在那儿。现在同步时若确认
   本进程没有归档在跑，会补排一次（归档会自己认出「已入库」或成品还在）。
2. **媒体库详情页的旧响应盖新数据**：轮询和「删除后刷新」会同时请求同一个详情，加了序号，
   晚到的旧结果直接丢弃（弹窗版原本就有这个守卫）。
3. **下载按钮的进度倒退回「下载 42%」**：轮询间隔 2.5 秒，接口慢时会重叠，加了「上一拍没回来
   就不再发」。

### 验证
- 新增 `tests/test_offline_status_race.py` 9 例：已入库/失败不会被旧快照改回、失败原因不被清空、
  正常进度照常更新、网站与 BT 两条轮询路径、批量完成不重排归档、重启后「整理中」自愈、归档在跑时不重复排。
- `tests/test_offline_retry.py` 的断言同步更新（自动重试多了 `allow_from`）。
- 离线模块 177 例通过；前端 12 个验证脚本通过（新增两处轮询守卫断言）。
- 重启后连续轮询三次，5 个任务稳定在 ready/100%，没有来回跳。

## 2026-11-25（链接打不开不再静默消失；识别「要人机验证」）

### 1. 打不开的条目留在原位，不再整条丢掉
以前链接不可用（`javascript:`、空 href、内网地址）的条目会被直接删掉：集数变少，后面没写
集号的集还会整体前移一位，点第 5 集播到第 6 集。
现在这些条目**保留并标 `playable: false`**，占住集号，带上原因：

- 搜索结果：显示成灰色划线的「（打不开）」，点不了，悬停能看到原因；
- 选集对话框：显示「打不开」，不默认勾选、不能勾选，也不进入批量下载；
- 播放/换线路/续播撞到这种集时，提示「这一集在站点上打不开：链接是脚本…」，而不是「没有这一集」；
- 后端 `play()` 直接拒绝这类集（原因码 `episode_unplayable`），不会拿 `javascript:` 去请求。

### 2. 跳过几条、为什么，说清楚并且能展开看
- 搜索提示变成「18 个结果 · 6 条打不开」；
- 结果上方多一条可展开的「6 条链接无法识别」，逐条列出「标题：原因」（脚本跳转 / 页内锚点 / 没有链接 / 内网地址）；
- 选集对话框的状态行写「这条线路有 N 集打不开…不会参与下载」；
- 一条都打不开时仍按「规则过期」报错并给「更新规则」——那种情况更新规则才有用。

### 3. 认得「人机验证」拦截页
站点挡爬虫时返回的不是内容页，而是一句「验证一下再继续」。以前这会被当成「没有可用的选集」，
让人白改规则。现在识别后单独报 `captcha`：

> 站点要求人机验证：先在浏览器里打开这个站点，通过验证后回来重试。

识别范围：Cloudflare（`cf_chl_opt` / Just a moment / Attention Required）、DDoS-Guard、
极验/滑块类页面（`geetest`、`请完成安全验证`、`滑动验证`），以及 403/503 状态下的拦截正文。
**防误判**：普通页面也会带 `challenge-platform` 脚本，所以弱信号必须同时满足「页面小于 20 KB」
且「几乎没有链接」才算拦截页（有专门用例守住）。

### 验证
- `tests/test_playback_error_codes.py` 增至 15 例：打不开的集占住集号不乱序、搜索保留打不开的结果、
  播放拒绝打不开的集、验证页识别、Cloudflare 403 识别、普通页面与带 Cloudflare 脚本的内容页不误判。
- `tests/verify_playback_errors.cjs`：打不开的结果禁用并带原因、可展开明细、计数一致、打不开的集不能勾。
- 真实接口核对：baimao 搜索 9 条全部可用、无 skipped；稀饭选集 8 集全部 `playable`；播放仍走快路径返回流地址。
- 另造了一条「混合链接」临时规则在真实页面截图核对（18 个结果 · 6 条打不开 + 展开明细），测完删除，原有 5 条规则未动。
- 后端相关 74 例、前端 7 个脚本通过。

## 2026-11-25（片源失败按「原因码」给出能照做的提示）

### 为什么改
以前搜索/选集出问题，界面只有「没有可用的选集」「没有可播放的地址」这类同一句话：站点改版、规则过期、这条线路没这集，长得一模一样，只能靠猜。

### 改了什么
后端在失败的响应里多带一个 `code`（`RequestProblem(..., code=...)` → `{"ok":false,"message":...,"code":"site_changed"}`），前端按码换文案与按钮：

| 原因码 | 界面怎么说 | 给什么动作 |
|---|---|---|
| `site_unreachable` | 站点连不上：检查网络后重试，或换一个站点 | 重试 |
| `site_changed` | 站点改版了，这条规则需要更新 | **更新规则**（就地更新并自动重新检索） |
| `episode_missing` | 这条线路没有这一集：换一条线路试试 | 换线路 |
| `no_media` | 这条线路拿不到播放地址：换一条线路，或打开原网页 | 换线路/原网页 |
| `not_found` | 站点上找不到这一部（可能已下架） | 换站点 |
| `rule_missing` / `rule_stale` / `site_mismatch` | 各自一句能照做的说明 | — |

具体原因（例如「片源站点返回 HTTP 404」）以小字保留在下面，不再是唯一信息。

### 一并处理「静默丢链接」
- 搜索：列表节点对上了、却一条链接都解析不出来时，不再返回「0 个结果」，而是明确说「站点返回了 N 条结果，但一条链接都解析不出来」，并标成 `site_changed`；部分丢时返回 `skipped`，界面显示「N 个结果 · M 条链接无法识别」。
- 选集：有集名但链接不可用的条目会记进 `skipped`；选集对话框写明「另有 M 条链接无法识别，已跳过」；点到缺的那一集时提示「第 X 集没能解析出来（另有 M 条链接无法识别）」，而不是让人以为站点没有。

### 验证
- 新增 `tests/test_playback_error_codes.py`（9 例）：规则过期、丢链接计数、空页面不误报、缺集、404/5xx、连接失败、播放接口拿不到地址。
- 新增 `tests/verify_playback_errors.cjs`：四句话各自对应、具体原因保留、检索失败给出「更新规则」并按 `action:"update"` 调用、缺集说明带跳过数。
- 真实接口核对：`rule_missing`、`not_found`、`site_changed` 三种码都能端到端返回；baimao 真实搜索仍是 9 条结果，无 skipped。
- 后端 110 例（相关模块）+ 前端 12 个脚本通过。全量 722 例中有 1 例既有的 sqlite 并发写失败（审计里的 K1，与本次无关）。

### 顺手修的测试
`tests/verify_rules_menu.cjs` 在详情页改版后一直失败：站点链接现在收在「⋯」菜单里，脚本没先展开那一层。已补上，现在通过。

## 2026-11-25（删掉的任务又被归档回媒体库）

### 现象
任务在「正在整理」时点「移除」，列表里消失；过一会儿媒体库里多出一集，有时还是打不开的半成品。

### 原因
整理是在后台线程里做的，删除只清了任务记录：线程不知道任务已经没了，继续封装、继续写库。等它写完，那一集就出现在媒体库里。

### 改法
- 删除还没入库的任务时，先给归档线程挂「停止标记」，线程在**写库前、写库后**各确认一次，一发现取消就回滚已发布的文件，安静退出（不记失败）。
- 删除动作本身会把这条任务**已经写出的成品**（文件 + 记录）一起收回，覆盖「刚好在删除前一瞬间写完」的窗口。
- 已入库的任务点移除仍然只删任务、保留文件——原有语义没变。

### 一并修的同类问题
**删单集文件时，如果这一集正在归档，归档也会把它写回来。** 现在删除会一并叫停对应任务的归档，并把任务标成「这一集的文件已被删除，归档已取消」，你还能自己重下或移除。

### 验证
- 新增 4 例（`ArchiveCancelTest`）：删处理中的任务会收回已写的半集；任务删掉后再跑归档不写库；已入库的任务删除保留文件；删单集文件会叫停归档并留下可读原因。
- 离线相关 **199 例**通过；前端 3 个验证脚本通过。

## 2026-11-25（稀饭动漫改成「普通规则站点」）

### 为什么改
「稀饭」以前不是普通规则站点：站点地址、接口地址、接口密钥写死在代码里，前后端各一份。站点一换域名，播放和下载同时废，在「管理规则」里改也没用——代码不读那份配置。目标是「把稀饭改成和通过规则加的网站一样」。

### 改了什么
1. **搜索改走通用路径**：直接用规则里的 `searchApiConfig`（地址、请求体、字段路径），不再按规则名特判。
2. **选集改走通用路径**：规则可以声明「站点自己给了线路编号 / 集编号 / 番名」，引擎就直接用真实编号；没声明才按标题推算。稀饭原先靠专用适配器，现在只是「规则里多写了几个字段」。
3. **播放地址签发变成规则能力**：需要调接口换播放地址的站点，在规则里写 `_handbook_play`（请求地址、请求体、响应字段），引擎按同一套模板去调；没这段就走原来的「打开播放页嗅探」。
4. **代码里不再出现稀饭的域名**：适配器常量全删，站点/接口地址都从规则取；前端判断链接也不再写死域名，而是按「已安装规则里谁认这个域名」去找，找不到直接说清楚。
5. **规则更新不再丢本地扩展**：以前只保别名，现在所有 `_handbook_*` 都保留，站点接口细节不会因为点一次「检查更新」就蒸发。

### 顺手修掉一个真实的播放问题
稀饭的视频直链在 `apn.moedot.net` 这个 CDN 上，**带 Referer 会直接回 400**。以前不看域名一律加 Referer，导致每次播放都探测失败、退回「开浏览器嗅探」的慢路（有时候点播放要等好几秒）。现在 Referer 只发给和规则同站的地址，直链能直接探测通过。

实测：`/api/playback/play` 返回 `{"url":"/api/playback/stream/.../main","format":"file"}`，取流 `206 video/mp4`。

### 验证
- 选集等价性：通用路径与旧适配器逐字段比对（番名、线路编号/名称、每集编号/ID/地址/标题）**完全一致**，已有播放历史与续播不受影响。
- 新增 2 例：规则驱动的播放接口（数字按数字发、缺 Origin 会被站点拒）、规则驱动的选集（用真实编号而非位置序号）。
- 规则/离线相关 137 例通过；前端 `verify_online_download`、`verify_library_bulk_ui` 通过。
- 以后再换域名：改规则里的 `baseURL`（和 `episodePage`/接口地址）即可，代码不用动。

## 2026-11-24（媒体库批量删除）

### 为什么加
删十几集要点十几次「删除 → 确认」，一集一次确认反而让人闭眼点确认。

### 怎么用
番详情右上角多了「批量」：

- 进去后每行左侧出现勾选框，可点行勾选，也可以「全选 / 取消全选」；
- 底部一条操作条：`已选 N 集` / `全选` / `删除选中（N 集）` / `取消`；
- 只在按下「删除选中」时**确认一次**，写清楚删几集、直接从硬盘删、不进回收站；
- 删完留在当前页并刷新列表与卡片计数；被占用删不掉的那几集会单独报出来（例如「已删除 9 集，1 集没删掉：文件删除失败…」），不会整批放弃。

### 实现
- 后端新增批量删除：`mode: "files"` + `episode_keys`，逐集调用原来的单集删除，收集失败项后一起返回；单批上限 500 集。
- 单集删除的逻辑没动（删文件 + 删字幕 + 清记录），批量只是在外层循环。
- 「批量」是详情页的一个临时状态，返回媒体库或换一部番都会自动退出，不会把勾选带到下一部。

### 验证
- 后端 2 例：批量删除会真删文件并清记录、没有记录的集单独报失败、空选择被拒。
- 新增 `tests/verify_library_bulk_ui.cjs`（连本机跑，只做选择不真删）：勾选框数量、点行勾选、全选/取消全选、按钮文案与禁用态、退出批量后单集按钮回归。
- 接口实测：不存在的集返回 `deleted: 0` + 明确失败原因；空数组被拒。

## 2026-11-24（修：同一列表里「看过」的行和别的行不像一套 UI）

### 现象
两部番的媒体库详情看着不一样：一部的每行有淡绿底、左侧一条 3px 竖条；另一部是纯白细边框。用户以为是两套组件。

### 原因
其实是同一段代码里的一个状态类：`看过` 的集会给整行加底色、左侧竖条，并把内边距从 13px 改成 10px。于是「全看过的番」和「一集没看的番」看起来像两种设计；同一部番里看过/没看过也会混排成两种。

### 改法
行本身的底色、边框、内边距对所有集一律相同，只保留「集号变深绿」这一个文字级提示；「看过的集」信息本来就在明处——`看到 9:28` 和按钮变成「继续」。功能没少，长相统一了。

### 验证
- 用同一份 DOM 量了两部番的行：宽 728、高 70、底色、边框宽度、左内边距完全一致，只剩集号颜色不同。
- 截图核对：两部番的三行结构与按钮位置一字不差。

## 2026-11-24（补：批量下载的「原视频名」整列都是同一集）

### 现象
网站资源批量下载的番（例如 Grow Up Show、攻壳机动队），媒体库每集的第三行全都写着同一句「第 8 集 · 那是我一直想要的东西」，看起来像"这几部用了另一套 UI"。

### 原因
批量下载时只传了一个标题——就是**当前正在播的那一集**的标题，后端把它套给了整批任务。归档时这个标题又被写进文件记录，于是整列一样。

### 改法
- 选集对话框提交时，**每一集各自拼标题**（番名 · 第 XX 集 · 本集标题 · 线路）交给后端。
- 后端保留了兜底：老调用方只给一个标题时，按集号改写。
- 读旧数据时纠正显示：网站资源任务的标题集号与所在集不符时按本集改写，并丢掉那句属于原来那一集的集名（这句留着就是错的）；种子原名一个字不动。

### 验证
- 新增 2 例：批量入队后两个任务的标题各自带自己的集号；老数据读出来会把「第 8 集」改成文件所在集。
- 真实页面核对：5 集分别显示 `第 08/09/11/12/13 集 · 稀饭新番主线-1`；磁力番仍是原始发布名。

## 2026-11-24（修：同一媒体库，两部长得不一样）

### 现象
两部番的媒体库详情排版不同：一部每集三行（第 X 集 / 字幕组 · 大小 / 原视频名），另一部只有两行，来源写着「来源未知」，原视频名也没有。

### 结论：是 bug，不是设计
三项差异里只有两项是"看数据"，另一项是解析失败：

| 差异 | 性质 |
|---|---|
| 来源标签（字幕组 vs 来源未知） | **bug** |
| 第三行「原视频名」有无 | **bug**（同源） |
| 「内封字幕」标签 | 数据：有字幕文件才显示 |
| 「继续 / 播放」按钮 | 数据：看过一半才是显示「继续 + 看到 mm:ss」 |

### 原因
早期任务没记集号，界面就从任务标题里用正则抠 `[04]` 这种方括号数字来认集。`[云光字幕组] … [04]…` 抠得出来，`[Dynamis One] Yowaki Max - 06 …` 这种 `- 06` 的命名抠不出来，于是那一集的来源和原视频名都丢了。

### 改法
文件记录里本来就存着「产出它的任务号」（`local_files.media_id`），直接按任务号把来源取回来，不再猜标题格式；老的「从标题抠集号」保留作兜底，没有任务号的历史数据照旧能显示。

### 验证
- 新增 2 例：按任务号取来源（`- 06` 这种命名也要正确）、没有任务号时旧的方括号兜底不回归。
- 离线状态/媒体库/下载等 66 例通过，3 个前端脚本通过。
- 真实页面核对：该番两集现在都显示「黒ネズミたち · 906 MB · 内封字幕」+ 原视频名，和另一部结构一致。

## 2026-11-24（失败的一集不再消失，可原地重试）

### 现象
批量下载第 8、9、10 集，第 8 集失败后，媒体库里只剩成功的和正在下载的——失败的那集**从列表里消失了**。用户要重试只能回播放器、重新选规则、重新选集。

### 参考 Kazumi
它的集条目有六种状态，失败集**始终留在记录里**：左边红色感叹号徽标，状态文案直接写错误原因，右侧永远有「重试」和「删除」。重试是拿记录里的番剧 + 插件 + 集号**重新解析地址**再下一次，不需要用户回到播放页。暂停用的也是同一个「重试」入口（继续）。

### 改法
1. **任务里记住「怎么再找到这一集」**：`local_media` 新增 `source_ref`（规则 / 片源 / 线路 / 集 ID 的 JSON），单集下载和批量下载都会写入。旧库启动时自动补列，旧任务原样保留。
2. **原地重试**：新增 `POST /api/offline/web-retry`，用记录下来的片源信息重新解析地址，然后照常下载；清掉上一次的错误、进度归零。任务状态是「下载中/排队/整理」时拒绝重复点，已入库的直接说清楚。
3. **失败集留在原位**：
   - 侧栏媒体库的番详情（用户日常看的那个）新增失败行：红色感叹号徽标、失败原因、`重试` / `移除`，顶部提示补「N 集失败」；没有任务时这块照旧不显示。
   - 「本地文件」弹窗里的「出问题了」也改用新接口：有片源信息的显示「重试下载」，没有的（老任务）不给死按钮，改成一句「回播放器重新点『下载』」。
4. 成功的下载、进行中的任务、暂停/继续、归档失败重试、订阅，全部保持原样。

### 边界
- 这次之前创建的失败任务没有片源信息，**不能**原地重试；回到播放器重下一次即可，那一行会被复用并补上片源信息，之后就能重试了（实测接口对这类任务返回「这条任务没有留下片源信息，请回到播放器重新点一次『下载』」）。

### 验证
- 后端新增 2 例：失败集保留 + `retryable` 为真 + 重试调用解析并回到下载中；没有片源信息时拒绝并给出可照做的提示。离线全量 **189 例**通过。
- 新增 `tests/verify_offline_retry_web.cjs`：失败集不被隐藏、有片源信息给「重试下载」且点击打到新接口、缺信息时不给按钮但给出口；8 个前端脚本全过。
- 真实页面核对：番详情显示「2 集失败」，两行分别写着各自的失败原因与「移除」；接口对两条老任务返回明确提示。

## 2026-11-24（下载进度展示对齐 Kazumi）

### 先看 Kazumi 是怎么做的
翻它的下载页与组件，进度不是一条「百分比」了事，而是三层信息：

- **数据来源**：每个分集记 `progressPercent`、`downloadedSegments/totalSegments`、`totalBytes`，速度单独按「最近一次统计窗口」算，状态是 `pending / resolving / downloading / paused / failed / completed` 六态。
- **更新方式**：下载线程每下一个分片就回调一次进度，界面直接重绘，所以进度条是"一步步走"的。
- **呈现**：按番一张卡片（封面 + 番名 + 「3/12 已完成 · 2 项进行中 · 2.4 MB/s」+ 平均进度条），展开是每集一行；每行左边一个**圆形状态徽标**（下载中是进度环、暂停是暂停图标、失败是感叹号、排队是时钟、完成是勾），中间集名 + 状态文案 + 线性进度，右边按状态给播放/暂停/继续/删除。
- **状态文案**：下载中 `42% · 5/12 分片 · 1.2 MB/s`；已完成 `已完成 · 1.2 GB`；暂停 `已暂停 · 42%`；失败直接写原因。

### 手账这边怎么落
手账的进度来自后端轮询（有任务时 3 秒一次，空闲 15 秒），这次把「信息密度」和「视觉层次」补到同一水平，不改下载逻辑：

- **整体概览**（新增）：`正在下载` 标题下多一条浅绿条 —— 「2 集在下载 · 1 集排队 · 1.2 MB/s」+ 右侧平均百分比 + 一条细进度条。任务多时先看这一条就够。
- **任务行左侧徽标**（新增）：下载中是一个跟着百分比走的绿色**进度环**（纯 CSS 画，无额外请求）；暂停/排队/整理/失败各自一个图标，整理中的图标会转。
- **明细行**（增强）：网站资源显示 `5/12 分片`，磁力任务显示 `256 MB / 2.0 GB`，都带速度、剩余时间、做种数。后端相应补了 `downloaded / segments / done_segments` 三个字段。
- **暂停态**：标签仍是「已暂停」，明细里补上百分比（原来只有进度条，看不出暂停在多少）。
- **排队/整理**：不再显示「暂停」按钮 —— 点了只会弹「还在排队，等开始后再暂停」。
- **无解失败**：解析失败/中断/排队超时这类没有可续线程的任务，不再给「重试」按钮（点了只会报「地址已失效」），改为一句「回到播放器重新播放这一集，再点『下载』」。

### 验证
- 新增 `tests/verify_offline_progress.cjs`：概览文案与平均进度、下载中进度环、分片/体积明细、暂停百分比、排队无暂停按钮、无解失败无重试按钮。
- 后端 `live` 字段变更后回归 **187 例**通过；7 个前端脚本全过。
- 视觉上仍是原有浅绿/白卡风格，只在任务区多了徽标与概览条。

## 2026-11-24（详情页新增「从网站下载」入口）

### 名字：不叫「网站嗅探」
「嗅探」是抓包术语，用户看到只会疑惑"嗅什么"。这个动作本质是**从在线播放的站点把这一部抓下来**，所以叫「**从网站下载**」——动词和来源都写清楚了。

### 菜单分组：把两种下载分开放
详情页「⋯」菜单原来只有「找资源」，容易被当成唯一的下载方式。现在：

- 小标题「**下载**」
  - **找资源（磁力）**：按番名搜蜜柑的种子，交给 qBittorrent；订阅新集也在这里（原来的行为完全不变，只补了「磁力」二字和悬停说明）
  - **从网站下载**：从在线播放的站点抓取（复用已有的网站资源下载能力）
- 小标题「**番剧**」：相关番剧、更换详情壁纸
- 站点链接照旧

订阅属于磁力那条线（订阅的是蜜柑的发布），所以留在「找资源（磁力）」里，不在新入口里出现，避免"订阅了却不知道下的是什么"。

### 流程：选站点 → 选线路 → 选集 → 入队
点「从网站下载」打开的是**播放来源面板的下载模式**（标题写「从网站下载」），按已安装规则逐条检索这一部；点某条结果不再播放，而是读取该线路的选集，直接弹出**选集对话框**（和播放器里那个是同一个），勾多集后走批量下载队列。

- 默认勾选「下一集没看的」，可以再勾别的，也可以全选。
- 只勾一集时同样走批量接口（这里没有正在播的播放令牌，不能偷懒走单集捷径）。
- 下载进度照旧在媒体库卡片与单番视图看。
- 播放路径没动：同一次打开如果点的是「播放来源」入口，行为与以前一致。

### 验证
- `tests/verify_online_download.cjs` 扩到覆盖两件事：菜单结构（下载分组、两个入口、与番剧分组分开）与「下载模式把标题改成『从网站下载』、播放模式仍是『播放来源』」；另外守住播放路径没被改坏。
- 其余自包含前端回归（retry / paused / polling / missing_files / library_downloading）全过。

## 2026-11-24（媒体库能看到下载进度了）

### 原来为什么看不到
「媒体库」有两个层次：
- **单番视图**（从详情页进来）：有「正在下载」区域，排队中 / 百分比 / 速度 / 暂停 / 移除都在这里；
- **全库视图**（从动漫库侧栏进来）：只聚合**已经入库**的番，`library()` 把「文件全不在」的番直接跳过。

于是刚点完下载、一集都还没落盘的时候，全库视图里**一个番都没有**——看起来像没开始下载。而且全库视图的轮询只刷单番状态，卡片也不会自己动。

### 改法
- 后端 `library()` 现在把**有活动任务的番**也聚合进来：新增 `active_count`（在下载几集）和 `active_progress`（这几集的平均进度）。没有成品文件时 `file_count` 为 0、也不再给「继续观看」入口。
- 全库卡片：右上角角标从容量换成「**下载中 42%**」（暖色），元信息变成「正在下载 3 集 · 已收 2 / 全 12 集」，下面多一条暖色细进度条；点卡片进单番视图就能看到每一集的真实进度与暂停/移除。
- 轮询：媒体库视图在「本地文件」页签下每 3 秒静默刷新（不闪「加载中」），有番在下载时按快节奏跑，切回标签页立刻补一次。

### 验证
- `tests/test_offline_library.py` 新增 3 例：只有任务没有成品的番要出现、进度按活动任务取平均、已完成的番不再算「下载中」。
- 新增 `tests/verify_offline_library_downloading.cjs`：验证角标文案、额外进度条、没有成品时不出现「继续观看」、已下完的卡片不受影响。
- `verify_offline_retry / paused / polling / missing_files`、`verify_online_download` 全过；离线后端 57 例通过。
- 顺带把 `verify_offline_library.cjs` 里写死番名的断言去掉（它连的是本机真实库，谁最近更新过就排第一），改成断言「卡片有名字」。

## 2026-11-24（修：规则站点换域名后「无法播放」）

### 现象
播放器里切换规则、搜到结果后自动点开，状态栏变成「无法播放」，提示「番剧链接与所选规则站点不一致」。

### 原因
规则里写死的站点地址和站点现在实际所在的域名不是一个：
`baimao.json` 里 `baseURL` 是 `https://www.baimaodm.com/`，但这个域名现在 **301 到 `www.bmddm.com`**。
搜索页跳转之后，页面里的结果链接自然是新域名；而 `catalogue()` 的校验只拿「规则里配置的域名」比对，于是把自家的新域名判成了外站，直接拒掉。

这不是规则写错，是站点自己换了域名——所有「配置地址会跳转」的规则都会踩到。

### 改法
- 校验用的域名集合 = 规则配置的域名 **＋ 这条规则实际跳转到的域名**。搜索落地的域名、详情页跳转后的域名都会被记住，且**按规则分开记**，不会串到别的规则。
- 域名不匹配时再探一次规则首页（`baseURL`），跟随跳转拿到当前域名并缓存 10 分钟，之后都按新域名校验；网络失败就按原样报错。
- 报错文案补上了实际域名和规则域名，下次再遇到一眼能看出是「站点换域名」而不是「规则坏了」。
- 仍然只放行这条规则自己的站点：无关域名照旧拒绝（有用例守着）。

### 验证
- 新增 `tests/test_playback_rule_hosts.py`（6 例）：域名按规则隔离、搜索落地域名记忆、跳转发现与缓存、新域名放行、外站仍拒绝。
- 用真实站点跑了一遍探测：规则里是 `www.baimaodm.com`，实际跳到 `www.bmddm.com`，与现场一致。
- `test_link_rules` / `test_xifan_preview` 回归通过（后者里有一个用例依赖 lxml，本机没装，属环境限制）。

## 2026-11-24（电脑版：选集批量下载）

### 点「下载」先进选集，再批量入队
播放器工具条原来的「下载本集」改成「下载」：点开是一个选集对话框，列出这条线路的全部集数，当前正在播的那集已经勾好，可以继续勾别的，底部按钮直接显示「下载选中（N 集）」。

- 每行右侧标出状态：**已入库**（绿）/ **在下载**（橙），不用切到媒体库才知道哪几集有了。
- 顶部「全选 / 取消全选」+「已选 N 集」；只有一集的线路不弹框，直接下载。
- 只勾当前这一集时仍然走原来的单集接口（复用正在播的解析结果），不重复解析。

### 队列：一集一集解析、一集一集下
新增 `POST /api/offline/web-download-batch`，先按「番 + 集」建排队任务，再由一个后台线程串行处理：解析这一集的地址（走和播放完全相同的规则解析）→ 下载 → 等它下完 → 再处理下一集。

- 一次点十几集不会同时开十几路，源站压力和一集一样。
- 同一集已经在下载或已入库的直接跳过，返回 `queued` / `skipped` 两个数，界面据此提示「已加入 8 集，2 集本来就有」。
- 某一集解析失败只让那一集变成失败（提示「解析这一集失败：…」），后面的集继续，不会整批中断。
- 排队中的集在媒体库里显示「排队中」，开始下载后照常显示百分比与速度。暂停排队中的集会提示「还在排队，等开始后再暂停」。

### 顺手修掉的两个并发问题
- **归档被排两次会把已完成判成失败**：心跳和请求线程可能各排一次归档，第一次入库并清掉中转目录后，第二次看到空目录就报「没有成品」。现在归档前复核状态、失败前先确认这一集是否已经入库，已入库的一律认完成。
- **任务号跨库串台**：`web_download` 的下载注册表和 `_ARCHIVING` 原来只按任务号记，切账号后新库的 #3 会和旧库的 #3 撞。现在都按「库路径 + 任务号」记；批次线程发现库被切走或删掉会立刻停手。

### 验证
- `tests/test_offline_web_download.py` 增到 16 例：批量入队/跳过已有、串行顺序（第二集解析必须在第一集下完之后）、单集失败隔离、空选集拒绝，以及原有的下载与归档全链路。
- 回归：离线/媒体共 **184 例**通过（`test_offline_*` / `test_media`）。
- 前端 `tests/verify_online_download.cjs` 覆盖：按钮位置、对话框结构、单集/批量两个接口的分流、集名转义、勾选态渲染。
- 已知边界：批次只活在进程内，程序重启后排队中的集会变成「下载已中断」，需要回播放器重点；一次最多 60 集。

## 2026-11-24（电脑版：网站资源也能下进媒体库）

### 入口跟着「正在播的这一集」走
Kazumi 的下载按钮在播放器里——因为网站资源的真实地址只有解析之后才知道。手账沿用同一个位置：在线播放时，线路下拉框右边多一个「下载本集」，和「切换规则 / 管理规则 / 打开原网页」同一行，样式一致。点下去按钮变成「提交中… → 下载 42% → 正在整理… → 已入库」，失败会还原成「重试下载」并提示原因。

- 下载的是**当前正在播的那一份地址**：播放解析结果按令牌留在内存里，下载直接复用，不会出现「播的是 A 线路、下的是 B 线路」。令牌过期（90 分钟）或程序重启后失效，按钮会明确提示「重新播放后再点」。
- 没有番剧上下文（直接从链接打开）时不允许下载：归档要写进 `[bgm-番剧id]` 目录，凭空猜一个只会污染媒体库。
- 同一集重复点不会叠任务，第二次直接返回已有那条。

### 下载器：HLS 与直链都认
新增 `handbook/web_download.py`，纯标准库实现（沿用 `playback_network` 的公网校验，沙箱模式放开回环便于测试）：

- **HLS**：master 列表挑最高码率 → 解析分片 / `EXT-X-KEY`（AES-128）/ `EXT-X-MAP` → 4 路并发下载、单分片失败重试 3 次（1/3/9 秒退避）→ 把播放列表重写成指向本地 `seg_00000.ts` / `key_0.key`，交给既有归档流程 remux 成 mp4。
- **直链**：`.part` 断点续传（`Range` + `Content-Range` 校验，遇到 416 或服务器忽略 Range 自动从头下），完成后改名。
- **拒绝直播流**（无 `EXT-X-ENDLIST` / `PLAYLIST-TYPE:VOD`）：没有终点就没法算进度，也没法入库。
- 进度按分片数算，直链按字节算；速度是 0.8 秒窗口的滑动值，`ETA` 由剩余字节推出来。

### 和 BT 共用一套记录与归档
- `local_media` 增加 `source_kind`（`''` = 种子，`'web'` = 网站资源），老库启动时自动 `ALTER TABLE` 补列，旧任务一行不动。
- 归档拆成「定位文件」与「入库」两段：种子从 qBittorrent 找，网站资源从自己的中转目录找（`<下载目录>/.web-<任务号>/`），后半段 remux + 抽字幕 + 写 `local_files` 完全复用。归档成功后删掉中转目录，不留第二份。
- 暂停 / 继续 / 重试 / 移除都按 `source_kind` 分流：网站资源操作的是内存里的下载线程，种子仍然交给 qBittorrent。
- 媒体库「出问题了」里，网站资源的按钮写「重试下载」——失败多半是没下完，不是整理失败；地址失效时提示回播放器重点一次。

### 验证
- 新增 `tests/test_offline_web_download.py`（11 例）：master 选最高码率、AES key 落到本地播放列表、直播流拒绝、直链下载与 `Range` 续传、任务复用、删除清理中转目录、直链下载→归档→`local_files` 全链路、播放令牌取回。
- 回归：`test_offline_*` / `test_media` 共 149 例通过；前端新增 `tests/verify_online_download.cjs`，`verify_offline_retry / paused / polling` 恢复通过。
- 顺带修了三个离线前端验证脚本：设置面板搬进主设置后，它们只注入离线面板，启动时会因为找不到设置输入框报错（与用例本身无关），现在把设置加载换成空实现。
- 未覆盖：`test_app` / `test_hardening` 需要 `Pillow`，本机 Python 环境没有该依赖，无法运行（与本次改动无关）。

## 2026-11-23（同步瘦身 format 2 / 安卓 1.0.28）

### 只同步「用户产生、别处拿不到」的数据
原来把 9 张表的全部列整体上传，528 部番的库一次 **3773 KB**，其中 64% 是集名/集日期这类能从 bgm API 重新抓的缓存。现在改成 format 2：

- **anime** 只带：`id`（bgm 条目 id）、名称/原名/封面地址、`collection_type`（收藏夹）、`active`、`watched_episodes`（进度）、`personal_score` / `personal_rating_text`、`custom_sort_order`、`collection_added_at`、`kazumi_position`、`updated_at`。**不再带** `summary`（450 KB）、`episode_count`、`air_date`、`bgm_score/rank`、各种 `*_synced_at`（约 100 KB）。
- **episodes** 压成 `[bgm编号, 集名, 类型]`（类型 0 省略），8787 集从 2281 KB → 184 KB；手机端选集、连播、进度仍可用。
- **settings** 只同步内容类（记录标签、记录身份别名、bgm 源、追番隐藏、详情链接、主题、每日起点）；快捷键、侧栏顺序、列数等界面偏好留本机。
- **events / 自建榜单 / 自定义收藏夹** 完整保留——这是唯一丢了找不回的数据。
- 实测：**3773 KB → 870 KB，省 77%**（每天 10 次 ≈ 255 MB/月，坚果云免费额度 1 GB 用 25%）。

### 配套的恢复逻辑与兼容
- 导入兼容 format 1/2：缺的列用数据库默认值，紧凑分集还原成 `bgm:<id>` 键的完整对象（保留 `id`，否则键会退化成「类型:集号」，进度对不上）。
- `enrich_missing` 增加判断：分集存在但**集标题为空**（同步恢复的特征）时自动补一次 bgm 集信息，不依赖「悬停显示集标题」开关。
- 合并结果直接压成导出同构的行，且 `tables` 键顺序与 `CLOUD_TABLES` 一致——否则 hash 会因 JSON 顺序不同而每次都被判为「有改动」。
- 设置按 key 合并：本机已有优先，另一端新增的键补进来。

### 安卓 1.0.28
- `RecordStateMerger` 合并后声明 `format = max(本机, 云端)`，避免把紧凑分集当旧格式解析。
- 分集读取兼容紧凑三元组（`episodeEntry`），旧数据与桌面新数据都能正常选集/连播。
- 回归：新增 `tests/test_cloud_state.py`（导出体积与字段、往返无损、旧格式兼容、合并版本与设置合并），`test_app` / `test_webdav_account` / `test_webdav_kazumi` / `test_note_versions` / `test_audit_regressions` 全过。

## 2026-11-23（安卓 1.0.27：播放器内下载本集）

### 补齐 Kazumi 式的下载入口
之前「本机视频」只能读电脑端拷进来的文件，手机上没有下载入口。现在播放器 ⋮ 菜单有「下载本集」。

- **入口**：播放器 ⋮ → 「下载本集」，下载中显示百分比，完成提示「可在『本机视频』离线观看」；片源面板不再负责文件选择。
- **落盘位置**：App 自己的媒体目录 `Android/data/com.animehandbook.mobile/files/media/番名 [bgm-编号]/番名 - 01.mp4`，与电脑端下载流程的归档结构一致。
- **两种片源**：直链 mp4/m4v/webm 走单文件下载（先写 `.part` 再改名，避免半截文件入库）；HLS（m3u8）下载全部分片，同时处理 `EXT-X-MAP` 初始化段与 `AES-128` 密钥，重写播放列表后整目录保存为 `番名 - 01.hls/`，播放走回环媒体的 `/m/<token>/playlist.m3u8`。
- **与媒体库打通**：「本机视频」的扫描现在合并两处来源——App 下载目录 + 用户授权的 SAF 目录，同一部番按文件夹名合并；下载完成的文件无需拷贝即可离线播放。
- **异常处理**：非 HTTPS 片源拒绝；HTTP 非 2xx、空文件、分片缺失都会报明确原因；取消下载会清理半截文件/目录；同一集重复点击不会并发下载。
- 菜单项从 9 个增到 10 个后底部会顶出屏幕：`.mp-menu` 限制 `max-height` 并可滚动，画中画等最后一项不再被裁。
- 下载入口对回环地址（预览/本地媒体服务）放行，其余仍只认 HTTPS。
- 回归：`verify_mobile_player` 新增步骤 9c（菜单触发下载、参数校验、进度与完成回写），5 个安卓回归全过。

## 2026-11-23（安卓 1.0.26：内置弹弹play 凭据）

### 手机版不再需要重填 AppId / AppSecret
桌面版填过的弹弹play 官方源凭据，现在会随安装包带到手机：首次启动自动写入本地设置，打开弹幕即为「官方源」可用状态。

- **来源**：从桌面手账浏览器 localStorage 的 `handbook.danmaku.settings` 读取，写入 `assets/danmaku-defaults.js`（`window.HANDBOOK_DANMAKU_DEFAULTS`）。
- **生效规则**：只在本地**从未填写过**任何 AppId/AppSecret 时补默认值；用户之后在「弹幕设置」里改过，就以用户的为准（不会被覆盖）。
- **链路**：`app.js` 启动与 `player.js` 初始化各补一次（直接进播放器也能生效），凭据经共享的 danmaku 模块随请求体传给原生签名（原生限定只发往 `api.dandanplay.net`）。
- **安全**：`danmaku-defaults.js` 含密钥，已加入 `.gitignore`，不进公开仓库；公开仓库构建出的 APK 没有该文件，缺省时应用照常运行，只是需要手动填写。

## 2026-11-23（安卓 1.0.25：应用图标）

### 补上缺失的桌面图标
之前 `res` 里只有 `styles.xml`，桌面显示的是系统默认机器人。

- **设计**：紫色渐变底（#8A63D2 → #6B46C1 → #452A7A）+ 白色页面 + 紫色播放三角 + 两条淡紫文字线，表达「手账 + 播放」；与 App 内主色一致。
- **自适应图标**：`mipmap-anydpi-v26/ic_launcher(_round).xml` + `drawable/ic_launcher_foreground.xml`（矢量，108dp）+ `ic_launcher_background.xml`（渐变），Android 8+ 的方形/圆形/主题色（monochrome）都能正确裁切。前景内容收在 66dp 安全圆内（外接半径 32dp），Pixel 的圆形遮罩不会切到页面四角。
- **兜底 PNG**：mdpi 48 / hdpi 72 / xhdpi 96 / xxhdpi 144 / xxxhdpi 192，方形与圆形各一套，兼容个别不认自适应图标的启动器。
- 清单补 `android:icon` / `android:roundIcon`；已确认图标打进 APK（`res/mipmap-*`）。

## 2026-11-23（安卓 1.0.24：本机视频改为手账离线媒体库）

### 「本机视频」不再是不挑文件的通用播放器
对照 Kazumi 的下载目录服务（`download_directory_service.dart`：SAF 授权指定目录）、下载仓库（`download_repository.dart`：番剧→集数两级结构）与离线读取（`getLocalVideoPath`）重做：

- **数据源**：只读取**手账整理目录**里的视频——即电脑端下载流程归档出的「番名 [bgm-编号]/番名 - NN.mp4」结构。目录由用户通过系统目录选择器（SAF）授权，授权持久保存；目录之外的任何视频一概不进列表。
- **路径匹配**：文件夹名里的 `[bgm-12345]` 直接对上收藏记录的番剧 ID；没有编号的文件夹按名称匹配（番名/原名）；都匹配不上时仍可播放，但会标注「未匹配到收藏」。
- **播放列表**：每部番一个播放列表，按集数排序，支持连播（播完自动下一集）、进度记忆、弹幕关联。
- **过滤**：只认 mp4/m4v/webm/mkv 扩展名；认不出集数的视频按文件名展示；特典一级子目录的合法视频仍归属外层番剧；其余计入「忽略 N 个无关项」。
- **异常处理**：未设置目录 → 引导选择并说明如何拷贝电脑端 media；权限失效（重装/目录被移动）→ 提示重新选择；文件已被移动或删除 → 扫描时即过滤（token 登记失败不进列表）；播放中报错 → 播放器提示换源或重扫。
- **原生实现**：新增 `LocalMediaServer`（仅绑定 127.0.0.1 的回环 HTTP 服务，带 Range/206 支持，视频可拖动进度）；`MobilePlayerHost` 增加 `pickMediaRoot`（SAF 授权）/`scanMedia`（后台线程扫描）/`mediaPort`；CSP 的 media-src 放行回环地址。播放器新增 `showOffline(番名, 分集列表)` 离线播放列表模式。
- **入口变化**：收藏页「本机视频」打开离线媒体库页；播放器片源面板里原来的临时文件选择保留（高级用途，一次性的临时播放）。

- 回归：`verify_mobile_player` 步骤 0 改为离线库流程（授权 mock → 扫描 → 点番剧 → 选集 → 起播，标题/集数断言），mock 视频路由补 Range/206 支持（与真机 LocalMediaServer 行为一致，否则 Chromium 不可 seek、拖动快进用例会失败）；5 个安卓回归全过。

## 2026-11-23（安卓 1.0.23：播放入口对齐 Kazumi）

### 详情页悬浮「播放」只管规则播放，本机视频一步直达
对照 Kazumi 源码（`lib/pages/info/info_page.dart` 的「开始观看」FAB、`source_sheet.dart` 的 SourceSheet、`plugin_search_service.dart` 的 `queryAllSource`）逐项对齐：

- **详情页悬浮键 = Kazumi「开始观看」**：点击只做规则播放，不再尝试本地线路。聚合搜索**所有已启用规则**（原来要先选一条规则再手搜），结果按规则分组显示，每条规则独立标出「找到 n 个条目／没有找到／失败原因」，第一个有结果的条目自动展开分集。找片源页不再有「用哪条规则」下拉框。
- **无规则时引导安装**：一条规则都没有时自动切到「规则仓库」并提示，对应 Kazumi 的「添加规则」动作。
- **本机视频 = Kazumi 本地播放**：主界面「本机视频」点击后**直接弹出文件选择器**，不再先进播放器的片源面板再点一次。
- **动态站并发**：聚合搜索是并发的，但原生渲染桥一次只能跑一个 WebView 渲染——静态抓取保持并发，动态渲染在 JS 侧排队，互不干扰。
- 移除不再使用的 `HandbookPlayer.hasLines` 与「当前规则」记忆（`active-rule`），聚合模式下无需选择规则。
- 回归：`verify_mobile_player` 重排（本机视频直达、番剧上下文加直链、悬浮键对**已有线路**的番也只走规则搜索）、`verify_android_pages` 适配聚合搜索，5 个安卓回归全过。

## 2026-11-23（安卓 1.0.22：详情页播放入口重做）

### 详情页去掉「本地播放」双按钮，改成右下角悬浮「播放」键
之前详情页放「在手账里播放」「按规则找源」两个按钮：没有本地资源的番点了前者是一个空播放器，界面不清晰；后者还要自己输入番名再搜。

- **入口**：详情页右下角新增悬浮「播放」键（`position: fixed`，滚动时位置不变，位于底部导航上方），两个内嵌按钮移除。
- **点击后的自动解析**（Kazumi 式）：
  1. 已有线路（手动直链、分集规则模板、本机文件）→ 直接进播放器；
  2. 没有线路但装了规则 → 打开规则页，**自动填入番名并搜索**，搜索完成后**自动展开第一个条目的分集**，点集数直接播，全程不用手输名字、不用点「看分集」；
  3. 都没有 → 进播放器，片源面板自动弹出引导添加。
- 规则页的 `searchNow(keyword)` 同时供手动搜索复用（`runSearch`）：手动搜索也变为「搜完即看到第一个条目的分集」。
- 判断「有没有线路」用播放器新增的 `HandbookPlayer.hasLines(anime)`（按番剧 id 检查持久化的线路，不依赖当前打开状态）。
- 回归：`verify_mobile_player` 重命名入口选择器并新增第 15 步（无线路番 → 悬浮键 → 自动搜索 → 分集展开 → 起播）；`verify_android_pages` 适配自动展开行为；其余三个安卓回归全过。

## 2026-11-22（修复与改进）

### QQ 空间分享：配图不再「未确认上传」
- 原因：QQ 空间的上传面板经常不在编辑器所在的 frame（点完「图片」按钮才生成，或挂在别的 frame），扩展只在编辑器帧里找 `input[type=file]`，找不到就报「1 张配图未确认上传」。
- 修复：扩展现在会做一次**全 frame 的 file input 快照**（点击图片按钮前后对比），找到新增的输入框后直接把配图写进去并触发 change，再轮询发布区的缩略图确认上传；确认成功提示「图文已填入」，失败则明确提示「请手动上传」。顺带放宽了图片按钮的候选文案（插入图片／本地上传等）。
- 扩展版本 1.3.6 → **1.3.7**，需要在 `edge://extensions` 里点一次「重新加载」才会生效。

### 手账媒体库：合集单文件（整季一个视频）按章节拆集入库
- VCB 这类发布把整季拼成一个 MKV、每集一个章节（章节名「1ぺこ …」「第01话」），按文件名找集数一无所获，任务会报「这些文件名里认不出集数」。
- `media.py` 新增 `chapters()`（ffprobe 读章节）与 `split_by_chapter()`（`-c copy` 无损按章节切）；`episode_numbers_from_chapters()` 从章节名认集数（要求互不相同且递增，OP/ED 这类没数字的章节自动跳过）。
- 归档时：文件名和标题都没有集数线索、且主文件明显大于其余文件（特典/CD）时，先按章节无损拆成「番名 - 01.mp4 …」的临时文件，再走常规的单集入库；拆分失败就退回原来的错误提示。段落边界取「本章开始 → 下一章开始」，开头（OP）跟第一集、结尾（ED）跟最后一集，内容不丢。
- 注意：拆出来的是**原画质原音频**，字幕取决于源文件——VCB 这版本身不带字幕，需要自行配字幕。
- 回归：`tests/test_offline_archive.py` 新增 `test_chapter_compilation_splits_into_episodes`（带章节的合集 MKV → 3 个单集，keys 0:1..0:3），59 项媒体/归档测试全过。

## 2026-11-22（修复：找资源换番后搜索框不跟着换）

### 从 A 番搜完资源，进 B 番点「找资源」，搜索框还停在 A 的关键词
- 原因：`openOffline()` 用 `offlineView.animeId / animeName` 判断有没有换番，但详情页给单集刷新「已下载」标记时会先调用 `localFileForEpisode()`，把这两个字段改成当前番。等用户再点「找资源」时，判断以为还是同一部，于是保留了上一部手动/自动填的关键词。
- 修复：给搜索框单独记录「上次搜索的是哪部番」（`searchAnimeId / searchAnimeName`），只由 `openOffline()` 更新；`animeId / animeName` 继续作为本地文件缓存的身份，两者互不干扰。顺带避免没有番名时把搜索框清空。
- 回归：`verify_offline_switch` 增加第 4 步——先 `localFileForEpisode()` 改写缓存身份，再点「找资源」，断言关键词、目标番名和搜索请求都跟着新番走；原有「同番保留手改关键词」的用例仍然通过。

## 2026-11-22（超分对齐 Kazumi / 安卓 1.0.21）

### 内置超分改成 Kazumi 原版 Anime4K 链
之前只带了 `Upscale_CNN_x2_S/M` 两个着色器，没有 Clamp、Restore 和 AutoDownscale，和 Kazumi 的实际效果差一截。这次把 Kazumi `assets/shaders` 里的着色器和 `lib/utils/constants.dart` 的链顺序原样搬过来：

- **质量档**：`Clamp_Highlights` → `Restore_CNN_VL` → `Upscale_CNN_x2_VL` → `AutoDownscalePre_x2` → `AutoDownscalePre_x4` → `Upscale_CNN_x2_M`。
- **效率档**：`Clamp_Highlights` → `Restore_CNN_M` → `Restore_CNN_S` → `Upscale_CNN_x2_M` → `AutoDownscalePre_x2` → `AutoDownscalePre_x4` → `Upscale_CNN_x2_S`。
- `player-upscale.js` 重写成 mpv 风格的 pass 执行器：解析 `//!HOOK / BIND / SAVE / WIDTH / HEIGHT / WHEN`，用 `//!WHEN` 的后缀表达式判断是否执行；同名 SAVE 做 ping-pong 避免读写同一张纹理；最后把结果贴到画布。
- 着色器代码、权重、顺序完全一致，没有调参。按源分辨率固定 2× 输出（截图尺寸不变），等价于 Kazumi 在 2× 显示尺寸下的链路：`AutoDownscalePre` 在 2× 时会被 `//!WHEN` 跳过，和 mpv 的行为一致。
- 实测（RTX 3050 Ti，1920×1080 源）：质量档约 30fps，效率档约 60fps；着色器首次编译约 0.2–0.5 秒。
- 菜单/设置文案改为「效率档 / 质量档」，安卓默认超分与播放器 ⋮ 菜单同步。
- 回归：`verify_player_anime4k`（两档起播、暂停截图 2×、颜色、切源、关闭）、`verify_paused_upscale`、`verify_offline_player_layer`、`verify_player_screenshot_clipboard`、`verify_mobile_player` 全部通过。

## 2026-11-22（安卓 1.0.20）

### 安卓端界面重做：统一设计系统，功能与交互逻辑不变
只动视觉与版式，所有页面结构、ID、数据读写和播放器行为保持原样。

- **设计变量**：颜色、圆角、阴影、间距全部收敛到 `:root` 变量；深色模式只替换变量，不再逐条覆盖。主色改为更稳的紫（浅色 `#6b46c1` / 深色 `#b9a0f2`），背景从纯白改成带一点灰紫的底，卡片用细边框 + 很浅的投影分层。
- **顶栏**：原来的大色块标题换成紧凑品牌栏（圆角方形标记 + 名称 + 右上角圆形同步按钮），底部圆角 26px，高度减少约 20px，首屏多出一行内容。
- **底部导航**：文字改图标 + 文字，选中项是主题色浅底胶囊；导航悬浮在内容上方，带背景模糊与安全区留白。
- **收藏页**：海报从 3 列小图改成 2 列 3:4 大图，左上角显示「已看/总集数」，标题下加细进度条；分类改成带数量的胶囊；「本机视频 / 规则找片源」两个入口换成图标卡片。
- **详情页**：海报区加高到 300px，标题与「已看 x/y 集」「放送日期」「评分」叠在底部渐变上；播放/找源两个按钮做成一行等宽；分集格子加大，已看用主题色浅底标记。
- **记录页**：每条记录顶部是类型标签 + 时间，集数单独一行，正文用分隔线与摘要分开；「写记录」改成右上角胶囊按钮。
- **设置页**：分组卡加小图标与更好的行距，下拉值统一用主题色；开关、滑块、WebDAV 表单都沿用新控件；「关于」里保留版本号与两项清理操作。
- **规则页**：头部、分段标签、搜索卡片、规则行、分集按钮、粘贴弹窗全部对齐新样式，返回键改成图标。
- 宽屏（≥560px）自动三列海报、导航居中；320px 窄屏隐藏快捷入口副标题，避免文字换行错位。
- 回归：`verify_mobile_player`、`verify_android_pages`、`verify_android_navigation`、`verify_android_edit_safety`、`verify_android_scroll` 全部通过；预览脚本补充了 6 部示例番剧与 3 条记录，方便直接看效果。

## 2026-11-22（安卓 1.0.19）

### 安卓端：规则与设置从「播放器的附属功能」变成独立可用的一层
上一版把规则和设置都塞在播放器面板里，不先起播就找不到入口；设置页只有一个坚果云表单。这次按 Kazumi 的信息层级重排：

- **底部导航**改成 收藏 / 记录 / 规则 / 设置。原来的「播放」页签会打开一个没有视频的黑屏播放器，已移除；本机视频改到收藏页顶部的「本机视频」，详情页保留「在手账里播放」并新增「按规则找源」。
- **规则页独立**：`#rulesPage` 是全屏页面，播放器的「片源 → 按番名找片源」也进同一页，返回时回到原来的位置。找片源结果改成卡片列表 + 分集按钮网格 + 线路分组，选中分集直接起播（不需要先打开某部番）。
- **规则引擎支持动态站**：新增原生 `renderText`，用隐藏 WebView 加载页面、等脚本渲染完再取 `outerHTML` 交回前端跑 XPath；静态抓取没有结果时自动降级到渲染路径。播放页会再往 iframe 里走一层找 m3u8／mp4。规则里的 `deprecated` 会显示「作者已弃用」标签。
- **规则管理补全**：当前规则会记住（`mobile-player:active-rule`）；仓库空列表时自动读取，失败时回退到上次缓存并说明；新增「从链接导入」「粘贴 JSON」；安装/删除有轻提示，删除前二次确认；停用改用标准开关。
- **设置页重做**：播放（默认倍速、快进步长、默认超分、自动连播、记住进度）、弹幕（开关、字号、不透明度、显示区域、滚动时长、屏蔽词，与播放器共用 `handbook.danmaku.settings`）、外观（跟随系统／浅色／深色，立即生效）、规则入口（显示已启用数量）、坚果云同步、关于（版本来自安装包、清除播放进度、清除手动线路）。修改即时保存，不需要「保存」按钮。
- **配色**：主界面改用主题变量并补了深色模式；设置与规则页是新的卡片式分组。
- **修复**：上一版批量加作用域时把四段 `@keyframes` 写成了 `#mobilePlayer @keyframes`，动画全部失效（加载转圈不动、面板没有滑入），并让「控制条自动隐藏」的选择器变成永远匹配不到；`#syncConflict`、`#url` 在缺少对应节点的页面里会抛错导致整页不渲染。均已修正。
- 预览脚本补齐演示规则站点、`version` 与 `renderText` 假桥；新增 `tests/verify_android_pages.cjs`，并把播放器回归的规则链路改到新的独立页面。

## 2026-11-22（安卓 1.0.18）

### 安卓播放器按 Kazumi 的结构重做
上一版把常用操作平铺成两排按钮，和 Kazumi 的手感差得远。这次照着 Kazumi 的 `PlayerTransportBar`、`PlayerPanel` 和手势逻辑重写：

- **底栏**只保留 `播放 / 进度条 / 当前与总时长 / 全屏` 一行。上一集、下一集、倍速、视频比例、超分辨率、弹幕设置、字幕、截图、片源与规则、画中画都收进 ⋮ 菜单（右下角弹出列表，右侧显示当前取值，二级选项用单独的选择面板）。
- **顶栏**对齐 Kazumi：返回 / 快进（长按改步长）/ 画中画 / 弹幕开关 / 记录已看 / ⋮；窄屏不显示标题，宽屏（横屏、平板）才显示番名与集数。
- **手势**改用 Kazumi 的语义：单击收起或唤回控制条、**双击播放/暂停**、横向拖动调进度（中央 HUD 显示目标时间与增减秒数）、左半屏上下滑调亮度、右半屏上下滑调音量。
- **选集**改成从右侧滑出的抽屉（Kazumi 的 `VideoSidePanel`），按类型分组、标出已看，打开时滚到当前集。
- 播放结束卡片保留：5 秒倒计时自动下一集。
- 新增 `tools/preview_mobile_player.py`：构建一份预览目录并在本机起服务，浏览器里直接点播放器（示例视频用 ffmpeg 自动生成），不用装 APK。
- 回归脚本 `tests/verify_mobile_player.js` 同步重写，覆盖底栏结构、自动隐藏、双击暂停、横向/纵向手势、⋮ 菜单与选择面板、选集抽屉、超分截图、弹幕、规则仓库。

## 2026-11-22

### 安卓版 1.0.17：重做内置播放器，接入 KazumiRules 规则仓库
- **界面**：播放器改成移动端常见的「顶栏 + 居中播放键 + 底部进度与控制条」。控制条只保留播放／上下集／时间／倍速／选集／沉浸，其余（静音、音量、快进、字幕、画中画、记录已看、弹幕设置）收进「更多设置」面板；面板统一为底部卡片，带标题和关闭键，横屏时贴右侧。
- **操作**：点画面收起／唤回控制栏（播放中 4 秒自动淡出）；双击左侧快退 10 秒、双击右侧快进 10 秒并给出提示；长按 2 倍速、松手恢复；右半屏上下滑动调音量；播放结束弹出「下一集」卡片，5 秒倒计时自动连播。
- **选集**：按类型分组、5 列网格、标出已看和当前集，打开时自动滚到当前集。
- **画质**：Anime4K 档位改成三张说明卡片（关闭／轻量 2×／画质 2×），截图仍按超分后的尺寸保存。
- **规则仓库**：新增 `assets/rules.js` 与原生 `fetchText` 桥。可从 GitHub 的 KazumiRules 读取规则列表、安装／停用／删除，按番名搜索条目、解析分集，并从剧集页里找 m3u8／mp4 直链直接播放。只支持纯静态页面的 XPath 规则；需要网页脚本渲染的站点会提示改用浏览器打开。
- **安全**：规则联网只允许 HTTPS，拒绝本机与 IP 字面量地址，不跟随跳转，单页 4 MB 上限，只接受 Referer / UA 两个请求头。
- 回归：`node tests/verify_mobile_player.js` 覆盖手势、自动隐藏、菜单、选集、超分截图、弹幕、沉浸／画中画、直链 HLS 与「装规则 → 搜索 → 解析 → 播放」整条链路。

## 2026-11-11

### 修复：离线归档遇到同名番剧或文件时可能覆盖原文件
- 新归档使用「番名 [bgm-条目ID]」目录，番名变化后按 ID 找回原目录。已有媒体继续使用数据库里记录的路径。
- 同集已有文件或目标视频、字幕文件被占用时，任务报告冲突并保留原件。媒体先在临时目录处理，入库失败时只清理本次发布的文件，任务可重试。

### 修复：网页 ASS 字幕资源无法从仓库复现
- 新增 `node tools/prepare_subtitles.cjs`：使用锁文件固定 JASSUB、esbuild、中文字体及间接依赖，校验下载包后构建主线程/Worker，复制两套 WASM 和字体，保留第三方声明并生成 SHA256 清单。先构建完整资源集，成功后才替换原资源目录。
- 新增离线检查 `node tools/prepare_subtitles.cjs --check`。构建产物继续不随代码推送；README 和部署说明补齐新电脑、GitHub 克隆及离线转移步骤，播放阶段无需 Node/npm 或 CDN。
- 线上打包先校验字幕资源，缺失、损坏或打包期间变化时拒绝发布；完整部署 ZIP 包含脚本、WASM、字体及声明，排除构建临时目录。
- 验证：空目录准备成功；无头 Chromium 实际验证普通/现代两套 WASM 渲染中文 ASS；字幕资源和打包稳定性共 7 项后端测试通过，生成完整部署 ZIP。

## 2026-11-09

### 排查：浏览器超分插件在播放器里不生效 + 兼容性加固
- **先排除播放器自身的嫌疑**（实测）：视频是普通 `<video>`、同源、H.264 1920×1080、`/api/offline/stream/2` 返回 206 + `Content-Type: video/mp4` + `Accept-Ranges`；播放器用的是**非模态** `<dialog>`（`matches(':modal') === false`），往 body 注入最大 z-index 的覆盖层**能盖在播放器之上**（截图为证），画面也能被脚本 `drawImage` 抓下来（1920×1080，PNG 1.3MB）。也就是说「插件画布被弹窗挡住」和「跨域污染导致读不到帧」这两个常见坑在我们这边都不成立。
- **兼容性改动**：流地址支持 `.mp4` 后缀（`/api/offline/stream/12.mp4`，原 `/12` 仍可用），播放器改用带后缀的地址 —— 部分超分/下载类扩展按扩展名识别「这是不是视频」；「另存为」的文件名也更正常。
- **新增自检页 `/sr-test.html`**：用原生 `<video controls>` 播同一个文件，无弹窗、无自绘控制栏、无遮罩；带「抓一帧」按钮直接验证像素可读性。用它和播放器对比一次，就能判断问题在播放器外壳、插件本身还是显卡/浏览器环境。
- **环境线索**：这台机器是双显卡（RTX 3050 Ti Laptop + AMD 核显），另装了向日葵 / ToDesk / MuMu 三个虚拟显示适配器。若用的是驱动级 RTX 视频超分辨率，浏览器被分配到核显或渲染到虚拟显示适配器时一定不生效——需要给浏览器指定「高性能 NVIDIA 处理器」并确认 `chrome://gpu` 里 Video Decode 是 Hardware accelerated。

### 调整：播放器倍速菜单去掉 1x 后面的「正常」
- 菜单原来只有 1x 那一行多一个「正常」副标题，其它档位只有一个倍率，看着像两种信息、也对不齐。现在统一只显示倍率：`0.5x / 0.75x / 1x / 1.25x / 1.5x / 2x / 3x`，当前档位仍用主题色高亮。

### 修复：媒体库侧边栏（隐藏 / 排序 / 改名 / 快捷键 / 默认主页）一串 bug
用户报「媒体库不能隐藏，上移下移也不生效」。查下来不是 UI 的锅，是**后端三处白名单漏了 `library`**，前端怎么改都会被静默丢弃：

1. **不能隐藏**：`sidebar-visibility-check` 里媒体库那行是 `disabled`（早期设计成"显隐由三态开关管"），用户在这张列表里根本点不动。现在勾选框可用：取消勾选 = 隐藏（写 `library_sidebar = hide`），勾上 = 显示；与「设置 → 媒体库」的三态开关双向同步，任一入口改动另一处跟着变。
2. **上移/下移不生效**：`sidebar_order` 归一化只认 `{collection, schedule, timeline, statistics, ranking, settings}`，`library` 被过滤掉后又按固定顺序补回去 → 保存后永远回到原位。白名单补上 `library`，缺失时补在收藏夹后面（与新装默认一致），`database.py` 的默认值也补上。
3. **改名没反应**：`sidebar_labels` 同样只认五个页面，媒体库改名保存后被丢弃。已放行；同时给设置分类按钮、分区标题、收藏夹里的子分区补 `data-page-label="library"`，改名后导航、页面标题、设置分类三处一起变。
4. **快捷键缺一页**：其它页面都有 1–6 直跳，媒体库没有。新增「打开媒体库 = 7」（后端 `APP_ACTIONS` 同步放行，否则保存快捷键会报"操作无效"）；`↑ / ↓` 切换界面改用新的 `pageVisible()`，被隐藏的媒体库会被跳过（旧代码只查 `sidebar_visibility`，媒体库不在里面，隐藏后仍能跳进去）。
5. **默认主页**：下拉里加了「媒体库」，启动时若媒体库被设为隐藏则自动回退到收藏夹，不会打开一个没有入口的页面。

顺手把几个测试的隐性顺序依赖修了：`verify_library_sidebar` 开局显式把媒体库设为可见，新用例跑完固定恢复到「可见 + 收藏夹 + 默认顺序」，避免残留 hide 把后面的用例带崩（这就是本轮跑批时连挂三个用例的原因）。

测试：新增 `tests/verify_sidebar_library_settings.cjs`（隐藏/恢复、刷新后仍生效、排序保存、改名三处一致、快捷键 7、默认主页与隐藏回退）与 `tests/test_sidebar_settings.py`（顺序保留/补全、改名、默认主页白名单）；`verify_keyboard_settings` 的 stub 补 `pageVisible`；设置与离线相关 146 个后端用例、10 个前端套件全过。

### 调整：设置里的「离线下载」分类改名「媒体库」，顺序跟着主导航走
- **改名**：设置侧栏分类、分区标题、收藏夹页里的子分区、媒体库弹窗标题、相关提示文案（「设置 → 离线下载」等）统一改成「媒体库」；里面那个三态开关也从「动漫库侧边栏」改成「媒体库侧边栏」。`data-settings-tab="offline"` 这个 id 保留不动，避免影响已保存的定位与测试。
- **排序**：设置分类以前是一条硬编码序列，媒体库（offline）不在里面，`append` 时永远轮不到它 → 被挤到最前面。现在按主导航的实际顺序生成：主界面设置 → 收藏夹 → 番剧详情 → **媒体库** → 周表 → 看番记录 → 记录统计 → 排名 → 快捷键 → 数据来源 → 账号与同步；侧边栏拖动排序后设置页也会跟着变。标记文件里的按钮顺序同步调整，不再是「运行时靠 JS 挪」。
- **功能对齐其他分类**：媒体库这一节原来是一整片表单（目录、命名、下载器、订阅挤在一起），现在按 `settings-subsection-title` 分成 **侧边栏与入口 / 目录与命名 / 下载器 / 订阅** 四组，和其他分类的小标题排版一致（去掉整行色块、加分隔线）。
- **设置搜索现在也能搜到媒体库**：搜索原来的判定只看 `.setting-row`，而媒体库这节是 `.offline-field` / `.offline-switch`，所以整节搜不到（搜「截图」只命中快捷键里的「字幕与截图」）。现在按同样顺序下钻一层，字段成组搬进结果区、小节标题跟着走、清空后原样放回，遍历时不会对「地址/端口」这种成对字段跳两次。

顺手把三个前端测试的假失败改成等状态而不是 sleep：`verify_settings_batch`（等 `state.animes` 到位）、`verify_library_sidebar`（等媒体库卡片渲染、等侧边栏重建完成、qB 地址没填上时再触发一次加载）、`verify_settings_tabs`（补「分组顺序 + 标签名必须是媒体库」断言）。期间后台出现过一次 SQLite `database is locked` 造成的半残（写接口 500、读接口空响应），重启后恢复，属历史问题，尚未定位到根因。

### 修复：订阅已久却从不自动下载（判新逻辑彻底失效）
用户报「明明订阅了黒ネズミたち这个字幕组，昨天更的第 6 集却没自动下」。查出三层问题，叠在一起让自动追番**从来**没成功过：

1. **发布时间全都解析成空串（根因）**：蜜柑 RSS 把 `torrent:pubDate` / `torrent:contentLength` 包在 `<torrent xmlns=...>` 容器里，不是 `<item>` 的直接子节点，而 `mikan._child_text()` 只扫第一层 → `published_at` 恒为 `""`。旧判新是 `published_at > last_checked`，空串永远比不过 → 每一轮都判「没有新集」，然后把 `last_checked` 推进到当前时刻，把新集永久吞掉。
2. **水位线用错了字段**：即使时间能解析，用「上次检查时刻」当水位线也会漏——只要在某一集发布之后查过一次（哪怕那次因为 qB 没开而失败），这一集就再也不算新。
3. **单条订阅失败会打崩整轮检查**：`check_subscriptions` 只捕 `OfflineError`，qB 没开时 `QBError` 一路冒到 HTTP 层，订阅页点「立即检查」只看到「后台暂时无法处理请求（编号 …）」。

修法：
- `mikan._child_text()` 加一层向容器内查找（`<torrent>` 里的 `contentLength` / `pubDate`），发布时间恢复解析。
- 判新改为**以集数为主判据**：取 `local_files` / `local_media` / `last_torrent` 三处的最大集数，标题集数更大才算新；集数认不出时才退回发布时间，且水位线取 `last_torrent` 那条的发布时间。
- `last_checked` 只负责「6 小时内不重复查」，不再兼作判新水位线；`touch_subscription` 的 `last_torrent` 改成「不传就保持原值」，没下成的一轮不会把水位线抹掉。
- 单条订阅的下载异常统一捕获，失败写成该条的 `error` 状态（如「qBittorrent 返回 502…」），整轮检查照常返回 200。

真机验证：修好后对该订阅做一次检查，正确识别出 `[黒ネズミたち] … - 06 (CR 1920x1080 AVC AAC MKV) 931.7 MB` 为待下新集；因本机 qBittorrent 未启动，下载如实报「qBittorrent 返回 502 / 目标计算机积极拒绝」，且水位线保持不变（下一轮仍会补下这一集）。另已把「自动追新番」总开关打开（原先为关闭，这也是不会自动下载的直接原因之一）。

测试：`test_mikan` 增加「字段嵌在 `<torrent>` 容器里」的解析用例；`test_offline_subs` 增加「发布时间缺失也能按集数判新」「检查时刻晚于发布时间时不吞掉漏掉的集」「下载异常不冒泡」「不传 last_torrent 不清水位线」四个用例，共 18 个全过。

### 变更：媒体库与截图目录迁入项目内 `media/`；删除改为直接删文件
- **默认路径**：`media_root` 从「按盘符挑第一个存在的盘 → `D:/动漫/离线视频`」改成 `<项目>/media`；截图默认随之变成 `<项目>/media/截图`。跟项目同盘同目录，备份或整体搬移时媒体跟着走，不用再记第二个路径。`auto_sync.py` 只收显式 `--paths` 里的代码/文档，且 mp4/mkv/png 直接判 not eligible，所以视频不会被推到 GitHub。
- **已完成迁移**：`D:\动漫\离线视频`（1.6 GB）整体移到 `D:\动漫\动漫手账\media`，数据库 `local_files.file_path`（2 条）与 `local_media.save_path`（2 条）就地改写；迁移前备份 `data/backups/handbook-before-media-move-20261109-162011.db`。实测两集都 `exists: true`、直接播放正常、媒体库磁盘统计指向新目录。
- **删除不再进回收站**：`OfflineService.delete_episode_file` 从「移到 `<media>/_trash/<时间戳>/`」改为直接 `unlink`，返回 `deleted` 而不是 `moved_to`；删不掉时如实报错。前端确认文案改成「会直接把视频文件从硬盘上删掉，不进回收站，删了找不回来」，按钮 tooltip 与 toast 同步。截图删除本来就直删，两边现在一致。
- **顺手清理**：媒体根里 29 个 `.handbook-write-test-*` 探测残骸（可写性探测删除失败留下的 2 字节隐藏文件）与空的测试文件夹；截图删除时会连带收掉已经空了的番名文件夹（`screenshots.delete_image`），截图库里不再留空壳目录。
- 测试：`test_offline_config` 默认路径断言改为「等于项目下的 media」，`test_offline_archive` 的删除用例补「文件真的没了 + 不生成 `_trash`」；前端库/截图/播放器/缺文件文案回归全过，后端 575 通过（仍只有那个历史并发用例失败）。

### 调整：播放器左下角「播放/暂停」移到上一集与下一集之间
- 顺序由「播放暂停 · 上一集 · 下一集」改为 **上一集 · 播放暂停 · 下一集**，播放/暂停成为居中的主操作，两个换集键分列两侧，与常见播放器一致。
- 三个按钮保持等宽 34px，避免图标形心不同造成视觉偏移；时间码位置不变。
- 测试 `verify_player_controls.cjs` 新增按钮顺序断言；同时修正它原有的截图断言——截图早已改为入库媒体库（不再触发浏览器下载），旧断言「截图要产生下载」会误报失败，现改为校验截图数量 +1、按番名建夹、`.png` 结尾，并在跑完后自动删除测试图。

### 新增：播放器截图入库 + 「媒体库」视频/图片统一浏览
- **截图入口**：播放器顶栏本来就有相机按钮，S 快捷键也在（本次核对无需新增）。改为截图**直接入库**而不是丢浏览器下载目录：`POST /api/offline/screenshot` 接收 PNG，按 `番名/文件名.png` 落盘，失败时仍退回浏览器下载兜底。
- **自动归档规则**：目录 `<截图根>/<番名>/`；文件名由模板生成，默认 `{episode}_{time}`（如 `第 04 集_11-04.png`），同名自动加 `-2` 序号绝不覆盖。
- **设置可改**（设置 → 离线下载，配置方式与媒体库目录一致）：`截图保存目录`（默认 `<媒体库>/截图`，留空即默认，下方实时显示实际路径）与 `截图命名格式`（占位符 `{episode}{time}{date}{datetime}{anime}`，非法占位符自动剔除）。两项都存 `offline.json`（跟盘符绑定，不随账号同步）。
- **侧边栏「动漫库」改「媒体库」**：导航、页面标题、页面名默认值统一改名；媒体面板新增**视频 / 图片**切换（图片按钮带张数），两者在同一库内：
  - 图片视图按番剧文件夹分组、16:9 缩略图 + 文件名时间码角标、支持搜索与刷新；
  - 点缩略图开大图查看器，`←/→` 或两侧按钮切上一张/下一张，可直接删除。
- **安全**：图片回传只允许截图目录内的 png/jpg/webp，`../` 越界请求返回 404；单张上限 15 MB。
- 测试：新增 `tests/verify_screenshot_library.cjs`（默认/自定义命名模板、按番名建夹、列表与图片回传、越界拒绝、界面切图片/开大图/删除计数）；`verify_library_sidebar`、`verify_offline_library`、`verify_settings_batch`、`verify_settings_no_hscroll`、`verify_offline_player_layer` 全过。版本号 `?v=20261109-media-image`（library-view.js / styles.css），后端已重启。


### 新增：播放器快捷键补齐 Kazumi 全集 + 全部可在设置里配置
- 对照 Kazumi 的 `defaultShortcuts`（`lib/utils/constants.dart`）逐条核对，补齐 5 个缺失动作：**K 跳过（按顶栏设定的秒数快进）、X 倍速加、Z 倍速减、1/2/3 直接切 1x/2x/3x**。原有 12 个动作（空格/←→/↑↓/M/F/D/S/N/P + Esc）保留；Esc 现在**全屏时先退全屏**，再按才关播放器（对齐 Kazumi 的 exitfullscreen）。
- **键位不再写死在 switch 里**：播放器按键改为读 设置 → 快捷键 的绑定（`SHORTCUT_ACTIONS` 新增 `scope:"player"` 的 17 个动作，`PC_SHORTCUT_RUNNERS` 负责派发），用户改键/禁用立即生效。播放器内的「快捷键」说明也改成按当前绑定动态生成，改过键位不会说错。
- **作用域命名空间**：全局与播放器各自独立查重，`1/2/3`、`↑/↓`、`F` 这类同键互不冲突（播放器是弹窗，弹窗打开时全局快捷键整体让位）。前端 `validateKeyboardPreferences`、后端 `handbook/shortcuts.py` 的 `PLAYER_ACTIONS` + 分组查重同步实现。
- **修了一个会连带打死导航的坑**：全局 keydown 原本不按作用域过滤，`↓` 同时命中「下一个界面」和「音量减」会让匹配数=2 而**双双失效**（`↑/↓` 导航、`1/2/3` 跳页同理）。现已按 scope 过滤。
- **设置界面风格统一**：快捷键面板改成「分组标题（带说明） + 等高行（46px）+ 名称左/按键右/开关最右」的三段式，行悬停高亮、分组间距统一、窄屏重排，新增动作不用再单独调样式。
- 测试：新增 `tests/verify_player_shortcuts.cjs`（三组 17 个动作、默认键位逐条对齐 Kazumi、改键后重载仍生效、跨作用域同键不报重复）；`verify_keyboard_settings`、`verify_offline_player_layer`、`verify_settings_save` 与后端 `pytest`（575 通过，仍只有那个历史遗留的并发用例失败）全过。版本号 `?v=20261109-player-keys`（keyboard.js / offline.js / styles.css），后端已重启。


### 改版：隐藏番剧搬到周表「排序与筛选」，并按三套来源各自独立
- **数据结构**：`schedule_hidden` 从扁平列表改成 `{yuc: [], kazumi: [], as: []}`（后端 `_normalize_schedule_hidden`，旧扁平数据读到时展开成三份、下次保存固化）。在哪一套周表里隐藏，就只影响那一套，改一套不波及另外两套。
- **交互**：设置页的「输入番名 + 隐藏」整行删除，改成只能**在周表上直接点条目**——「排序与筛选」弹窗底部新增「隐藏的番剧」列表（当前来源的全部条目，未关联 Bangumi 的标「未关联条目」不可隐藏），点「隐藏/取消隐藏」立即生效、不打断筛选设置。
- **两处查看入口**：设置 → 周表 →「已隐藏的番剧 · 查看 / 管理」与筛选弹窗的「查看已隐藏（N）」，打开同一个管理弹窗；弹窗顶部有 `長門番堂 / Bangumi / AnimeSchedule` 三个来源 chip（带各自数量），可切换查看、逐条取消隐藏。设置页另有「去周表设置」直达筛选弹窗。
- 周表顶部提示同步改为「已隐藏 N 部番剧（右上角「排序与筛选」→ 隐藏的番剧 可恢复）」。
- 测试：`verify_schedule_sources.cjs` 第 4 段重写（在筛选弹窗里隐藏 → 断言 yuc 有、kazumi/as 为空 → 管理弹窗取消隐藏），并改成等 bootstrap 真正初始化完再操作。后端全量 `pytest` 575 通过、1 个 `test_concurrent_writers...` 失败——**该失败在改动前的旧代码上同样复现**（SQLITE_READONLY 竞态，与本次无关，另行处理）。版本号 `?v=20261109-hidden-per-source`（schedule.js / styles.css），后端已重启。


### 改版：周表「排序与筛选」弹窗的小字收进问号
- 原来三处灰色说明段落（三套周表互相独立 / 排序优先级说明 / 地区取自 Bangumi + 选项会被记住）全部改成标题旁的 `?`，与设置页同一套交互（悬停看、点击钉住、Esc 收起）：
  - **「排序与筛选」标题** → 三套周表互相独立 + 选项会被记住、与「设置 → 周表」一致；
  - **「排列方式」** → 按从上到下分组顺序排列、上下箭头调优先级、显示范围仍由下方筛选控制；
  - **「显示地区 · 可多选」** → 地区口径与「未标注」的含义。
- 副标题从「正在配置：X —— 三套周表的排序与筛选相互独立」简化为「正在配置：X」，解释进问号。
- 实现：把设置页的说明系统（`setting-help.js`）**泛化到任意弹窗**——弹层挂到按钮所在的 dialog（弹窗在 top layer，挂别处会被压住）、滚动跟随改成 document 捕获监听、鼠标移进弹层不收起改成全局监听、弹窗 close 时自动收起避免残留；`.setting-help-source` 的隐藏规则从 `#settingsModal` 作用域提升为通用类。排序提示文字从 JS 模板挪回 HTML 静态节点（否则每次重渲染都会重新长出来）。
- 回归：`verify_settings_help`、`verify_schedule_sources`、`verify_schedule` 全过；实测三处悬停/点击/关闭重开都正常。版本号 `?v=20261109-filter-help`（schedule.js / settings-help.js / styles.css）。

### 调整：设置页标题行与搜索框对齐、拉开标题下留白
- 搜索框**右边缘与下方内容卡右边缘对齐**：原来 `.settings-title-row` 有 `padding-right: 46px`（当年给右上角 × 让位），把搜索框往里缩了一截；× 在标题上方、纵向根本不重叠，这 46px 纯属多余，去掉后搜索框右边正好落在内容卡右边缘（实测两者同为 917px）。
- 搜索框**底边与「手账设置」标题底部对齐**：标题行改 `align-items: flex-end`，两者底边严格同线（107px）。
- **标题与设置项之间拉开留白**：标题行下方加 `margin-bottom: 30px`（原来间距是 0，标题和下面的分类卡紧贴）。
- 回归：`verify_settings_batch` / `verify_settings_no_hscroll`（1080/1000/430 三档无横向滚动条）/ `verify_settings_tabs` / `verify_settings_save` 全过。版本号 `?v=20261109-settings-head`。

### 修复：动漫库页面整页空白
- 根因：`#libraryView` 这段 markup 被放在了 `<main class="main-content">` **外面**（和 `.app-shell` 同级，夹在离线弹窗 `</dialog>` 之后）。`.view` 是普通文档流的块，结果整个库视图排在 720px 高的视口**下方**（实测 `top = 720`），点导航只能看到背景图。库里数据其实早渲染好了——所以只看 DOM 断言的测试一直是通过的。
- 修复：把整段 `<section class="view" id="libraryView">`（53 行）移进 `<main>`，排在排名视图之后，缩进对齐其它视图。
- 补测试：`verify_library_sidebar` 增加三条几何断言（在 `.main-content` 内、`top` 落在视口内、有实际高度），专门堵「DOM 有内容但看不见」这类问题。三个页签（媒体库/订阅管理/找资源）与往返切换均已实测。

### 修复：详情弹窗右上角下载角标的贴合与焦点描边
- 角标改用 **JS 按弹窗视口矩形固定（fixed）**：原来靠 `right: -15px` 硬抵 `scrollbar-gutter`，槽宽随浏览器/缩放变化，会顶出卡边；改成负偏移后又会给弹窗添一条横向滚动条（`scrollWidth` 比 `clientWidth` 大 15px）。现在打开/缩放/弹窗尺寸变化（ResizeObserver）/页面滚动都会重算位置，`gapRight=0`、无横向滚动，弹窗内部滚动时角标也始终贴角。外角自带 22px 圆角与卡片一致（fixed 不再被 dialog 圆角裁剪）。
- **去掉角标多余的一圈浅色描边**：根因是 dialog 打开时自动聚焦「第一个可聚焦元素」——把按钮移出表单后它就中招，`:focus-visible` 画出 `--active-inset` 描边。改为表单容器 `tabindex="-1" autofocus` 承接焦点，容器自身 `outline: none`；顺带避免以前「刚打开详情按回车会触发下载按钮」的隐患。
- 对比结论：**右上优于左上**（左上会压在封面海报上，像被啃掉一块）。`tests/verify_offline_library.cjs` 的角标归属断言改为 `#progressModal`。版本号 `?v=20261109-corner3`（styles.css）/ `20261109-corner`（details.js）。

## 2026-11-08

### 新增：播放器顶栏快进按钮（Kazumi 式，参考其 buttonSkipTime 实现）
- 顶栏截图按钮左边新增**快进按钮**（旋转箭头+当前秒数数字图标）：**单击**一次快进 N 秒（默认 80，Kazumi 同款默认）；**长按 500ms** 弹「跳过秒数」对话框（数字输入、限 1–600、回显当前值），确定后持久化到 `handbook.player.prefs.skip`，按钮的悬停气泡（「快进N秒，长按修改时间」）和图标数字即时更新；悬停白色气泡提示与 Kazumi 同文案同位置。
- 细节：长按后 click 可能被模态弹窗吞掉，抑制标志在弹窗 close 时复位，避免误吃下一次点击；触屏长按屏蔽了 contextmenu；快进到片尾时钳制在 duration-0.05。
- 实现：`pcApplySkipUI` / `pcOpenSkipDialog`，对话框为独立 `<dialog id="pcSkipModal">`（复用 modal 样式）。测试：单击 +80s、长按弹窗、改 30 后 +30.0s、悬停文案、播放器分层与媒体库回归全过。版本号 `?v=20261108-skip-btn`（offline.js / styles.css）。

### 改版：播放器弹幕控制对齐 Kazumi 风格
- **开关/设置改纯图标**：原「弹幕 · 开」文字按钮换成「弹」字方框图标 + 右下角**小徽章**——开关的徽章是主题色对勾（开启才显示），设置的是齿轮徽章；关闭时图标变暗、徽章隐藏。颜色全部走主题变量（`--green-400/600`）。
- **输入区合并成药丸**：输入框和「发送」并进同一个圆角胶囊，发送是内嵌的**主题色小胶囊**；弹幕关闭时占位符变「已关闭弹幕」、输入框与发送禁用变灰。
- **优先级坑**：`.pc-btn svg { width:19px }`（0,1,1）会压过单类名 `.pc-dm-badge`（0,1,0），徽章被放大到 19px 把「弹」字整个盖住——徽章选择器加 `.pc-dm-icon` 前缀（0,2,0）解决。排查手段：红色填充对照 + 裸 SVG 对比。
- 回归：发送流程（开启→输入→发送→toast、清空输入框）与播放器分层测试通过。版本号 `?v=20261108-dm-kazumi`（styles.css / danmaku.js）。

### 改版：详情弹窗布局——去右上角 × + 「我的库/找资源」合并为角标下载按钮
- **移除右上角 ×**：关闭能力与「取消」按钮、未改动时点「确认记录」、点击弹窗外空白处完全重复（后者本来注释里就写着「等同点右上角 ×」）；`events.js` 里给 `#progressModal .modal-close` 绑的监听一并移除（不删会因元素不存在在初始化时抛错、拖垮整个 events 模块）。
- **「我的库」「找资源」合并**：两者本来就都打开离线下载面板，合并成一个**四分之一圆按钮**贴在弹窗右上角（56px，外角由 dialog 的 22px 圆角裁齐、内角 100% 弧线，主题色底 + 白色下载图标，`right:-15px` 抵掉 `scrollbar-gutter` 让外角贴住真实角落），只显示下载图标，hover 放大提示「我的库 · 找资源」。点击走原 `openOffline()`（找资源页签、番名自动填）；「我的库」的强制总览入口仍在离线面板本地页签的「返回媒体库」。移动端缩到 46px。顺手修了 `.detail-action:hover` 里同样是逗号+斜杠写法导致静默失效的 hover 底色。
- 测试：`verify_offline_library`（角标存在/「我的库」按钮已移除/点角标进找资源、本地页签+返回进媒体库）、`verify_library_sidebar`、`verify_settings_batch`（Highlight API 断言改为 mark+加粗断言）更新后全过。版本号 `?v=20261108-detail-corner`（styles.css / events.js）。
- **运维**：期间后端进程半残——`/api/offline/settings` 与 `/summary` 0.19s 即断连且 backend.log 无记录（异常在 stdout，之前进程没落盘），本地直调 offline_config 全链路正常；用 shutdown 接口重启后恢复。**今后后端统一以 stdout 重定向到 `data/logs/backend-stdout.log` 的方式启动**，出这类「空响应」先看这个文件。

### 修复：设置搜索——VS Code 式 ↑/↓ 遍历 + 命中文字真高亮
- **上下箭头遍历**：搜索框内新增 ∧/∨ 两个小按钮（布局对齐 VS Code：`关键词 | n/m ∧ ∨ ×`），点按或 Enter / Shift+Enter（↑/↓ 方向键同义）在全部匹配行之间循环跳转；计数从「N 项」改成「当前 / 总数」，跳转时目标行主题色描边+淡底并 `scrollIntoView` 居中，输入后默认落在第一个匹配上。
- **命中文字高亮重做**：弃用 CSS Custom Highlight API（用户浏览器上实测不显示），改为把命中文本包进 `<mark>`——加粗 + 主题色底，全浏览器可见；只包纯文本节点、不动元素结构，还原时按记录逐个拆开，各设置项事件绑定不受影响。输入框的值不是文本节点包不了 mark，值里含关键词时给输入框本体加提示底色。高亮节点上限 600 防超长页面卡顿。
- **顺带修了一类静默失效的 CSS**：`rgb(var(--theme-rgb) / .x)` 这种「逗号串 + 斜杠 alpha」混合写法在 Chromium 里整条声明无效（`--theme-rgb` 是逗号串，斜杠语法只配空格串），搜索框边框/底色、× 按钮背景其实一直没渲染；相关规则全部改成合法的 `rgba(var(--theme-rgb), .x)` 逗号形式。
- 测试：新增 `tests/verify_settings_search_nav.cjs`（mark 存在且加粗有底色 / 计数 1/m / 点按钮与键盘遍历 / 头尾循环 / 清空后 mark 拆净、计数箭头归位）+ 4 个加载 settings.js 的既有 verify 回归全过。版本号 `?v=20261108-search-nav`（settings.js / styles.css）。

### 新增：周表排序/筛选按来源独立 + 隐藏番剧
- **三套周表（長門番堂 / Bangumi / AnimeSchedule）的排序、分组、收藏状态筛选、地区筛选、未收藏开关全部独立**：新设置键 `schedule_preferences`（按来源嵌套），周表筛选弹窗只写当前来源、弹窗副标题标明「正在配置：×××」；旧扁平键作为迁移兜底（未保存过嵌套的来源继续读旧值，第一次保存即固化）。
- **设置 → 周表新增「配置哪一套周表」选择器**：先选来源，下面的排列方式/显示收藏状态/显示地区/未收藏开关都只作用于它；保存时只提交选中来源那份，其他来源原样保留（`verifySchedulePreferencesSaved` 按嵌套结构校验）。
- **隐藏的番剧**：设置 → 周表新增「隐藏的番剧」区——输入番名（或 Bangumi 编号）加入隐藏列表，三套周表都不再显示（按 Bangumi id 命中，未关联条目按标题兜底），收藏夹不受影响；周表顶部会提示「已按设置隐藏 N 部」；「查看 / 管理」按钮打开管理弹窗（含封面与「取消隐藏」）。后端新键 `schedule_hidden`（正整数去重、上限 500）。
- 测试：新增 `verify_schedule_sources.cjs`（yuc 改评分+去在看→kazumi 保持默认→设置选择器两边不同→隐藏/恢复）；`verify_schedule`、`verify_settings_save` 两个 harness 更新为新函数签名。**前端 73 verify 全过、后端 551 passed**。版本号 `?v=20261108-per-source`（schedule.js / styles.css）。后端已重启（LMQK83）。
- 坑：settings-save 里 `const scheduleSettingsSource = scheduleSettingsSource()` 会自遮蔽（TDZ ReferenceError），局部变量要换名；`_normalize_settings` 是「返回新 dict」语义（三元组），并且**不能把模块级函数插进它的函数体中间**——首次插入误用函数内锚点把原函数体吞掉了，靠从 GitHub 上一提交恢复文件重来。

### 新增：「动漫库」侧边栏 + 离线设置迁移 + 本地文件默认当前番
- **新主导航「动漫库」**（默认排在收藏夹后，纳入统一的侧边栏重命名/排序体系），内含三个页签：
  - **媒体库**：番组卡片网格（复用「我的库」卡片：封面/收藏夹角标/容量/双色进度条/继续观看）+ 收藏夹筛选 + 搜索 + 磁盘统计；点卡片进**番详情**——集数列表每行带「字幕组 · 大小 · 内封字幕 · 看到时间码」与来源种子原名，多字幕组时顶部出现**来源筛选 chips**（单来源正常显示）；每集可播放、可删除（删除走原有确认 + 回收目录逻辑）。
  - **订阅管理**：全量订阅列表（番名/关键词/字幕组/上次检查时间），单条启停与删除，自动追新番总开关与「立即检查全部订阅」。后端 `GET /api/offline/subscriptions` 补了 `anime_name` 字段。
  - **找资源**：蜜柑搜索 + 下载 + 订阅；用关键词匹配收藏番剧关联 `anime_id`，未命中时下载/订阅禁用并说明原因（下载必须挂在番上）。
- **显示开关**：设置 → 离线下载 → 「动漫库侧边栏」三选一（始终显示 / 有本地内容时显示 / 隐藏），改动即存即生效（`library_sidebar`，PATCH `/api/settings`）；旧侧边栏可见性复选框对动漫库禁用并注明由三态开关控制，避免两套开关打架。
- **离线设置迁移**：qB 地址/端口/目录/分类/做种/自动追番/迁移工具整块从离线弹窗搬到 设置 → 离线下载；离线弹窗的「设置」页签移除，字段 id 不变所以读写逻辑零改动。
- **本地文件面板**：从详情页打开时默认显示**当前番**的文件列表（原来默认全库总览）；「我的库」按钮仍强制总览。
- **顺带修了一个真实健壮性 bug**：`DesktopHTTPServer` 的 `request_queue_size` 默认只有 5，浏览器多页签+轮询+跑批并发时 backlog 溢出，连接被重置（前端偶发 Failed to fetch）。提到 128 后全量跑批零偶发。
- **N14 第二轮返工（探测方案推倒重来）**：mkstemp+每次 unlink 的实现在真实运行里踩了新坑——高频调用积累大量删除动作触发外部防误删护栏，探测文件删不掉越积越多，`ensure_dirs`（进而 `/api/offline/settings` 与 `/api/offline/summary`）永久崩溃返回空响应。最终方案：**mkstemp（唯一名，并发各自写各自的）+ 删除失败静默忽略（清理失败≠不可写）+ 结果按路径 TTL 缓存（成功 30s / 失败 5s）**，把删除频率压到护栏阈值以下；媒体根目录里曾经的 mkstemp 探测残骸（22 个）已清理。经验：临时文件的 unlink 不是无害的清理动作，在高频路径上要做失败兜底与降频。
- 测试：新增 `verify_library_sidebar.cjs`（导航/网格/详情分组/删除确认/播放/订阅/mock 搜索关联与禁用/设置迁移/三态开关/本地文件默认当前番）；更新 schedule、settings_tabs、page_labels、两个离线 harness 以匹配新结构。**前端 72 verify 全过、后端 551 passed**。版本号 `?v=20261108-library-sidebar`（styles/offline/library-view）。后端已重启（7opRrU）。

### 新增：Kazumi 式自绘播放器控制栏 + 快捷键
- 原生 `controls` 移除，播放器换成自绘控制层（布局对照 Kazumi）：顶部「集名 + 发弹幕 + 截图」；底部三段——左「播放/暂停 · 上一集 · 下一集 · 时间」，中「弹幕开关 · 弹幕设置 · 弹幕输入框 + 发送」，右「音量(悬停出滑条) · 倍速 · 画中画 · 播放列表 · 字幕 · 全屏」。进度条支持点按/拖动/缓冲条/悬停时间气泡。
- 快捷键（输入框打字时不触发）：空格=播放/暂停、←→=±5s、↑↓=音量、F=全屏、M=静音、S=截图、D=弹幕开关、N/P=下/上一集；点画面=播放/暂停、双击=全屏；鼠标不动 2.6s 自动藏控制栏（面板/菜单开着、暂停中不藏）。说明收在底栏「快捷键」折叠块。
- 倍速 0.5–3x 七档、音量/静音/倍速记进 localStorage（`handbook.player.prefs`），换集自动贴回；上一集/下一集/播放列表按「类型:集数」排序取自本番本地文件，首尾自动禁用。
- 发送弹幕：没有弹幕服务器，进本机画面并存 localStorage（`handbook.danmaku.mine`，按 fileId，上限 500 条），`dmSetItems` 每次合并回来——换源/重载都不丢；弹幕隐藏时发送会提示「开启后可见」。顶栏「发弹幕」按钮聚焦输入框。
- 截图：canvas 抓当前帧存 PNG（文件名=番名+集名+时间码），视频同源不会脏画布；失败有 toast。
- 画中画：PiP 开关 + 关播放器自动退出；全屏沿用容器全屏（弹幕/字幕一起进）。
- 测试：新增 `tests/verify_player_controls.cjs`（真实流 13 组断言：原生 controls 移除/播放切换/方向键/时间与进度/倍速记忆/音量静音/发送弹幕持久化与重载合并/上下集禁用与切换/播放列表/截图下载/全屏/自动隐藏/Esc）。前端 **71 verify 全过**。版本号 `?v=20261108-player-controls`。
- 坑：测试里 `playLocalFile` 前必须先灌 `offlineView.local.files`；打开播放器时已在播，点播放按钮是「暂停」；切集后要等新元数据（duration NaN 时不能设 currentTime）。

### 改版：设置搜索重做成 VS Code 式页内过滤
- 旧版问题：结果浮层只列标题、点了才跳过去，而且输入框太淡看不清。
- 新交互（参考 VS Code 设置页）：输入即在**本页过滤**——左侧分类导航隐藏，命中的设置行连着小节标题按分类平铺进内容区（分类标题带各自计数）；多关键词空格分隔全含匹配，且会连带匹配所属小节名（搜「主题」能带出「主题自动切换」整节）。命中文字用 **CSS Custom Highlight API** 高亮（不改 DOM，不弄断各设置项自己的事件绑定；上限 400 段防卡顿）。
- 清空 / 点 × / 按 Esc 恢复：搬走的行按记录的锚点**逆序放回**原分组原位置（逆序保证锚点总是已就位），弹窗带搜索态直接关闭也会在 close 事件里还原。输入框加深对比（边框 45% 主题色 + 10% 底 + 内阴影），聚焦有主题色描边。
- 版本号 `?v=20261108-search-v2`（styles.css / settings.js）；`verify_settings_batch` 搜索断言重写（搜索态/高亮数量/分组标题/还原基线/清除按钮两态），前端 70 verify 全过。

### 新增：「我的库」本地媒体库（本地文件标签升级，参考弹弹play）
- **后端**：新增 `GET /api/offline/library` 纯读聚合——按番分组 `local_files`（磁盘上真实存在的才算），每番带名称、封面（`/api/covers/{id}`）、收藏夹、总集数、已收/已看数、总容量、「继续观看」指向（看了一半取进度最深的断点集；全没看过取集序第一集）与最近更新时间；附媒体库目录的磁盘剩余/总量。已看统计兼容旧 `bgm:xxx` 记录（经该番 `episodes` 资料映射回「类型:集数」）。文件全不在磁盘的番不进库（记录仍在「本地文件」番视图可查）。
- **前端**：「本地文件」标签默认进入**媒体库总览**——收藏夹筛选（全部/在看/想看/搁置/看过/抛弃）+ 番名搜索 + 番组卡片网格（封面、收藏夹角标、容量角标、已收 x / 全 y 集 · 已看 z、双色进度条＝已收/已看、「▶ 继续观看」按钮带集名与断点时间），底部一行磁盘容量。点卡片进该番的文件列表（复用现有播放/删除/任务逻辑，顶部「← 返回媒体库」），继续观看直接开播放器。详情页「找资源」旁新增「**我的库**」直达。
- 新增 `tests/test_offline_library.py`（4 项）、`tests/verify_offline_library.cjs`（库默认视图/卡片/筛选/搜索/进番/返回/直达）；`verify_offline_retry.cjs` 随新默认视图改为纯视图切换。**前端 70 个 verify 全过、后端 551 passed**。后端已重启。版本号 `?v=20261108-library`。

### 修复：「选择站点 / 管理站点」弹窗偏左 + 右侧像被竖线截断
- 现象：弹窗不在屏幕正中，右缘一条竖直分界线，像被截断。
- 根因：这两个弹窗的壳吃了 `.modal` 的固定 740px，内容框却只有 520/560px；块级布局让内容框**靠左**，壳右侧多出一条透明空档（dialog 自身无背景，露出背板）。与 11/07 详情弹窗「透明截断」是近亲，但那次的根因是 `scrollbar-gutter`，这次是**壳比内容宽**。
- 修复：`.rules-dialog` / `.rules-menu-dialog` 改 `width: fit-content`（`max-width: calc(100vw - 28px)` 兜底），壳收缩包住内容框，模态 dialog 的自动居中对准真正的弹窗。实测 frame 中心与视口中心差 8px（正好是滚动条宽度的一半，完美对称）。
- **全站 12 个弹窗逐一核对壳宽/内容宽组合**：其余 10 个（详情、设置、离线、播放器、周表、收藏搜索、导入、跳转记录、主题编辑器、后端关闭提示）内容框均为壳宽 100% 或有专属同宽规则，无同类问题。
- `verify_rules_menu.cjs` 补两层同心断言（框在壳内居中、壳在视口居中；极窄视口下 UA 的 `calc(100% - 2em - 6px)` 钳制允许 ±8px 滚动条误差）。69 个 verify 全过。

### 弹幕源改版：三选一下拉，公共源免配置默认 + 多候选自动切换
- 用户问「为什么 Kazumi 不用填」：Kazumi 是作者把自己的弹弹play 开发者凭证在**构建时注入安装包**（CI `--dart-define`，源码里没有），用户无感知；网页应用没法安全地这样做。
- 弹幕设置面板的「在线弹幕源」改成三选一：**公共弹幕源（免配置，默认）** / **弹弹play 官方（免费申请一次）** / **自建或第三方兼容服务**。公共源模式不出现地址与凭证输入框，说明文案随模式切换。
- 公共源内置 7 个社区候选（danmu_api 生态：`api.danmu.icu` 等），请求时**逐个尝试、通过内容校验（能解析出分集/弹幕）才算数**，通了的记住下次优先；官方与自建模式只试配置的那一个。
- 后端 `safe_base` 白名单加入这批公共域名（仍拒绝其他公网地址，防任意 URL 代理）；`test_danmaku.py` 补白名单用例（12 项）。
- **如实说明**：实测当下这批公共源在常规网络下基本不可用（多个域名已失效、其余 403/超时/被墙），所以「零配置弹幕」能否出片取决于社区源的起落；长期稳定推荐官方源（dev.dandanplay.com 免费申请一次）或自建。机制已就位，源恢复即自动生效。版本号 `?v=20261108-danmaku-source`；后端已重启。

### 修复：播放器全屏按钮失效（转接时序回归）
- 现象：点原生视频控制条的全屏按钮没反应——视频退出全屏、容器又没进去，两头全空。
- 根因：为让弹幕/字幕 canvas 跟进全屏做的转接是「先 `exitFullscreen()` 再对容器 `requestFullscreen()`」，浏览器在全屏过渡期会拒绝第二次请求；且失败被 `catch` 静默吞掉。headless 里双击无法触发原生全屏，无法端到端复现，真实浏览器才会踩中。
- 修法：改为**直接对容器 `requestFullscreen()` 替换当前全屏元素**（规范允许，无需先退出）；替换被拒时再退避 120ms 走两步兜底，仍失败则保留视频自身全屏（console.warn 可查）。`verify_danmaku.cjs` 补容器全屏进出与占满视口断言（headless 可锁定的部分）。版本号 `?v=20261108-fullscreen-fix`。

### 批量：设置搜索、自动追番入口、原视频名、徽标空格、找资源预填、收藏自动弹找资源
- **设置搜索**：手账设置头部新增搜索框，输入即列出匹配项（设置项标题 + 全文），点击跳到对应分组、滚动居中并闪烁高亮 1.8 秒，清空或 Esc 收起。索引每次搜索前重建，主题卡片、快捷键等动态区块也能搜到。
- **「自动追新番」在主设置里找不到**：开关一直在「离线下载 → 设置」（`auto_follow`），订阅 toast 却只说「到设置里打开」。现在**设置 → 数据来源 → 自动追番**加了同一个开关（change 即写 `/api/offline/settings`，与离线面板双向同步），订阅提示文案也改成「设置 → 数据来源」。
- **播放器显示原视频名**：`local_files` 只存归档后的格式化文件名，原始种子标题在 `local_media.source_title`。`/api/offline/state` 现在按 `episode_key` 带回 `source_title`（早期任务没写 key 的，按番内种子标题里的 `[05]` 集数启发式对回），播放器标题下加一行单行省略的灰色小字，悬停看全名。
- **「已完结」左边多一块空格**：不是刻意设计——四态徽标的 HTML 里状态圆点一直渲染，完结/未知态只是染成灰色，留下 5px 圆点 + 5px gap 的空占位。改为完结/未知隐藏圆点。
- **找资源不预填番名**：`openOffline()` 只在「换了番」时填搜索框，同一番清空过搜索框再点就只剩「先输入关键词」。改为「换番或搜索框为空」都补填。
- **加入收藏自动打开找资源**：新设置 `auto_open_offline_enabled`（默认关）与 `auto_open_offline_collections`（默认 `["1","2"]` 即在看/想看），UI 在**设置 → 收藏夹 → 离线下载**（开关 + 触发收藏夹复选，五个内置夹和自定义夹都可选）。`changeCollectionStatus` 成功后若目标夹在允许列表，自动打开离线面板并搜好番名（临时借 `state.progressAnime`，不改调用方状态）。后端白名单、布尔/列表归一化与默认值同步（**已重启 43127**）。
- 实测冲突语义（用户问的三种场景，临时库实测）：同参数订阅两次 → **1 条**（`ON CONFLICT` 更新，不叠加）；换字幕组再订 → 各自独立；同集数两个不同种子 → 任务并存、**后归档者覆盖** `local_files`（唯一键 `anime_id+episode_key`），播放永远指向最新那份；同一种子重复点下载 → 任务不叠加，已入库的集归档时跳过。注意：**归档覆盖不删旧物理文件**（换源后旧 mp4 会留在原目录直到手动删除）。
- 新增 `tests/verify_settings_batch.cjs`（九项断言）；前端 **69 个 verify 全过**、后端 **546 passed**。版本号 `?v=20261108-settings-batch`。
- **搜索框改版（用户反馈「不好看、不和谐」）**：从「占满一整行的大白框」改成**长在「手账设置」标题行右侧的胶囊**（放大镜图标 + 浅底浅边 + 32px 高，宽度让位右上角 ×），结果列表从文档流改为**从胶囊下方浮出的浮层**（白底圆角阴影、分组名变成小标签 chip），不再把左侧分类和内容区挤下去。版本号 `?v=20261108-search-ui`。
- 版本号注意：本轮同时改了 settings.js / events.js / settings-save.js / collection-edit.js，这四个的 `?v=` 一并升到 `20261108-settings-batch`（首轮漏升会在强刷后仍跑旧脚本）。另记录一次偶发：`/api/offline/settings` 在旧进程里出现过响应空回（health/bootstrap 正常），重启即恢复，跑批复现失败，持续观察；`verify_theme_profiles` 存在与本轮无关的既有偶发（回退/恢复新键各 5 连跑均为通过）。档期行版式按用户定稿**维持「新文案 + 旧药丸」**，测试图已清。

### 修复：播放器模态弹窗把浏览器扩展的超分按钮挡住了
- 现象：同一个 Edge 里，B 站视频能看到超分扩展注入的按钮，动漫手账的内置播放器看不到。
- 根因：NijiLucid 这类扩展把开关以 `position:fixed` 挂在 `body` 上；播放器和详情页都用 `<dialog>.showModal()`，模态 dialog 进入 **top layer**，连 `::backdrop` 一起把 `z-index` 再高的扩展控件挡死。实测模拟按钮 `z-index:2147483647` 的点击命中从按钮变成 dialog；换成非模态 `show()` 立刻可见。**项目里本来就没有「超分按钮」控件**——超分一直由扩展接管原生 `<video>`，这次只是让扩展注入的按钮能显示、能点。
- 修法：打开播放器时收起其它模态弹窗并用 `offlineView.returnDialogs` 记住，播放器改非模态 `show()`；自建 `#offlinePlayerBackdrop` 替代 `::backdrop`（背板 `z-index:900`、播放器 `901`，都刻意低于扩展）；补 Esc / 点背板关闭、聚焦 dialog 本体并去掉容器 focus ring；关闭播放器后把原弹窗 `showModal()` 恢复，离线面板额外重启轮询。视觉（圆角、阴影、背板模糊）与原来一致。
- 新增 `tests/verify_offline_player_layer.cjs`：模拟按钮刻意挪进播放器矩形内部仍要命中、上层弹窗恢复、Esc 与背板关闭。前端 **68 个 verify 全过**。版本号 `?v=20261108-player-layer`；本轮没改 `.py`，**不用重启后台**。
- 已知限制：按播放器全屏时是整个容器进全屏，扩展按钮是否仍可见取决于扩展自身；普通窗口播放已可用。

### 新增：本地播放器弹幕（设置按钮 + 渲染层 + 本地 / 在线来源）
- 播放器底部新增「**弹幕 · 开/关**」和「**弹幕设置**」。设置面板像 Kazumi 一样直接挂在播放器里：开关、字号、滚动时长、不透明度、显示区域、同屏上限、粗体、顶底弹幕、屏蔽词、导入弹幕文件、搜索在线弹幕、重新加载，以及「在线弹幕源」折叠配置。设置存本机 `localStorage`。
- 渲染层是盖在原生 `<video>` 上的一张 `pointer-events:none` canvas（z-index 低于字幕 canvas），**视频仍是 mp4 + Range 流，抓帧超分扩展不受影响**。时间轴以 `video.currentTime` 为唯一时钟，暂停 / 拖动 / 倍速 / 换集天然同步；滚动 / 顶部 / 底部三种弹幕，轨道预分配并把固定弹幕与滚动弹幕隔开，避免文字叠成一团。
- 三种来源：① 视频同目录同名 `.xml` / `.json`（或目录里唯一的 xml）自动匹配；② 设置面板导入 B 站 XML / 弹弹play JSON；③ 在线弹弹play 兼容 API，后端代理负责 `base64(sha256(AppId+Timestamp+Path+AppSecret))` 签名与 Windows 系统代理回退，支持官方源和本机自建兼容服务；用户选过一次的分集按「番 + 集数」记住，之后自动加载。
- 在线源凭证只留在本机浏览器、不进数据库也不进云同步；代理用域名 / 私网白名单限制，避免变成任意 URL 代理。
- 原生 `<video>` 全屏时 canvas 不会跟随，改为让整个容器全屏，字幕 / 弹幕 / 设置面板一起进去。
- **在线弹幕必须配置凭证**：实测官方接口不带签名返回 403；本机也没探测到弹弹play 桌面版远程访问（80）或自建服务（9321）。所以零配置可用的是「同目录弹幕文件 + 手动导入」，联网自动匹配需到 `dev.dandanplay.com` 申请 AppId / AppSecret（个人测试免费），或填本机自建兼容服务地址。
- 新增 `handbook/danmaku.py`、两个 API 路由、`static/modules/danmaku.js`、`tests/test_danmaku.py`（11 项）、`tests/verify_danmaku.cjs`。版本号 `?v=20261108-danmaku-final`；**后端 `.py` 改动已重启 43127**。

### 新增：Bangumi 评分行可点击跳转（设置开关）
- 设置 → 番剧详情 → 评分与资料 新增开关「**Bangumi 评分行可点击跳转**」，默认开启。开启时详情页「7.3 ｜ 排名 #15663 ｜ 3,327 人评分」整行变成真 `<a>`，点击在新标签打开 Bangumi 条目页；中键、右键与上方 Bangumi 链接完全一致。
- 链接与上方外链**同源**：复用 `detail_links` 里那条 bgm 链接的 URL 模板和 `bgm_site_base`，自定义镜像域名或链接模板时两者一起变；`target=_blank` / `rel=noreferrer` 一致。实测两边都是 `https://bgm.tv/subject/535669`。
- 关掉开关、或该番没有评分数据时，href / target / rel / title 全部移除，恢复纯文本；hover 只在主数字上给一点下划线反馈，不改原有配色（`#animeRating` 由 `div` 改成 `a`）。
- 后端 `database.py` 默认值 + `settings_service.py` 白名单与布尔归一化（**已重启 43127** 才生效）。新增 `tests/verify_bgm_rating_link.cjs`、`tests/test_bgm_rating_link.py`。前端 66 个 verify 全过、后端 535 passed。
- 版本号 `?v=20261108-rating-link`。

### 精简：详情头部更新徽标去掉与界面重复的信息
- 你说这行和界面原有信息重叠太多。三态按你的要求改成只留独有信息：

  | 状态 | 原来 | 现在 |
  |---|---|---|
  | 连载 | `每周日 06:30 更新 · 已播 40/54` | **`每周日 06:30 更新`** |
  | 完结 | `已完结 · 全 14 集` | **`已完结`** |
  | 未开播 | `12月11日开播 · 每周五` | **`未开播`** |
  | 无日期 | `日期未知` | 不变 |

  集数区已有「已看 5/14」「已播 6」药丸，首播日期就在同一行，徽标不再重复。
- `animeBadgeModel()` 去掉「已播 N/总」「全 N 集」和开播日期/星期的拼接；`tests/verify_detail_weekday.cjs` 同步改断言（10 处）。版本号 `?v=20261108-badge-text`，前端 65 个 verify 全过。
- **版式改造只出了测试图、未落地**：参考评分行「7.3 | 排名 #15663 | 3,327 人评分」，把状态放到日期前面、用竖线分隔、统一中性文字色、去掉药丸底/边框/状态色圆点。三态截图在 `tests/档期行_测试_*.png`，等你确认再改 CSS。

### 改版：详情页「找资源 / 在看」按钮按 D 方案去框并统一
- 你选的 D 方案：**「找资源」去掉边框和底色、做成纯文字操作；「在看」保留一圈细框 + 浅底**（状态选择器需要边界提示「可展开」），两者一轻一重。
- 之前两个按钮本来就不齐：找资源 34px / 999px 胶囊 / 12px·700 / 13px 图标，在看 36px / 12px 圆角方块 / 13px·650 / 17px 图标。现在统一到 32px 高、`0 11px` 内距、9px 圆角、12.5px / 600、14px 图标（下拉箭头 12px）。方案来自 7 张真实页面测试截图对比（全去框 A/B/C、混搭 D/E/F、现状）。
- **作用域**：全局 `.collect-trigger` 还用在周表卡片和搜索结果里，新规则一律加 `.collect-detail-row` 前缀；实测弹窗外的收藏按钮仍是 36px / 13px / 650 / 12px 圆角，未被波及。
- 顺带删掉 `@media (max-width:480px)` 里一组从未生效的 `.detail-action` 缩小规则（主定义在文件后面且同权重，实测 390/320px 下仍是 34px）。1100/390/320 三档零溢出。
- 版本号 `?v=20261108-detail-actions-d`；前端 65 个 verify 全过。
- 顺带修掉 `tests/verify_detail_weekday.cjs` 对真实日期的依赖：徽标默认用 `new Date()` 算已播集数，跨到 11/08 时断言「已播 5/12」会变成 6/12。现在 harness 里把页面时钟冻结到 2026-11-07，带参数的 `new Date(2026,10,7)` 仍走原生构造。

## 2026-11-07

### 修复：从 Bangumi 同步过逐集资料的番，下载完播不了、也不显示已下载
- 现象：qB 里种子 100% 做种、归档其实**已经成功**（库里有「第 04 / 05 集.mp4」），但扇形「播放」一直提示「这一集还没下载」，集数格子也看不出哪些下过。
- 根因：**两套集数 key 没打通**。详情页格子用 Bangumi 同步来的 `bgm:1738538`，归档按 `media.episode_key()` 写 `0:4`；`localFileForEpisode()` 直接做字符串比较，永远不相等。凡是有逐集资料的番都中招，没同步过、格子本来就是 `0:N` 的番反而正常。**不是下载或归档失败，已有文件不用重下。**
- 修法：`presentation.js` 新增 `episodeStorageKey()`（按 `type` + `sort` 把 `bgm:xxx` 换算成 `类型:集数`）与 `findLocalEpisodeFile()`（两边都归一化再比，库里以后写成任一种也能对上）；`offline.js` 的播放查找改走它。
- 顺带补上一直缺失的「已下载」标记：打开详情或离线面板刷新时拉一次 files，给对应格子加 `.downloaded` 右下角小点（已看蓝格上显示白点），title 追加「已下载 · 扇区可播放」。
- 端到端实测：`bgm:1738538` → 命中 file id 2 → 扇区播放打开 `/api/offline/stream/2`，标题「第 04 集」。`tests/verify_offline_episode_key.cjs` 锁住归一化、特别篇、文件不在磁盘、双向兼容。

### 改版：集数扇区菜单收回「轻盈」观感
- 你反馈修完 bug 后不如之前好看。查实：`--accent` 以前从未定义，那版里圆钮的 `background` / `border` / `box-shadow`、halo 光晕、拖尾渐变**整条声明都失效**，实际渲染是「六个文字浮空 + 选中才出现灰圆」；上轮补齐 `--accent` 后这些装饰一次性全部生效，变成六个实心灰圆 + 重阴影 + 拖尾线，视觉重量陡增。**圆钮透明本来不是 bug，是顺手修过头了。**
- 这轮把装饰收回去：圆底淡到 94% surface（几乎与弹窗同色）、只留 22% 主题色细边、阴影降到 12%；halo 边框 2px→1px / 16%，拖尾 3px→2px 且去掉发光，光标 15px→10px。选中态从固定中性灰 `#65706b` 换成 `var(--green-700)` 主题色实心，换主题时不再显脏。
- 试过「完全不要圆底」（精确还原声明失效的状态），六个动作字会直接压在集数和「番剧评论」文字上、可读性更差，所以保留极淡圆底把文字收住。
- 功能修复全部保留：document 上的 `pointermove` / `pointerup`、六方位错落出场、窄屏 `--quick-scale` 缩放、收起动画 200ms。`verify_episode_gestures.cjs` 全过。

### 修复：详情外链恢复「无下划线 / 粗体」，并把样式锁进回归
- 你发现详情页外链行突然带下划线、字重变细、排版和之前不同。查实：这些 `<a>` 早已挪到独立的 `.progress-links` 一行，吃不到 `.progress-meta a` 的「主题绿 / 12px / 粗体 / 无下划线」兜底，一直退回浏览器默认的细体带下划线；本轮为修 320px 溢出把 `.detail-links` 改成 flex 后，链接被 blockify、基线对齐也变了，问题才变得显眼。**不是有意设计，是回归。**
- 修法：`.detail-links > *` 补回 `color / font-size / font-weight / text-decoration`，hover 才给下划线；保留 `flex-wrap: wrap` 的换行能力，320px 不再顶出弹窗。1100/390/320 三档实测零溢出。
- `tests/verify_detail_weekday.cjs` 新增 4 条断言（下划线、字重、字号、可换行），防止下次重排头部时又丢。

### 修复：N6 字幕抽取按编码分流 + N14 目录可写探测并发竞态（后端，已重启）
- **N6**：`extract_subtitle` 原来固定 `-map 0:s:0 -c copy` 到 `.ass`，第一条字幕轨若是 SRT 或 PGS，文件内容根本不是 ASS，`subtitle_path` 却非空 → 播放器一直显示「字幕 · 开」并报「页面内字幕没起来」。新增 `subtitle_tracks()`（只查字幕流，顺序对齐 ffmpeg 的 `0:s:N`）、`subtitle_plan()` 与三组编码白名单：**ASS/SSA 直接 copy** → **SRT / WebVTT / mov_text 等文本字幕 `-c:s ass` 转码** → **PGS / DVB / DVD 等图形字幕整条跳过**（没有 OCR 转不成文本，宁可没有字幕，也不留打不开的假 `.ass`）。
- **N14**：`ensure_dirs()` 固定探测名 `.handbook-write-test` 会被并发请求互相 unlink，误报「目录不可写」。改用 `tempfile.mkstemp()` 每次生成唯一名 + `finally` 关 fd 并清理，16 线程并发实测零误报、零残留。
- `http.py::_with_airing` 顺带把当季周表的北京时间放送钟点（`bj_time`）挂到 `anime.air_time`，供详情徽标显示；以前只有 `compute_airing` 星期匹配成功时才会产出 `next_at`，否则钟点白白丢掉。三处 `.py` 已重启 43127 生效。
- 后端全量 `532 passed`（新增 6 项单测）。

### 改版：季度筛选恢复「一年一行 × 四季」紧凑矩阵，补上批量操作
- 你反馈两级年份卡好看，但跨年份批量选取比原版麻烦。改成矩阵：所有年份平铺（默认 12 行，更早的折叠）、圆角格子 + 勾选态，沿用新版视觉。
- 三种批量方式：**点列头**一次选/取消所有可见年份的同一季度、**点行首年份**一次选满全年、**按住拖过一片格子**统一刷成选中或取消；另有「全选 / 清空」。拖拽期间只改样式不重建 DOM（松手才整体重渲染），避免打断指针序列。
- 去掉矩阵自带滚动条，滚动交给弹窗本身，12 行完整铺开不再出现半截行；筛选里若有折叠区间的年份会自动展开。
- `tests/verify_collection_filter_panel.cjs` 重写：拖选 5 格、列头批量 12 年、行首全年、全选 48 格、320px 零溢出。

### 改版：详情头部换四态「更新徽标」，连载态带放送钟点
- 按你选的设计稿：连载中（绿）「每周日 06:30 更新 · 已播 39/54」、已完结（灰）「**已完结** · 全 N 集」（按你要求**不写「已播完」**）、未开播（暖黄）「下周开播 · 每周X」、日期都没有（灰）「日期未知」。
- 钟点来自周表 `air_time.time`（已换算北京时间）→ `airing.next_at` 按北京时间取时分；都没有就省略，绝不编造。实测 34 部连载番里 29 部有钟点，剩下 5 部是国漫年番/特别篇，周表未收录。
- 与 B8 口径不冲突：集数区那个「已播 N」绿药丸仍按之前定的规则在完结番隐藏；头部徽标是另一处位置，不重复。
- 顺带收掉 320px 详情弹窗的老问题：浏览器给 `<dialog>` 的默认 `max-width` 把弹窗压到 267px、头部 `82px + 1fr` 两列只剩 93px 给文字，标题竖排成一个字一行、长徽标被挤成圆球。`@media (max-width:360px)` 里只放宽详情弹窗并让头部改单列；`.detail-links` 改成可换行 flex，外链不再顶出弹窗。1100/390/320 三档实测零溢出。
- 版本号 `?v=20261107-matrix-badge`；前端 65 个 verify 全过。

### 工具：新增 `tools/restart_handbook.ps1`（重启后台不再绑窗口）
- 以后重启后台不用再「前台命令跑 `app.py`」：脚本先 `GET /api/health` 拿 `shutdown_token`，带 `Host` / `Origin` / `X-Handbook-Shutdown` 三个头 POST `/api/desktop/shutdown`（409=正在同步，2 秒重试、最多 20 秒），等 43127 端口真正释放后再调 `launch_handbook.ps1`，由 `Start-Process` 起独立进程，最后用 `/api/profiles` 返回 200 校验。
- 实测限制（写进脚本注释了）：**从 WorkBuddy 的自动化会话里调用无效** —— 工具会话结束会把子进程一起回收，服务随后就停；要在自己的终端或双击 `.cmd` 里起才稳。脚本保持纯 ASCII，因为 PowerShell 5.1 按 ANSI 读 `.ps1`，中文注释会直接解析报错。

### 定调：完结番不显示进度药丸，不标「已播完」
- 审计清单里 B8 这条一直挂着「待你确认」。定了：**保持现状** —— `aired >= total` 时整个药丸 `return ""`，完结番看不到任何进度标记，也不加「已播完」。
- 行为没动，只在 `presentation.js` 那行 `return ""` 上方留了注释写明这是刻意口径，防止下次被当成 bug 改回去；版本号升到 `?v=20261107-b8-finished-quiet`。`tests/verify_airing_progress.cjs:26` 本来就有「完结隐藏」的断言。
- 顺带修正 B8 条目里另一处过时描述：下集时间脚注 `episodeNextAiringNote` 后来已被整条去掉（`20261107-no-next-airing`），下集信息现在只在详情页头部「首播日期 · 每周X更新」那一行。

### 文档：审计清单里 4 处「已修但仍写着未修」改回现状
- `docs/OFFLINE-BUG-AUDIT-2026-11-07.md` 有四处结论停留在修复之前，这次全部按现状改写并补上依据行号：
  - **B1「更多站点」**：不再是「部分满足，是 `<button>` 不能中键」——已是真 `<a href="#rules-menu=…">`（`video-links.js:112`），左键仍弹应用内菜单，中键/右键交给浏览器。
  - **B9 尾部「同类未修：rules 弹窗」**：已被 N9 修掉，`.rules-list` 加 `min-height: min(200px, 30vh)` + 非列表子元素 `flex-shrink: 0` + `@media (max-height: 620px)` 兜底（`styles.css:4222-4231`），六档窗高零溢出。
  - **B10 尾部「同类残留（严重）」**：请求版本号已加（`searchToken` / `localToken` + animeId 双重校验），播放手势 N1 同轮修好。
  - **N12 标题**：补上 `✅ 已修复`——就是上面那个版本号，`offline.js:99/107/118`、`229/233/238`。
- 顺带收掉三处同一事实的连带表述：B1 的「影响面」一句、B3 尾部仍把 N13 当未修、第 3 节「未复现」里的「`<button>` 中键行为需要你手工验证」。
- 改完这份清单里真正的未修项只剩 **N6**（`extract_subtitle` 固定 `-map 0:s:0 -c copy`）与 **N14**（`ensure_dirs()` 固定探测文件名竞态）。

### 修复：集数扇区的快捷菜单只剩文字、正上「播放」和正下「下载」滑不过去
- **圆钮的底色、边框、阴影全没了**，六个动作看起来是六段浮在集数格子上的字。根因是 `--accent`（还有 `--accent-soft`、`--accent-deep`）在主题改成 `--green-*` 之后一直没定义，`background: color-mix(in srgb, var(--surface) 88%, var(--accent))` 这类声明整条失效，退回透明。全站共 23 处引用它：集数快捷菜单、详情页签的选中下划线、人物卡片底色与「记录」按钮、评论操作按钮都受影响。现在在 `:root` 里把这三个别名指回 `--green-*`，各主题覆盖 `--green-*` 时自动跟着变（实测切到 ocean 主题时 `--accent` 变成 `#2784aa`）。
- **指针滑向扇区时高亮不跟手**，正上方「播放」、正下方「下载」最明显——看着像点了没反应。原因是 `pointermove` / `pointerup` 挂在 `.episode-grid` 上：一行格子只有 45px 高，而扇区圆钮离格子中心 82~98px，指针在到达圆钮之前就已经离开集数区，事件不再触发，高亮冻结在中途甚至被清空。改成挂在 `document` 上（`pointerup` 原有的 `egRuntime.button` 守卫仍在，不会误触发左键切换已看）。
- **窄屏下左上/左下两个圆钮被视口裁掉半个**（390px 实测 `left=-23`，点不到左半边）。扇区半径改为乘 `--quick-scale`，由 `egScaleFor()` 按圆心到视口四边的余量等比缩小，下限 0.55；命中半径同步乘这个系数，避免缩得越小越容易误命中。视觉上圆钮变紧凑，但不再出界。
- 顺手清掉按动作名写的死规则 `.episode-quick-action.score/.op/.ed/.review`（类名早就换成槽位名 `top/bottom/top_right…`，这四条和它们的 `transition-delay` 不会匹配任何元素）。
- 收起动画是 180ms，但 DOM 原先在 150ms 就被移除，最后一帧被截断看着像闪没；改为 200ms 移除。
- 验证：`tests/verify_episode_gestures.cjs` 增加「六个方位逐个悬停都要高亮对应槽位」的断言（按圆钮实际 rect 定位，不硬编码 ±94），并把三处等待从 180ms 提到 240ms 以匹配新的移除延迟；前端 65 个 verify 脚本全过。

### 新增：周表按地区筛选（日漫 / 国漫 / 美漫 / 其他 / 未标注）
- 「排序与筛选」弹窗多了一排 **显示地区**，和收藏状态一样多选、一样会记住，设置页的「周表 → 排序与显示范围」也同步了一份。
- **三个周表来源本身都没有地区字段**（長門番堂是日番表、Kazumi 季表只有 id/评分、AnimeSchedule 连 tags 都是「第 5 集」这种），地区实际来自 Bangumi 的 `metaTags`（条目页顶部 `TV / 日本 / 2026年10月` 那一行的原始数据，`["TV","日本"]`、`["中国","WEB"]`、`["喜剧","美国","WEB"]`）。
- 三级取数，越往后越贵，前面拿到就不往后走：
  1. **季表自带的标签**：Kazumi 季表的用户标签里就有国家词，但按热度排在第 7~11 位，以前代码只取前 5 位正好截掉；现在判定地区时扫全量，历史季零额外请求。
  2. **官方日历预热**：`next.bgm.tv/p1/calendar` 每条都带 `metaTags`，一次请求灌满当季（实测 114 部里 108 部有国家）。当前季的 Kazumi 来源也换成这个接口，以前用的旧接口完全没有标签。
  3. **逐条详情**：前两级没命中的按 bgm id 查 `/v0/subjects/{id}`，结果写进 `origins.json` 长期复用，下次不再请求。AS 每周新出现的条目才会产生请求，上限 80 条。
- 实测覆盖：Kazumi 114 部可判定 103 部（90%）、長門番堂 72 部可判定 65 部（90%，剩下 7 部是番表上有、Bangumi 匹配不到 id 的）、AnimeSchedule 140 部可判定 129 部（92%，其中 35 部国漫年番）。当季真实构成：日本 84、中国 13、美国 4、法国 2。
- 没有国家的条目归 **未标注**，默认显示；它只在你明确勾了别的档位时才被过滤掉，不会出现「筛完发现少了一堆」。韩国单独存 `kr` 但在界面上并入「其他」，以后想单列韩漫不用再改数据。
- **修了一个一直存在的问题**：Python 的 `urllib` 不读 Windows 系统代理，只读环境变量，于是 `api.bgm.tv` / `next.bgm.tv` 在后台一直连不上（周表刷新长期带着「部分补充资料暂不可用」）。现在直连失败时会回退到系统代理并记住哪条路通。
- 弹窗结构改成 **内容区自己滚、底部「应用筛选」常驻**：加了第六组筛选后，1024×640 和 360×740 下按钮会被挤到滚动区外面，得先滚一下才点得到。窄屏同时收掉两段说明文字，让「显示地区」这一排完整露出来。
- 验证：新增 `tests/test_schedule_origin.py`（metaTags 判定、用户标签兜底、合并时不丢地区、缓存空值、失败不写脏缓存、预算限制）与 `tests/verify_schedule_origin.cjs`（五档分组、韩漫并入其他、未标注兜底、与收藏状态叠加、全不选为空、渲染结构），前端 64 个 verify、后端 526 项全过。

### 新增：详情弹窗显示「周几更新」，外链站点独立成行
- **头部第一行改成「首播日期 · 周几」，外链站点单独下一行**。以前日期和四五个站点链接挤在同一条行内流里，宽度一紧就按剩余空间随机折行，看着像一句话里的并列成分；现在链接固定独占一行，窄屏下也不会把 `↗` 和「更多站点」拆到两行去。
- **周几只用本地已有数据算，不发任何请求**：优先用后端下发的下集时刻（`airing.next_at`，本地季表里有放送钟点时才存在），否则取 `episodes[].airdate` 的**星期众数**，再没有就用首播日。不取「最后一集的日期」——个别集延播（比如第 2 集突然跳到三周后）会把结果带偏，取众数更稳。
- **只有真的还有没播的集才说「更新」**：连载中显示「每周日更新」，已完结只显示「每周日」，不谎称每周还会更新；一个日期都没有的番整行（含中间的 `·`）收起来，不再只留一条孤零零的竖线。
- **两个数据坑**：① Bangumi 的 `episodes[].airdate` 里有 `2027-04` 这种只有年月的占位，当成日期用会算出错误星期，现在只认 `年-月-日`；② 下集时刻要按**北京时间**判星期，番剧凌晨档（JST 25:30 即北京次日 00:30）在 UTC 下会落回前一天。
- 窄屏（≤480px）一行放不下日期+周几时 `·` 自动让位给间距，链接项加 `nowrap` 保证每一项完整。
- 验证：新增 `tests/verify_detail_weekday.cjs`（连载/完结/延播不偏众数/年月占位过滤/凌晨档时区/无日期收起/结构位置），前端 63 个 verify 全过。

### 重新设计：收藏页「筛选与排序」弹窗
- **季度筛选改成两级**：以前是「年份 × 四季」全部平铺，391 部番摊下来有 24 个年份，弹窗里要滚好几屏才看得完，滚到底还记得不上面选了什么。现在年份做成 6 列小格子（420px 以下 3 列），默认只露最近 12 个，更早的收在「更早的 12 个年份 ↓」后面，点一下展开。选中的年份下方只展示那一年的四个季度，一眼看全、不用滚。当前年份落在折叠区间时（比如从别处带着 2008 年的筛选进来）会自动展开，不会出现「有筛选但看不到高亮项」。
- **季度卡片改成 2×2 大按钮**：冬季 / 春季 / 夏季 / 秋季，选中是浅主题色底 + 描边 + 右上角 ✓，年份行上点一下「选全年」一次选满四季、再点取消。选过季度的年份标签带一个小圆点，跨年份多选时也能看出哪几年有筛选。顶部实时显示「已选 N 个季度」，有筛选时才出现「清除全部」。
- **排序方式改成两列选项卡**：点整行切换排序方式，右侧一组 `↑ ↓` 分段按钮切方向（选中行左侧有一道主题色竖条、名称加重）。7 项最后一行「自定义」仍横跨两列补满，并在中间写明「拖拽调整」——那行的顺序由拖拽决定，不是点出来的。
- **补上底部操作栏**：左边「恢复默认」（清空季度筛选 + 当前收藏夹排序回到名称升序，只动当前收藏夹，不影响别的夹单独设过的排序），右边「完成」。关闭按钮、遮罩、Esc 都可以关。
- 弹窗本身也重做了：`FILTER & SORT` 小标题 + 衬线大标题、两块浅底分组卡片、内部滚动条细化、0.22s 入场动画（`prefers-reduced-motion` 下自动关掉）。实测 1440×900 → 320×720 九档视口都没有横向溢出、底部按钮不被裁切；320px 下排序自动转单列、年份转三列。
- 顺手清掉两处无主代码：`#seasonFilterCount` 这个计数元素早已不在 DOM 里（同步它的代码一直空跑），`.season-filter-button` / `.season-filter-count` 也再无引用。
- 验证：新增 `tests/verify_collection_filter_panel.cjs`（12/24 年份折叠展开、当前年份自动展开、多选计数、选全年与取消、清除全部、7 项排序结构与高亮归属、桌面与 320px 下零横向溢出）。

### 新增：收藏夹按「最新一集」排序
- 「筛选与排序」的排序方式多了一项 **最新一集**：取这部番**已经播出**的最新一集的日期（`episodes[].airdate` 里 ≤ 今天的最大值），没播出的排期集不算 —— Bangumi 会把未来档期也列出来，甚至出现 `2099` 这种占位，不按今天过滤会让排期排到很远的番顶到最前面。
- **不新增任何请求**：每部番的 `episodes` 本来就在 `/api/bootstrap` 里下发（391 部番共 6486 条），排序纯前端算。全量 391 部按这个键排一次约 2 ms（名称排序 0.2 ms），按每部番缓存结果，不会每比较一次就重扫一遍剧集。
- 没有逐集日期的（老数据 / 只有 `episode_count` 的占位集）退回首播日期；一个日期都没有的（未开播）不管方向怎么翻都排最后。
- 方向口径和「加入时间」一致（↑ 最新在前、↓ 最早在前），行上有 tooltip 说明。
- 顺带把原来的「时间」改名为 **首播** —— 两个都是时间键，不加区分容易混淆。
- 排序方式从 6 项变 7 项，两列布局最后一行只有「自定义」，让它横跨两列补满，不留空洞。
- 后端 `settings_service` 的排序模式白名单加上 `latest`，否则 PATCH 会被静默过滤、刷新后回到「名称」。
- 验证：新增 `tests/verify_collection_latest_order.cjs`（取值规则、未来日期、回退、空值兜底、方向翻转、平手、400 部番性能、面板 7 项与跨度）与 `tests/test_settings_sort_modes.py`（白名单）。

### 修复：链接箭头回到名称里 / 矮窗口规则弹窗 / 暂停态与设置保存等清理（审计 B1、N9、N5、N17、N18、N19、N20）
- **B1 箭头并入可编辑名称**：外链的 `↗` 不再由渲染代码硬拼，而是写进默认名称——`Bangumi #{id} ↗` / `B站搜索 ↗`（「更多站点」默认名仍带 `▾`）。不想要就在 设置 → 番剧详情 里把箭头删掉，改完立刻生效。顺带清掉历史数据里预设的 `id: "undefined"`（会让「新增链接同步」把它们当成同一条），`normalizeDetailLink` 现在把字符串 `undefined` 当作没 id 重新生成。
- **N9 矮窗口下两个规则弹窗不再溢出底框**：根因是列表写死 `min-height: 200px`，而弹窗是 `max-height: 86vh` 的纵向 flex。现在列表下限跟视口走（`min(200px, 30vh)`）、标题/工具栏/状态行/底部按钮不允许被压扁、窗高 ≤620px 时先藏说明句并把列表下限放到约一行，真到极限由白框自己滚。实测 900/640/520/480/420/380 六档窗高全部无溢出。
- **N17 暂停态不再借 error 字段**：新增 `live.paused` 与 `is_paused_state()`，暂停不会再把「已暂停」写进 `error`（下一次同步就把它清掉，语义本就混）。顺带修好 qB 5：它把 `pausedDL` 改名成 `stoppedDL`，旧代码只看 `paused` 前缀，在 qB 5 上暂停按钮会一直显示「暂停」而不是「继续」。
- **N18 手势绑定按「缺键=默认、空串=解绑」处理**：以前传部分 `bindings` 会把没提到的默认绑定一起抹掉；前端也改成空值显式发，用户清空某个下拉框后不会再被默认值长回来。
- **N19 删掉 `settings.js` 里重复定义的 3 个链接读写函数**：以前靠后一份定义覆盖前一份（前一份不带 id，是埋雷），现在每个名字只有一处。
- **N20 离线配置并发保存不丢更新**：`offline_config` 加锁，新增 `patch()`（只改指定键）与 `save_settings()`（只覆盖表单真的提交了的键）。附带修掉一个一直在丢数据的路径：设置页保存会把自动记住的 `mikan_host` 与字幕组偏好 `last_group` 清空，现在会保留。
- 验证：`test_offline_config.py` +3、`test_episode_gestures.py` +2、`test_offline_retry.py` +5，新增 `verify_rules_modal_height.cjs`、`verify_offline_paused.cjs`，`verify_detail_links.cjs` / `verify_gesture_settings.cjs` 补断言。

### 修复：离线缓存优先 / 缺文件不再假装能播 / 订阅文案 / 集数排序（审计 N10、N11、N13、N16）
- **N10「更多站点」先读本机缓存**：首次点开时不再强制联网刷新，先读本机那份 `link-rules.json`，只有本机确实没有缓存时才联网拉一次。此前刷新页面后第一次点开都要等一次 GitHub，断网时本机 74 条规则照样打不开列表。实测首次点开 121 ms 出列表，网络侧只有一条本地读请求。
- **N11 文件被外部删掉后不再显示「可以播放」**：`/api/offline/state` 每次核对 `file_path` 是否还在，返回 `exists` / `has_subtitle`，`ready_episodes` 只收实际存在的文件。本地文件页把这类记录单独列成「文件不在了 · N 集」，不给播放按钮、只留「删除记录」，并说明「外接盘插回去、文件放回原位就会自动恢复」；详情页单集播放与播放按钮都按「没下载」处理，不会再打开播放器吃 404。判断只发生在读取层、不写库，插回外接盘即恢复。顺带修好列表里一直没出现过的「字幕」标签（后端此前没下发 `has_subtitle`）。
- **N13 订阅文案不再空头承诺**：自动追新番默认关。现在订阅接口带回总开关状态，关着时提示「已订阅…；到设置里打开『自动追新番』后才会自动下载」，订阅列表顶部也说明「关着时只在点『立即检查全部订阅』时才会查一次」。
- **N16 本地文件列表按集数数值排序**：以前 `0:10` 排在 `0:2` 前面，超过 9 集顺序就乱。改为按「类型 → 集数数值」排序，特别篇排在正片之后，`bgm:123` 这类标识排最后。
- 验证：新增 `tests/test_offline_state.py`、`tests/verify_offline_missing_files.cjs`、`tests/verify_rules_menu_cache.cjs`，并在 `test_offline_store` / `test_offline_subs` / `test_media` 各补一项。

### 修复：离线归档写错位置 / 迁移半途 / 集数识别（审计 N7、N8、N15）
- **N7 归档不再抓「下载目录里最新的视频」**：`content_path` 还没就绪时，旧逻辑取下载目录里 mtime 最新的一个文件。同时下两部番时，很可能抓到另一部番的成品 → 被 remux 进当前番的目录、按当前番的集数命名。现在只按种子名（qB 返回的 `name`，退回任务记录里的 `torrent_name`）在同一目录下找同名文件/文件夹，找不到就报错让人处理 —— 宁可失败一次，也不把内容写到错误的位置。
- **N8 迁移媒体库改成「两阶段 + 回滚」**：旧逻辑边复制边改数据库，中途失败会留下「数据库指新副本、配置仍指旧目录」两套库并存，`_trash` 与后续下载还走旧目录，而前端说「目录没有切换」也不符合事实。现在先把视频、字幕、`_fonts` 全部复制并校验大小，**全部成功**才一次性写数据库与配置；任一条失败就回滚（删掉这次复制到新目录的副本，只删本次新建的，不动目标目录原有文件），数据库与配置保持原样，接口返回 `rolled_back: true`。「删除源文件」也挪到最后一步，失败时一个源文件都不会少。
- **N8 字体目录参与迁移**：以前只搬视频和字幕，迁移后特效字幕回退到 Noto Sans SC。现在各番目录下的 `_fonts` 一起搬；字体复制失败只记 warning，不阻塞整批迁移。
- **N15 集数识别**：① 画质/编码标记里的数字（`10-bit`、`8bit`、`1080p`、`x264`、`h.265`、`23.976fps`、`128kbps`、`2ch`）先剔除再找集数 —— 以前「某番 剧场版 10-bit.mkv」会被认成第 10 集；② 单文件任务里用户明确指定的集数优先于文件名推断，不再被噪声数字覆盖；③ 特别篇/OVA/OAD/番外/特典认成类型 1，入库为 `1:N`、文件名为「特别篇 02」，不再占本篇第 N 集；`SPY×FAMILY` 里的 SP、`[01-12+SPx1]` 这类合集标记不会误判。本地文件列表的标签同步显示「特别篇 02」。
- 历史数据：之前已按本篇归档的特别篇不会自动改 key（无法可靠区分），需要的话删掉那一集重新归档。
- 验证：`tests/test_media.py` 新增 10bit / 编码数字 / SP 识别 / 合集标记 6 项；`tests/test_offline_archive.py` 新增 N7 两种定位、SP 入库、显式集数优先 4 项（真实 ffmpeg 跑通）；`tests/test_offline_migrate.py` 新增失败回滚、失败不删源、字体迁移 3 项；`tests/verify_offline_episode_labels.cjs` 验证列表标签与迁移提示文案。

### 改动：离线面板轮询自适应 + 归档失败给可操作提示
- 面板轮询改成自适应：有任务在下载/整理、或归档失败但自动重试未到上限时 3 秒一次；全都静止时放慢到 15 秒；面板关闭即停、页面切到后台不请求，切回前台立刻补一次，不再让开着的面板每 3 秒压一次 qB。
- 本地文件列表与搜索请求加版本号（token + animeId 双重校验）：换番后迟到的旧响应直接丢弃，不会把上一部番的文件/搜索结果画到新番上。
- 归档失败提示分三档并给出下一步：还在自动重试会说「稍后还会自动再试」；用完 5 次明确说「自动重试已停止，处理后点重试归档」；失败卡片下新增一行「已入库的集会跳过，只补缺的」。归档错误本身也按原因给动作：找不到视频→确认 qB 任务完成且文件在原处；认不出集数→改名成「番名 - 01」；全部封装失败→换种子或查磁盘。

### 修复：N1 播错番 / N3 删集后重下不归档 / N4 崩溃残留误判完成
- 详情页单集「播放」手势改为先按当前番同步离线面板缓存身份、等待按 anime_id 拉取完成后再找文件（此前不等待且不过滤番剧，缓存挂着上一部番时会播错内容或误报未下载）。
- 重新点同一条已完成的种子下载时，任务从 ready/failed 重置回 queued：下载完成后归档跳过已入库的集、只补缺的（此前合并进 ready 任务后永远静默无效果）。
- 补崩溃残留实证测试：归档中途崩过（processing + 已入库几集）的任务继续补齐剩余集数，不会被误判成已完成。

### 修复：同步把一条观看记录拆成每集一条 + 测试实例沙箱开关
- WebDAV 合并时会把多集观看记录按集拆开（为了集级冲突不互相覆盖），但拆开后的行会原样写回本地与云端，导致一条 54 集的记录在时间线上变成 54 张卡片。现在合并输出前把共用同一 `record_uid` 的拆分行重新合回一条（集数并集、时间取最早），拆分只作为合并内部的冲突消解手段；无记录身份的旧数据保持原行为。已产生的拆分数据会在下次同步时自动合并回一条。
- 新增 `ANIME_HANDBOOK_SANDBOX=1` 环境变量：临时/测试实例启动时禁用 Kazumi 写回与 WebDAV 自动同步。此前用正式库副本做验证时，副本里的待写回队列会被写进真实 Kazumi，进而触发「1→4 自动补全观看记录」的连锁反应。
- 事件删除目前仍无法跨设备传播（合并按并集复活）；本次清理采用「本地与云端同时清理 + 上传」方式完成。

### 改动：AnimeSchedule 周切换改为「更换季度」同款大字格式
- 周表切到 AnimeSchedule 来源时，左侧周切换器不再是白色胶囊（大字挤在小容器里显得局促），改为与「長門番堂 / Bangumi」模式的季度标题完全同一种格式：27px 衬线大字「2026 年 · 第 45 周」+ 下方一行 12px 小字「11/2 — 11/8」与前后周箭头；箭头是「更换季度 ▾」式的小图标按钮，无外壳、悬停变绿。≤650px 与季度标题一样降到 23px。
- `verify_as_calendar.cjs` 断言同步更新：大字衬线、无胶囊外壳、导航行高度、移动端字号与不溢出。

### 修复：详情页链接的箭头硬拼与「更多站点」按钮行为（#8446 残留）
- 普通链接的 `↗` 是在代码里硬拼的（`video-links.js` 三处），不在可编辑的名称里，设置里改名也去不掉。现在统一去掉硬拼的箭头；想要箭头的话在链接名称里自己加即可。周表卡片里同样硬拼的 `AnimeSchedule ↗` 一并去掉。
- 「更多站点」之前是 `<button>`，只有视觉一致：中键新标签打开、右键复制地址都不行。现在改为真 `<a>`：
  - 弹窗里列出的每个站点行也换成真链接（`target="_blank"`），中键/Ctrl 点击/右键复制全部是浏览器原生行为；
  - 入口本身指向 `#rules-menu=…` 哈希，左键仍弹应用内站点菜单，中键在新标签打开时会自动弹出同一个菜单（与「保存视频」的 `#save-video=` 同一套机制）。
- 验证：`verify_rules_menu.cjs` 增加真链接与哈希直达菜单断言；`verify_detail_links.cjs`、`verify_video_list.cjs` 的箭头断言更新。

### 修复：离线下载归档的三个残留（#9480 / 审计 B11、N2、N4）
- **后台心跳**：以前归档只在前端调 `GET /api/offline/state` 时推进，页面不开着，下载完了也不会归档。现在 `offline_service.start_background_worker()` 在后台进程里每 5 秒推进一次所有活动任务与待重试的归档（`sync_all`），切换账号自动跟库走，进程退出有停止信号。下载面板开着时另外每 3 秒拉一次状态，把推进结果画到界面上。
- **重试上限**：归档失败的自动重试以前没有次数上限，永久性失败会每 30 秒重跑一次 ffmpeg。现在 `local_media` 新增 `archive_retries` 列（老库自动迁移），自动重试最多 `MAX_ARCHIVE_RETRIES = 5` 次，到顶停下等手动按钮；错误信息里带「自动重试 x/5」。手动重试清零计数（用户改过文件名后还能再享受一整轮），归档成功也清零。
- **部分入库不再算完成**：以前多文件任务里只要有一集入库成功就把整个任务标记 `ready`，剩下认不出集数的文件永久丢失（审计 N4）。现在按已入库的集数比对文件总数，没齐就报「只入库 x/y 集」并计入重试；重试时已入库的集按 key 跳过、不重复封装，用户改好文件名后手动重试能把剩下的补完。
- 验证：`tests/test_offline_archive.py` 新增部分入库、重试上限、手动清零、心跳拾取等 7 项；`BackgroundWorkerTest` 保证心跳只启动一次。离线相关 56 项全过。

### 修复：收藏夹排序改成「加入当前这个收藏夹的时间」
- 现象：所有收藏夹共用 Kazumi 的入库时间。把一部番从「在看」移到「看过」，它在「看过」里仍停在按入库时间算出的老位置，看起来像没加进去；新加的番则要等下次同步才归位（用户反馈「刷新一下就好了」）。
- 根因：排序键是 `anime.kazumi_updated_at`（Kazumi 里的入库时间，换收藏夹不会变），一套时间被五个内置分类共用。另外改状态的两条写库路径（`save_collection`、`_queue_kazumi_status`）都**没有**写这个字段，新条目拿到的是空串，自然吊在该收藏夹最后。
- 数据：新增 `anime.collection_added_at`，只在**分类真的变化**（或从收藏中恢复）时重置，同一分类内改其它字段不动它。老库升级时按 `kazumi_updated_at`（缺失退回 `created_at`）一次性回填，升级前后顺序完全一致。自定义收藏夹本来就有 `custom_collection_items.created_at`，按夹各记一份，现在通过 `custom_collection_added_at` 下发（只在有成员关系时才带这个字段）。
- 写入点全部覆盖：`save_collection`（搜索/周表新增）、`_queue_kazumi_status`（详情与移入映射夹改状态）、`import_kazumi`（新条目用 Kazumi 入库时间；在 Kazumi 里换了收藏夹记为当下；分类没变则原样保留，不会每次同步都把时间戳刷成现在；本地还有待写回任务时也不覆盖）、`kazumi_writeback.flush`（写回工具按冲突策略改了分类才重记）。坚果云/共享快照的老数据缺这一列时，合并与导入都会用 `kazumi_updated_at` 补齐。
- 前端 `collectionComparator()` 的 `kazumi` 模式改为按当前选中的收藏夹取键：内置分类用 `collection_added_at`，自定义收藏夹用 `custom_collection_added_at[夹 id]`，「全部收藏夹」没有所属夹、退回入库时间；字段缺失时逐级回退。排序项文案「入库时间」改为「加入时间」（设置里的键仍是 `kazumi`，老用户的选择不会被重置）。
- 验证：新增 `tests/test_collection_added_at.py`（10 项：新增即有时间戳、同分类不刷新、换夹重置、重新加入重置、导入三种情形、自定义夹各自计时、移出再加回来重新计时、老库回填）与 `tests/verify_collection_added_order.cjs`（内置/自定义/全部三种上下文、缺字段回退、新加入立即归位且刷新后一致）。真实服务端到端复核：把「名侦探光之美少女！」从在看移到看过，时间戳刷新为当下并立即排到看过第一位。后端 488 项全过，前端全套脚本全过。
- 需要重启后台（建列 + 回填在启动时执行），然后 Ctrl+F5。安卓端只有内置分类，`app.js` 同步改了排序键，下次打包生效。

### 修复：安卓版同步报「云端未提供可安全写入的版本标识」（安卓版 1.0.13）
- 现象：安卓端点「同步」直接弹窗「云端未提供可安全写入的版本标识，本次未上传」，上传、合并都做不了，只能读不能写。
- 根因：1.0.12 为防止覆盖其它设备新增的记录，给 `account.json` 的 PUT 加了 `If-Match` 条件，但判定「云端有没有版本号」时要求 ETag **必须带双引号**（`startsWith("\"") && endsWith("\"")`）。坚果云返回的 ETag 是不带引号的裸串，于是每次都被判成「云端没有版本标识」而拒绝上传。桌面端从没校验过引号、也从不带 `If-Match`，所以只有安卓端坏。
- 修法：`AccountSync.usableVersion()` 只排除空值和弱校验器（`W/…`），不再要求引号；`If-Match` 原样回传服务器给的 ETag（坚果云按字符串原文比较）。弱校验器按 RFC 不能用于 `If-Match`，改用 `If-Unmodified-Since`（取 GET/HEAD 的 `Last-Modified`）作为条件；两者都没有时才拒绝上传。
- 附带：PUT 返回 412 时先重新探测一次 ETag，若版本号没变说明是服务器不认条件头写法（而非真有新改动），去掉条件重发一次；PUT 不回 ETag 时补一次 HEAD，避免下次同步退化成全量下载。
- 验证：`AccountSyncTest` 20 项全过（新增「不带引号的 ETag 可用且原样提交」「弱校验器退回 If-Unmodified-Since」两例）。
- 安卓用户需覆盖安装 1.0.13；桌面端无需改动。

## 2026-11-06

### 修复：收藏夹新增条目先落在底部、刷新后才归位
- 现象：新增或调整收藏内容（入库、改状态、移入／移出收纳夹）后，新条目先出现在列表底部，刷新界面才按当前分类的排序规则移到应在的位置，刷新前后顺序不一致。
- 根因：`state.animes` 是收藏数据的唯一前端来源，但各写入口只是把新对象塞进数组（后端返回顺序通常是追加在末尾），而界面顺序由 `filteredAnimes()` 在渲染时**另算一次**。数组顺序与显示顺序是两套，任何绕过重绘或排序字段变化的路径都会出现「刚加入在底部、刷新后归位」。此外 `collectionComparator()` 的名称兜底直接用 `a.display_name.localeCompare(...)`，刚新建、暂时缺该字段的条目会让整次排序抛错、渲染中断，新卡片就停留在被追加的位置。
- 修法：新增统一写入口 `commitAnimes(animes, { render })`，在写入那一刻用**当前排序规则**把整个数组规范化（`[...animes].sort(collectionComparator())`，幂等且稳定），再按需重绘。所有写入点改走它：状态变更／搜索新增、移入／移出收纳夹的局部替换、详情页元数据与进度更新、拖拽自定义排序、设置保存、自定义收藏夹增删、状态轮询（`refreshStatus`）以及 `bootstrap()` 初始化。名称兜底改为 `display_name || name_cn || name` 并转成字符串，缺字段不再中断排序。
- 因为新增、调整与刷新都走同一个 comparator，三者顺序必然一致；已有条目的相对顺序由同一个稳定比较器决定，不会被打乱；分类过滤仍由 `filteredAnimes()` 负责，不受影响。自定义收纳夹接口返回的单个 `anime` 已带成员关系，无需改后端，也不增加响应体。
- 验证：新增 `tests/verify_collection_order.cjs`，断言新增条目写入即归位（实测落在第 0 位而非末尾）、新增／调整／刷新三阶段 DOM 完全一致、已有条目相对顺序不变、分类过滤正确、缺 `display_name` 不抛错。真实服务端到端复核：排序模式 `airdate desc` 下新条目入库即第 0 位，刷新后位置与整个卡片顺序完全一致。三个既有验证脚本的 harness 补上 `commitAnimes` stub 后照常通过。
- 纯前端改动，Ctrl+F5 强制刷新即可生效，不用重启后台。后端 478 项全过，前端 52 个脚本全过。

### 文档：README 补齐近期功能（原本已有，做增量补充）
- 远端 `README.md` 从 10-31 起未更新，内容只覆盖 Kazumi 收藏、坚果云同步、放送周表，完全没有离线下载、页面内字幕、手势系统等几轮新功能。这次**没有重写**，原有章节与措辞一律保留。
- 更新开头概述（桌面版／线上版／安卓版 + 周表 + 离线下载），目录补 `handbook/`、`static/modules/`、`docs/`、`static/vendor/jassub/`，启动段落补 Python 版本与可选依赖说明。
- 新增「离线下载与本地播放」：qBittorrent / ffmpeg 一次性准备、蜜柑 RSS 搜索与选种、`-c copy` 无损 remux 归档、libass 页面内字幕与片源字体、自动追番默认关、媒体库迁移、**媒体库必须放在项目目录之外**（同步工具会推项目内文件）、蜜柑域名回退、jassub 二进制资源未随仓库分发及版权提示。
- 新增「番剧详情与单集操作」：详情链接改名改顺序、KazumiRules 规则导入与手动检查更新、`.xlsx` 批量导入、六格扇区与可自定义手势绑定、绑定双击的 0.25 秒代价。
- 测试命令补前端批量回归命令与当前基线（后端 478 项、前端 51 个脚本，`test_hardening` 有一个已知的并发写只读缺陷）；末尾补 MIT 许可证说明。
- 所有 Markdown 链接目标都用 GitHub API 核对过远端确实存在；`LICENSE` 与 `THIRD_PARTY.md` 只在远端（本地工作副本没有），链接在仓库内有效。
- 纯文档改动，不涉及代码与测试。

### 修复：设置界面底部多出一条横向滚动条，右边其实是空白
- 现象：「番剧详情」页签底部能拖出一条横向滚动条，滑到最右后内容整体被推到左边、右侧一大片空白（用户截图）。
- 根因：`.detail-link-row input { width: 100% }` 本意只给「名称 / 网址」两个文本框定宽，却把同一行里**隐形的开关 checkbox** 也命中了；而 `.switch-row input` 是 `position:absolute; opacity:0`，父级 `.switch-row` 又没有 `position:relative`，于是它以 `.modal-frame`（845px）为宽度基准、带着 685px 的静态位置定位，硬生生撑出 **689px** 空白横向滚动区。实测「番剧详情」页签有 4 个这样的开关、「周表」页签有 2 个；其余 8 个页签正常。
- 四处修法：
  1. `.switch-row` 加 `position: relative`，并把 `> input[type="checkbox"]` 明确限成 `1×1`、`left/top: 0`（选择器特异性高于误伤规则，键盘焦点与 `:checked + .switch` 仍正常）；
  2. `.detail-link-row input` 改成 `input:not([type="checkbox"])`，只给文本框定宽；
  3. `.modal-frame` 加 `max-width: 100%`。窄视口（430px）下 `.rules-dialog` / `.rules-menu-dialog` 的内容框写死 `min(Npx, 94vw)` = 404px，比 dialog 去掉滚动条后的 392px 还宽，各多出 12px 横向溢出，一并修掉；
  4. `dialog.modal { overflow-x: hidden }` 作为所有弹窗的兜底，防止以后再出现同类问题。帮助气泡是 `position: fixed`、内部列表自带 `overflow:auto`，都不受影响。
- 顺带按用户要求把**其它设置界面一起查了**：10 个设置页签 × 3 种视口（1080×720 / 1000×600 / 430×640）= 30 组、15 个弹窗 × 3 视口，全部横向溢出 0px；开关点击仍能切换；1080px 与 600px 矮窗口都截图自查过，标题、页签、输入框、保存按钮完整无裁切。
- 新增 `tests/verify_settings_no_hscroll.cjs` 固化这个回归（模拟动态链接行、断言隐形 checkbox 为 1×1 且不越界、逐弹窗逐视口断言无横向溢出）。
- 纯 CSS 改动，强制刷新即可生效，不用重启后台。后端 478 项通过 477（唯一失败仍是既有的并发写只读缺陷），前端 51 个脚本全过。

### 修复：下载 100% 却一直显示「归档失败」，刷新也没用
实测用户卡住的那条任务：qB 显示 100% 做种中、文件确实在 `D://动漫//离线视频//_incoming//`，但手账停在 `failed`。三层原因叠在一起：
1. **归档那一刻文件还没就绪**：qB 报 100% 到文件落盘/重命名之间有一小段窗口，`content_path` 可能还没指向成品，旧代码只查一次就判定「下载目录里没有找到视频文件」。
2. **失败后永远不重试**：`_sync` 的 active 列表只含 `queued/downloading/processing`，`failed` 任务不再参与同步，所以刷新多少次都没用。
3. **就算重试也会卡在集数**：`episode_number()` 先把所有方括号删掉，而字幕组标准命名把集数写在方括号里（`[字幕组] 番名 [05][1080p]`），`[05]` 一起被丢掉；单文件任务的 `episode_key` 又是空的，于是「认不出集数」。

修法：
- 归档改为在后台线程短轮询最多 10 秒，每轮重新读 `content_path`、确认文件大小稳定再动手；只能退回下载目录时只取最近修改的一个文件，避免把别的任务一起归档。
- 单文件任务认不出集数时，从种子标题兜底解析（`[05]` → 第 05 集）。
- `episode_number()` 现在先扫方括号里的纯数字/「第 N 话」/「EP N」，并排除 1080/720/年份这类假集数。
- `_sync` 给「归档失败」的任务加 30 秒限频的自动重试；「本地文件」页的失败行新增**「重试归档」**按钮（`POST /api/offline/retry`），可立即恢复。
- **已在真实库上验证并修好用户那条任务**：`data/handbook.db` 里 id=1 的任务从 `failed` 变 `ready`，归档出 `D://动漫//离线视频//学生会也有洞！//第 05 集.mp4`（449 MB），集数 `0:5`。操作前已备份到 `data/backups/handbook-before-archive-retry-20261106-194114.db`。
- 新增 `tests/test_offline_retry.py`（7）、`tests/verify_offline_retry.cjs`。后端 478 项通过 477（唯一失败仍是既有的并发写只读缺陷），前端 50 个脚本全过。

### 修复：换一部番点「找资源」仍停在上一部番的搜索结果
- 现象：在「凡人修仙传 第五季」详情里点「找资源」，搜索框和列表还是「学生会也有洞！」，得手动清空重输。
- 根因两处：`openOffline()` 只在**搜索框为空**时才填当前番名，旧关键词不会被覆盖；又只在 `items` 为空时才自动搜索，旧结果还在就不会重新搜。
- 改法：按「番剧是否切换」（id 或名称变化）重置搜索词、结果、字幕组筛选和本地文件缓存，并自动搜新番名。同一部番里用户手动改过的关键词仍然保留，不会被反复覆盖。
- 新增 `tests/verify_offline_switch.cjs`：先开 A 番再开 B 番，断言输入框、面板番名、搜索请求、结果列表全部跟着换且旧结果消失；并断言同一部番内自定义关键词不被覆盖。
- 前端 49 个脚本全过。纯前端改动，强制刷新即可生效。

### 片源字体优先：抽取 MKV 内封字体附件
- 字幕组常把 ASS 用到的字体塞进 MKV 附件。归档时用 ffprobe 列出附件流、用 `ffmpeg -dump_attachment:t:N` 抽到 `<番名>/_fonts/`（实测 0.14 秒、字节完全一致），一个合集任务只抽一次。
- 注意 `-dump_attachment:t:N` 的 N 是**附件流序号**，不是 ffprobe 的全局 stream index；附件名有时是绝对路径，统一取 basename 防路径穿越。抽不到不能让归档失败。
- 新增 `GET /api/offline/fonts/<id>`（清单）与 `/api/offline/font/<id>/<name>`（二进制，正确 `font/woff2` 等 MIME）；带目录穿越校验。
- 播放器换集时调 `renderer.addFonts()` 把片源字体注册进 libass，ASS 里写死的字体名优先命中这些附件，匹配不到才回退打包的 Noto Sans SC。状态栏会显示「已加载 N 个片源字体」。
- 真实浏览器验证：174ms 完成换集并加载 1 个片源字体，无 JS 错误。新增 `tests/test_media_fonts.py`（6 项）。

### 单集手势系统：六格扇区 + 绑定表
- 新增 `handbook/episode_gestures.py`（独立校验表，**不与全局键盘快捷键混在一张表**）：手势→动作、一个动作最多 4 个手势、`Click` 保留给「切换已看」不可改绑、槽位可置空。`settings_service` 与默认设置同步接入。
- 新增 `static/modules/episode-gesture.js` 统一识别：左键单击固定记已看；右键 / 长按 / 修饰键组合 / 双击 / 中键走绑定表。A 版（按住滑到扇区松手即执行）与 B 版（弹出后点选）共用一套状态机，只由「松手后保留菜单」开关区分。
- 扇区从 4 格（全挤在右侧）改成 6 格：播放上、下载下、评分右上、评价右下、ED 左上、OP 左下；方位与是否显示由设置决定。菜单可见时圆钮才接收点击，避免挡住原生控件。
- 设置里「快捷键」页签下新增一块：总开关、松手保留菜单、六格各自的下拉、11 个常用手势的绑定下拉、绑定双击时的 0.25 秒延迟提示、超 4 个手势的冲突提示、恢复默认。保存走现有 PATCH 流程并做回读校验。
- 双击默认不绑；一旦绑定，单击会等 250ms 判定，双击只执行绑定动作而不误记已看。
- 验证：`tests/test_episode_gestures.py`（12）、`tests/verify_episode_gestures.cjs`（六格/点选/滑选/keep 开关/Ctrl+Alt 绑定/去掉槽位/双击延迟）、`tests/verify_gesture_settings.cjs`（渲染/双击警告/冲突/恢复默认）。真实服务 PATCH 保存成功、非法配置正确返回 400。
- 后端全量 471 项通过 470（唯一失败仍是既有的并发写只读缺陷）；前端 48 个脚本全过。

### 修复：窗口偏矮时离线下载面板顶部内容被裁
- 现象：番名、页签、字幕组筛选行只剩半截，像被一条横线切断（用户截图）。
- 根因：`.offline-modal .modal-frame` 是 flex 纵向布局且带 `max-height: calc(100vh - 28px)`，所有子项默认 `flex-shrink: 1`。窗口一矮，头部和工具栏这些**固定块也被压缩**，再被 `overflow: hidden` 裁掉文字。实测 600px 高窗口下番名从 18px 压到 9px、筛选行从 23px 压到 10px；之前只在 900px 高度验证过，所以没暴露。列表原有的 `min-height: 180px` 也在抢空间，是挤压来源之一。
- 修复：明确分工——头部 / 页签 / 工具栏 / 筛选 / 状态一律 `flex-shrink: 0`；只有结果列表和设置区 `flex: 1 1 auto; min-height: 0`（顺便把列表的 `min-height: 180px` 覆盖掉）。这样内容再多也只是列表自己滚动，不会把上面的文字挤没。
- 验证：900 / 600 / 520px 三种窗口高度下，番名恒为 18px、筛选行恒为 23px，都完整；三个页签（找资源 / 本地文件 / 设置）均无弹窗溢出，设置区仍可正常滚动。前端 46 个脚本全过。
- 纯 CSS 改动，强制刷新即可生效，不用重启后台。

### 详情页播出进度：恢复旧版药丸格子、下集时间不再压住集数格
- 翻了 GitHub 早期版本（首个发布提交 `7a69c82894`，2026-10-30）确认原貌：当时 `.episode-release-status` 是**圆角药丸 + 绿点**，文案 `更新至 N 集`，只显示已播数、**没有「/ 总集数」**，而且**根本没有下集时间**——那是后来加的。
- 按这个形状改回来：药丸恢复绿点、浅绿边框和浅绿底；文案按用户要求只写「已播 5」，去掉 `/ 15`。总集数和「按 Bangumi 逐集播出日期与放送时刻（北京时间）计算」这类来源说明没丢，放进 `title` 悬停提示。
- **下集时间原来是点击 ⌄ 展开的浮层**，`position:absolute` 正好压在集数格子上（用户截图红框里那个白框），也把标题行挤得很满。改成集数网格下方的行内脚注「下集 11/07 22:30　北京时间 · 放送计划」：不用点、不遮挡、左对齐和「本篇」标题呼应。`refreshEpisodeAiringStatus()` 也会同步刷新脚注。
- 结果：标题行只剩「已看 5 / 15」+ 药丸「● 已播 5」两项，第三项移到网格下方，三个信息各归其位。
- 测试：`verify_airing_progress` / `verify_as_progress` / `verify_detail_airing_layout` 按新行为改断言（周表 `scheduleProgress` 的「已播 x / y」保持不动，那是另一个页面）；`verify_detail_airing_layout` 现在断言没有 `.episode-next-airing` 浮层、脚注位于网格下方且在 920/390/320px 都不溢出。前端 46 个脚本全过。
- 宽屏与 470px 弹窗宽度都用无头浏览器截图自查过；格子折成两行时脚注不重叠，与下方 OP 组也有留白。

### 离线面板重做、下载失败修复、两处文案清理
- **修掉「qBittorrent 没有接住这个种子」**：这个报错是误报，根因有三层。
  1. 提交种子后立刻按标签查任务，qB 的 `add` 返回 `Ok.` 时任务可能还没注册完，短轮询即可解决；
  2. 第一次失败后用户再点，qB 对相同 infohash 直接回 `Fails.`，之前被当成硬错误，于是反复失败；
  3. `paused=false` / `stopped=false` / `skip_checking=true` 这些字段「出现即可能被当成真值」，会让任务异常。
  现在改为：本地算 infohash → 提交前先查是否已存在（已存在就直接复用、不重复提交）→ 提交后按 infohash 轮询 12 次、按标签兜底 → 正常运行时不发 paused/stopped/skip_checking。新增 `handbook/torrent_meta.py`（零依赖 bencode 解析）。真实种子算出的 hash 与 qB 中的任务 hash 完全一致；真实环境跑通一次完整提交并把验证任务清理干净。
- **离线面板整体重做**：删掉「在蜜柑里搜关键词，挑一条种子交给本机的 qBittorrent」这句废话；标题固定为「离线下载」，当前番名单独一行小字。修掉横向滚动条（`.modal-frame` 宽 780 但弹窗只有 740），宽度改由弹窗自己控制。列表改成带细分割线的行，去掉标题开头与下方重复的 `[字幕组]`，字幕组做成浅绿小标签，大小加粗，日期淡出；「下载」做主按钮、「订阅」做文字按钮，避免右侧两个框抢视线；页签上的集数变成小圆角数字。
- **删掉「选择站点」弹窗里**「点一个站点就在新标签里搜索这部番；右侧图钉…」那句说明，并收紧删掉后空出来的状态行留白。
- **评分行下移**：和上面的日期链接行拉开间距，下方也与页签留白（`margin-top` 9px → 17px，hero 底部 11px → 15px）。
- 以上版式都用无头浏览器截图自查过实际渲染。
- 新增 `tests/test_offline_download.py`（12）；`test_qbittorrent.py` 补 HTTP 表单层断言；`verify_rules_menu.cjs` 按删掉的说明句更新。全量后端 453 项通过 452（唯一失败仍是既有并发写只读缺陷）；前端 46 个脚本全过。

### 页面内字幕：libass（jassub）本地打包接入
- 之前 remux 已经把内封 `.ass` 抽出来了，但播放器里没渲染器，字幕等于白抽。现在接上 **jassub 2.5.35**（libass 编成 wasm 的版本，跟弹弹play / Kazumi 的 mpv→libass 是同一个引擎），播放器用原生 `<video>` 播放不变，字幕由覆盖在上面的 canvas 渲染，ASS 特效、定位、描边都在。
- **资源全部本地化**，不依赖 CDN：jassub 主包打成 IIFE（32KB）、worker 打成单文件 ESM（120KB，避免裸 import 和缺扩展名的相对导入）、emscripten 的两套 worker+wasm（普通/SIMD，约 4MB）、默认字体。`handbook/http.py` 的静态服务补了 MIME：`.wasm` 精确返回 `application/wasm`（带 `charset` 会被部分浏览器拒绝实例化）、`.woff2` 返回 `font/woff2`，二进制资源不再附加字符集。
- **中文字幕不再是豆腐块**：打包 Noto Sans SC 简体 400 权重 woff2（OFL 授权，1.1MB），把字幕组常见字体名（微软雅黑、思源黑体、方正兰亭黑、黑体、Arial…）映射到它，并设为默认回退字体。ASS 里写死的字体名本机没装时也能正常显示中文。
- **预热 + 跨集复用**：打开离线面板时就在后台初始化渲染器（挂空字幕轨），点播放只做 `renderer.setTrack()` 换轨，不重新编译 wasm。实测干净环境：后台预热约 0.3 秒，第一集字幕就绪 71–148ms，切到第二集 56–87ms。播放器加了「字幕 · 开/关」，关闭时销毁会话但保留实例给下一集。
- 调试中定位到一个**测试环境假象**：临时库缺封面时 `/api/covers/<id>` 会联网拉图并超时 10 秒，占满浏览器 6 个连接，把字幕接口（本身 12ms）一起拖到 10 秒。真实环境封面已缓存不受影响；顺带记录了「封面缺失会拖慢其它请求」这个既有现象。
- 顺手修播放器弹窗：dialog 只有 740px 而 `.modal-frame` 写死 960px，左边被裁 40px、还有横向滚动。改成弹窗自己定宽、内容框 100%，实测 960/960 居中无溢出。
- 播放器用原生 `<video>`，NijiLucid 这类抓帧超分扩展仍然能接管（字幕 canvas 是 `pointer-events:none` 的独立层，不挡 controls）。
- 验证：真实浏览器里跑通「预热 → 播放 → 换轨 → 字幕开关 → 关闭播放器」全流程，无 JS 错误；后端 453 项通过 452（唯一失败是既有并发写只读缺陷），前端 46 个脚本全过。
- **同步限制（待定）**：项目同步脚本只放行文本类扩展名，`.wasm` / `.woff2` 不在白名单，单文件还限 2 MiB（SIMD 版 wasm 为 2.09 MiB）。所以 `static/vendor/jassub/` 下这 8 个二进制资源**目前只在本机**，不进仓库；仓库代码在缺资源时会降级提示「页面内字幕没起来」，视频播放不受影响。重建方式：临时目录 `npm i jassub@2.5.35 esbuild`，用 esbuild 把 `jassub` 打成 IIFE（挂 `window.JASSUB`）、把 `dist/worker/worker.js` 打成单文件 ESM（避开裸 import 与缺扩展名的相对导入），再复制 `dist/wasm/*`、`dist/default.woff2`；中文字体取 `@fontsource/noto-sans-sc@5.2.8/files/noto-sans-sc-chinese-simplified-400-normal.woff2`。

### 详情弹窗：评分行沉到封面底边
- 右侧信息列包一层 `.progress-hero-info`，`align-self: stretch` + `flex-direction: column`，评分行 `margin-top: auto` 贴底；封面本身是 grid 行里最高的元素，所以评分行底边与封面底边齐平。
- 短标题（学生会也有洞！）实测：封面底 303px、评分行底 303px，误差 0；两者中间自然空出约 46px，正好把日期链接行与评分行分层。
- 长标题折两行（极致软弱千金小姐…）也验证过：空间收窄后 `auto` 自然归零，`padding-top: 14px` 仍保证不重叠，评分行依旧与封面底边齐平。
- 参考的是常见「封面 + 右侧信息列」卡片的底部对齐版式（弹弹play/Kazumi 的番剧详情也是评分贴着封面底边），不是自己拍脑袋定的间距。
- 前端 46 个验证脚本全过，纯前端改动，强制刷新即可生效。

### 详情弹窗头部重排
- 日期和链接之间补上间距：那个「·」分隔符原来没有任何边距，日期后面直接贴着第一个链接，看着像连在一起。现在分隔符左右各 9px。
- 「在看」不再单独占一行：评分、个人评分、收藏状态合并成一行，左边是「4.6 排名 #9373 83 人评分」，右边是「在看」，同一水平线对齐。原来它是独立一块，`margin-top: 12px` 顶下去单独成行。
- 标题从 26px 收到 22px、行高 1.42：长标题折两行时不再往下挤，和封面顶边齐平（hero 从垂直居中改成顶部对齐）。
- 这一版用无头浏览器截图自查过实际渲染，不是靠推的。
- 前端 46 个验证脚本全过。

### 离线：自动追番、媒体库迁移、容量提示
- 自动追番（默认关闭）。在「找资源」结果里点「订阅」，就把「这个关键词 + 这个字幕组」记下来；之后只下这个字幕组的新集。
  - 五条保守规则：① 自动模式没开就不跑，只有手动「立即检查」能强制；② 每条订阅 6 小时内只查一次；③ **第一次检查只记基准、不下载**，否则刚订阅就会把旧集全灌进来；④ 一次只下最新一条，积压十集也不会一口气塞满硬盘；⑤ 同一条种子下过就不再下。
  - 检查在后台线程跑，不阻塞页面；失败也会推进检查时间，避免每次轮询都重试同一条。
  - 设置页列出这部番的所有订阅，能暂停、恢复、取消，也能「立即检查全部订阅」。
- 媒体库迁移：设置页填好新目录后点「迁移已有文件」，逐集复制并校验大小，**全部成功才切换目录**；任何一集失败就保持原目录不动，数据库不会指向搬不过去的路径。默认**保留源文件**，删源是单独的 `delete_source` 开关，不在默认行为里。播放进度（resume_ms）迁移后保留。
- 容量提示：设置页显示媒体库所在磁盘的剩余空间。原来用 `os.statvfs` 在 Windows 上根本取不到值（一直显示 0），改用 `shutil.disk_usage`，现在能读到真实数字（本机实测 490.1 GB / 931.5 GB）。
- 新增 `tests/test_offline_subs.py`（13）、`tests/test_offline_migrate.py`（6）。离线相关后端共 109 项全过；全量后端 440 项通过 439，唯一失败是既有的并发写只读缺陷；前端 46 个脚本全过。

### 离线面板：下载进度条、速度、暂停继续，以及面板内的设置页
- 参照弹弹play 下载管理的信息密度和 Kazumi 的分组标题，把「本地文件」页重排成下载器该有的样子：
  - 每集一行，已入库的直接给「播放 / 删除」；
  - 正在下载的带一条细进度条，下面一行显示速度、剩余时间、做种数；
  - 右侧按钮随状态切换成「暂停 / 继续」，另有一个「移除」把任务从 qB 摘掉。
- 后端 `_sync` 原来只回状态和百分比，现在顺带把 `dlspeed / upspeed / eta / num_seeds / size` 带回界面（接口里是 `jobs[].live`），所以速度是真实值，不是猜的。
- 新增 `POST /api/offline/task`，`action` 为 `pause` 或 `resume`，走 qB 的 stop/start 接口（qB 5 改名过，两个名字都试）。
- 面板新增第三个页签「设置」，把跟这台机器绑定的选项集中在一处：媒体库目录、下载临时目录、qBittorrent 地址与端口、下载分类、完成后是否继续做种、自动追番开关。保存后立刻回显实际生效的路径和可写状态。
- 这些设置没有放进主「设置」弹窗，是有意的：它们是本机配置（盘符、下载器端口），跟着账号同步到别的设备只会指向不存在的路径。它们存在数据目录的 `offline.json` 里。
- 关闭「继续做种」后，归档完成会连原始文件一起清掉，省一半空间；开着则保留原始文件供 qB 做种。
- 测试：离线相关后端 90 项全过；前端 46 个验证脚本全过。

### 详情页链接：默认只开三条、格式统一、箭头可去、日期不再单独换行
- 默认只开 Bangumi、B站、更多站点三条。「已存视频」默认关闭；**从规则仓库导入的站点也默认不启用**——以前是导入即开，导几十个站点那条链接行就堆满了。已存在的条目保持原状态，想收起来在设置里逐个取消勾选。
- 「更多站点」和普通链接格式统一了：之前它是 `<button>`，只继承了正文字重（400），而旁边链接是 700，看起来明显偏淡。现在字体、字重、颜色、hover 下划线都对齐。
- 后面的箭头不再是硬编码的装饰：**默认名字本身就带「更多站点 ▾」**，在设置里把 ▾ 删掉或改名，详情页那边就没有箭头；想在别的位置加也一样，名字写什么就显示什么。
- 修掉「日期单独占一行」的排版问题：那一行原来是 flex 布局，整串链接被当成一个不可拆的块，放不下就整体换行，日期被剩在上面一行。改成普通行内流后，日期和链接在同一条行内上下文里自然断行，链接自己换行而不是整块跳走。
- 测试按新默认值更新：`verify_link_rules`、`verify_rules_menu`、`verify_detail_links`、`verify_video_list`。前端 46 个脚本全过。

### 离线下载：蜜柑搜索 + qBittorrent + 自动归档播放
- 详情页新增「找资源」按钮，打开一个两页的面板：「找资源」搜蜜柑，「本地文件」看已下好和正在下的集数。**这一步之后需要重启一次后台**，新接口才会生效。
- 搜索走蜜柑的搜索 RSS（`/RSS/Search?searchstr=`），不解析网页、不要登录。主域名 `mikanani.me` 在国内连不上，按 `mikanime.tv` → `mikanani.kas.pub` → `mikanani.me` 顺序回退，成功的那个记住，下次先用它。
- 关键词由用户手填，不做番名匹配和别名表；搜不到就换词。想省事可以在详情页点进来，输入框会预填这一部的名字，但可以改。
- 结果列表把标题拆成可筛选的字段：字幕组、分辨率、编码、位深、字幕类型、大小、发布时间，并单独标出「合集」。字幕组没写的字段一律留空，不猜。
- 记住上次给某部番挑的字幕组，下次搜同一部时排在前面。
- 种子由手账自己下载校验后再上传给 qBittorrent，不让下载器自己去拉地址——它可能落在代理或墙外。提交时打上手账专用分类和独有标签，靠标签把任务从下载器里认回来。
- 下载完成后自动归档：找到落地文件，`ffmpeg -c copy` 换壳成 mp4（HEVC 打 `hvc1` 标记、加 `faststart`），同时抽出内封字幕存成同名 `.ass`，按 `第 01 集.mp4` 命名放进媒体库。**全程不转码**，实测一集换壳只需几百毫秒，画质零损失。
- 本地文件在页面内直接播放，走原生 `<video>` + 支持 Range 的视频流，所以进度条能拖、能跳；播放进度每 8 秒存一次，下次接着看。
- 删除分三档：只删成品文件（移进媒体库 `_trash` 目录，可找回）／从下载器移除任务但保留文件／移除任务并删除文件。
- 媒体库默认 `D:/动漫/离线视频`（自动挑第一个存在的盘符），可以在设置里改。这些是本机配置，单独存 `offline.json`，不进会同步的设置主表——否则换台机器会指向不存在的盘。
- 数据库新增 `local_media`（BT 任务级）和 `local_files`（集数成品级）两张表，老库启动时自动补建，不动现有表。合集种子一个任务能产出十几行成品记录，所以必须分两层。
- 新增 `handbook/mikan.py`、`qbittorrent.py`、`offline.py`、`offline_config.py`、`offline_service.py`、`media.py`；新增 `static/modules/offline.js`。
- 新增测试：`test_mikan.py`（21）、`test_qbittorrent.py`（12）、`test_offline_store.py`（14）、`test_offline_config.py`（17）、`test_media.py`（19，含真实 ffmpeg 封装）、`test_offline_archive.py`（6）。后端 421 项通过 420，唯一失败是既有的并发写只读缺陷；前端 46 个验证脚本全过。
- 尚未做：页面内字幕渲染（字幕已抽出但 jassub 未接，目前用外部播放器可看到）、自动追番、媒体库迁移、容量提醒。

### 详情页「更多站点」总链接
- 详情页那一行链接新增一条内置入口「更多站点 ▾」：点开是规则仓库里的站点列表，选中即在新标签搜索这部番；和 Bangumi、B站、已存视频一样可以改名、调顺序、隐藏，但入口固定（只能隐藏不能删除）。
- 弹窗里每条站点右侧有图钉：点一下就把该站点固定成详情页上的独立链接，可单独改名排序；已固定的显示 ✓ 并禁用。
- 设置在「详情页搜索入口」里能看到这条总链接，网址位置显示「点击详情页按钮展开站点列表」；原有的「从 Kazumi 规则仓库导入」保留，用于一次固定多个站点。
- 规则仓库仍是一次整包下载到本机（约 46 KB / 2–3 秒，87 个规则里 74 个可用），平时全部读本地缓存，不自动联网。
- 设置里新增「检查规则更新」按钮：点击才联网，提示「新增 N 个 / 移除 M 个」或「已是最新」；下面一行状态显示已保存的站点数与上次更新时间。
- 上限仍是 12 条，总链接占其中 1 条；达到上限时图钉会提示先删。
- 新增 `tests/verify_rules_menu.cjs`；`verify_detail_links.cjs` 按新条目数更新。刷新页面即可，后端新增类型需重启一次后台。


### 详情页链接可从 Kazumi 规则仓库导入
- 设置 → 番剧详情 →「详情页搜索入口」新增「从 Kazumi 规则仓库导入」：列出 KazumiRules 仓库里的站点，勾选后批量变成跳转链接，不用自己逐个找搜索地址。
- 只取规则里的站点名与搜索地址（`searchURL` 的 `@keyword` 换成手账的 `{title}`）。规则的解析配置、播放地址、弹幕与 WebView 设置一概不用，也不抓取任何站点内容。
- 自动跳过无法直接跳转的规则：走 API 搜索（`searchURL` 为空）、POST 搜索、非动画类型、地址不是 http(s)、没有关键词占位符。
- 整包一次下载（约 46 KB / 2–3 秒，87 个规则里 74 个可用），缓存到数据目录的 `link-rules.json`；打开面板先读缓存，只有用户点「刷新规则」或首次无缓存时才联网。
- 面板支持按站点名与域名搜索；已添加的条目置灰排在后面；底部实时显示「共 N 个可用 · 上限 12 条，还能加 M 条」，达到上限时禁止继续添加并提示先删。
- 新增接口 `GET /api/link-rules`（只读缓存）与 `POST /api/link-rules/refresh`（拉取）；刷新失败时保留旧缓存并显示原因。刷新接口不占全局写锁，也不要求账号可写收藏。
- 新增 `tests/test_link_rules.py` 13 项与 `tests/verify_link_rules.cjs`；实测真实仓库拉到 74 条、添加后详情页链接正常带 `{title}` 编码跳转。
- 刷新页面即可；后端新增模块需要重启一次后台。


### 批量导入支持 Excel（.xlsx）
- 名单文件新增 `.xlsx`：拖入或选择后直接把第一列读进文本框，仍可手动改完再点「读取清单」。
- 解析在前端完成，xlsx 就是 zip + xml，用浏览器自带的解压读取；**不安装任何 Python 包、不引入第三方 JS 库、不联网**，也不增加安装包体积。
- 兼容 deflate 与 store 两种压缩、sharedStrings 与 inlineStr 两种单元格、A 列为空时取该行第一个非空值；超过 12 MB 提示先删掉无关工作表。
- Excel 读出的「一行一条」不再按逗号切分，名称里带中文逗号的番名（例如「就算是哥哥，有爱就没问题了，对吧」）不会被截断；手动编辑文本框后回到通用解析规则。
- 表头词补充「番剧名／动画名称」，CSV 与 Excel 的表头行都会被跳过。
- 旧版 `.xls` 明确提示另存为 `.xlsx` 或 CSV。
- 刷新页面即可生效，无需重启后台。


### 详情页跳转链接支持自定义顺序（含已存视频）
- 「已存视频」不再是固定追加在末尾的独立入口，而是详情页链接列表中的一项，可以和 Bangumi、B站搜索及自定义链接一起用 ↑↓ 调整顺序。
- 设置 → 番剧详情里该行网址显示为「自动使用默认已存视频」的只读占位，地址仍由收藏里的默认视频决定，避免误填；删除按钮改为禁用的「固定」，可用左侧开关隐藏入口。
- 旧数据打开设置时会自动补上这一项（排在末尾，与原来的视觉顺序一致）；保存后顺序随账号与云端快照保留。
- 关闭「合并 B站入口」时，已存视频与 B站搜索各自独立排序；开启合并时仍按原逻辑只显示已存视频。
- 需要重启后台：旧后台不认识该类型，保存时会提示重启而不是静默丢失。


### 看番记录默认展示类型
- 设置 → 看番记录新增「默认展示记录」：平铺列出全部记录类型，可多选；一个都不选表示显示全部。
- 改动先进入设置草稿，点右下角「保存设置」才写入；关闭设置或按 Esc 会丢弃；「清空选择（显示全部）」一键重置。
- 打开看番记录时按已保存类型筛选并请求；本次会话内手动改筛选不会被默认值覆盖，刷新页面后重新按默认应用。
- 新增设置项 `timeline_default_themes`（字符串数组，去重、最多 40 项）；旧后台不识别该键，需要重启后台后生效。
- 移动端两列排布，11.5px 字号下所有类型名保持单行。

## 2026-11-05

### 编辑记录时选择时间处理方式
- 时间线记录、番剧详情评论在保存修改时统一提供三种选择：保留原时间、改为当前时间、保留原记录并另存一条。默认保留原时间，取消后继续编辑草稿。
- 原地修改保留稳定记录标识；另存生成独立标识并防止重复提交／请求重试重复新增，云端合并能区分两条记录。
- 另存观看记录只新增文字记录，不重复增加观看集数；修改时间不改变番剧观看进度。
- 313 项后端测试通过；新增弹窗三种选择、取消、移动端布局及重复提交检查，并通过已有时间线和编辑框检查。

### 周表设置说明统一收进问号
- 将 AS 放送说明及来源链接并入「已播集数来源」问号；底部的数据来源说明并入「周表来源」问号，移除两块独立常驻说明。
- 按现有三套周表更新来源表述；沿用现有悬停／点击查看的交互，保留可点击的来源和许可链接，不改变设置行为。
- 设置帮助、分组及 AS 设置保存检查通过，刷新页面即可生效。


### 新增第三套独立 AS 周表
- 顶部来源改为直接选择有 C、Kazumi / Bangumi、AS / AnimeSchedule；设置中的周表来源同步新增 AS，原有显示／隐藏来源入口开关继续适用。
- AS 展示真实周次与日期范围，支持前后翻周，沿用北京时间凌晨 4 点换日。核对相邻周后合并同一集的原声／字幕事件，排除配音及较晚重复放送；延期事件不误计已播。
- 复用筛选、分组排序、收藏状态、详情与添加收藏操作；通过可靠编号补中文名及 BGM 资料，未关联条目仍可浏览，不凭同名绑定。AS 已播进度与周表来源独立，未关联 BGM 的 AS 条目也可按日程刷新进度。
- 日程、条目资料、封面分别缓存，网络请求共用 AS 限速，失败保留已有列表；首屏不等待全部条目关联。令牌不发送到浏览器，未修改原生安卓版。
- 实测本周 AS 日程与封面，验证跨周先行／电视重复、凌晨边界、跨年周次、来源独立、HTTP 路由与小屏布局，保留原有两套周表行为。


### 收藏夹与周表独立选择 AS 已播进度
- 收藏夹、周表各新增「已播集数来源」设置，可选 BGM / Bangumi 或 AS / AnimeSchedule，默认保持 BGM，保存后生效；不改变已看记录、收藏状态或周表放送时刻。
- 新增独立后台 AS 缓存服务，至少两个外部编号一致才建立唯一关联；使用原声／字幕的实际日程事件，不计配音，不按每周集数推算。未匹配或暂无日程时明确显示暂无 AS 进度，不静默回退。
- 复用轻量进度刷新，后台请求限速、超时、失败退避，浏览器只读取缓存；令牌仅存私密数据目录或环境变量，来源及配置详见 docs/ANIMESCHEDULE.md。本机 27 部在看完成唯一编号关联，哥布林实测已播第 6 集。
- 验证独立设置、持久化、未配置／缺失资料、缓存重载、错误退避、重复放送事件、HTTP 只读与移动端设置布局；未修改原生安卓版。


### B 站官方番剧保存与续看（扩展 1.2.1）
- 扩展和网页确认框支持官方 ss 季度页、ep 单集页，后端统一校验并移除跟踪参数，可作为视频保存、设为默认和记录跳转。
- 保存时读取 B 站公开选集并缓存集号与 ep 地址对应关系；官方续看按真实 ep 地址跳转，不套用 BV 合集的 p 参数。勾选本篇进度后同步更新目标，缺失选集保持原地址，不猜测。
- 重新保存可刷新连载选集，刷新失败保留已有缓存；首次读取失败不写入残缺视频。日常打开缓存视频不增加远程选集请求。视频表增加选集缓存字段，旧链接自动兼容为空缓存；本机数据库已先备份至 data/backups。
- 使用《幸运星》ss1293 与对应 ep 入口验证真实公开数据，可读取 25 个选集并定位到第 17、第 23 集。补充 URL 校验、旧表升级、缓存持久化/离线保护、官方跳转及扩展 ss/ep 捕获检查。
- 新扩展需重新加载；后台需重启、网页需刷新。旧的普通链接不会自动转换，需重新作为视频保存。本次未改 APK。
- 完整后端 284 项及相关前端 5 项检查通过，扩展包 1.2.1 已生成，浏览器权限未增加。

### 已存 B 站视频按本篇进度跳转分 P
- 顶部已存视频快捷入口与视频列表统一按本篇第一集未看的集号生成 p 参数，例如已看 1–16 集时打开第 17 P；不计入 OP、ED，存在漏看时回到最早未看的一集，全部看完时停在最后一集。
- 详情页临时勾选集数后同步更新跳转目标；缺少可靠章节信息时沿用原保存地址，普通链接与搜索入口不变，跳转历史记录实际打开的分 P。
- 不修改已保存链接，不增加远程数据请求。适用于同一 BV 下每集一 P 且分 P 与集号一致的合集；不推测不同 BV 视频之间的集数对应关系或单个长视频的时间点。
- 视频列表、扩展、详情链接、集数点击联动、人物、放送进度、单集快捷操作与线上交互共 8 项前端检查通过。更新静态脚本版本，刷新网页即可生效，未改安卓版。

### 收藏离线修改、请求字段校验与背景写入保护
- 已有本地番剧修改收藏状态不再请求 Bangumi，保留本地评分、进度和元资料，沿用 Kazumi outbox 及原始冲突基线；已隐藏的本地条目可重新收藏。新条目仍联网确认 ID 与动画类型，并将收藏和元资料作为一个事务保存。
- 写入前校验番剧 ID、集数列表、主题列表、视频操作、排名位置和评分；拒绝错误类型、超范围整数、非有限数值，返回明确的 400 格式错误，不以捕获所有 TypeError 的方式掩盖内部程序错误。
- 桌面背景上传先在同目录完整写入临时文件，再原子替换目标，最后清理旧扩展名文件；写入或替换失败保留旧背景和原设置，清理临时文件。
- 完整后端 281 项与相关前端 7 项检查通过，补充断网、重新收藏、写回基线、异常字段无写入，以及背景写盘/替换失败保护回归测试。所有故障注入使用临时数据。需重启后台加载，未修改界面或真实账号数据。

### 设置保存失败时完整回退
- 普通设置、追番余额、Bangumi 站点派生配置及响应数据生成纳入同一个数据库事务；中途失败全部回退，成功后才统一推进数据版本，其他连接不会读到半成品。
- 开机启动脚本改为完整写入后替换；设置事务或提交失败时恢复原脚本，没有旧脚本则撤回新文件。
- 增加权限失败、响应生成失败、后续 SQL 失败、最终提交失败、成功一次提交及并发读取回归测试，使用临时数据库和临时启动文件，不修改本机真实设置或启动项。后台需重启后加载。
- 完整后端 276 项测试、设置保存防重复、主题预览与线上交互检查全部通过。

### 修复保存设置异常
- 修复设置服务漏导入收藏状态定义，导致提交收藏夹顺序或完整设置表单时出现 NameError、设置无法保存的问题。
- 增加实际 PATCH 保存与持久化回归测试、完整设置表单校验测试；隔离临时数据库的 14 项后端检查和设置防重复保存前端检查通过。已有后台需重启加载修复。

### 撤回网页 UI 整体评审版
- 按用户反馈完整恢复改版前的网页样式、字体、间距、卡片、设置、弹窗与线上登录入口；移除评审样式及其加载配置。
- 保留改版前已有的主题预览、设置悬浮保存、周表角标与功能修复；保留设置分区回归测试中已修正的旧断言。安卓版未改动。

### 周表评分简化
- 移除周表卡片右上角分数前的星形装饰，仅显示评分数字，保留原有评分开关与排序逻辑。

### 主题直接预览与简化保存操作
- 点击主题方案后自动收起设置并展示完整页面，预览时仅保留「取消预览」「保存设置」两个按钮，删除预览说明与中间入口。
- 取消预览或按 Esc 会撤回主题草稿并返回设置，保留其他设置表单输入；预览中保存沿用统一保存流程，失败后仍可重试或取消，提交时禁止重复操作。
- 设置右下角只保留保存按钮，移除外层白底、圆角边框和容器阴影；预览操作同样去掉外框。
- 主题预览保存/取消/失败重试、随机与周计划、收藏映射、保存防重复和桌面/窄屏悬浮位置检查通过。

### 主界面设置恢复平铺分区
- 移除新增的四层折叠卡片外框，恢复与其他设置页一致的通栏分区标题和行式设置；主题方案直接铺在分区内，减少嵌套与留白。
- 统一方案网格左右间距，预览缩略图调整为 16:9，降低大图占用；保留主题预览、取消回退、点击保存生效和右下悬浮保存操作。
- 主题方案、随机主题、周计划与悬浮保存回归检查通过。

### 记录同步身份修复（安卓版 1.0.12）
- 安卓同步按持久记录 ID 合并编辑版本，并保留修改时间较新的正文；不再将正文变化当成新记录。独立记录即使正文、时间相同也不会被自动合并。
- 安卓新建记录生成持久 ID 与修改时间；桌面导入旧快照时仅对完整内容一致且唯一的记录复用身份，避免反复分配随机 ID。
- 支持随账号快照保留用户确认的历史记录身份修复关系，防止已整理的旧副本在后续两端合并时重新出现；不使用正文前缀或相似度自动删除记录。
- 旧版本客户端不支持上述身份修复，安卓用户需覆盖安装 1.0.12；桌面后台需重启。


### 周表封面角标轻量化
- 左上收藏状态、右上评分去掉白色底块与圆角边框，改为封面上的轻量文字与数字，使用连续顶部渐变保障明暗封面的可读性。
- 两个角标关闭时不保留顶部渐变；保留原有数据、位置和独立显示开关，验证桌面/窄屏无重叠或溢出。

### 设置保存悬浮操作区
- 保存设置与主题预览操作固定在设置弹窗可视区右下方，滚动内容时始终可用，保留底部间距。
- 验证桌面及 390/320 像素窄屏、顶部/中部/底部滚动及预览控件展开状态，按钮位置稳定且可点击；主题预览保存回归通过。

### 主界面设置重新分组与主题预览
- 主界面设置整理为四个可折叠分组：主题外观、主题自动切换、侧边栏与页面、启动与后台；删除原有两段导语和重复分级标题。
- 主题选择、编辑、新建、删除、随机开关及周计划统一进入设置会话草稿；右下角“保存设置”统一提交，关闭/Esc/取消预览恢复原来的主题外观和方案。
- 新增“查看页面效果”和独立预览栏，可暂时收起设置看完整页面，再返回继续编辑；预览期间主题定时切换暂停，其他设置响应不会丢掉主题草稿。
- 编辑器的“加入预览”不写设置或上传图片；背景在最终保存时另存到新资源身份，不覆盖原图，失败后仍可撤回。桌面与线上上传接口支持仅暂存背景、不改变外观设置，并检测旧后台兼容性。
- 保存过程中防重复提交、关闭及编辑；异步读图检查当前编辑会话，防止关闭后串入旧图片。切换账号结束原账号的主题预览。
- 后端 265 项、前端 38 项检查全部通过，覆盖预览/返回/关闭/Esc、失败撤回、图片暂存、最终保存与刷新恢复，以及原有设置功能。
- 本次新增的背景暂存能力需重启后台后使用；未改动用户主题数据或安卓版。

### 安卓版导航、草稿与同步边界（1.0.11）
- 手机返回键/手势逐级返回详情、记录列表、收藏；根页面退到后台，未保存输入离开前确认。
- 每个收藏分类、记录列表与详情分别记忆滚动位置；记录草稿、页面和非密码配置草稿仅存设备私有存储，重载可恢复，横竖屏切换保留页面。
- 勾选集数只更新按钮、已看计数及无障碍状态，保留滚动与焦点；本篇、OP、ED 等分组展示，未知总集数不再生成默认 12 集。
- 修复未关联记录显示 undefined，以及凌晨 0 点分日被回退成 4 点的问题。
- 同步抽出可独立测试的 AccountSync；本地保存增加起始快照比较，避免网络回调前后的旧页面覆盖新数据，本地数据文件使用原子写入。
- 上次成功同步快照只保存到手机，用三方对照合并独立新增与取消已看；同一集同时取消与重看时取消优先。旧版本缺少可验证快照且两边都变化时要求选择，不盲目取并集。
- 上传使用 GET 对应版本的 If-Match，新建使用 If-None-Match；版本冲突停止上传、不自动重试，缺少强版本标识不冒险覆盖。使用上传响应的版本，省去上传后的 HEAD 请求。
- 不增加云端数据字段或同步频率。导航/草稿、编辑安全、位置恢复、60 项排序比较及安卓单元测试、APK 构建通过；网络边界使用隔离模拟源验证，未操作真实云端账户。

### 安卓版编辑与同步安全（1.0.10）
- 同步无变化时不重绘页面；有新数据时保留正在编辑的记录和同步配置输入。
- 取消已看仅从对应观看记录移除目标集数，保留同条记录中的其他集数。
- 本地文件读写串行化；同步下载/合并写回前校验起始快照，期间有新修改则保留本地，等待下次原定同步；回调读取最新本地状态，所有同步入口统一防重复执行。
- 本地保存返回明确成功状态，失败提示并恢复已保存进度，记录草稿保留以便重试。
- 不新增云端字段、额外请求或自动重试；编辑安全、滚动返回回归及安卓单元测试和 APK 构建通过。

## 2026-11-04

### 合并主界面设置
- 主题、界面与启动合并为“主界面设置”，按“外观与主题”和“布局与导航”分区。
- 主题保留即时保存；合并页显示底部保存设置按钮，供布局、侧边栏和启动选项保存；其他页面分类不变。

### 周表卡片信息样式统一
- 收藏状态与评分统一为浅色半透明标记，评分增加星形识别；放送时刻融入封面底部渐变。
- 已播进度去掉胶囊背景与估算虚线框，底部以细线分隔资料和统计，保留全部字段开关及数据逻辑。
- 验证桌面与 650/390/320 像素布局，以及原有筛选、排序和独立字段开关。

### 详情集数信息收敛
- 已看、已播恢复为标题右侧同一行的简洁计数，移除常驻的下集时间行。
- 点击已播旁的小箭头才显示下一集时间，默认收起，支持键盘展开。

### 安卓版返回收藏位置修复
- 进入番剧详情前保存收藏列表滚动位置，返回收藏后恢复，避免列表重建后跳到顶部；进入详情仍从顶部展示。
- 安卓版本更新至 1.0.9，需要安装新版 APK 生效。

### 番剧详情播出提示简化
- 本篇标题行右侧只保留已看进度；已播集数与下集时间移至独立的低强调提示行，移除圆点和胶囊背景。
- 已播提示简化为“已播至第 N 集”，完整计数与北京时间说明保留在悬停说明中；窄屏可自然换行，无资料或已播完时不留空白行。

### 第二轮性能、并发与结构加固
- 通用 API 增加默认超时和取消传递，覆盖慢响应与响应体解析；超时不自动重试保存，线上排队任务取消后不再延迟写入。
- 收藏搜索防抖、按 ID 复用卡片、网格事件委托；设置保存增加进行中保护，独立控制器统一恢复按钮状态。
- 封面改用轻量查询并支持早期 304；静态 JS/CSS 增加 ETag、gzip 和表示校验，个性化页面与私人图片保持隔离。
- 共享快照先暂存校验、备份，再原文件 SQLite 恢复，按路径协调连接和修订号；多账号请求与后台任务通过租约防止切换串号。
- JSON 请求入口统一验证；超时/断线正确收尾，异常编号与脱敏轮转日志用于诊断。
- HTTP 按读、创建、更新、删除拆分，设置校验集中；清理旧删除方法与无调用函数，保留现有接口。
- 新增万部收藏/五万条记录、混合并发、5,000 张卡片以及超时、断线、重复提交与恢复检查；扩展测试改为独立临时端口。

### 修复接手审查发现的数据安全与进度刷新问题
- Kazumi 云推送不再把“读取过的云端版本”当作安全基线；连续点击不会覆盖手机改动，使用 ETag 条件写入，缺少强版本号时跳过覆盖。
- 共享记录图片与背景清理汇总所有本地账号的引用及主题；读取不完整时停止清理，避免删掉其他账号的资产。
- 移除按正文包含关系清理笔记的迁移；记录使用持久独立标识关联编辑版本，按实际修改时间合并，旧库升级前自动备份。无法确认身份的旧记录保留。
- 播出进度保留集号缺口，兼容续作连续编号；前台每分钟刷新进度，窗口恢复时补刷，防止等待到数据库变更才更新。
- 浏览器配置先复制到暂存目录，失败可重试；删除旧目录前验证路径和调试端口进程实际使用的新配置目录。
- 增加云端冲突、跨账号清理、笔记身份/升级备份、集号缺口、迁移失败重试及前台刷新回归检查。

### 周表卡片底部信息对齐
- 播出进度移到卡片右下角，评分人数改为左下角；标签与首播日期继续位于上方一行。
- 关闭某项显示后仍保持各自对齐；窄屏优先保留完整进度，较长评分状态省略显示，避免重叠。

### 修复编辑记录后出现多个版本
- 坚果云合并不再把整段正文当作记录身份：同一条记录的编辑版本按「类型 + 番剧 + 创建时间」归组，同一 id 或正文互为包含时只保留最新/最长的一条；同一秒真正不同的两条笔记仍各自保留。
- `events` 新增 `updated_at`，编辑时推进、创建时间不变；合并按它判断新旧，旧快照没有该字段则回退到创建时间。
- 启动时自动折叠历史遗留的旧版本（仅在正文是另一条前缀时删除）。本次已把一条记录的 3 个版本合并为 1 个，并备份了数据库。
- 时间线显示与排序仍用创建时间，编辑不会把记录挪到当天。

### 临时实例不再抢焦点
- 启动入口改用 `should_open_browser()`：`--no-browser`、`ANIME_HANDBOOK_NO_BROWSER=1`，或设置了 `ANIME_HANDBOOK_DATA_DIR`（测试、截图、数据副本）时不再自动打开浏览器；`--browser` 可强制打开。
- 正常双击启动不设置数据目录，行为不变，仍会打开手账窗口。
- 新增 5 项启动参数测试；启动顺序测试补「不调用浏览器」断言。前端 Playwright 测试本来就是 headless，不受影响。

### 周表卡片重排
- 卡片改成固定三层：标题（最多两行）→ 出处与首播日期 → 进度与热度，四行零散信息收成两行，单行/两行标题不再让下面的内容上下跳动。
- 首播日期从底部挪到出处行右侧；底部只保留「已播 / 预计」与评分人数，左进度、右热度，两端对齐。
- 标题固定两行高度并加省略号，卡片高度按行统一；长标题鼠标悬停可看全名。
- 封面三个角重新分工：左上收藏状态、右上评分、左下放送时间；时间从整条渐变改成小胶囊，不再压暗封面下半张图。
- 网格：桌面卡片下限 196px、间距 18px；平板 172px / 14px；手机从三列 112px 改成两列 172px，标题与数字都能看清。
- 卡片内边距、字号、徽章尺寸统一，移动端单独收一档；「继续展开本日番剧」按钮行为不变。

### 启动不再等联网，写锁不再冻界面
- 启动顺序：先开端口、先弹浏览器，再把背景迁移、观看进度修复、Bangumi 集数修复与资产清扫放到后台线程；修完推进一次 revision，页面自动重载收藏。
- 桌面版 `write_gate` 不再包住 `/api/webdav/sync` 与 `/api/collection-status`：同步坚果云或标记收藏时，其他保存不再排队；两者仍受各自写锁与关闭检查保护。

### 浏览器配置移出项目目录
- 启动脚本把 Chromium 用户目录改到 `%LOCALAPPDATA%\AnimeHandbook\browser-profile`，项目 `data/` 不再携带 1.9GB 可再生的缓存。
- 首次启动把旧的 `data/handbook-browser-profile` 复制到新位置；等新目录真的能启动浏览器（DevTools 有应答）后再删除旧目录，复制失败则继续用旧目录。

### 磁盘卫生：孤儿图片、背景与备份
- 删除或编辑记录后，不再被任何记录引用的 `record-images` 会在后台回收；1 小时内的新文件受保护，避免误删刚上传还没保存的图。
- 删除主题方案时一并删除它的背景；启动清扫会删掉既不属于任何账号、也不属于任何主题的背景，24 小时内的新文件不碰。
- 背景响应新增 ETag：带版本号的 URL 长期缓存，不带版本号的请求命中 304，不再每次刷新重下几 MB。
- `data/backups` 增加保留策略：只留最近 5 份数据库快照，删除时连同 `-wal`/`-shm`；手工建的 `before-*` 目录只报告、不自动删。

### 主题方案改成「列表选、面板改」
- 设置里的主题页只保留方案卡片：缩略图按方案配色和背景生成，点卡片立即切换并写库，卡片下方提供编辑与删除。
- 新建主题是列表末尾的虚线卡；新建与编辑都进入右侧独立面板，名称、配色、自定义色、背景图和遮罩强度集中在一处，重命名并入名称字段。
- 面板内改动实时预览；取消或 Esc 用进入时的快照回滚，不写入任何方案。
- 背景图选完只在本机预览，「保存并应用」时才上传，取消不会再产生孤儿图片。
- 新建主题继承当前背景时，保存会把原图复制到新方案 id 下，修复旧版「另存为」后背景 404 的问题。
- 主题页的改动全部即时保存，因此隐藏底部「保存设置」；打开与启动、侧边栏等仍需保存的项移到新的「界面与启动」页签。

### 播出进度改为按放送日程（含义 A）
- 周表时间统一换算为北京时间：来源页是日本时间，整表 -1 小时，跨日时“次日”标记按北京时间重算。
- 收藏详情按 Bangumi 每集 `airdate` + 周表放送时刻（精确到分钟）计算「已播 X / 总集数」，并显示下一集时间；不再用“到日期就算已播”。
- 周表卡片：已收藏且有逐集数据时显示真实进度；未收藏按首播日与每周放送时间推算「预计第 N 集」，停播或总集篇会偏差。
- 周表卡片字段新增「显示播出进度」，可单独隐藏。
- 不新增外部 API：逐集日期用已有 Bangumi 数据，放送时刻用已有周表缓存，未收藏估算在本地完成。
- 需要重启后台（新增 `handbook/airing.py`、接口 `airing` 字段、卡片字段白名单）；周表缓存下次打开时按 schema 7 自动刷新。

### 主题周计划
- 主题页新增「周计划」：周一到周日各选一套主题方案，或选「不指定（保持当前）」。
- 开启后优先于「打开时随机主题」，随机开关会暂停并置灰；关闭周计划回到数据库里保存的主题。
- 首屏由服务端按当天方案注入，不会先显示另一套再跳；跨过零点仍在运行、或切回页面时会自动按新一天切换。
- 当天手动换过主题后，每分钟的检查不会把它抢回去；只有进入新的一天或改动当天安排才重新应用。
- 删除主题方案会同步清空周计划里指向它的格子；未指定的日子保持当前主题。
- 需要重启后台：新增 `theme_weekly_plan_enabled` 与 `theme_weekly_plan` 两个设置项。

### 设置小字继续收进问号
- 主题页顶部导语收进分区标题「主题」右侧的问号。
- 坚果云、Syncthing 的编号步骤说明，以及 Bangumi 站点地址/API 地址的字段说明，全部收进各自的问号。
- 开机自启、坚果云、好友共享的状态文案拆成「纯状态」：状态留在行内，操作说明移入问号；状态行改为左侧色条，绑定时绿色、路径冲突时琥珀色、同步失败时红色。
- Kazumi 数据路径保留可见，按路径样式展示；主题编辑面板里“选图后本地上传”的操作提示保留。

## 2026-10-25

### 本机后台控制
- 侧边栏底部新增电源图标，确认后正常关闭后台；收起侧边栏时仍可操作，线上版隐藏且不提供关闭接口。
- 增加本机同源与进程令牌校验，保存/同步期间提示等待；退出时停止定时同步并等待未完成请求。
- 关闭后页面停止轮询并显示重新启动说明；旧后台需先手动重启一次，之后可使用按钮关闭。

### 周表排序与筛选
- 修复旧后台忽略新排序字段却返回保存成功的问题：提交前检查后台能力，提交后核对完整排序配置，不再假报成功。
- 新增三种模式：不分组、已收藏/未收藏分组、六种收藏状态分组。
- 六种状态包括在看、想看、搁置、看过、抛弃、未收藏，可自行调整先后顺序。
- 各分组可独立选择时间、评分、热度排序。
- 三种排列均支持正序与逆序，使用同一个双箭头按钮切换；当前方向以深浅区分。
- 默认仍保持时间从早到晚、评分及热度从高到低；排序方向不反转分组优先级。
- 时间未公布的条目保持在对应组的已知时间条目之后。
- 分组移动按钮改为同列上下排列的短三角箭头，颜色跟随主题。
- 上移/下移新增条目交换动画，移动条目从相邻条目上方滑过；支持系统减少动态效果偏好。
- 周表弹窗与设置页共用配置，可保存并在重新打开后恢复。
- 排序与筛选入口从顶部工具栏移至右下角，复用收藏夹悬浮按钮样式；切换页面正确显隐。

### 界面一致性
- “刷新周表”改用与其他页面右上角一致的主题主按钮样式。
- 核查“删除”“删除站点”的固定红色为原有警示设计，本次保留；普通文字按钮继续跟随主题。

## 2026-10-23

### 主题与设置
- 修复刷新或重新进入时先出现默认绿色、随后切换自定义主题的问题。
- 页面返回时附带当前账号的外观设置，在正文显示前应用；首次加载和实时切换使用同一套外观代码。
- 整理 Bangumi 站点编辑表单：增加字段标签、统一输入框高度、单独放置保存按钮；窄屏自动单列。
- 修正自定义页面名称的作用范围：导航、页面标题、设置分类和页面引用跟随自定义名称；功能词保持原意。
- 修复“新增排名表单”“暂无排名表单”“导入收藏夹动漫”等文字被错误替换的问题。
- 设置窗口统一使用最大可用尺寸，切换分类时大小和位置不再随内容变化。
- 单集评价、单集评分、OP/ED 的入口开关移入收藏夹的番剧详情设置，只控制剧集快捷入口，不再隐藏记录主题或已有记录。

### 人物页
- 修复快速切换番剧时，旧人物请求覆盖当前番剧内容的问题。
- 切换时清空上一部人物区域；过期结果和错误不再干扰当前页面。
- 本地缓存优先显示，同一条目进行中的刷新请求复用。
- 首次获取人物资料改为有限并发，减少逐个请求的串行等待。
- 区分读取本地资料、首次获取、已显示缓存并更新、更新失败保留缓存，以及无缓存时获取失败等提示。

### 看番记录
- 主题筛选只展示当前账号实际使用过的主题，不受搜索或分页影响。
- 删除某主题最后一条记录后，选项自动消失，并清理失效的筛选条件。
- 调整主题顺序，人物记录置于单集记录前，单集评价和评分相邻，其他记录置后。
- 三个选择菜单统一为点击外部关闭，滚轮滚动不关闭。
- 调整记录编辑器工具按钮尺寸，统一外观。

### 代码结构与稳定性
- 后台拆分为数据库、资料同步、相关番剧、账号配置、共享、WebDAV、HTTP、桌面启动等模块。
- 前端按共享状态、网络请求、收藏夹、详情、记录、排名、统计、设置与事件绑定等职责拆分。
- app.py 和 static/app.js 保留启动职责，旧的大段实现及类转发已删除；客户端仍使用的 HTTP 路由保留。
- 线上版直接依赖业务模块，不再靠设置环境变量后导入桌面入口来避免初始化本机数据库。
- 数据库导出及部署打包使用独立临时文件，失败时清理本次临时文件并保留上次成功结果。
- 部署包对实际写入的字节生成 SHA256 校验值。
- 图片缓存损坏时可重新获取，非法图片 URL 不再直接引发解析异常。
- 本轮没有重新构建或升级 APK。

## 10 月中旬至 10 月下旬早期改动（部分无法精确到日）

### 周表基础功能与数据
- 增加按季度及星期浏览的放送周表，网络放送单独展示。
- 展示放送时间、评分、评分人数、收藏状态、首播日期/平台等信息，并提供卡片字段开关。
- 放送时间及上线日期以長門番堂为来源，评分等资料使用 Bangumi / Kazumi 接口；采用北京时间凌晨 4 点划分播出日。
- 增加当前放送与上一季度的补充关联及自动搜索缓存；不能可靠关联时保留缺失，不强行匹配。
- 简化周表详情外链，只保留 Bangumi 条目和按番名进行的 B站搜索。
- 删除重复的周表标题及数量/排序说明，调整内容位置。
- 周表顶部栏目与收藏夹统计栏统一背景、透明度和外观规则。

### 设置与导航
- 合并外观和通用导航为“主界面设置”，番剧详情并入收藏夹。
- 设置分类名称和顺序与主侧边栏对应。
- 支持五个页面自定义名称；设置导航跟随侧边栏显示开关及顺序调整。

### 线上版代码准备（尚不等于网站已上线）
- 独立线上入口及数据目录，和本机版共用业务逻辑；线上不启动本机 Kazumi/坚果云同步。
- 完成用户名＋密码＋邀请码注册、登录、会话及账号数据隔离。
- 增加只读游客演示，普通账号数据与演示数据分开，写入限制由服务端统一执行。
- 增加线上自动刷新/同步、并发写入及冲突处理。
- 准备线上部署、备份和迁移说明，生成源码部署包。10-20、10-21 均有归档包记录。
- APK 接入线上账号和服务器推送尚未完成，不能把现有本地/WebDAV 同步等同于线上账号互通。

## 2026-10-09

### 项目目录与 Android 构建整理
- 统一项目目录为 D:\动漫\动漫手账；安卓版源码归入 android/。
- APK 集中于 releases/android/，记录中的版本为 v1.0.8。
- 统一安卓测试和打包入口；使用临时英文构建路径绕过中文路径问题，完成后清理。
- 整理跨端排序验证工具，取消散落的固定路径依赖。
- 核对移动前后的源码、资料和图片；备份数据库，并归档独立图片布局测试版。
- 整理记录确认：52 项电脑版测试、11 项安卓测试、60 组跨端排序及相关检查通过。

## 10-01 至 10-08

目前可用材料不足以还原逐日变更，不补写不存在的版本记录。

## 当前交付与待办

- 最近一次全量 Python 回归为 131 项通过；后续排序方向使用相关后端测试、全部前端回归及浏览器检查验证。
- 最新源码部署包：releases/online/anime-handbook-online-20261025.zip。
- 通知推送仅讨论过方案，尚未实现。
- 初次读取统计时将默认“0”改为加载占位，仅讨论过，尚未实现。
- 长門番堂与 Bangumi 名称不一致的部分匹配问题已研究，不能视为全部解决。
- 网站部署和 APK 线上账号互通尚未完成。
- 后台代码更新需重启生效，静态界面改动一般刷新即可；本日志不表示已替用户重启后台。

## 2026-10-29

- 番剧详情支持保存多个 B 站视频、默认视频直达与移除；保留分 P，清除跟踪参数。
- 新增 Edge / Chrome 本机配套扩展，从手账搜索后可识别对应番剧，确认后保存当前视频；可填写字幕备注。扩展需首次手动加载，暂连接本机版。

- 视频扩展 1.0.2 改为直连本机后台，移除保存对手账标签页识别和消息桥的依赖；保留可选搜索关联，增加本机权限重试。已从真实扩展环境读取当前后台收藏目录验证连接。

- 视频扩展 1.1.0：改为工具栏一键带入手账同源确认页，移除扩展内跨站接口请求和旧弹窗；验证 Edge 中当前后台的 381 部番剧可读取，进入确认框不会自动保存。

- 视频扩展 1.1.1：优先复用已打开的手账标签页，通过 hashchange 弹出保存框而不刷新；新增标签页地址权限用于稳定识别已有页面，复用后清空上次备注并重新校验账号。

- 保存视频的番剧选择合并为可搜索下拉框，支持键盘和鼠标；优先预选当前打开详情的番剧，仍须用户确认保存。

- 已存视频允许全部不设默认；新增取消默认操作，新增保存默认仅收藏，删除默认视频不再自动选其他视频。顶部直达入口仅在明确设置默认视频时显示。

- 新增数字 1～6 页面快捷键，依次为收藏夹、周表、看番记录、记录统计、排名、设置；输入框、编辑器、输入法组合输入和弹窗期间不响应，保留系统组合键。

- 新增独立快捷键设置页：总开关、逐项启停、点击录入按键、组合键、冲突校验与恢复默认。补充上下页、侧边栏、关闭后台和常用操作；后台关闭及可选操作默认禁用。上下页跟随侧边栏顺序和显示设置。

## 2026-10-30

- 周表新增長門番堂与 Kazumi/Bangumi 独立来源切换，缓存互相隔离；设置可选择来源并隐藏切换按钮。当前 Kazumi 模式采用 Bangumi 每日放送，历史季度采用 Kazumi 季度数据；不推算具体放送时刻。

- 修复隐藏侧边栏开关时，重新打开页面或保存设置会强制展开并覆盖收起状态的问题；按钮可见性与侧边栏状态独立。

- 修复 Kazumi/Bangumi 周表标题、别名等显示 HTML 实体（如 &amp;）的问题；兼容旧周表缓存，保留前端安全转义。

- 统一番剧详情合并、分开模式的视频入口文案为“已存视频”，同步设置说明。

- 保存视频支持编辑名称，默认使用原视频标题；选定番剧后检查已有默认视频，自动初始化默认开关，防止异步选择串位；移除确认账号提示。

## 2026-10-31

- 新增 Bangumi 搜索添加收藏、周表按条目 ID 加入收藏、详情修改收藏状态。
- 新增持久化 Kazumi 写回队列，关闭后自动处理；提供写回开关、冲突优先级和任务状态，保留待写回编辑并执行备份、读回验证。仅写收藏新增和状态。

- 记录编辑框打开时按内容自动增高，最高为窗口高度的 80%；超过后框内滚动。编辑内容、插入图片和窗口缩放后重新计算。

- 快捷键支持鼠标后退／前进侧键及组合键，可在设置中直接录入；启用绑定时阻止同时触发网页历史导航，保留输入和弹窗保护。

- 收藏相关界面改为参照 Kazumi 的样式：收藏状态收为一个“状态按钮 + 五项菜单”，选中项高亮并带勾选，点击即保存；搜索添加番剧改为封面、原名、首播日期、评分和评分人数的结果行，已在收藏的条目显示标记；番剧详情、周表详情和搜索结果共用同一控件。菜单以固定定位渲染在弹窗内，滚动列表不会裁切，空间不足时向上展开。
- 番剧详情头部去掉与收藏状态重复的分类标签，标题排在最前；线上版暂不显示收藏编辑入口，因为线上后台尚未提供对应接口。

- 修复侧键快捷键的两处问题：上下页到达第一个或最后一个界面后不再首尾循环，改为保持不动；已绑定的鼠标侧键即使在边界、弹窗或编辑状态下不执行动作，也由手账接管并阻止浏览器自身的前进／后退。
- 设置界面虽然以弹窗形式打开，但作为侧边栏的一项参与上下页顺序；在其中仍可用上下页切换界面，切换到其他界面会自动关闭设置。

- 设置 → 账号与同步新增“只读 Kazumi 数据”开关：开启后搜索添加收藏、周表加入收藏、详情修改状态一并关闭，自动写回暂停且保留待写回任务，后台同时拒绝收藏状态写入；关闭后恢复。只读期间自动写回与冲突优先级显示为不可用。

- 搜索添加番剧只把标题命中关键词的结果排在前面；Bangumi 会把关键词拆开匹配（例如“少女前线”也会返回“少女革命”），其余结果收进“显示其他 N 条相关结果”，默认不展开，避免列表被无关条目淹没。

- 搜索结果和周表详情里尚未加入收藏的条目显示“未收藏”（虚线描边的空心爱心），不再默认显示为“想看”，避免把未收藏误认为已有状态；加入收藏后立即变为对应状态。

- 搜索框内新增排序选择：匹配度、放送时间、评分、热度、排名。Bangumi 的搜索接口本身只支持 match/heat/rank/score，没有按放送时间排序，因此“放送时间”在手账里对返回结果本地按放送日期从早到晚排列（旧的在前，无日期的排在最后）；其余四种同时传给 Bangumi 排序，并再本地排一次保证顺序一致。

- 周表详情底部改为一行：左侧「记录观看进度」，右侧收藏状态控件，去掉“收藏状态”文字标签；未收藏的条目没有进度按钮时，状态控件单独靠右下角。

- 搜索添加番剧改为 Kazumi 风格的大封面网格：三列海报（窄屏两列），封面上带评分角标和“已收藏”标记，封面下是标题、原名、年份/话数/评分人数，底部是整行的收藏状态按钮；弹窗加宽到 880px，骨架屏同步改成卡片形状。

- 修复收藏未定档条目时报 `NOT NULL constraint failed: anime.air_date`：Bangumi 对尚未定档的条目返回 `date: null`（简介、封面也可能是 null），收藏时统一转成空串再入库。

- 番剧详情支持自定义搜索链接：设置 → 番剧详情 → 外部查询链接里新增“自定义搜索链接”，可添加多条（名称 + 网址 + 单独开关，最多 12 条），详情页在“B站搜索”后面依次显示；网址末尾自动接上番剧名称，也可以用 `{title}` 指定名称位置。
- 统计图表的“每周”横轴不再显示 `2026 W28` 这种周号，改成这一周的日期区间（如 `7/6–12`，跨月为 `9/28–10/4`，跨年为 `12/28–1/3`）；鼠标悬停时给出完整说法，如“2026 年第 28 周 · 7 月 6 日 – 7 月 12 日”。日期按 ISO 周（周一起算）换算，“每月”标签同步改成 `2026/07`。

- 主题方案新增“打开时随机主题”：开启后每次打开手账或刷新页面，都从已保存的方案里随机抽一套（连同它的配色、背景和遮罩）。选择在**服务端返回页面时**就定下来，写进首屏注入的样式，所以第一帧就是最终配色，不会先按数据库里的方案画一遍再跳过去；前端沿用同一个结果，不会二次切换。有多套时避开上一次抽到的那套，避免连续两次一样。开关在设置 → 主界面设置里，「改了就存」。

- 自定义收藏夹支持映射到 Kazumi 收藏夹：设置 → 收藏夹 → 自定义收藏夹里每行可选“映射到哪个 Kazumi 收藏夹”（在看 / 想看 / 搁置 / 看过 / 抛弃，默认不映射）。一部番可同时放进多个自定义收藏夹；多个自定义收藏夹可映射到同一个 Kazumi 收藏夹，往任一个里加入都会把该番改成那个分类并排队写回。移出收藏夹不回滚分类，只读模式下映射不生效。
- 修复自定义收藏夹的三个问题：移入菜单勾选一个就关闭、无法连续勾选多个收藏夹；设置里没有重命名入口（后端接口一直存在但未接）；创建/删除收藏夹和调整内置收藏夹顺序会重渲染整个设置面板，把其他页签未保存的改动清掉。
- 顺带加固：主题方案的持久化在后端返回异常结构时不再把整个设置状态清空。

- 主题设置区重做：把“新建 / 保存当前方案”合并为「另存为新方案」，删除改成右侧带分隔线的「删除当前方案」并说明会切到哪套；颜色、背景、遮罩改成**改了就存**（原来切方案/换背景立刻保存、调色和滑块却要另外保存，规则不一致），滑块松手才写库并有高亮反馈；自定义色按钮改「应用」并支持回车，生效时显示“使用中”；背景去掉系统原生「选择文件」控件，换成「选择图片」按钮 + 已设置/未设置状态，「移除」在没有背景时禁用；遮罩改名「背景遮罩强度」并写明方向。顺带修了一个真 bug：保存主题方案时没有一并写顶层配色字段，导致改完颜色刷新后又变回去。

- 性能与交互：设置保存从“逐键开 61 次连接”合并成单个事务（保存耗时约 570ms 降至十几毫秒）；统计里“今天观看”与时间线分页、主题筛选改为 SQL 下推（不再把全部记录拉回 Python 逐条展开，几千条事件下仍在秒级）；番剧详情弹窗支持点击弹窗以外的空白区域关闭（等同右上角 ×；在弹窗内按下、拖到外面松开不会误关）。

- 稳定性：Kazumi 读取到 0 条收藏时不再把本机收藏全部隐藏（旧版会清空显示，容易误以为丢了数据），改为保留并提示“已保留本机 N 部收藏未删除”；只有待写回条目会照旧覆盖。新增整页启动冒烟测试：用真实脚本顺序加载整个前端，防止漏挂脚本、顶层报错这类只在打开页面时才暴露的问题。

- 性能：收藏数据瘦身与轮询提速。`/api/status` 从整包返回全部收藏（385 部约 3.9MB）改为只返回同步状态、统计和一个数据版本号（0.5KB），前端发现版本变化才调新的 `/api/collection-state` 拉一次全量（约 716KB，比原来小 84%、快约 10 倍），同步期间的 900ms 轮询不再整包传输和做两次全量 JSON 比较；收藏条目里与 `episodes` 重复的 `episode_groups`（约 1.4MB）和同一份数据的两个名字 `watched_episode_keys` 不再下发，需要分组的调用方现算；SQLite 的 WAL 模式改为初始化时设置一次（原先每个连接都执行，占单次连接近九成耗时）。

- 设置界面瘦身：每个设置项下方的灰色说明改为标题右侧的小问号，悬停、聚焦或点击才弹出说明卡片；收起后行高从 74px 降到 54px，一屏能看到更多项。说明内容仍在页面里（含按页命名的文案），因此切换页面名称时弹层文字会跟着变；单集评价/评分/OP-ED/相关番剧/详情页搜索入口这几项补充了更具体的解释。运行时状态（坚果云、共享、开机自启）与子编辑器内的小提示保持常显。

- 收藏夹工具栏调整：「跳转记录」从搜索框里移到「搜索添加番剧」右边，两个按钮紧邻；设置 → 收藏夹新增四个开关——分别控制两个按钮的显示，以及各自“只显示图标”还是“图标＋文字”（跳转记录默认只显示图标，鼠标悬停给出名称）。

- 「跳转记录」从工具栏按钮改为搜索框右侧的内嵌图标按钮（时钟箭头，带 tooltip），工具栏只留“搜索添加番剧”一个主按钮；只读/在线模式下图标同样隐藏。

- 收藏夹工具栏：动作按钮收成一组靠右排列（搜索添加番剧、跳转记录、显示开关、新建收藏夹），“跳转记录”改为和“搜索添加番剧”一致的图标＋文字样式，不再单独浮在右侧。

- 番剧详情里的“已存视频 / 已存链接”两个入口改为并排一行（原来各占一行），收起时只占一行高度；展开时该面板占满整行，另一项自动换到下面。同时收紧了标题内边距和区块下边距。

- 新增“跳转记录”：收藏夹工具栏新增入口，记录最近点开过的已存视频/链接（按今天/昨天/更早分组，显示番名、站点和时间），点一下直接打开，不用再进番剧详情找番。同一地址只保留最新一条，最多保留 200 条，可一键清空。

- 存视频支持其他链接：保存弹窗新增“视频 / 其他链接”切换（浏览器扩展在任意网页都能点，非 B 站视频会默认走“其他链接”）。普通链接用链条图标和“移除”，不参与“默认视频”，在详情页单独显示为“已存链接”一块，顶部“已存视频 ↗”只指向默认视频。

- 修复刷新时工具栏按钮先出现再消失的闪烁：收藏夹工具栏的“显示评分 / 显示进度 / 新建收藏夹”、侧边栏收起按钮、电源按钮改为在 `index.html` 里默认隐藏，再由服务端按当前账号设置直接渲染出正确的可见性（复用主题防闪烁的注入通道，桌面版和在线版同时生效）。设置里关掉的控件首屏就不会出现；打开的那些也不会再走“先画后藏”。

- 周表的卡片详情链接也换成同一套列表（设置 → 周表 → 卡片内容 → 卡片详情里的跳转链接），默认仍是 Bangumi + B站 两条，可改名、改网址、排序、单独开关、删除。两处新增自定义链接时会互相同步一条（另一边默认关闭），但开关与删除互不影响；已同步过的条目不会因为在对侧删除又被补回来。

- 修复详情页链接“保存后消失”：运行中的旧后台不认识该设置时会静默丢弃，现在保存时会明确提示“当前后台还不支持详情页链接，请重启手账后台并刷新后再试”，并保留已经填好的内容。

- 详情页搜索入口改为统一列表：BGM 和 B站 作为预设条目与自定义链接排在同一个列表里，逐行可改名、改网址、单独开关、用 ↑↓ 调整顺序、删除；还有“新增链接”和“恢复预设”。占位符支持 `{title}`（番名）、`{id}`（Bangumi 编号）、`{site}`（当前 Bangumi 站点），所以换镜像时 BGM 链接会跟着变。旧的“显示 B站搜索链接”开关与自定义链接设置会自动迁移成这个列表。

- 设置拆分出独立的「番剧详情」页签：原收藏夹页签里的评分与资料、单集快捷操作、外部查询链接（含 B站搜索链接、已存视频列表、默认视频置顶等）整体移入，收藏夹页签只保留列表与工具栏相关的设置；页签位于“收藏夹”之后，跟随侧边栏顺序。

- 快捷键支持一个操作绑定多个按键：设置 → 快捷键里每个操作显示按键芯片，点“＋”逐个录入、点“×”移除，最多 8 个；重复的已启用按键仍会被拦下。界面按“切换界面 / 界面操作 / 记录与周表 / 系统”分组，旧的单键配置自动迁移。

- 设置 → 收藏夹新增“默认视频置顶”：开启时标记为默认的视频排在已存视频列表最前（原行为）；关闭后按加入顺序（新加入的在前）排列，默认视频留在原来的位置。

- 「同步坚果云」可选一并推送 Kazumi 收藏：设置 → 账号与同步新增开关（默认开），点一次同步同时把本机 `collectibles.hive`、`collectchanges.hive` 传到坚果云 `/kazumiSync`，等同于替 Kazumi 按一次同步。为避免覆盖别的设备的新数据，只有云端自上次同步后没有变化时才写入；检测到云端有更新时只记录版本并提示先在 Kazumi 里同步一次，Kazumi 运行中自动跳过。

- 「批量导入」入口从收藏夹工具栏移进“搜索添加番剧”弹窗，按钮改名为“批量搜索”，打开时自动关掉搜索弹窗。

- 批量导入的搜索改为先用引号做“完整标题匹配”（Bangumi 短语搜索），没有同名条目时才退回分词匹配，并在结果上方标明用的是哪种方式；避免「咒术回战」这类关键词被拆词后搜出无关条目。

- 新增批量导入：在“搜索添加番剧”弹窗里点“批量搜索”（原按钮名为批量导入），上传或粘贴 CSV / TSV / TXT / JSON 名单（每行一个番名，可含表头，单次最多 2000 条），手账会逐条搜索 Bangumi 并展示结果卡片，选好收藏状态后自动跳到下一条；支持上一条／下一条／跳过，底部显示已添加与已跳过数量，已搜过的条目走缓存不重复请求。

- 搜索结果卡片右上角新增 Bangumi 跳转按钮（新窗口打开该番的 bgm.tv 页面，网址跟随“数据来源”里配置的站点头）；设置 → 收藏夹新增“搜索结果显示 Bangumi 入口”开关，可整体隐藏该按钮，默认开启。
