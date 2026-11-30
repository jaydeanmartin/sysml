"""How evaluated values are turned into JSON for the external analyses."""

import os

os.environ.setdefault("SEED_DEMO", "false")
from app import main  # noqa: E402


def test_sequences_stay_lists():
    assert main._value("[0.15,0.25]") == [0.15, 0.25]
    assert main._value('"NACA 4412"') == "NACA 4412"


def test_a_behavior_parameter_is_one_number():
    # the interpreter prints `in :>> descentRate = 1.4` as a sequence of one
    assert main._value("[1.4]") == [1.4]
    assert main._scalar("[1.4]") == 1.4
    assert main._scalar("[3]") == 3
    assert main._scalar("20.0") == 20.0
    assert main._scalar("false") is False
    assert main._scalar("[0.15,0.25]") == [0.15, 0.25]  # a real sequence is kept


def test_a_control_test_step_from_a_behavior_parameter_is_one_number():
    # `attribute step : Real default = drone.cruise.speed;` evaluates to the cruise profile's `in` speed
    assert main._scalar("[12]") == 12
    assert main._scalar("-2.0") == -2.0
    assert main._scalar('"climbRate"') == "climbRate"
