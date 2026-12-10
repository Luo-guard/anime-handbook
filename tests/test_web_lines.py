import unittest

from handbook import playback_rules


def _catalogue(sources):
    return {"id": "p1", "sources": sources}


class AlternativeLinesTest(unittest.TestCase):
    def setUp(self):
        self._original = playback_rules.catalogue
        catalogue = _catalogue([
            {"id": 1, "name": "线路一", "episodes": [
                {"id": "a1", "label": "01", "playable": True},
                {"id": "a2", "label": "02", "playable": True},
                {"id": "a3", "label": "03", "playable": False},
            ]},
            {"id": 2, "name": "线路二", "episodes": [
                {"id": "b1", "label": "01", "playable": True},
                {"id": "b2", "label": "02", "playable": True},
            ]},
            {"id": 3, "name": "线路三", "episodes": [
                {"id": "c1", "label": "01", "playable": True},
                {"id": "c2", "label": "02", "playable": False},
            ]},
        ])
        playback_rules.catalogue = lambda *args, **kwargs: catalogue

    def tearDown(self):
        playback_rules.catalogue = self._original

    def test_matches_episode_numbers_across_lines(self):
        picked = playback_rules.alternative_lines("r1", {}, "p1", 1, "a1")
        self.assertEqual([item["episode"] for item in picked], ["b1", "c1"])
        self.assertEqual([item["name"] for item in picked], ["线路二", "线路三"])

    def test_reordered_or_missing_episodes_do_not_match_by_index(self):
        data = playback_rules.catalogue()
        data["sources"][1]["episodes"].reverse()
        data["sources"][2]["episodes"][0]["label"] = "番外"
        picked = playback_rules.alternative_lines("r1", {}, "p1", 1, "a1")
        self.assertEqual([item["episode"] for item in picked], ["b1"])

    def test_unknown_and_ambiguous_episode_numbers_are_skipped(self):
        data = playback_rules.catalogue()
        data["sources"][1]["episodes"].append({"id": "duplicate", "explicit_number": "1"})
        data["sources"][2]["episodes"][0]["label"] = "未编号标题"
        self.assertEqual(playback_rules.alternative_lines("r1", {}, "p1", 1, "a1"), [])

    def test_skips_unplayable_and_short_lines(self):
        # 第 3 集：线路二只有两集（越界跳过），线路三第 3 集也缺
        picked = playback_rules.alternative_lines("r1", {}, "p1", 1, "a3")
        self.assertEqual(picked, [])
        # 第 2 集：线路二可播，线路三同位置不可播 → 只剩一条
        picked = playback_rules.alternative_lines("r1", {}, "p1", 1, "a2")
        self.assertEqual([item["episode"] for item in picked], ["b2"])

    def test_respects_limit(self):
        picked = playback_rules.alternative_lines("r1", {}, "p1", 1, "a1", limit=1)
        self.assertEqual(len(picked), 1)
        self.assertEqual(picked[0]["episode"], "b1")


if __name__ == "__main__":
    unittest.main()
