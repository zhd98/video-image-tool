# FFmpeg 管理台

本地运行的 **PWA 媒体压缩管理台**：图片压缩、视频压缩、批量重命名。前端为原生 JS（零构建 PWA），后端为本地 Node 服务（只监听 `127.0.0.1`）。`ffmpeg`、`ffprobe`、ImageMagick、cwebp、pngquant 均由用户自行安装并在运行时自动识别，与前端解耦；`sharp` 作为 npm 内置图片后端随 `npm install` 安装。

支持 Windows / macOS / Linux。

## 快速开始

### 方式一：新电脑绿色免安装版（推荐，直接从 GitHub Releases 下载 ZIP）
1. 在 GitHub 仓库的 **Releases** 页面下载：
   - **`ffmpeg-web-win64-full.zip`（全能版）**：自带便携 `node.exe`、`sharp`、全部图片特种后端（`cjpegli` / `cjxl` / `avifenc` / `oxipng` / `cwebp` / `pngquant`）以及 `ffmpeg` + `ffprobe`，**无需装 Node.js 或任何依赖**。
   - **`ffmpeg-web-win64-lite.zip`（轻量图片版）**：自带便携 `node.exe`、`sharp` 和全部图片特种后端（不含 `ffmpeg`）。
2. 解压到任意文件夹，双击 `start.bat`：
   - 首次运行会自动按当前路径在项目目录内生成带图标的 **`FFmpeg 管理台.lnk`**，静默启动后端并打开独立 PWA 窗口；
   - 以后直接双击目录内的 **`FFmpeg 管理台.lnk`** 即可；叉掉窗口后自动停止后端。

### 方式二：源码运行（`git clone`）
1. 安装 Node.js（>= 18，推荐 20/22）。
2. 在本目录执行：

   ```bash
   npm install
   # 可选（Windows）：一键从官方下载全部图片特种后端到 engines/win32/
   npm run download:images
   # 或连同 ffmpeg + ffprobe 一起下载：
   npm run download:all
   ```

   - Windows 双击 `start.bat`（会自动生成项目内 `FFmpeg 管理台.lnk` 图标并打开 PWA 窗口）；
   - macOS / Linux 可运行 `sh start.sh` 或 `npm start`。
   - 默认地址：<http://127.0.0.1:4780>（可用环境变量 `PORT` 或 `config/engines.json` 的 `port` 修改）。
3. 也可在 GitHub 仓库的 **Actions → Build Windows Portable Release → Run workflow** 手动一键打包最新绿色版 ZIP 发布到 Releases（或推送 `v*` 标签自动触发）。

> PWA 离线壳只缓存界面静态资源；压缩等所有操作都需要本地 Node 服务运行。

## 引擎解耦安装

引擎查找顺序：

1. 界面“引擎与设置”中指定的路径（可执行文件本身，或该程序所在文件夹）；
2. 项目 `engines/<平台>/` 目录（`win32` / `darwin` / `linux`，也兼容直接放 `engines/` 根目录）；
3. 系统 `PATH`。

Windows 下可执行文件带 `.exe`；macOS / Linux 请确保二进制有可执行权限（`chmod +x ffmpeg ffprobe ...`）。

| 引擎 | 是否必需 | 用途 | Windows 文件名 | 获取方式 |
|---|---|---|---|---|
| `ffmpeg` | 视频必需；图片可选 | 视频压缩；图片后端（JPEG/PNG/WebP） | `ffmpeg.exe` | 官方下载页 <https://ffmpeg.org/download.html> 或 Windows 构建 <https://github.com/BtbN/FFmpeg-Builds/releases> |
| `ffprobe` | 推荐 | 读取视频时长/分辨率/帧率；与 ffmpeg 同目录会自动发现，缺失时回退用 ffmpeg 解析 | `ffprobe.exe` | 与 ffmpeg 同一压缩包 |
| `sharp` | 内置 | 图片后端（JPEG/PNG/WebP/AVIF，全格式、批量最快） | — | `npm install` 自动安装，无需单独下载 |
| `ImageMagick` | 可选 | 图片后端（`magick`，旧版 `convert` 也会尝试；格式多、较慢） | `magick.exe` | <https://imagemagick.org/script/download.php> |
| `cwebp` | 可选 | 仅输出 WebP，压缩质量好 | `cwebp.exe` | <https://developers.google.com/speed/webp/download> |
| `pngquant` | 可选 | 仅压缩 PNG（有损调色板量化），缩放时借助 ffmpeg | `pngquant.exe` | <https://pngquant.org/> |

也可以直接安装到系统（示例）：

```bash
# macOS（Homebrew）
brew install ffmpeg webp pngquant imagemagick

# Debian / Ubuntu
sudo apt install ffmpeg webp pngquant imagemagick

# Windows（包管理器，也可手动下载放到 engines/win32/）
winget install Gyan.FFmpeg
```

把可执行文件放到 `engines/<平台>/` 后，在“引擎与设置”页点击“保存并重新检测”（或将程序加入 PATH 后重启服务），页面和顶部状态灯会显示识别结果、版本、路径与能力。

`config/engines.json` 示例（通常由界面自动维护，也可手改）：

```json
{
  "port": 4780,
  "engines": {
    "ffmpeg": "",
    "ffprobe": "",
    "magick": "",
    "cwebp": "",
    "pngquant": ""
  },
  "recycleDir": ""
}
```

`engines.*` 填可执行文件路径或程序所在文件夹；留空表示自动检测。`recycleDir` 留空时使用 `data/recycle`。

## 图片后端与差异

“图片压缩”页可选择后端（或自动）：

| 后端 | 输出格式 | 无损支持 | 缩放 | 说明 |
|---|---|---|---|---|
| `sharp`（内置） | JPEG / PNG / WebP / AVIF | PNG / WebP / AVIF | 支持 | 批量最快，功能最完整 |
| `cwebp`（外部 CLI） | WebP | WebP | 仅单边（同时填宽高时以宽度为准） | WebP 专用 |
| `pngquant`（外部 CLI） | PNG | 不支持（有损调色板） | 需 ffmpeg 协助 | PNG 压缩效果强 |
| `ImageMagick`（外部 CLI） | JPEG / PNG / WebP / AVIF（取决于安装） | PNG / WebP | 支持 | 格式多、速度较慢 |
| `ffmpeg`（外部 CLI） | JPEG / PNG / WebP（不含 AVIF） | PNG / WebP | 支持 | 装一次图片视频通用，速度一般；PNG 仅无损 |

自动选择顺序：`sharp → cwebp → pngquant → magick → ffmpeg`，取第一个可用且满足当前格式 / 无损 / 缩放条件的后端；扫描结果和任务详情会显示实际使用的后端。

图片压缩选项：

- 目标格式：保持原格式 / JPEG / PNG / WebP / AVIF；目标格式为 JPEG/PNG 时其后缀为 `.jpg` / `.png`。
- 质量 1–100；无损模式（忽略质量；JPEG 不支持无损）；PNG 无损时忽略质量。
- 最大宽度 / 最大高度（0 = 不限制，只缩小不放大，保持比例）。
- 保留元数据（默认移除；EXIF 方向会先自动校正后再移除）。
- 目标大小（KB）：填写后通过多次试编码二分搜索质量，尽量不超过目标；若最小质量仍超过目标则输出最小质量结果。无损模式与目标大小不能同时使用。
- 最小文件大小过滤、递归子文件夹、并发数。

## 视频压缩

需要已检测到 `ffmpeg`，编码器可用性取决于 ffmpeg 的构建（`libx264` / `libx265` / `libsvtav1`）：

- 输入：`mp4 / mkv / mov / avi / webm / m4v / ts / flv / wmv / mpg / mpeg / 3gp`；输出统一为 **MP4**（H.265 自动加 `hvc1` 标签；非 MP4 源文件名变为同名 `.mp4`）。
- 质量模式：CRF 0–51（常用 18–28）+ 预设速度（AV1 会映射成对应档位）。
- 目标大小（MB）：H.264 使用两遍编码；H.265 / AV1 使用单遍码率控制；音频码率计入预算；此模式下“复制原音频”不可用。
- 缩放（最大宽高，只缩小不放大、对齐偶数）、帧率（0 = 保持）、音频（AAC 96–320 kbps / 复制原音频 / 移除）。
- 每个视频编码完成后会用 ffprobe / ffmpeg 校验输出可识别为有效视频，校验通过才替换或删除原文件。

## 输出与删除（图片 / 视频共用）

- **原地覆盖（默认）**：先压缩到同目录临时文件（`.xxx.ffw-tmp-...`），成功并校验后替换原文件；默认永久删除原文件。
- **输出到指定文件夹**：保持相对目录结构；原文件默认保留，可勾选“压缩成功后删除原文件”。
- 删除方式：默认永久删除；可选 **移到回收目录**，原文件保存到 `<回收目录>/<任务ID>/<相对路径>`。回收目录可在“引擎与设置”修改，默认 `data/recycle`。
- 输出命名模板（仅输出文件夹模式）：`{name}` 原名、`{ext}` 原后缀、`{index}` 序号、`{index:3}` 三位序号、`{date}` 日期、`{parent}` 上级目录名；输出后缀由目标格式决定。
- 同一任务中输出路径冲突会标记该项失败；原地覆盖且格式变化时若目标已存在会自动追加 `-1`、`-2` 等。
- 安全细节：原文件在压缩产物校验通过前不会被删除；取消任务或失败会自动清理临时文件（`.ffw-` 前缀文件在扫描时也会被忽略）；所有压缩/删除/回收/重命名操作记录到 `data/logs/operations.log`。

## 批量重命名

- 范围：文件夹 + 递归、全部文件 / 仅图片 / 仅视频 / 自定义后缀；按相对路径自然排序（`2.jpg` 在 `10.jpg` 之前）。
- 规则流水线：`模板 → 查找替换（支持正则与 $1 引用、忽略大小写）→ 大小写转换 → 前后缀 → 清理非法字符 → 应用新扩展名`。
- 模板变量：`{name}`、`{ext}`、`{index}`、`{index:3}`、`{date}`、`{parent}`，起始序号与步长可调。
- 先预览（只读）：列出 旧路径 → 新路径、状态（将重命名 / 不变 / 冲突）与原因；冲突（多个文件同名、目标已存在且不属于本次重命名对象）未解决前禁止应用。
- 应用采用两阶段临时改名，可处理互换/链式改名；失败会尽力回滚并报告。

## 任务与实时进度

- 任务按创建顺序串行执行；单个任务内部按“并发处理文件数”并行处理文件。
- 任务页实时显示总进度、当前文件与进度、成功/失败数、体积变化；详情页显示逐文件结果（服务重启后保留最近 100 个任务汇总，逐文件明细不保留）。
- 支持取消排队/运行中的任务（会终止当前子进程并清理临时文件，已完成的文件保持结果，未处理的保持原样）。
- 服务端通过 SSE（`/api/events`）推送进度；浏览器自动重连。

## 目录结构

```
ffmpeg-web/
├─ server/                本地 Node 服务（零第三方依赖，仅用内置模块）
│  ├─ index.js            HTTP 服务、API、SSE、静态托管
│  ├─ engines.js          引擎探测与能力识别
│  ├─ image.js            图片多后端适配与目标大小搜索
│  ├─ video.js            视频探测、参数构建、两遍/单遍编码、进度解析
│  ├─ jobs.js             任务队列、并发、取消、原地覆盖/回收/删除
│  ├─ rename.js           重命名预览、冲突检测、两阶段应用
│  ├─ scan.js             文件夹扫描与目录浏览
│  ├─ naming.js           模板变量与文件名清理
│  ├─ config.js / proc.js / util.js
├─ web/                   PWA 前端（原生 JS ES Modules，无构建）
│  ├─ index.html / styles.css / manifest.webmanifest / sw.js
│  ├─ icons/              PWA 图标（脚本生成）
│  └─ js/                 app / store / api / shared / folders / views/*
├─ engines/               外部引擎放置目录（win32 / darwin / linux）
├─ config/engines.json    引擎路径、端口、回收目录（运行时生成）
├─ data/                  日志、回收目录、任务历史（运行时生成）
├─ scripts/make-icons.js  重新生成 PWA 图标（npm run icons）
├─ start.bat / start.sh   便捷启动脚本
└─ package.json
```

## 日志与排查

- 服务日志：`data/logs/server.log`
- 操作日志（JSON Lines）：`data/logs/operations.log`（压缩、失败、删除/回收、重命名、任务创建/失败）
- 顶部引擎状态灯：绿色为可用，灰色为未检测到；点击进入“引擎与设置”查看路径、版本、能力与报错。
- 常见问题：
  - **找不到 ffmpeg**：确认放入 `engines/<平台>/`、加入 PATH，或在“引擎与设置”中指定文件/文件夹并保存；Windows 注意需要 `ffmpeg.exe`。
  - **端口被占用**：修改 `config/engines.json` 的 `port` 或设置环境变量 `PORT`。
  - **sharp 不可用**：重新执行 `npm install`（需能下载对应平台预编译包）。
  - **没有 AV1 选项 / 不可用**：需要 ffmpeg 构建包含 `libsvtav1`；H.264/H.265 同理需要 `libx264` / `libx265`。
  - **pngquant 缩放报错**：安装 ffmpeg（pngquant 本身不缩放，由 ffmpeg 预处理）。
  - **只监听本机**：服务绑定 `127.0.0.1`，并校验 Host / Origin，禁止局域网与跨站访问。

## 已知限制（v1）

- 视频输出统一 MP4，只映射第一条视频流与第一条音频流；不保留字幕、多音轨和其它数据流；HDR 元数据不处理。
- 图片仅扫描 `jpg / jpeg / png / webp / avif`，不处理 GIF 等动图。
- `sharp` 的文件缓存已关闭（保证 Windows 上原地替换/删除不被句柄占用影响），大批量场景仍足够快。
- 任务历史重启后仅保留汇总（最近 100 条），逐文件明细不保留。
- 服务只面向本机单用户使用，未提供多用户鉴权。
