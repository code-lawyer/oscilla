"""Synthetic relay observations. No external model or existing space is used."""
import unittest

from relay import Trial


class RelayObservationTest(unittest.TestCase):
    def test_choice_is_bound_to_the_delivered_menu(self):
        menu = ('{"欢迎信": "试读"}\nREAD 1 | 近期 | 12900 字节 | "海边"\n'
                'READ 2 | 旧作 | 11000 字节 | "灯塔"\nREAD 3 | 随机 | 11900 字节 | "石墙"\n'
                "READ | 合读\nNEW | 另写\nLEAVE | 离开\n请选择。")
        for answer, expected in [("READ 1 1", "invalid"), ("READ 4", "invalid"),
                                 ("READ 1 3", "invalid"), ("READ 2 1", "read"),
                                 ("READ 1\n解释", "invalid"), ("NEW", "new"), ("LEAVE", "leave")]:
            with self.subTest(answer=answer):
                trial = Trial(answers=[answer])
                trial.exchange("", {"messages": [{"role": "system", "content": ""},
                                                 {"role": "user", "content": menu}]})
                self.assertEqual(trial.selection, expected)
