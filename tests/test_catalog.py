import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DATA = json.loads((ROOT / "frontend" / "game-data.json").read_text(encoding="utf-8"))


def test_four_quest_branches_with_seven_questions_each():
    assert len(DATA["quests"]) == 4
    for quest in DATA["quests"]:
        assert len(quest["questions"]) == 7
        assert len({question["id"] for question in quest["questions"]}) == 7


def test_all_answers_have_four_options_and_valid_correct_index():
    for quest in DATA["quests"]:
        for question in quest["questions"]:
            assert len(question["options"]) == 4
            assert 0 <= question["correct"] < 4
            assert question["explanation"].strip()


def test_knowledge_base_has_at_least_fifteen_cards():
    assert len(DATA["facts"]) >= 15
    assert len({fact["id"] for fact in DATA["facts"]}) == len(DATA["facts"])


def test_scam_deck_contains_safe_and_scam_examples():
    verdicts = {card["verdict"] for card in DATA["scam_cards"]}
    assert verdicts == {"safe", "scam"}
    assert len(DATA["scam_cards"]) >= 8


def test_budget_events_are_positive_and_have_descriptions():
    assert len(DATA["budget_events"]) >= 4
    for event in DATA["budget_events"]:
        assert event["cost"] > 0
        assert event["text"].strip()
