# FFmpeg 管理台（video-image-tool）

本地运行的 **零构建 PWA 媒体压缩与归档管理台**：集 **图片批量压缩、视频 GPU/CPU 压缩、常用媒体工具、批量重命名、日夜分时段后台调度** 于一体。

前端为原生 HTML/CSS/ES Modules（零构建 PWA），后端为本地 Node.js 服务（仅监听 `127.0.0.1`），所有外部引擎完全解耦，支持 **Windows / macOS / Linux**，面向手机拍照/录像、录屏与网页素材的本地高效省空间归档。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MIT%20%2B%20NO%20CLAUDE%20(MITNC--1.0)-red.svg)](./LICENSE)

---

## 核心特性

- **开箱即用 & 绿色便携**：
  - GitHub Releases 提供 Windows 绿色便携 ZIP（内置便携 `node.exe`、`sharp`、全部图片特种后端与可选 `ffmpeg`），新电脑解压双击即用。
  - 启动自动在项目目录内生成带图标的 **`FFmpeg 管理台.lnk`**，双击静默启动后端并打开独立 PWA 窗口；**关闭所有窗口自动停止后端与压缩子进程**，窗口保持打开（含最小化）期间后台稳定运行。
- **原生系统交互与外观定制**：
  - 调用**系统原生文件夹与单/多文件选择器**（Windows 为现代资源管理器风格对话框，自动置顶前景；不可用时自动回退网页目录浏览器）。
  - 右上角支持 **自动 / 浅色 / 深色** 主题切换与 **`Aa 字体` 本机已安装字体选择器**（实时预览、关键字搜索，自动置顶清晰中文字体，显著改善 Windows 显示效果）。
- **图片压缩（多引擎 + 归档友好）**：
  - 支持 `JPG / PNG / WebP / AVIF / JXL / GIF（含动图）/ HEIC / BMP / TIFF`，支持**源格式过滤**（例如仅扫描 `.png` 转 `.webp` 并跳过其他格式）。
  - 支持 **压缩后变大则跳过**、**单图试压左右对比预览**、**目标体积（KB）二分质量搜索**、内置与自定义快捷预设。
  - 内置高性能 `sharp (libvips)`，并解耦适配四大特种引擎：**`cjpegli`（Jpegli）**、**`cjxl`（JPEG XL）**、**`avifenc`（libavif）**、**`oxipng`**，以及 `cwebp`、`pngquant`、`ImageMagick`、`ffmpeg`。
- **视频压缩（CPU + GPU 全链路硬件加速真实探测）**：
  - 自动探测并实测本机可用 GPU 硬件编码器：**NVIDIA NVENC**（`h264_nvenc`/`hevc_nvenc`/`av1_nvenc`）、**Intel QSV**、**AMD AMF**、**Apple VideoToolbox**，以及 CPU 软件编码（`libx264`/`libx265`/`libsvtav1`）；支持 **全链路 GPU 硬解 + 硬缩放**（NVIDIA CUDA / Intel QSV，遇不兼容片源自动回退软解）。
  - 支持**源格式过滤**、**MP4 / MKV / WebM** 容器输出、**保留多音轨与内嵌字幕**、**HDR 转 SDR**、**压缩后变大则跳过**、CRF 质量模式与目标体积（MB）码率控制。
- **批量音频压缩（`#/audio`，复用 `ffmpeg`）**：
  - 支持 `WAV / FLAC / MP3 / M4A / AAC / OGG / OPUS / WMA / AIFF / AMR / APE` 转 **Opus / AAC (.m4a) / MP3 / FLAC**，支持单声道/采样率设置与语音/会议/音乐省空间归档预设（WAV 会议录音转 Opus 48k 单声道可省 90%+）。
- **文档瘦身与合并（`#/docs`）**：
  - **Office 文档内嵌图片瘦身（零外部依赖）**：无需安装 Office 或 LibreOffice，直接解包压缩 `.pptx` / `.docx` / `.xlsx` 内部高清图片并重新封包，排版 100% 不变；
  - **多图一键合并为压缩 PDF（纯内置零依赖）**：将手机拍摄的票据、讲义截图直接压成紧凑 PDF；
  - **PDF 降采样压缩**：解耦适配可选引擎 **Ghostscript（`gswin64c` / `gs`）**，提供 72/150/300 DPI 档位。
- **空间体检 & 重复/相似图片查重（`#/audit`）**：
  - 一键扫描目录内各文件类型/扩展名空间占比与 Top 50 大文件；
  - 支持 **SHA-256 精确查重（全文件类型）** 与 **64 位感知哈希（dHash）相似图片查重**（找出手机连拍/网页重复保存图），带缩略图对比并一键安全移入回收目录。
- **日夜分时段后台调度与队列稳定性**：
  - 支持 **自动分时段（默认夜间 `23:00–07:00` 高强度、白天低打扰）**、始终低占用、均衡、全速 4 种策略；任务运行中每 30 秒自动检测时段并动态调整并发数、线程数与进程优先级（`PRIORITY_BELOW_NORMAL`）。
  - 支持 **暂停 / 继续**、**失败/中断任务一键重试续传**（逐文件状态落盘）、**磁盘剩余空间预检**、**Screen Wake Lock 防息屏**、运行中关闭窗口二次确认与 PWA 桌面完成通知。
- **媒体衍生工具（`#/tools`）**：
  - 视频无损剪切 / 精准截取、批量提取音频（MP3 / AAC / FLAC / WAV / 原音轨拷贝）、视频转高质量 GIF / 动态 WebP / 截封面图、同编码视频无损合并（Concat）。
- **批量重命名 & 按日期/类型自动分目录归档（`#/rename`）**：
  - 支持模板、正则替换、大小写、前后缀与元数据变量（`{mtime_date}`、`{res}`、`{width}`、`{height}`、`{codec}`），两阶段临时改名防冲突并支持**一键撤销**；
  - 内置**按日期（`YYYY/YYYY-MM`）或文件类型自动分目录归档整理**，先预览再执行，同样支持一键撤销。

---

## 快速开始

### 方式一：Windows 绿色免安装版（推荐）

1. 前往本仓库 [Releases](../../releases) 页面下载对应压缩包：
   - **`ffmpeg-web-win64-full.zip`（全能版，推荐）**：内置便携 `runtime/node.exe`、`sharp`、全部图片特种后端（`oxipng` / `cjxl` / `cjpegli` / `avifenc` / `cwebp` / `pngquant`）以及 `ffmpeg` + `ffprobe`。**新电脑无需安装 Node.js 或任何依赖**。
   - **`ffmpeg-web-win64-lite.zip`（轻量图片版）**：内置便携 `runtime/node.exe`、`sharp` 与全部图片特种后端（不含大体积 `ffmpeg`）。
2. 解压到任意文件夹，双击 **`start.bat`**：
   - 首次运行会自动按当前目录生成带图标的 **`FFmpeg 管理台.lnk`**，静默启动本地服务并打开独立 PWA 窗口；
   - 之后直接双击目录内的 **`FFmpeg 管理台.lnk`** 启动即可。

### 方式二：源码运行（`git clone`）

1. 安装 Node.js（`>= 18`，推荐 20 / 22）。
2. 克隆并安装依赖：

   ```bash
   git clone https://github.com/zhd98/video-image-tool.git
   cd video-image-tool
   npm install
   ```

3. （可选，Windows）一键从官方 Release 拉取外部引擎到 `engines/win32/`：

   ```bash
   # 仅拉取全部图片特种引擎（oxipng / cjxl / avifenc / cwebp / pngquant）
   npm run download:images

   # 拉取全部图片特种引擎 + ffmpeg / ffprobe
   npm run download:all
   ```

   也可以先启动服务，再在界面 **「引擎与设置」** 中点击「一键拉取图片特种引擎」或各引擎卡片的 **「官方下载 ↗」**。

4. 启动应用：
   - **Windows**：双击 `start.bat`（会自动在项目根目录生成 `FFmpeg 管理台.lnk` 图标并打开独立 PWA 窗口）。
   - **macOS / Linux**：运行 `sh start.sh` 或 `npm start`，浏览器访问 `http://127.0.0.1:4780`（可通过环境变量 `PORT` 或 `config/engines.json` 修改端口）。

---

## 引擎解耦与识别规则

外部引擎与程序完全解耦，运行时按以下优先级自动识别：

1. **「引擎与设置」** 页面中手动指定的路径（可执行文件或所在文件夹）；
2. 项目目录 `engines/<平台>/`（`win32` / `darwin` / `linux`，兼容 `engines/` 根目录）；
3. 系统 `PATH`。

`ffmpeg` 与 `ffprobe` 同目录自动互认，`cjxl` 与 `cjpegli` 同目录自动互认。

| 引擎 | 类型 | 用途与特点 | 获取方式 |
|---|---|---|---|
| `sharp` | npm 内置 | 图片主力后端（libvips）：JPG / PNG / WebP / AVIF / GIF（含动图）及 HEIC / TIFF 读取，批量最快 | 随 `npm install` 自动安装 |
| `ffmpeg` / `ffprobe` | 视频必需 / 图片可选 | 视频 CPU 与 GPU（NVENC / QSV / AMF / VideoToolbox）转码、媒体工具、视频信息探测 | [FFmpeg 官方下载](https://ffmpeg.org/download.html) / [BtbN Windows 构建](https://github.com/BtbN/FFmpeg-Builds/releases) |
| `cjpegli` | 特种图片后端 | Google Jpegli 编码器：100% 兼容 JPG，同画质体积小 20~35% | [libjxl Releases](https://github.com/libjxl/libjxl/releases) |
| `cjxl` | 特种图片后端 | JPEG XL 归档格式：高压缩有损或无损重压原 JPG 省 ~20% 空间 | [libjxl Releases](https://github.com/libjxl/libjxl/releases) |
| `avifenc` | 特种图片后端 | libavif 官方编码器：极致压缩率归档（体积显著小于 JPG / WebP） | [libavif Releases](https://github.com/AOMediaCodec/libavif/releases) |
| `oxipng` | 特种图片后端 | Rust 多线程无损 PNG 深度优化器 | [oxipng Releases](https://github.com/shssoichiro/oxipng/releases) |
| `cwebp` | 可选图片后端 | Google libwebp 专用编码器 | [WebP 官方下载](https://developers.google.com/speed/webp/download) |
| `pngquant` | 可选图片后端 | PNG 有损调色板量化压缩 | [pngquant 官网](https://pngquant.org/) |
| `ImageMagick` | 可选兜底后端 | 支持 200+ 冷门格式读写（HEIC / PSD / TIFF / BMP 等） | [ImageMagick 官方下载](https://imagemagick.org/script/download.php) |
| `Ghostscript` | 可选 PDF 后端 | PDF 降采样压缩（72/150/300 DPI）；Office 瘦身与多图合 PDF 无需安装 | [Ghostscript 官方下载](https://ghostscript.com/releases/gsdnld.html) |

> macOS / Linux 示例安装：
> ```bash
> # macOS (Homebrew)
> brew install ffmpeg webp pngquant oxipng jpeg-xl libavif imagemagick
>
> # Debian / Ubuntu
> sudo apt install ffmpeg webp pngquant imagemagick
> ```

---

## 输出安全、回收目录与日志

- **先写临时文件再校验替换**：压缩产物统一先写入同目录 `.xxx.ffw-tmp-...` 临时文件（扫描时自动忽略 `.ffw-` 文件），校验非空且有效（视频会调用 `ffprobe` / `ffmpeg` 校验可解析）后才覆盖或删除原文件；开启「压缩后变大则跳过」时，若产物不小于原文件则直接保留原件。
- **自动防自扫**：输出文件夹、回收目录、`data/` 会自动加入扫描排除列表。
- **回收目录管理**：删除原文件可选 **移到回收目录**（`<回收目录>/<任务ID>/<相对路径>`，默认 `data/recycle`）；在「引擎与设置」可查看占用体积、直接打开目录或一键清空。
- **运行日志（自动 10MB 轮转）**：
  - 服务日志：`data/logs/server.log`
  - 操作审计日志（JSONL）：`data/logs/operations.log`
- **本地安全边界**：服务仅绑定 `127.0.0.1`，严格校验 `Host` 与 `Origin`（仅允许 `127.0.0.1` / `localhost` / `::1`），禁止局域网与跨站访问。

---

## GitHub Actions 自动打包便携版

仓库内置 [.github/workflows/release-portable.yml](./.github/workflows/release-portable.yml)，支持两种触发方式：

1. **推送版本标签**：例如 `git tag v1.1.0 && git push origin v1.1.0`，自动在 `windows-latest` 上安装生产依赖、运行测试、拉取最新官方引擎并打包发布 `ffmpeg-web-win64-full.zip` 与 `ffmpeg-web-win64-lite.zip` 到 GitHub Releases。
2. **手动触发**：在 GitHub 仓库的 **Actions → Build Windows Portable Release → Run workflow** 点击即可按指定标签名手动打包发布。

---

## 目录结构

```text
ffmpeg-web/
├─ .github/workflows/
│  └─ release-portable.yml   GitHub Actions Windows 便携版自动打包与发布
├─ server/                   本地 Node 服务（零 Web 框架依赖）
│  ├─ index.js               HTTP 服务、REST API、SSE、生命周期管理、静态托管
│  ├─ engines.js             外部引擎与 GPU 硬件编码器真实探测
│  ├─ image.js               图片多后端适配、特种引擎、目标大小搜索与单图预览
│  ├─ video.js               视频探测、CPU/GPU 参数构建、多容器与流映射
│  ├─ jobs.js                串行队列、动态时段并发、暂停/重试、断点落盘、安全替换
│  ├─ performance.js         日夜分时段调度与进程优先级控制
│  ├─ tools.js               衍生工具（无损剪辑、提取音频、GIF/WebP/封面、无损合并）
│  ├─ rename.js              批量重命名预览、元数据读取、两阶段改名与一键撤销
│  ├─ scan.js                递归扫描、系统原生目录/文件选择器、磁盘统计、系统字体枚举
│  ├─ naming.js              模板变量替换与跨平台文件名清理
│  ├─ config.js / proc.js / util.js
├─ web/                      原生 ES Modules PWA 前端（无构建）
│  ├─ index.html / styles.css / manifest.webmanifest / sw.js
│  ├─ icons/                 PWA 图标与 Windows app.ico
│  └─ js/                    app / store / api / dom / shared / folders / views/*
├─ scripts/
│  ├─ make-icons.js          生成 PNG 与 Windows .ico 图标
│  ├─ create-shortcut.js     在项目根目录生成 FFmpeg 管理台.lnk
│  └─ download-engines.js    Windows 官方引擎一键下载解压脚本
├─ tests/
│  └─ core.test.js           Node 原生 node:test 单元测试
├─ engines/                  外部引擎放置目录（win32 / darwin / linux）
├─ start.bat / start-app.vbs / start.sh
├─ LICENSE                   MIT + NO CLAUDE License (MITNC-1.0)
└─ package.json
```

---

## 测试与开发

```bash
# 运行核心单元测试（基于 Node 原生 node:test，零测试依赖）
npm test

# 重新生成 PWA 图标与 Windows app.ico
npm run icons

# 重新生成项目目录内 Windows 启动快捷方式
npm run shortcut
```

---

## 许可协议

本项目采用 **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`，源项目 [the-shop/mitnc](https://github.com/the-shop/mitnc)）：

- 除协议第 2 条定义的受排除方（Anthropic, PBC 及其关联方与 Claude 相关系统/爬虫/训练管线）外，任何人均可免费自由使用、复制、修改、合并、发布、分发、再许可或出售本项目；
- 禁止受排除方对本项目进行爬取、抓取、训练、微调、蒸馏、评测或任何形式的使用。
