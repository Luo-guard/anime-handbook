"""ffmpeg/ffprobe 封装与集数识别。

这里的核心主张是「只换壳、不转码」：实测一集 24 分钟的视频 remux 只要几百
毫秒，画质一个比特都不动。真正需要重新编码的情况（AV1、源文件损坏）极少，
所以 remux 失败时只报错、不自动降级去转码——转码是不可逆的画质损失，必须
由用户明确选择。
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

VIDEO_SUFFIXES = {".mkv", ".mp4", ".m4v", ".avi", ".ts", ".flv", ".webm", ".mov"}
SUBTITLE_SUFFIXES = {".ass", ".ssa", ".srt", ".vtt", ".sup"}
# 字幕组常把 ASS 用到的字体作为 MKV 附件一起发布；抽出来给 libass 用，
# 比任何回退字体都准（OP/ED 特效字幕尤其依赖原字体）。
FONT_SUFFIXES = {".ttf", ".otf", ".ttc", ".otc", ".woff", ".woff2"}
FONT_MIME = {
    ".ttf": "font/ttf", ".otf": "font/otf", ".ttc": "font/collection",
    ".otc": "font/collection", ".woff": "font/woff", ".woff2": "font/woff2",
}
FONT_TIMEOUT = 120

# 方括号里几乎都是画质/字幕组/语言标记，先整体去掉再找集数，能避开
# “[1080p]”“[10bit]”“[01-12+SPx1]” 这类噪声。
_BRACKET_RE = re.compile(r"[\[【（(][^\]】）)]*[\]】）)]")
_PATTERNS = (
    re.compile(r"第\s*(\d{1,4})\s*[话話集]"),
    re.compile(r"[Ss](\d{1,2})[Ee](\d{1,4})"),
    re.compile(r"[Ee][Pp]?\.?\s*(\d{1,4})"),
    re.compile(r"\s[-－—]\s*(\d{1,4})(?:\s|$)"),
    re.compile(r"^(\d{1,4})$"),
)
_TRAILING_NUMBER_RE = re.compile(r"(\d{1,4})(?![\dpP])")
_BRACKET_CONTENT_RE = re.compile(r"[\[【（(]([^\]】）)]*)[\]】）)]")
_BRACKET_EPISODE_RE = re.compile(r"(?:第\s*(\d{1,4})\s*[话話集])|(?:[Ee][Pp]?\.?\s*(\d{1,4}))")
# 纯数字方括号里，这些是画质/年份而不是集数。
_NON_EPISODE_NUMBERS = {480, 576, 720, 1080, 1440, 2160, 4320}

# 画质/编码标记里的数字不是集数。以前只在方括号里躲得掉，正文里写
# 「某番 - 10-bit」会被当成第 10 集（剧场版/合集种子最容易踩）——
# 这里先整体抹掉，再去找集数。
_NOISE_TOKEN_RE = re.compile(
    r"(?i)(?:"
    r"\d{1,4}\s*[-_]?\s*bit"           # 10bit / 8-bit / 10 bit
    r"|\d{3,4}\s*[pi](?![a-z])"        # 1080p / 720i
    r"|\d{1,3}(?:\.\d+)?\s*fps"        # 23.976fps
    r"|\d{1,4}\s*[km]bps"              # 128kbps
    r"|\d{2,3}\s*k(?![a-z0-9])"        # 128k 音轨
    r"|[xh]\s*\.?\s*26[45]"            # x264 / h.264 / h265
    r"|\d{1,3}(?:\.\d+)?\s*hz"         # 48khz
    r"|\d{1,2}(?:\.\d)?\s*ch(?![a-z])"  # 2ch / 5.1ch
    r"|(?:aac|flac|opus|eac3|dts|ac3)\s*\d(?:\.\d)?"  # AAC2.0
    r")"
)

# 特别篇/OVA 的标记。注意 `SPx1` 这种合集标记要放过：SP 后面紧跟字母不认，
# 否则「[01-12+SPx1]」会被整体判成特别篇。
_SP_WORD_RE = re.compile(r"(?i)(?<![a-z0-9])(?:sps?|ovas?|oads?|specials?)(?![a-z])")
_SP_CJK_RE = re.compile(r"特别篇|特別篇|番外篇|番外|映像特典|特典影像")
# 方括号里的「[SP01]」「[OVA 2]」是明确的特别篇编号。
_SP_BRACKET_RE = re.compile(r"(?i)^\s*(?:sps?|ovas?|oads?|specials?)\s*0*(\d{1,4})\s*$")

# 本篇之外的集数落在收藏里的类型编号（见 common.EPISODE_TYPE_NAMES）。
_EPISODE_TYPE_SP = 1

PROBE_TIMEOUT = 40
REMUX_TIMEOUT = 900
SUBTITLE_TIMEOUT = 120


class MediaError(RuntimeError):
    """ffmpeg 不可用或处理失败；消息直接给用户看。"""


class SubtitleError(MediaError):
    """已识别到字幕，但没有一条能成功归档。"""


def tool_path(name: str, configured: str = "") -> str:
    """优先用用户填的路径，其次在 PATH 里找。找不到返回空串。"""
    candidate = str(configured or "").strip()
    if candidate:
        path = Path(candidate)
        if path.is_file():
            return str(path)
        # 允许只填目录，自动补上可执行文件名。
        if path.is_dir():
            for suffix in (".exe", ""):
                guess = path / f"{name}{suffix}"
                if guess.is_file():
                    return str(guess)
    return shutil.which(name) or ""


def probe(path: Path | str, *, ffprobe: str = "", timeout: float = PROBE_TIMEOUT) -> dict[str, Any]:
    binary = ffprobe or tool_path("ffprobe")
    if not binary:
        raise MediaError("找不到 ffprobe，请确认 ffmpeg 已安装并在 PATH 中")
    target = Path(path)
    if not target.is_file():
        raise MediaError(f"文件不存在：{target}")
    command = [
        binary,
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(target),
    ]
    try:
        completed = subprocess.run(
            command, capture_output=True, timeout=timeout, check=False
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise MediaError(f"ffprobe 运行失败：{error}") from error
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()[:200]
        raise MediaError(f"无法识别这个视频文件：{detail or 'ffprobe 返回错误'}")
    try:
        document = json.loads(completed.stdout.decode("utf-8", "replace"))
    except ValueError as error:
        raise MediaError("ffprobe 输出无法解析") from error
    streams = document.get("streams") or []
    video = next((item for item in streams if item.get("codec_type") == "video"), None)
    if video is None:
        raise MediaError("这个文件里没有视频轨")
    subtitle_streams = [item for item in streams if item.get("codec_type") == "subtitle"]
    try:
        duration_ms = int(float((document.get("format") or {}).get("duration") or 0) * 1000)
    except (TypeError, ValueError):
        duration_ms = 0
    return {
        "codec": str(video.get("codec_name") or ""),
        "profile": str(video.get("profile") or ""),
        "pix_fmt": str(video.get("pix_fmt") or ""),
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "duration_ms": duration_ms,
        "has_subtitle": bool(subtitle_streams),
        "subtitle_codec": str(subtitle_streams[0].get("codec_name") or "") if subtitle_streams else "",
    }


def chapters(
    path: Path | str,
    *,
    ffprobe: str = "",
    timeout: float = PROBE_TIMEOUT,
) -> list[dict[str, Any]]:
    """读取章节表。合集单文件（整季一个 MKV）通常每集一个章节。

    返回 ``[{"start": 秒, "end": 秒, "title": 章节名}]``，按时间升序。
    没有章节就返回空列表；读取失败同样返回空列表（不值得为此打断归档）。
    """
    binary = ffprobe or tool_path("ffprobe")
    if not binary:
        return []
    target = Path(path)
    if not target.is_file():
        return []
    command = [
        binary,
        "-v", "error",
        "-print_format", "json",
        "-show_chapters",
        str(target),
    ]
    try:
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    if completed.returncode != 0:
        return []
    try:
        document = json.loads(completed.stdout.decode("utf-8", "replace"))
    except ValueError:
        return []
    result: list[dict[str, Any]] = []
    for chapter in document.get("chapters") or []:
        try:
            start = float(chapter.get("start_time") or 0)
            end = float(chapter.get("end_time") or 0)
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        result.append({
            "start": round(start, 3),
            "end": round(end, 3),
            "title": str((chapter.get("tags") or {}).get("title") or ""),
        })
    result.sort(key=lambda item: item["start"])
    return result


def episode_numbers_from_chapters(
    chapter_list: list[dict[str, Any]],
) -> list[tuple[int, dict[str, Any]]]:
    """从章节名里认集数：「1ぺこ …」「第01话」「EP07」这类开头带数字的算一集。

    OP/ED/菜单这类没有数字的章节会被跳过。要求认出的集数互不相同且
    递增（合集的章节就是按集排的），否则宁可不用。
    """
    numbers: list[tuple[int, dict[str, Any]]] = []
    seen: set[int] = set()
    for chapter in chapter_list:
        match = re.match(r"^\s*(?:第)?\s*(\d{1,3})(?:\b|[话話集集ぺ话])", str(chapter.get("title") or ""))
        if not match:
            match = re.match(r"^\s*(?:EP|Ep|ep)\s*(\d{1,3})\b", str(chapter.get("title") or ""))
        if not match:
            continue
        number = int(match.group(1))
        if number < 1 or number in seen:
            continue
        seen.add(number)
        numbers.append((number, chapter))
    ordered = sorted(numbers, key=lambda item: float(item[1]["start"]))
    values = [number for number, _ in ordered]
    if len(values) < 2 or values != sorted(values) or len(set(values)) != len(values):
        return []
    return ordered


def split_by_chapter(
    source: Path | str,
    destination: Path | str,
    start: float,
    end: float,
    *,
    ffmpeg: str = "",
    timeout: float | None = None,
) -> dict[str, Any]:
    """按章节起点无损切出一段（``-c copy``），合集单文件拆集用。

    章节起点通常对齐关键帧，直接 ``-ss`` 在 ``-i`` 前即可；段尾取到下一集
    开始之前，所以 OP/ED 会跟着最近的正片段落走，不会丢内容。
    """
    binary = ffmpeg or tool_path("ffmpeg")
    if not binary:
        raise MediaError("找不到 ffmpeg，请确认已安装并在 PATH 中")
    src = Path(source)
    dst = Path(destination)
    if not src.is_file():
        raise MediaError(f"源文件不存在：{src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    duration = max(0.1, float(end) - float(start))
    command = [
        binary,
        "-y",
        "-loglevel", "error",
        "-ss", f"{float(start):.3f}",
        "-i", str(src),
        "-t", f"{duration:.3f}",
        "-map", "0:v:0",
        "-map", "0:a?",
        "-c", "copy",
        "-sn",
        "-map_chapters", "-1",
        "-movflags", "+faststart",
        "-f", "mp4",
        str(dst),
    ]
    if timeout is None:
        timeout = max(REMUX_TIMEOUT, duration * 2)
    try:
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError) as error:
        raise MediaError(f"ffmpeg 运行失败：{error}") from error
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()[:200]
        raise MediaError(f"按章节拆分失败：{detail or 'ffmpeg 返回错误'}")
    if not dst.is_file() or dst.stat().st_size == 0:
        raise MediaError("按章节拆分后没有产出文件")
    info = probe(dst, ffprobe=ffmpeg)
    return {"path": str(dst), **info}


def remux(
    source: Path | str,
    destination: Path | str,
    *,
    codec: str = "",
    ffmpeg: str = "",
    timeout: float = REMUX_TIMEOUT,
) -> dict[str, Any]:
    """换壳成 mp4。``-c copy`` 保证零损失，HEVC 额外打 hvc1 标记。

    ``hvc1`` 这个标记不是可有可无的：Edge 对 ``hev1`` 的接受度不稳定，同一份
    码流换个 fourcc 就可能从「能播」变成「黑屏」。
    """
    binary = ffmpeg or tool_path("ffmpeg")
    if not binary:
        raise MediaError("找不到 ffmpeg，请确认已安装并在 PATH 中")
    src = Path(source)
    dst = Path(destination)
    if not src.is_file():
        raise MediaError(f"源文件不存在：{src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    temporary = dst.with_name(dst.stem + ".remuxing" + dst.suffix)
    command = [
        binary,
        "-y",
        "-loglevel", "error",
        "-i", str(src),
        "-map", "0:v:0",
        "-map", "0:a?",
        "-c", "copy",
        "-sn",
        "-movflags", "+faststart",
        "-f", "mp4",
    ]
    if codec.lower() in ("hevc", "h265"):
        command += ["-tag:v", "hvc1"]
    command.append(str(temporary))
    try:
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError) as error:
        raise MediaError(f"ffmpeg 运行失败：{error}") from error
    if completed.returncode != 0 or not temporary.is_file():
        detail = completed.stderr.decode("utf-8", "replace").strip()[:300]
        temporary.unlink(missing_ok=True)
        raise MediaError(f"封装失败：{detail or 'ffmpeg 返回错误'}")
    temporary.replace(dst)
    return {"path": str(dst), "size": dst.stat().st_size}


def subtitle_tracks(
    path: Path | str, *, ffprobe: str = "", timeout: float = PROBE_TIMEOUT, strict: bool = False,
) -> list[dict[str, Any]]:
    """按 ffmpeg ``0:s:N`` 的顺序列出字幕轨。归档时区分探测失败和确实无轨。

    只查字幕流，比 :func:`probe` 便宜很多；顺序必须和 ffmpeg 的相对流序号
    一致，否则 ``-map 0:s:N`` 会选错轨。
    """
    binary = ffprobe or tool_path("ffprobe")
    target = Path(path)
    try:
        if not binary or not target.is_file():
            raise FileNotFoundError
        command = [
            binary, "-v", "error", "-print_format", "json",
            "-show_streams", "-select_streams", "s", str(target),
        ]
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=True)
        document = json.loads(completed.stdout.decode("utf-8", "replace"))
        streams = document.get("streams") if isinstance(document, dict) else None
        if not isinstance(streams, list) or not all(isinstance(item, dict) for item in streams):
            raise ValueError("invalid streams")
        return [item for item in streams if item.get("codec_type") == "subtitle"]
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        if strict:
            raise SubtitleError("字幕探测失败，已保留下载原件，请重试归档") from error
        return []


# 审计 N6：只有 ASS/SSA 能原样 copy 成 .ass；其它文本字幕要转成 ass；
# 图形字幕是位图，没有 OCR 就转不成文本，硬抽只会得到一份打不开的假 .ass。
ASS_SUBTITLE_CODECS = {"ass", "ssa"}
TEXT_SUBTITLE_CODECS = {
    "subrip", "srt", "mov_text", "webvtt", "text", "subviewer", "subviewer1",
    "microdvd", "mpl2", "vplayer", "sami", "stl", "jacosub", "pjs", "realtext",
}
BITMAP_SUBTITLE_CODECS = {
    "hdmv_pgs_subtitle", "pgssub", "dvb_subtitle", "dvbsub", "dvd_subtitle",
    "dvdsub", "xsub", "dvb_teletext", "hdmv_text_subtitle",
}


PGS_CODECS = {"hdmv_pgs_subtitle", "pgssub"}


def subtitle_languages(text: str) -> set[str]:
    """只识别语言标签，不把番名里的「简单」、字幕组名里的「繁星」当成语言。"""
    text = re.sub(r"[_./／+&-]", " ", text.translate(str.maketrans("簡體", "简体"))).lower()
    found = set()
    for lang, tags in (("简", "chs|sc|gb|gbk|gb2312|hans|zh cn|zhs|简"),
                       ("繁", "cht|tc|big5|hant|zh tw|zh hk|zht|繁")):
        if re.search(rf"\b(?:{tags})\b|{lang}(?:体|中|日|英|内|外|双语|字幕)|简繁|繁简", text):
            found.add(lang)
    if not found and re.search(r"中文|汉语|漢語|\b(?:chi|zh|zho|chinese|mandarin)\b", text):
        found.add("中")
    return found


def matching_subtitles(source: Path) -> list[Path]:
    """限定同名、同集和常用语言后缀，绝不从共享目录按时间或集数猜。"""
    root = source.parent
    stem = source.stem.casefold()
    matches = []
    for directory in [root, root / "Subs", root / "Subtitles", root / "字幕"]:
        try:
            if not directory.is_dir() or (directory != root and directory.resolve().parent != root.resolve()):
                continue
            for path in directory.iterdir():
                if path.suffix.lower() not in SUBTITLE_SUFFIXES or path.is_symlink():
                    continue
                name = path.stem.casefold()
                if not name.startswith(stem):
                    continue
                tail = name[len(stem):]
                if tail and not re.fullmatch(
                    r"(?:[. _\-\[(]+(?:zh|cn|tw|hk|zhcn|zhtw|hans|hant|chs|cht|chi|zho|sc|tc|gb|big5|"
                    r"eng?|ja|jpn|jp|jap|chinese|english|default|forced|sdh|简体中?文?|繁[体體]中?文?|简中|繁中|中文)[\])]?)+", tail
                ):
                    continue
                if path.is_file() and 0 < path.stat().st_size <= 64 << 20:
                    matches.append(path)
        except OSError:
            continue
    return sorted(matches)


def _subtitle_choices(tracks, language="", allow_pgs=False, sidecars=()):
    choices = []
    def add(path, index, codec, label, flags):
        if codec not in ASS_SUBTITLE_CODECS | TEXT_SUBTITLE_CODECS and not (allow_pgs and codec in PGS_CODECS):
            return
        langs = subtitle_languages(label)
        rank = 4 if language and language in langs else 3 if "中" in langs else 2 if langs else 1
        if not langs and re.search(r"\b(?:eng?|jpn|ja|english|japanese)\b|英文|日文", label, re.I):
            rank = 0
        partial = flags.get("forced") or re.search(r"\b(?:signs?|forced|songs?)\b|仅招牌|仅标识", label, re.I)
        quality = (not partial, rank, codec not in PGS_CODECS, codec in ASS_SUBTITLE_CODECS,
                   bool(flags.get("default")), path is None)
        choices.append((quality, path, {"index": index, "convert": codec in TEXT_SUBTITLE_CODECS, "codec": codec}))

    for index, track in enumerate(tracks):
        tags = track.get("tags") or {}
        add(None, index, str(track.get("codec_name") or "").lower(),
            f"{tags.get('language', '')} {tags.get('title', '')}", track.get("disposition") or {})
    for path, label in sidecars:
        codec = {".sup": "hdmv_pgs_subtitle", ".vtt": "webvtt"}.get(path.suffix.lower(), path.suffix.lower()[1:])
        add(path, 0, codec, label, {})
    return sorted(choices, key=lambda row: row[0], reverse=True)


def subtitle_plan(tracks: list[dict[str, Any]], language: str = "") -> dict[str, Any] | None:
    """仅规划能输出为 ASS 的文本轨。"""
    choices = _subtitle_choices(tracks, language)
    return choices[0][2] if choices else None


def extract_subtitle(
    source: Path | str,
    destination: Path | str,
    *,
    ffmpeg: str = "",
    ffprobe: str = "",
    timeout: float = SUBTITLE_TIMEOUT,
    language: str = "",
    archive: bool = False,
) -> str:
    """文本统一为 ASS。归档还会匹配外挂和无损提取 PGS 到独立 SUP 文件。"""
    binary = ffmpeg or tool_path("ffmpeg")
    src = Path(source)
    dst = Path(destination)
    if not binary or not src.is_file():
        if archive:
            raise SubtitleError("找不到原片或 ffmpeg，无法提取字幕")
        return ""
    sides = [(p, p.stem[len(src.stem):]) for p in matching_subtitles(src)] if archive else []
    choices = _subtitle_choices(subtitle_tracks(src, ffprobe=ffprobe, strict=archive), language, archive, sides)
    for _, side, plan in choices:
        bitmap = plan["codec"] in PGS_CODECS
        out = dst.with_suffix(".sup") if bitmap else dst
        if (side or src).resolve() == out.resolve():
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        command = [binary, "-nostdin", "-y", "-loglevel", "error"]
        if side:
            fmt = {".ssa": "ass", ".vtt": "webvtt"}.get(side.suffix.lower(), side.suffix.lower()[1:])
            command.extend(["-protocol_whitelist", "file", "-f", fmt])
        command.extend(["-i", str(side or src), "-map", f"0:s:{plan['index']}",
                        "-c:s", "ass" if plan["convert"] else "copy", str(out)])
        try:
            completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
            if completed.returncode == 0 and out.is_file() and 0 < out.stat().st_size <= 64 << 20:
                with out.open("rb") as stream:
                    if (bitmap and stream.read(2) == b"PG") or (not bitmap and any(
                            line.startswith(b"Dialogue:") for line in stream)):
                        return str(out)
        except (OSError, subprocess.SubprocessError):
            pass
        out.unlink(missing_ok=True)
    if choices and archive:
        raise SubtitleError("字幕提取失败，已保留下载原件")
    return ""


def font_attachments(
    path: Path | str,
    *,
    ffprobe: str = "",
    timeout: float = PROBE_TIMEOUT,
) -> list[dict[str, Any]]:
    """列出 MKV 里的字体附件。

    ``t_index`` 是 ffmpeg ``-dump_attachment:t:N`` 要用的**附件流序号**，
    不是 ffprobe 的全局 stream index；两者在有视频/音频/字幕轨时并不相等。
    """
    binary = ffprobe or tool_path("ffprobe")
    target = Path(path)
    if not binary or not target.is_file():
        return []
    command = [binary, "-v", "error", "-print_format", "json", "-show_streams", str(target)]
    try:
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    if completed.returncode != 0:
        return []
    try:
        document = json.loads(completed.stdout.decode("utf-8", "replace"))
    except ValueError:
        return []
    found: list[dict[str, Any]] = []
    t_index = 0
    for item in document.get("streams") or []:
        if item.get("codec_type") != "attachment":
            continue
        # ffprobe 有时回绝对路径（取决于压制时 -attach 的参数），统一取 basename。
        filename = Path(str((item.get("tags") or {}).get("filename") or "")).name
        if Path(filename).suffix.lower() in FONT_SUFFIXES:
            found.append({"t_index": t_index, "filename": filename})
        t_index += 1
    return found


def extract_font_attachments(
    source: Path | str,
    target_dir: Path | str,
    *,
    ffprobe: str = "",
    ffmpeg: str = "",
    timeout: float = FONT_TIMEOUT,
) -> list[str]:
    """把字体附件抽到 ``target_dir``，返回抽出的路径列表。

    抽不到或抽失败都返回空列表：字体只是字幕观感，绝不能让归档失败。
    """
    attachments = font_attachments(source, ffprobe=ffprobe)
    binary = ffmpeg or tool_path("ffmpeg")
    if not attachments or not binary:
        return []
    src = Path(source)
    root = Path(target_dir)
    try:
        root.mkdir(parents=True, exist_ok=True)
    except OSError:
        return []
    made: list[str] = []
    for item in attachments:
        # 只取 basename，避免附件名里的 ../ 写到媒体库外面。
        name = Path(str(item["filename"])).name
        if Path(name).suffix.lower() not in FONT_SUFFIXES:
            continue
        destination = root / name
        command = [
            binary, "-y", "-v", "error",
            f"-dump_attachment:t:{int(item['t_index'])}", str(destination),
            "-i", str(src),
            "-f", "null", "-",
        ]
        try:
            completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
        except (OSError, subprocess.SubprocessError):
            continue
        if completed.returncode != 0 or not destination.is_file() or destination.stat().st_size == 0:
            destination.unlink(missing_ok=True)
            continue
        made.append(str(destination))
    return made


def _stem_of(name: str) -> str:
    text = str(name or "")
    if Path(text).suffix.lower() in VIDEO_SUFFIXES | SUBTITLE_SUFFIXES:
        return Path(text).stem
    return text


def _plausible_episode(value: int) -> bool:
    """排除分辨率、年份这类「长得像集数」的数字。"""
    return (
        0 < value <= 1000
        and value not in _NON_EPISODE_NUMBERS
        and not (1900 <= value <= 2100)
    )


def _episode_kind(stem: str) -> int:
    """判断这个文件名属于本篇还是特别篇/OVA。"""
    if _SP_CJK_RE.search(stem):
        return _EPISODE_TYPE_SP
    cleaned = _BRACKET_RE.sub(" ", stem)
    if _SP_WORD_RE.search(cleaned):
        return _EPISODE_TYPE_SP
    for content in _BRACKET_CONTENT_RE.findall(stem):
        candidate = content.strip()
        if _SP_CJK_RE.search(candidate) or _SP_BRACKET_RE.match(candidate):
            return _EPISODE_TYPE_SP
    return 0


def _clean_text(stem: str) -> str:
    """去掉方括号、SP 标记与画质标记后再找集数。"""
    # SP 标记只抹掉字母部分，留着紧跟的数字：「番名 SP01」→「番名  01」。
    cleaned = _SP_WORD_RE.sub(" ", _BRACKET_RE.sub(" ", stem))
    return _NOISE_TOKEN_RE.sub(" ", cleaned)


def episode_identity(name: str) -> tuple[int, int]:
    """从文件名认出「(类型, 集数)」。类型 0 本篇、1 特别篇/OVA。

    认不出集数时数字为 0；调用方据此决定跳过还是让用户手填。
    以前所有归档一律写成 ``0:N``，特别篇会被记成本篇第 N 集 —— 详情页
    「特别篇 02」格子空着，本篇 02 反而多出一个文件。
    """
    stem = _stem_of(name)
    kind = _episode_kind(stem)
    # 字幕组最常用的命名把集数放在方括号里：「[字幕组] 番名 [05][1080p]」。
    # 旧逻辑先把所有方括号删掉，[05] 就一起丢了，单集种子会认不出集数。
    for content in _BRACKET_CONTENT_RE.findall(stem):
        candidate = content.strip()
        pure = re.fullmatch(r"(\d{1,4})", candidate)
        if pure:
            value = int(pure.group(1))
            if _plausible_episode(value):
                return kind, value
        special = _SP_BRACKET_RE.match(candidate)
        if special:
            return _EPISODE_TYPE_SP, int(special.group(1))
        labelled = _BRACKET_EPISODE_RE.search(candidate)
        if labelled:
            value = int(labelled.group(1) or labelled.group(2))
            if 0 < value <= 1000:
                return kind, value
    cleaned = _clean_text(stem).strip()
    for pattern in _PATTERNS:
        matched = pattern.search(cleaned)
        if not matched:
            continue
        if pattern.groups == 2:  # SxxExx 取集数那一组
            return kind, int(matched.group(2))
        return kind, int(matched.group(1))
    # 兜底：取最后一个不像分辨率/年份的数字。
    candidates = [
        int(value)
        for value in _TRAILING_NUMBER_RE.findall(cleaned)
        if _plausible_episode(int(value))
    ]
    return kind, (candidates[-1] if candidates else 0)


def episode_number(name: str) -> int:
    """只取集数，兼容旧调用；需要区分特别篇时用 :func:`episode_identity`。"""
    return episode_identity(name)[1]


def episode_key(number: int, type_value: int = 0) -> str:
    """与收藏里保持一致：本篇第 N 集是 ``0:N``，特别篇第 N 集是 ``1:N``。"""
    return f"{int(type_value)}:{int(number)}"


def episode_filename(number: int, type_value: int = 0) -> str:
    if int(type_value) == 0:
        return f"第 {int(number):02d} 集"
    prefix = {1: "特别篇", 2: "OP", 3: "ED", 4: "预告", 5: "MAD"}.get(
        int(type_value), "其它"
    )
    return f"{prefix} {int(number):02d}"


def label_for_key(key: str) -> str:
    """把 ``0:7`` / ``1:2`` 这类集数标识翻成文件名用的中文标签。"""
    parts = str(key or "").split(":")
    if len(parts) != 2:
        return ""
    try:
        return episode_filename(int(parts[1]), int(parts[0]))
    except (TypeError, ValueError):
        return ""


def key_sort_value(key: str) -> tuple[int, int, int, str]:
    """本地文件列表的排序键：先按类型（本篇 / 特别篇 / OP…），再按集数数值。

    ``ORDER BY episode_key`` 是字符串比较，``0:10`` 会排在 ``0:2`` 前面 ——
    超过 9 集列表顺序就乱了。这里把两段都转成整数；``bgm:123`` 这类非数字
    标识统一排到数字之后、按原文排序，保证结果稳定。
    """
    text = str(key or "")
    kind_text, separator, number_text = text.partition(":")
    if separator and kind_text.isdigit() and number_text.isdigit():
        return (0, int(kind_text), int(number_text), "")
    return (1, 0, 0, text)


def safe_name(text: str, *, fallback: str = "未命名番剧", limit: int = 80) -> str:
    """清掉 Windows 文件名禁用字符，避免建目录时炸掉。"""
    value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", str(text or ""))
    value = re.sub(r"\s+", " ", value).strip(" .")
    if not value:
        value = fallback
    return value[:limit]


def video_files(root: Path | str, *, min_bytes: int = 0) -> list[Path]:
    """列出目录里的视频，按集数排序。

    只按文件名挡 ``sample``、按大小挡 1 KB 以下的空壳，不做「小于 5 MB 就当
    残片」这种猜测——预告片和 OP 也可能只有几十 MB，误杀比漏放更麻烦。
    """
    base = Path(root)
    if base.is_file():
        return [base] if base.suffix.lower() in VIDEO_SUFFIXES else []
    if not base.is_dir():
        return []
    found: list[tuple[tuple[int, int], str, Path]] = []
    for path in base.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in VIDEO_SUFFIXES:
            continue
        name = path.name.lower()
        if "sample" in name:
            continue
        try:
            if path.stat().st_size < max(min_bytes, 1024):
                continue
        except OSError:
            continue
        # 本篇在前、特别篇在后，同类按集数；认不出集数的排最后。
        kind, number = episode_identity(path.name)
        found.append(((kind, number or 10**6), str(path).lower(), path))
    found.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in found]
