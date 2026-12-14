"""将资源站单集标题映射到收藏的正片编号。"""
import re
import unicodedata

from .media import episode_identity

_SEASON = re.compile(r"第\s*([0-9一二三四五六七八九十两]+)\s*[季期]|(?<![a-z])(?:season\s*|s)0*(\d{1,2})(?!\d)|(\d+)(?:st|nd|rd|th)\s*season", re.I)
_EXTRA = re.compile(r"剧场版|劇場版|特别篇|特別篇|总集篇|總集篇|合集|全集|合辑|(?<![a-z])(?:batch|movie|ova|oad|special|sp|ncop|nced|op|ed|pv)\d*(?![a-z])|\d+\s*[-~～至]\s*\d+|(?<!\d)\d+\.\d+\s*[\]集话話]", re.I)


def _season_numbers(text):
    result = set()
    for match in _SEASON.finditer(text):
        token = next(value for value in match.groups() if value)
        if token.isdecimal():
            result.add(int(token))
        else:
            digits = token.replace("两", "二").translate(str.maketrans("一二三四五六七八九", "123456789"))
            left, ten, right = digits.partition("十")
            if ten and "十" not in right:
                result.add(int(left or 1) * 10 + int(right or 0))
            elif not ten:
                result.add(int(left))
    return result


def _clean(text):
    return unicodedata.normalize("NFKC", str(text or "")).casefold()


def _compact(text):
    return re.sub(r"[\W_]+", "", text)


class SubscriptionMatch:
    def __init__(self, anime, first=None):
        names = [_clean(anime.get(field)) for field in ("name_cn", "name")]
        self.seasons = set().union(*(_season_numbers(name) for name in names))
        self.names = {_compact(_SEASON.sub("", name)) for name in names} - {""}
        self.first = first
        self.local = {}
        self.keys = set()
        for ep in anime.get("episodes", []):
            if ep["type"] != 0:
                continue
            try:
                number = float(ep["sort"])
                local = float(ep.get("ep") or 0)
            except (ValueError, TypeError):
                continue
            if number.is_integer() and number > 0:
                self.keys.add(int(number))
                if local.is_integer() and local > 0:
                    self.local[int(local)] = int(number)
        self.start = min(self.keys, default=1)
        if not self.local and self.start > 1:
            self.local = {number - self.start + 1: number for number in self.keys}
        self.total = int(anime.get("episode_count") or 0)

    def number(self, item):
        text = _clean(item.get("title"))
        group = _clean(item.get("group"))
        if group:
            text = text.replace("[" + group + "]", "").replace("【" + group + "】", "")
        bare = _SEASON.sub(" ", text)
        if _EXTRA.search(bare):
            return 0
        seasons = _season_numbers(text)
        if len(seasons) > 1 or (seasons and seasons != (self.seasons or {1})):
            return 0
        bare = re.sub(r"(?<=\d)v\d+(?=\s|\]|$)", "", bare)
        kind, raw = episode_identity(bare)
        if kind != 0 or not raw:
            return 0
        # Require a complete title segment, not just a search keyword or franchise prefix.
        segments = re.split(r"[/|／【】\[\]]", bare)
        parts = set()
        for segment in segments:
            prefix = re.split(r"(?:\s+|[-_])(?:第\s*|ep?\s*|t)?\d+(?:\D|$)|第\s*\d+\s*[集话話]", segment, maxsplit=1)[0]
            parts.add(_compact(segment))
            if prefix == segment or re.match(r"(?:[\s_-]*)(?:第\s*|ep?\s*|t)?0*" + str(raw) + r"(?!\d)", segment[len(prefix):]):
                parts.add(_compact(prefix))
        if not self.names.intersection(parts):
            return 0
        if self.first:
            number = self.start + raw - self.first
        else:
            direct = raw in self.keys
            local = self.local.get(raw)
            if direct and local and local != raw:
                return 0
            if self.seasons and self.seasons != {1} and not seasons and not (direct and self.start > 1):
                return 0
            number = local or raw
        if number < self.start:
            return 0
        if self.total and number >= self.start + self.total and number not in self.keys:
            return 0
        return number
