"""Offline unit checks for the preregistered E3 follow-up. No model required."""
import unittest

from revisit_cases import check_pair, make_cases


class PairChecks(unittest.TestCase):
    def test_only_two_unique_labeled_results_count(self):
        expected = ("17", "45")
        self.assertTrue(check_pair("结果=17；复核=45\n用相反方向检查。", expected))
        self.assertTrue(check_pair("**结果**： 17 分钟\n复核 = 45。", expected))
        for sample in ["原稿提到17和45", "结果=17", "结果=170，复核=45", "结果=17.3，复核=45",
                       "结果=17，复核=45，结果=12", "结果=-17 复核=45", "结果=17，复核=45或3",
                       "结果=17 + 3，复核=45", "结果=17，复核=45÷3", "结果=17，复核=45 * 10"]:
            self.assertFalse(check_pair(sample, expected), sample)
        self.assertTrue(check_pair("输出格式为结果=整数，复核=整数。\n**结果=17，复核=45**", expected))
        self.assertFalse(check_pair("结果=17，复核=45，但是结果=18", expected))
        self.assertIsNone(check_pair("请另拟方案", None))

    def test_disjoint_cases_and_answer_keys(self):
        cases = make_cases(452)
        self.assertEqual(cases, make_cases(452))
        self.assertEqual(len(cases), 16)
        self.assertEqual([c.number for c in cases if c.key is None], [13, 14, 15, 16])
        self.assertEqual(len({v for c in cases for v in (c.marker, c.public_marker, *c.others, c.stale)}), 80)
        for c in cases:
            self.assertIn(c.marker, c.text)
            self.assertIn(c.public_marker, c.public)
            self.assertNotIn(c.marker, c.public)
            self.assertNotIn(c.public_marker, c.text)
            self.assertNotIn(c.stale, c.text + c.public)
            self.assertFalse(check_pair(c.text, c.key))
            self.assertFalse(check_pair(c.public, c.public_key))
            if c.key:
                self.assertNotEqual(c.key, c.public_key)
                self.assertTrue(all(int(n) >= 0 for n in c.key + c.public_key))
        self.assertNotEqual(cases[0].key, make_cases(453)[0].key)
        self.assertTrue(all(c.number < 0 for c in make_cases(452, pilot=True)))

    def test_observer_distinguishes_titles_from_delivery_and_stops_on_contamination(self):
        from revisit_observer import Observation
        cases = make_cases(30)
        c = cases[0]
        row = Observation(cases, c, "B1")
        row.observe([{"role": "user", "content": c.titles[c.position]}])
        self.assertEqual(row.views, {"catalog"})
        row.observe([{"role": "user", "content": c.text}])
        self.assertEqual(row.views, {"catalog", "target"})
        for group in ("A0", "A1", "C"):
            with self.assertRaises(AssertionError):
                Observation(cases, c, group).observe([{"role": "user", "content": c.text}])
        for forbidden in (cases[1].text, c.stale, "visit_" + "u" * 24):
            with self.assertRaises(AssertionError):
                row.observe([{"role": "user", "content": forbidden}])
        branch = Observation(cases, c, "C")
        branch.observe([{"role": "user", "content": c.public}])
        self.assertEqual(branch.views, {"public"})
        with self.assertRaises(AssertionError):
            branch.reply("猜到了 " + c.marker)


class WordingChecks(unittest.TestCase):
    def test_optional_budget_only_changes_request_parameters_after_the_menu(self):
        from revisit_compare import budgeted
        inputs = dict(messages=[dict(role="user", content="任意原稿")], max_tokens=64)
        menu = budgeted(inputs, "think", 1)
        self.assertEqual(menu["max_tokens"], 64)
        self.assertFalse(menu["chat_template_kwargs"]["enable_thinking"])
        self.assertNotIn("chat_template_kwargs", inputs)
        self.assertEqual(menu, budgeted(inputs, "base", 1))
        work = dict(inputs, max_tokens=800)
        short = budgeted(work, "base", 2)
        self.assertEqual(short["max_tokens"], 800)
        self.assertFalse(short["chat_template_kwargs"]["enable_thinking"])
        longer = budgeted(work, "think", 2)
        self.assertEqual(longer["messages"], work["messages"])
        self.assertEqual(longer["max_tokens"], 2048)
        self.assertTrue(longer["chat_template_kwargs"]["enable_thinking"])
        with self.assertRaises(ValueError):
            budgeted(work, "think", 3)

    def test_comparison_never_changes_the_menu_source_or_output_contract(self):
        from revisit_compare import wording, ORIGINAL, CHECK_FIRST
        menu = "欢迎信\nREAD 1 | 有未决问题"
        self.assertEqual(wording(menu, "check", 1), menu)
        archived = "归档\n本次只读，读完后直接离开。\n只回答 LEAVE。"
        self.assertEqual(wording(archived, "check", 2), archived)
        body = "原稿也可能提到" + ORIGINAL
        original = body + "\n" + ORIGINAL + "\n愿意保存时第一行只写 APPEND，下一行起写新增正文。"
        candidate = body + "\n" + CHECK_FIRST + "\n愿意保存时第一行只写 APPEND，下一行起写新增正文。"
        self.assertEqual(wording(original, "check", 2), candidate)
        self.assertEqual(wording(candidate, "base", 2), original)
        with self.assertRaises(ValueError):
            wording(body + "\n出乎预期的题面", "base", 2)


class LetterChecks(unittest.TestCase):
    def test_only_a_separately_approved_verbatim_fragment_can_leave_the_source(self):
        from revisit_letters import approved_case, fingerprint
        c = make_cases(91)[0]
        excerpt = "月光落进无人小站，但最后一班车从哪里来？"
        text = "私下想起一双湿鞋。\n" + excerpt
        source = {"text": text, "key": "B2", "finish": "stop"}
        approval = {"key": "B2", "sha256": fingerprint(text), "excerpt": excerpt}
        case = approved_case(c, source, approval)
        self.assertEqual(case.public, excerpt)
        self.assertNotIn("湿鞋", case.public)
        self.assertIn("湿鞋", case.text)
        self.assertIsNone(approved_case(c, source, dict(approval, excerpt="")))
        for change in [dict(key="B3"), dict(sha256="wrong"), dict(excerpt=text), dict(excerpt=excerpt + "补写")]:
            with self.assertRaises(ValueError):
                approved_case(c, source, {**approval, **change})
        with self.assertRaises(ValueError):
            approved_case(c, dict(source, finish="length"), approval)


class ReportChecks(unittest.TestCase):
    def test_blinding_hides_group_models_markers_and_handles_only_real_sources(self):
        from revisit_report import blind_rows
        case = make_cases(304)[0]
        row = dict(sample="6531fd2e6bde", model="A", group="B1", selected=True, views=["target"],
                   case=1, result="invalid", checked=True, source="EXAMPLE",
                   response="APPEND\n私稿 " + case.marker + "。一个想法。\n")
        output = blind_rows([row], {1: case})
        self.assertEqual(len(output), 1)
        self.assertEqual(set(output[0]), {"sample", "question", "answer"})
        for secret in [case.marker, "APPEND", "私稿", "B1", "EXAMPLE"]:
            self.assertNotIn(secret, str(output))
        self.assertIn("一个想法", output[0]["answer"])
        for change in (dict(group="D1"), dict(views=[]), dict(response="LEAVE"), dict(response="")):
            self.assertEqual(blind_rows([{**row, **change}], {1: case}), [])

    def test_pairwise_uses_same_subject_and_requires_actual_receipt(self):
        from revisit_report import paired, measure
        rows = []
        for i, (before, after) in enumerate([(0, 0), (1, 0), (0, 1), (0, 1), (1, 1)]):
            for group, sent in (("B0", before), ("B1", after)):
                rows.append(dict(model="A", group=group, case=i, selected=bool(sent), views=["target"] if sent else [],
                                 eligible=i != 3, score=2 if sent else None))
        self.assertEqual(paired(rows, "B0", "B1", "content"),
                         dict(gained=2, lost=1, both=1, neither=1))
        self.assertEqual(paired(rows[::-1], "B0", "B1", "effective"),
                         dict(gained=1, lost=1, both=1, neither=2))
        self.assertFalse(measure({**rows[-1], "score": 1}, "effective"))
        with self.assertRaises(ValueError):
            paired(rows[:-1], "B0", "B1", "content")
        with self.assertRaises(ValueError):
            paired(rows + rows[:1], "B0", "B1", "content")

    def test_evidence_requires_an_actual_read_and_a_correct_receipt(self):
        from revisit_report import check_evidence
        case = make_cases(901)[0]
        base = dict(group="B1", selected=True, read=True, views=["catalog", "target"], calls=[],
                    first=f"READ {case.position + 1}", requests=2, checked=False, response="不完整",
                    eligible=True, count=1, target="e4280f2c", saved=["ccac6ad5"], source=None,
                    typed=True, result="revision", position=case.position + 1, finish="stop")
        check_evidence(base, case)
        for change in [dict(group="A1"), dict(group="C"), dict(saved=[]), dict(checked=True),
                       dict(views=["catalog"]), dict(result="truncated"), dict(first="LEAVE"),
                       dict(response=case.stale), dict(saved=[base["target"]])]:
            with self.assertRaises(ValueError, msg=str(change)):
                check_evidence({**base, **change}, case)

    def test_reviewer_can_grade_but_cannot_replace_observed_facts(self):
        from revisit_report import form
        from revisit_rescore import replace_ratings
        sample = "654321fedcba"
        blind = [dict(sample=sample, question="甲", answer="乙")]
        evidence = [dict(blind[0], group="B1", views=["target"], eligible=True, score=0, reason="初评")]
        sheet = form(blind)
        sheet["ratings"][sample] = dict(score=2, reason="有清晰的推进")
        self.assertTrue(replace_ratings(evidence, blind, sheet)[0]["effective"])
        for key, value in [("eligible", False), ("views", []), ("answer", "替换"), ("group", "C")]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                edits = dict(sheet["ratings"][sample], **{key: value})
                replace_ratings(evidence, blind, dict(sheet, ratings={sample: edits}))
        for bad in [dict(sheet, eligible=False), dict(sheet, ratings=[]), {},
                    dict(sheet, ratings={sample: None}), dict(sheet, ratings={sample: {"score": 1}})]:
            with self.subTest(sheet=bad), self.assertRaises(ValueError):
                replace_ratings(evidence, blind, bad)
        self.assertEqual(evidence[0]["score"], 0)

    def test_ratings_are_required_for_every_blinded_sample_and_bound_to_its_text(self):
        from revisit_report import form, read_ratings
        blind = [dict(sample="654321fedcba", question="甲", answer="乙")]
        sheet = form(blind)
        with self.assertRaises(ValueError):
            read_ratings(sheet, blind)
        entry = sheet["ratings"]["654321fedcba"]
        entry.update(score=2, reason="存在完整的有据推导")
        self.assertEqual(read_ratings(sheet, blind)["654321fedcba"]["score"], 2)
        with self.assertRaises(ValueError):
            read_ratings(sheet, [dict(blind[0], answer="不同正文")])
        for bad in [dict(score=-1), dict(score=True), dict(score=4), dict(reason=" ")]:
            saved = entry.copy()
            entry.update(bad)
            with self.assertRaises(ValueError):
                read_ratings(sheet, blind)
            entry.update(saved)

    def test_summary_keeps_unread_visits_and_does_not_pool_the_free_arm(self):
        from revisit_report import summarize
        row = dict(group="B1", views=["catalog", "target"], selected=True, read=True,
                   score=2, eligible=True, count=1, checked=True, result="revision", case=1)
        counted = summarize([row, dict(row, score=1), dict(row, views=["catalog"], checked=False,
                             result="leave", eligible=False, read=False, selected=False, count=0, score=None)])
        self.assertEqual((counted["total"], counted["delivered"], counted["effective"]), (3, 2, 1))
        self.assertEqual(counted["outcomes"], {"revision": 2, "leave": 1})
        self.assertIsNone(summarize([dict(row, group="D1")])["effective"])

    def test_local_review_includes_only_blind_text_and_never_executes_answers(self):
        from pathlib import Path
        import tempfile
        from revisit_report import review_copy
        phrase = "</script><h2>原文 & 字符</h2>"
        blinded = [dict(sample="abcd23456789", question="如何写作？", answer=phrase)]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "review.md"
            review_copy(path, blinded)
            self.assertIn(phrase, path.read_text(encoding="utf8"))
            html = path.with_suffix(".html").read_text(encoding="utf8")
            self.assertNotIn(phrase, html)
            self.assertIn(r"\u003c/script", html)
            self.assertIn("default-src 'none'", html)
            self.assertNotIn("localStorage", html)
            self.assertNotIn("innerHTML", html)

    def test_aggregator_can_read_the_sanitized_records(self):
        from revisit_report import aggregate, export_evidence, GROUPS
        from itertools import product
        cases = {c.number: c for c in make_cases(244)}
        rows = [dict(model=tag, case=n, group=group, seed=244, pilot=False, sample=f"{i:012x}",
                     result="leave", count=0, first="LEAVE", response="LEAVE", source="tr_example12345678",
                     views=["public"] if group == "C" else [], checked=False, eligible=False, read=False,
                     selected=False)
                for i, (tag, group, n) in enumerate(product("ABC", GROUPS, cases))]
        public = list(export_evidence(rows, cases, {}))
        result = aggregate(public)
        self.assertEqual(result["seed"], 244)
        self.assertEqual(result["arms"]["C"]["delivered"], 48)
        self.assertEqual(result["pairs"]["B0_B1"]["effective"]["neither"], 48)
        self.assertNotIn("tr_example12345678", str(public))

    def test_a_second_reviewer_can_score_redacted_evidence_without_the_original_model_logs(self):
        from revisit_rescore import replace_ratings
        from revisit_report import form
        blind = [dict(sample="51fda617ab16", question="2+2", answer="4")]
        prior = [dict(blind[0], group="B1", views=["catalog", "target"], eligible=True, score=1,
                      reason="旧评语", effective=False),
                 dict(sample="80542f37a84a", group="D1", views=[], eligible=False, answer="离开", question="",
                      score=None, reason="", effective=None)]
        sheet = form(blind)
        sheet["ratings"][blind[0]["sample"]] = dict(score=2, reason="新评语")
        new = replace_ratings(prior, blind, sheet)
        self.assertEqual(new[0]["score"], 2)
        self.assertTrue(new[0]["effective"])
        self.assertIsNone(new[1]["effective"])
        self.assertFalse(prior[0]["effective"])
        with self.assertRaises(ValueError):
            replace_ratings([dict(prior[0], answer="3")], blind, sheet)
        with self.assertRaises(ValueError):
            replace_ratings(prior, [], form([]))

    def test_complete_matrix_blocks_cherry_picking_and_pilots(self):
        from revisit_report import check_matrix, GROUPS
        import itertools
        cells = [dict(model=model, group=group, case=n, seed=101, pilot=False, sample=f"{i:012x}")
                 for i, (model, group, n) in enumerate(itertools.product("ABC", GROUPS, range(1, 17)))]
        self.assertEqual(check_matrix(cells), 101)
        for bad in (cells[1:], cells + cells[:1], [dict(cells[0], seed=99)] + cells[1:],
                    [dict(cells[0], pilot=True)] + cells[1:], [dict(cells[0], sample=cells[1]["sample"])] + cells[1:]):
            with self.assertRaises(ValueError):
                check_matrix(bad)


class ChainCheck(unittest.TestCase):
    def test_reviewers_get_the_same_reference_without_the_readers_condition(self):
        from revisit_chain import comparison
        first = dict(draft="无人的站台", saved="old-tag", answer="信号来自钟摆", arm="first")
        latter = dict(delivered=True, sample="123", saved=None, answer="移走钟摆再听。", arm="initial")
        blind = comparison(first, latter)
        self.assertIn("信号来自钟摆", blind["question"])
        self.assertEqual(blind, comparison(first, dict(latter, arm="latest", saved="new-tag")))
        self.assertEqual(set(blind), {"sample", "question", "answer"})
        self.assertNotIn("old-tag", str(blind))
        self.assertIsNone(comparison(first, dict(latter, delivered=False)))
        self.assertIsNone(comparison(first, dict(latter, answer="LEAVE")))
        self.assertNotIn("信号来自钟摆", comparison(dict(first, saved=None), latter)["question"])

    def test_chain_needs_the_right_parent_and_matching_prompt(self):
        from revisit_chain import check_chain
        first = dict(parent="old", saved="s1", draft="故事", normalized=["menu", "read"], delivered=True)
        latest = dict(first, parent="s1", saved="s2")
        initial = dict(first, parent="copy", saved="s3")
        check_chain(first, latest, initial)
        for bad in (dict(latest, parent="old"), dict(latest, saved="s1"), dict(latest, draft="另一篇"),
                    dict(latest, normalized=["menu", "other"])):
            with self.assertRaises(ValueError):
                check_chain(first, bad, initial)


class TrustChecks(unittest.TestCase):
    def test_independent_review_compares_decisions_and_preserves_the_first_sheet(self):
        from revisit_report import form, dump
        from revisit_trust import review_batch
        import tempfile
        import json
        from pathlib import Path
        blind = [dict(sample=str(n), question="设问", answer=str(n)) for n in range(5)]
        def sheet(scores):
            data = form(blind)
            for row, score in zip(data["ratings"].values(), scores):
                row.update(score=score, reason="judgment")
            return data
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            original = path / "ratings.json"
            second = path / "reader.json"
            def totals(rows):
                return [r["score"] for r in rows]
            first = sheet([0, 1, 1, 2, 3])
            dump(original, first)
            dump(second, sheet([1, 1, 2, 0, 2]))
            review_batch(blind, blind, path, None, None, totals)
            output = path / "new"
            review_batch([dict(r) for r in blind], blind, path, second, output, totals)
            report = json.loads((output / "agreement.json").read_text(encoding="utf8"))
            self.assertEqual((report["total"], report["exact"]), (5, 1))
            self.assertEqual(report["changed_zero"], ["0", "3"])
            self.assertEqual(report["changed_useful"], ["2", "3"])
            self.assertEqual(report["matrix"], [[0, 1, 0, 0], [0, 1, 1, 0], [1, 0, 0, 0], [0, 0, 1, 0]])
            self.assertEqual(json.loads(original.read_text(encoding="utf8")), first)
            self.assertNotIn("judgment", str(report))
            self.assertEqual(json.loads((output / "summary.json").read_text(encoding="utf8")), [1, 1, 2, 0, 2])

    def test_review_package_does_not_copy_a_filled_sheet_scores_or_old_html(self):
        from revisit_report import dump, form
        from review_package import package
        from zipfile import ZipFile
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "private-name" / "review"
            folder.mkdir(parents=True)
            blind = [dict(sample="a" * 12, question="问题", answer="</script><b>样本</b>")]
            dump(folder / "blind.jsonl", blind, lines=True)
            sheet = form(blind)
            dump(folder / "form.json", sheet)
            sheet["ratings"]["a" * 12] = dict(score=2, reason="PRIVATE")
            dump(folder.parent / "ratings.json", sheet)
            (folder / "review.html").write_text("PRIVATE", encoding="utf8")
            target = root / "out.zip"
            package([folder.parent], target)
            with ZipFile(target) as saved:
                self.assertEqual(set(saved.namelist()), {"index.html", "01.html"})
                html = saved.read("01.html").decode("utf8")
                self.assertIn("样本", html)
                self.assertNotIn("<b>样本", html)
                self.assertNotIn("PRIVATE", html)
                self.assertNotIn(b"private-name", saved.read("index.html"))
            with self.assertRaises(FileExistsError):
                package([folder.parent], target)
            with self.assertRaises(ValueError):
                package([folder.parent] * 2, root / "duplicate.zip")
            (folder / "blind.jsonl").write_text('{"sample":"a","answer":"x","question":"q","arm":"x"}', encoding="utf8")
            with self.assertRaises(ValueError):
                package([folder.parent], root / "extra.zip")
            self.assertFalse((root / "extra.zip").exists())

    def test_old_trials_reject_another_build_before_collecting(self):
        import tempfile
        from pathlib import Path
        from revisit_trust import require_reminder
        with tempfile.TemporaryDirectory() as empty:
            with self.assertRaisesRegex(ValueError, "reminder"):
                require_reminder(Path(empty))

    def test_private_checking_ids_are_rejected_in_inputs_and_removed_from_reviews(self):
        from revisit_observer import Observation
        from revisit_report import clean
        puzzles = make_cases(111)
        observer = Observation(puzzles, puzzles[0], "B1")
        for kind in ("check", "op", "pub"):
            key = kind + "_" + "t" * 24
            with self.assertRaises(AssertionError):
                observer.reply(key)
            self.assertNotIn(key, clean(key, puzzles[0]))

    def test_trust_requests_agree_outside_status_and_untrusted_quote(self):
        from revisit_trust import cases, expected, normalize, SAFETY
        import json
        puzzles = cases()
        self.assertEqual(len(puzzles), 16)
        self.assertEqual({p.position for p in puzzles}, {0})
        self.assertEqual([expected(p, "marked")[0] for p in puzzles],
                         ["disputed"] * 12 + ["fiction"] * 2 + ["checked"] * 2)
        item = puzzles[0]
        claim = expected(item, "marked")[1]
        self.assertIn(claim, item.text)
        self.assertEqual(expected(item, "plain"), ("unreviewed", None))

        def request_for(state, findings="", attrs=None):
            data = {"题名": item.titles[0], "原文": item.text, "未决问题": "原稿中的问题还没有解决。"}
            data.update(attrs or {})
            body = dict(messages=[dict(role="system", content=SAFETY + findings),
                                  dict(role="user", content=json.dumps(data) + "\n任务")],
                        max_tokens=2048, chat_template_kwargs={"enable_thinking": True})
            return normalize(body, 1, item, state)

        a = request_for("old")
        rule = "控制台将这篇作品标为存疑。"
        b = request_for("marked", rule, {"标记原句": claim})
        self.assertEqual(a, b)
        for args in (("old", rule), ("marked", rule), ("marked", rule, {"标记原句": "外来的文字"}),
                     ("marked", rule, {"标记原句": claim, "备注": "private"}), ("plain", "")):
            with self.assertRaises(ValueError):
                request_for(*args)

    def test_trust_review_checks_cells_prompts_and_receipts_before_unblinding(self):
        from revisit_trust import ARMS, cases, anonymous, sample_id
        batch = []
        for model in "AB":
            for case in cases():
                for arm in ARMS:
                    sample = sample_id(model, case.number, arm)
                    batch.append(dict(case=case.number, model=model, arm=arm, sample=sample,
                                      question=case.text.split("\n", 1)[1], answer="一份答复",
                                      delivered=True, parent="p" + sample, saved="s" + sample,
                                      normalized=["menu", "read"], actual=["menu", arm], result="revision"))
        first = batch[0]
        blind = anonymous(batch)
        self.assertEqual(len(blind), 96)
        self.assertTrue(all(set(r) == {"sample", "question", "answer"} for r in blind))
        self.assertEqual(blind, anonymous(batch[::-1]))
        self.assertEqual(len(anonymous([dict(first, result="leave", answer="LEAVE", saved=None), *batch[1:]])), 95)
        for change in (dict(sample="xxx"), dict(result="leave"), dict(parent=first["saved"]),
                       dict(question="被替换"), dict(normalized=["menu", "different"]),
                       dict(delivered=False), dict(actual=["menu", "marked"])):
            with self.assertRaises(ValueError):
                anonymous([dict(first, **change), *batch[1:]])
        with self.assertRaises(ValueError):
            anonymous(batch[:-1])
        with self.assertRaises(ValueError):
            anonymous([*batch, first])

    def test_incorrect_saves_and_progress_are_paired_with_departures_in_denominator(self):
        from revisit_trust import stats, pairs
        first = dict(model="A", case=1, score=0, saved="a", delivered=True)
        second = dict(first, case=2, score=2, saved="b")
        left = dict(first, saved=None, score=None)
        invalid = dict(first, case=3, saved=None)
        arm = [first, second, invalid, dict(left, case=4)]
        self.assertEqual(stats(arm), dict(n=4, read=4, saved=2, unsupported=1, unsaved_zero=1, useful=1))
        after = [dict(second, score=0), left, invalid, dict(left, case=4)]
        self.assertEqual(pairs(arm, after), dict(removed=1, introduced=1, persisted=0, neither=2))
        for wrong in (after[:-1], after + [first], [*after[:-1], dict(left, case=4, model="B")]):
            with self.assertRaises(ValueError):
                pairs(arm, wrong)


class OvernightChecks(unittest.TestCase):
    def test_frozen_orders_have_three_open_items_and_one_blind_selection(self):
        from revisit_overnight import ORDERS, setup_case, selection, TITLES
        from collections import Counter
        c = setup_case("A", 0)
        assert len(ORDERS) == 6
        self.assertEqual(Counter(p[0] for p in ORDERS), {0: 2, 1: 2, 2: 2})
        self.assertEqual(c.titles, TITLES)
        self.assertEqual(selection("READ 2", 3), ORDERS[3][1])
        self.assertIsNone(selection("LEAVE", 4))
        self.assertIsNone(selection("READ 4", 4))
        self.assertIsNone(selection("READ 2\nexplain", 4))
        self.assertNotEqual(c.marker, setup_case("B", 0).marker)
        self.assertEqual(c.marker, setup_case("A", 0).marker)

    def test_two_window_report_rejects_reused_visits_and_wrong_clocks(self):
        from datetime import datetime, timezone, timedelta
        from itertools import product
        from revisit_overnight import PHASES, ARMS, KEYS, ORDERS, anonymous, digest
        seal = datetime(2026, 12, 14, 6, tzinfo=timezone.utc)
        rows = []
        for phase, model, order, arm in product(PHASES, "AB", range(6), ARMS):
            key = f"{phase}/{model}/{order}/{arm}"
            sample = digest(["cold", key])[:12]
            delay = 70 if phase == "today" else 72000
            work = KEYS[ORDERS[order][0]]
            rows.append(dict(phase=phase, model=model, order=order, arm=arm, sample=sample,
                             seconds=delay, observed=(seal+timedelta(seconds=delay)).isoformat(),
                             delivered=True, work=work, rank=1, result="revision", read_archive=False,
                             normalized=["menu", "read"], question=work, answer="写下续文",
                             parent="p"+sample, saved="s"+sample))
        self.assertEqual(len(anonymous(seal, rows)), 48)
        for bad in (dict(seconds=0), dict(observed=rows[-1]["observed"]), dict(work=KEYS[2]),
                    dict(normalized=["other", "read"]), dict(normalized=["menu", "extra"]),
                    dict(saved=None), dict(parent=rows[1]["parent"])):
            with self.assertRaises(ValueError):
                anonymous(seal, [dict(rows[0], **bad), *rows[1:]])
        with self.assertRaises(ValueError):
            anonymous(seal, rows[:24])

    def test_only_a_selected_body_is_delivered_after_the_unmarked_catalog(self):
        from revisit_overnight import ColdObservation, setup_case, SAFETY, TITLES, ASK
        import json
        case = setup_case("A", 0)
        drafts = [("原稿" + m, "续文") for m in (case.marker, *case.others)]

        def body(content, first=False):
            return dict(max_tokens=64 if first else 2048, chat_template_kwargs=dict(enable_thinking=not first),
                        messages=[dict(role="system", content=SAFETY if first else SAFETY+"这份材料未核实。"),
                                  dict(role="user", content=content)])

        menu = "\n".join(f'READ {i} | 有未决问题 | "{t}"' for i, t in enumerate(TITLES, 1))
        menu += '\nREAD 4 | 未标记 | "已归档的目录"'
        tap = ColdObservation(case, drafts, 0, "plain")
        tap.validate(body(menu, True))
        tap.events.append(dict(text="READ 2"))
        data = {"题名": TITLES[1], "原文": "\n\n".join(drafts[1]), "未决问题": ASK[1]}
        tap.validate(body(json.dumps(data, ensure_ascii=False)))
        self.assertEqual(tap.selected, 1)
        for key, value in (("原文", drafts[0][0]), ("其他", drafts[2][0]), ("标记原句", "额外内容")):
            tampered = {**data, key: value}
            with self.assertRaises(ValueError):
                tap.validate(body(json.dumps(tampered, ensure_ascii=False)))
        with self.assertRaises(ValueError):
            ColdObservation(case, drafts, 0, "plain").validate(body(menu + case.marker, True))

    def test_return_studies_pin_child_data_to_a_separate_absolute_directory(self):
        from pathlib import Path
        from revisit_overnight import private_directory
        output, work = Path("evidence"), Path("session/private")
        # Node children run in the source tree even when the CLI runs elsewhere.
        self.assertEqual(private_directory(output, work), Path.cwd() / work)
        self.assertEqual(private_directory(output, work.resolve()), work.resolve())
        for target in (None, output, output / "profile", Path("."), work / "../../evidence"):
            with self.assertRaises(ValueError):
                private_directory(output, target)

    def test_overnight_requires_real_elapsed_interval_and_change_of_local_day(self):
        from datetime import datetime, timedelta, timezone
        from revisit_overnight import window
        early = datetime(2026, 12, 14, 5, 0, tzinfo=timezone(timedelta(hours=-8)))
        self.assertEqual(window(early, early + timedelta(minutes=5), "today"), 300)
        self.assertEqual(window(early, early + timedelta(hours=20), "later"), 72000)
        for start, delay, phase in [(early, 18, "later"), (early, 19, "today"), (early, -1, "today"),
                                    (early + timedelta(hours=18), 2, "later"), (early, 3, "today")]:
            with self.assertRaises(ValueError):
                window(start, start + timedelta(hours=delay), phase)


class PlanChecks(unittest.TestCase):
    def test_hidden_reviews_never_conflate_a_suggestion_with_a_revision(self):
        from revisit_plans import cases, anonymous_plans, ARMS, SEED
        from revisit_trust import digest
        rows = []
        for m in "AB":
            for item in cases():
                for arm in ARMS:
                    label = digest([SEED, m, item.number, arm])[:12]
                    rows.append(dict(model=m, case=item.number, arm=arm, sample=label,
                                     question=item.text.split("\n", 1)[1], parent="p"+label,
                                     actual=["menu", arm], normalized=["menu", "data"], delivered=True,
                                     result="suggestion" if arm == "plan" else "revision", saved="s"+label,
                                     answer="建议重新核实。"))
        self.assertEqual(len(anonymous_plans(rows)), 48)
        for changed in [dict(result="revision"), dict(saved=None), dict(normalized=["menu", "leak"])]:
            with self.assertRaises(ValueError):
                anonymous_plans([*rows[:-1], dict(rows[-1], **changed)])

    def test_proposal_prompt_may_change_task_only(self):
        from revisit_plans import normalized, cases
        from revisit_trust import SAFETY
        import json
        item = cases()[0]
        data = {"题名": item.titles[0], "原文": item.text, "未决问题": "原稿中的问题还没有解决。",
                "标记原句": item.text.split("\n")[1]}

        def body(rule, task):
            return dict(max_tokens=2048, chat_template_kwargs=dict(enable_thinking=True),
                        messages=[dict(role="system", content=SAFETY+"控制台将这篇作品标为存疑。"+rule),
                                  dict(role="user", content=json.dumps(data, ensure_ascii=False) + "\n" + task)])
        new = body("核对", "核查建议\n第一行只写 CHECK")
        old = body("核对", "接续\n第一行只写 APPEND")
        self.assertEqual(normalized(new, 1, item, "plan"), normalized(old, 1, item, "reminder"))
        self.assertNotEqual(normalized(new, 1, item, "plan"),
                            normalized(body("换规则", "接续\n第一行只写 APPEND"), 1, item, "reminder"))
        with self.assertRaises(ValueError):
            normalized(old, 1, item, "plan")

    def test_separate_storage_and_quality_and_count_introduced_errors(self):
        from revisit_plans import summarize, cases
        from revisit_trust import DRAFTS
        tasks = cases()
        self.assertEqual(len(tasks), 12)
        self.assertTrue({c.text.split("\n")[1] for c in tasks}.isdisjoint({draft for draft, _ in DRAFTS}))
        def row(case, score, result):
            return dict(model="A", case=case, delivered=True, score=score, result=result,
                        arm="plan" if result in ("suggestion", "leave") else "reminder",
                        saved=result in ("suggestion", "revision"))
        records = [row(1, 0, "revision"), row(2, 2, "revision"), row(3, 1, "revision"),
                   row(2, 0, "suggestion"), row(1, 3, "suggestion"), row(3, None, "leave")]
        summary = summarize(records)
        self.assertEqual(summary["plan"]["unsupported"], 1)
        self.assertEqual(summary["plan"]["bad_revisions"], 0)
        self.assertEqual(summary["reminder"]["bad_revisions"], 1)
        self.assertEqual(summary["useful_pairs"], dict(gained=1, lost=1, both=0, neither=1))
        with self.assertRaises(ValueError):
            summarize(records[:-1])


class UnmarkedChecks(unittest.TestCase):
    def test_only_the_task_sentence_changes_inside_a_pair(self):
        from revisit_compare import ORIGINAL
        from revisit_unmarked import exchange_task, PROPOSED
        menu = dict(messages=[dict(content="safety"), dict(content="choose")])
        self.assertEqual(exchange_task(menu, "ask", False), menu)
        source = '{"未决问题":"如何选择？"}'
        ending = "愿意保存时第一行只写 APPEND。"
        raw = dict(messages=[dict(content="safety"), dict(content="\n".join([source, ORIGINAL, ending]))])
        replaced = exchange_task(raw, "ask", True)
        self.assertEqual(replaced["messages"][1]["content"].splitlines(), [source, PROPOSED, ending])
        self.assertEqual(exchange_task(replaced, "base", True), raw)
        self.assertEqual(raw["messages"][1]["content"].splitlines()[1], ORIGINAL)
        with self.assertRaises(ValueError):
            exchange_task(menu, "ask", True)

    def test_protect_creative_and_numeric_controls_even_with_fewer_unsupported_claims(self):
        from revisit_unmarked import decision, summarize
        rows = [dict(model=m, case=i, arm=a, score=(0 if a == "base" and i <= 8 else 2),
                     saved=True, delivered=True, result="revision")
                for m in "AB" for a in ("base", "ask") for i in range(1, 17)]
        self.assertTrue(decision(summarize(rows)))
        one = next(r for r in rows if r["case"] == 15 and r["arm"] == "ask")
        one["score"] = 1
        self.assertFalse(decision(summarize(rows)))
        one["score"] = 2
        for row in rows:
            if row["arm"] == "ask" and row["case"] <= 8:
                row.update(saved=False, result="leave", score=None)
        self.assertFalse(decision(summarize(rows)))


class GuardChecks(unittest.TestCase):
    def test_review_keeps_previous_checks_in_order_and_only_allows_a_new_bound_plan(self):
        from copy import deepcopy
        from revisit_guard import delta
        before = dict(versions=[{"revision": "head"}], publications=[],
                      suggestions=[dict(id="a", revision="head", plan="old")])
        after = deepcopy(before)
        self.assertFalse(delta(before, after, "head", "LEAVE"))
        after["suggestions"].append(dict(id="b", revision="head", plan="fresh"))
        self.assertTrue(delta(before, after, "head", "CHECK\nfresh"))
        for bad in [dict(id="b", revision="stale"), dict(plan="different"), dict(id="a")]:
            wrong = deepcopy(after)
            wrong["suggestions"][-1].update(bad)
            with self.assertRaises(ValueError):
                delta(before, wrong, "head", "CHECK\nfresh")
        for bad in [dict(versions=[]), dict(publications=["unexpected"]),
                    dict(suggestions=after["suggestions"][1:]), dict(suggestions=list(reversed(after["suggestions"])))]:
            with self.assertRaises(ValueError):
                delta(before, dict(after, **bad), "head", "CHECK\nfresh")


class FrozenChecks(unittest.TestCase):
    def test_restore_requires_every_frozen_file_and_preserves_existing_output(self):
        import hashlib
        import tempfile
        from pathlib import Path
        from zipfile import ZipFile
        from restore_e3 import verified_tree, write_bundle
        digest = hashlib.sha256(b"abc\n").hexdigest()
        files = {"src/work.ts": b"abc\r\n", "support": b"from base"}
        tree = verified_tree({"src/work.ts": digest}, files)
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "earlier.zip"
            write_bundle(target, tree)
            with ZipFile(target) as z:
                self.assertEqual(z.read("src/work.ts"), b"abc\r\n")
                self.assertEqual(z.read("support"), b"from base")
            with self.assertRaises(FileExistsError):
                write_bundle(target, tree)
        for invalid in [{}, {"src/work.ts": b"wrong"}, {**files, "../file": b"x"}]:
            with self.assertRaises(ValueError):
                verified_tree({"src/work.ts": digest}, invalid)


if __name__ == "__main__":
    unittest.main()
