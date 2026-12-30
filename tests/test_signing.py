"""Signed statements (PLAN.md step 8.2): the half that needs no browser.

A sign-off or an override that carries a signature is only worth more than a
typed name if the check behind it is right, and if nothing that is not a
signed statement can pass for one. So what is held here is the signature
check itself, against the standard's own test signatures, against a library
that makes real keys (cryptography, test-only, as segno is for the QR
encoder), and against statements a browser signed with Web Crypto
(tests/webapp/fixtures/signing_webcrypto.json, written by
tests/webapp/signing.mjs); and the readers, which read nothing the toolkit
did not write. The browser's port is held to the same by the parity suite
(tests/webapp/reference/signing.py).

A check like this one has lines no ordinary signature reaches, and a reader
has rules no file the toolkit writes ever tries. Both are held by cases made
to reach them: signatures built backwards (fixtures/signing_special.json,
which tests/webapp/make_signing_cases.py writes and explains) and Project
Wycheproof's set for this curve (fixtures/wycheproof/). Each was seen to
fail with the line it is for taken out.

Every name here is made up.
"""

import io
import json
import random
import subprocess
import sys
from pathlib import Path

import pytest

from groundwater import signing as S

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "webapp" / "fixtures"
FIXTURE = json.loads((FIXTURES / "signing_webcrypto.json").read_text(encoding="utf-8"))
SPECIAL = json.loads((FIXTURES / "signing_special.json").read_text(encoding="utf-8"))
WYCHEPROOF = json.loads((FIXTURES / "wycheproof" / "ecdsa_secp256r1_sha256_p1363_test.json")
                        .read_text(encoding="utf-8"))

# RFC 6979, appendix A.2.5: P-256 with SHA-256
KEY = ("0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6"
       "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299")
SAMPLE = ("efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716"
          "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8")
TEST = ("f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d38367"
        "019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083")
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
# the point the curve's group is made from: a key like any other
GENERATOR = ("046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"
             "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5")


# ------------------------------------------------------------------ the check


def test_the_standards_own_signatures_are_accepted_and_nothing_near_them():
    assert S.verify_p256(KEY, b"sample", SAMPLE)
    assert S.verify_p256(KEY, b"test", TEST)
    assert not S.verify_p256(KEY, b"sample", TEST)
    assert not S.verify_p256(KEY, b"Sample", SAMPLE)
    assert not S.verify_p256(KEY, b"", SAMPLE)
    # any one digit of the signature, or of the key
    for at in (0, 31, 63, 64, 100, 127):
        other = SAMPLE[:at] + ("0" if SAMPLE[at] != "0" else "1") + SAMPLE[at + 1:]
        assert not S.verify_p256(KEY, b"sample", other), at
    for at in (2, 40, 65, 66, 129):
        other = KEY[:at] + ("0" if KEY[at] != "0" else "1") + KEY[at + 1:]
        assert not S.verify_p256(other, b"sample", SAMPLE), at


def test_what_is_not_a_key_or_not_a_signature_is_refused_not_raised():
    zero, order = "0" * 64, f"{N:064x}"
    for signature in (zero + SAMPLE[64:], SAMPLE[:64] + zero, order + SAMPLE[64:],
                      SAMPLE[:64] + order, "f" * 128, SAMPLE.upper(), SAMPLE[:-2], SAMPLE + "00",
                      "", None, 12, b"bytes"):
        assert S.verify_p256(KEY, b"sample", signature) is False, signature
    # a point that is not on the curve is not a key, whatever signature it is
    # given: without the check one can be chosen to pass
    off_curve = "04" + KEY[2:66] + f"{int(KEY[66:], 16) ^ 1:064x}"
    for key in (off_curve, "04" + "0" * 128, "04" + "f" * 128, "02" + KEY[2:66],
                "03" + KEY[2:], KEY.upper(), KEY[:-2], "", None, 7):
        assert S.verify_p256(key, b"sample", SAMPLE) is False, key
    assert S.verify_p256(KEY, "sample", SAMPLE) is False     # text is not bytes


def test_a_key_is_a_point_of_the_curve_wherever_one_is_taken():
    assert S.is_key(KEY)
    off_curve = "04" + KEY[2:66] + f"{int(KEY[66:], 16) ^ 1:064x}"
    past_the_field = "04" + f"{P:064x}" + KEY[66:]
    for not_one in (off_curve, past_the_field, "04" + "0" * 128, "04" + f"{1:064x}" + "0" * 64,
                    KEY.upper(), KEY[:-2], "02" + KEY[2:66], "", None, 7, b"04"):
        assert not S.is_key(not_one), not_one
        # and so it has no identifier, signs no file and is on no list
        assert S.key_id(not_one) == ""
        with pytest.raises(ValueError):
            S.signed_text({"says": "x"}, not_one, SAMPLE)
        with pytest.raises(ValueError):
            S.members_text(member(key=not_one))
    # a coordinate with the size of the field added is the same point to the
    # arithmetic, and is not a key: one key has one spelling, and one identifier
    small, added = SPECIAL["keys"]
    assert (small["name"], added["name"]) == ("small_x", "x_plus_the_field")
    assert S.is_key(small["key"]) and len(S.key_id(small["key"])) == 64
    assert int(added["key"][2:66], 16) == int(small["key"][2:66], 16) + P
    assert added["key"][66:] == small["key"][66:]
    assert not S.is_key(added["key"]) and S.key_id(added["key"]) == ""


def test_signatures_built_to_reach_each_line_of_the_check():
    cases = {case["name"]: case for case in SPECIAL["cases"]}
    assert list(cases) == [
        "not_on_the_curve", "x_past_the_order", "x_past_the_order_unreduced", "small_s",
        "s_plus_the_order", "small_r", "r_plus_the_order", "the_same_point_twice",
        "the_sum_is_nothing", "small_y", "y_plus_the_field"]
    for name, case in cases.items():
        said = S.verify_p256(case["key"], case["message"].encode("utf-8"), case["signature"])
        assert said is case["holds"], name
    # what each is, so that a file edited by hand cannot pass for it
    assert cases["not_on_the_curve"]["key"] == "04" + f"{1:064x}" + "0" * 64
    r = int(cases["x_past_the_order"]["signature"][:64], 16)
    assert r < P - N and int(cases["x_past_the_order_unreduced"]["signature"][:64], 16) == r + N
    for small, added, part in (("small_s", "s_plus_the_order", slice(64, 128)),
                               ("small_r", "r_plus_the_order", slice(0, 64))):
        assert cases[small]["key"] == cases[added]["key"]
        assert int(cases[added]["signature"][part], 16) == int(
            cases[small]["signature"][part], 16) + N
    assert int(cases["y_plus_the_field"]["key"][66:], 16) == int(
        cases["small_y"]["key"][66:], 16) + P


def test_the_cases_are_what_their_builder_makes_and_what_a_library_says():
    made = subprocess.run([sys.executable, str(REPO / "tests" / "webapp" / "make_signing_cases.py"),
                           "--check"], capture_output=True, text=True, check=False)
    assert made.returncode == 0, made.stderr
    pytest.importorskip("cryptography", reason="the signature oracle is not installed")
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    for case in SPECIAL["cases"]:
        key, signature = case["key"], case["signature"]
        if case["name"] == "y_plus_the_field":
            continue        # the library reduces the coordinate and accepts: see the case
        try:
            public = ec.EllipticCurvePublicNumbers(
                int(key[2:66], 16), int(key[66:], 16), ec.SECP256R1()).public_key()
        except ValueError:
            assert case["name"] == "not_on_the_curve"
            continue
        try:
            public.verify(encode_dss_signature(int(signature[:64], 16), int(signature[64:], 16)),
                          case["message"].encode("utf-8"), ec.ECDSA(hashes.SHA256()))
            theirs = True
        except InvalidSignature:
            theirs = False
        assert theirs is case["holds"], case["name"]


def test_project_wycheproofs_signatures_for_this_curve():
    assert WYCHEPROOF["numberOfTests"] == 262
    seen = {"valid": 0, "invalid": 0}
    for group in WYCHEPROOF["testGroups"]:
        key = group["publicKey"]["uncompressed"]
        for test in group["tests"]:
            said = S.verify_p256(key, bytes.fromhex(test["msg"]), test["sig"])
            assert said is (test["result"] == "valid"), (test["tcId"], test["comment"])
            seen[test["result"]] += 1
    assert seen == {"valid": 173, "invalid": 89}


def test_a_key_is_known_by_the_hash_of_its_point_and_read_out_in_five_groups():
    import hashlib

    identifier = S.key_id(KEY)
    assert identifier == hashlib.sha256(bytes.fromhex(KEY)).hexdigest()
    assert S.key_code(identifier) == "-".join(
        identifier[i:i + 4].upper() for i in range(0, 20, 4))
    assert len(S.key_code(identifier)) == 24
    for wrong in (KEY.upper(), KEY[:-2], "", None, 7):
        assert S.key_id(wrong) == ""
    for wrong in (identifier.upper(), identifier[:-1], "", None):
        assert S.key_code(wrong) == ""


def _oracle():
    crypto = pytest.importorskip("cryptography", reason="the signature oracle is not installed")
    assert crypto
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    def make():
        private = ec.generate_private_key(ec.SECP256R1())
        numbers = private.public_key().public_numbers()
        return private, f"04{numbers.x:064x}{numbers.y:064x}"

    def sign(private, message: bytes) -> str:
        r, s = decode_dss_signature(private.sign(message, ec.ECDSA(hashes.SHA256())))
        return f"{r:064x}{s:064x}"

    return make, sign


def test_signatures_made_by_an_independent_library_are_accepted_and_no_others():
    import os

    make, sign = _oracle()
    for length in (0, 1, 31, 32, 33, 55, 56, 64, 119, 120, 500, 4096):
        private, key = make()
        _, stranger = make()
        message = os.urandom(length)
        signature = sign(private, message)
        assert S.verify_p256(key, message, signature), length
        assert not S.verify_p256(key, message + b"\x00", signature)
        assert not S.verify_p256(stranger, message, signature)
        # the other s of the same signature is also one, as the standard has
        # it: the check takes it and says so the same in both engines
        other = signature[:64] + f"{N - int(signature[64:], 16):064x}"
        assert S.verify_p256(key, message, other)


# ------------------------------------------------------------ a statement's text


STATEMENT = {"says": "sign-off", "stage": "design", "value": "0.39 m³/h", "count": 3,
             "figures": {"yield": "0.39 m³/h", "depth": "62 m"}, "sheets": ["ab", "cd"]}


def test_a_statement_is_written_one_way_and_read_back_only_as_written():
    text = S.statement_text(STATEMENT)
    assert text == json.dumps(STATEMENT, indent=2, ensure_ascii=False) + "\n"
    assert text.startswith('{\n  "says": "sign-off",\n') and "m³/h" in text
    assert S.read_statement(text) == STATEMENT
    # the order of its parts is part of what is signed
    assert list(S.read_statement(text)) == list(STATEMENT)
    for other in (text.rstrip("\n"), text + "\n", " " + text, text.replace("\n", "\r\n"),
                  json.dumps(STATEMENT) + "\n", json.dumps(STATEMENT, indent=4) + "\n",
                  json.dumps(STATEMENT, indent=2) + "\n", "﻿" + text):
        assert S.read_statement(other) is None, other[:40]


@pytest.mark.parametrize("value", [
    {"says": ""}, {"stage": "design", "says": "x"}, {"says": "x", "Stage": "y"},
    {"says": "x", "1st": "y"}, {"says": "x", "_x": "y"}, {"says": "x", "a" * 41: "y"},
    {"says": "x", "n": 1000000000}, {"says": "x", "n": -1}, {"says": "x", "n": 1.5},
    {"says": "x", "n": True}, {"says": "x", "n": None}, {"says": "x", "t": " leading"},
    {"says": "x", "t": "trailing "}, {"says": "x", "t": "a\x01b"}, {"says": "x", "t": "\ud800"},
    {"says": "x", "l": ["a", 1]}, {"says": "x", "l": [["a"]]}, {"says": "x", "d": {"a": 1}},
    {"says": "x", "d": {"A": "b"}}, {"says": "x", "d": {"a": {"b": "c"}}}, {"says": 1},
    {}, [], "says", None, 7,
    # the signer's clock is a day and a time of day, and nothing else
    {"says": "x", "at": "2026-11-21"}, {"says": "x", "at": "2026-11-21 9:30"},
    {"says": "x", "at": "2026-11-21 24:00"}, {"says": "x", "at": "2026-11-21 09:60"},
    {"says": "x", "at": "2026-02-30 09:30"}, {"says": "x", "at": "2026-11-21T09:30"},
    {"says": "x", "at": "2026-11-21 09:30:00"}, {"says": "x", "at": "2026-11-21 09:30\nlisted"},
    {"says": "x", "at": "٢٠٢٦-١١-٢١ ٠٩:٣٠"}, {"says": "x", "at": ""},
    {"says": "x", "at": 202611210930}, {"says": "x", "at": ["2026-11-21 09:30"]},
])
def test_what_is_not_a_statement_is_not_written(value):
    assert S.clean_statement(value) is None
    with pytest.raises(ValueError):
        S.statement_text(value)
    with pytest.raises(ValueError):
        S.signed_text(value, KEY, SAMPLE)


def test_the_time_in_a_statement_is_a_day_and_a_time_of_day():
    for at in ("2026-11-21 09:30", "2024-02-29 00:00", "0001-01-01 23:59"):
        statement = {"says": "x", "at": at}
        assert S.read_statement(S.statement_text(statement)) == statement


def test_a_value_of_a_kind_of_its_own_is_not_a_statement():
    # what JSON gives is text, whole numbers, lists and named values, each of
    # exactly that kind: a kind made from one can be written otherwise than
    # it was checked
    class Text(str):
        pass

    class Named(dict):
        pass

    class Listed(list):
        pass

    class Whole(int):
        pass

    for value in ({"says": Text("x")}, Named(says="x"), {"says": "x", "l": Listed(["a"])},
                  {"says": "x", "n": Whole(3)}, {"says": "x", "d": Named(a="b")},
                  {"says": "x", "l": [Text("a")]}, {Text("says"): "x"}):
        assert S.clean_statement(value) is None
        with pytest.raises(ValueError):
            S.statement_text(value)


def _made_up(rng: random.Random):
    """A value that is a statement more often than not: every kind a caller
    might hand over, with a wrong one now and then."""
    good = ["", "x", "sign-off", "0.39 m³/h", "a\nb", "ɛɔ \U0001f4a7", "a" * 50, "2026-11-21"]
    bad = [" a", "a ", "\x01", 1.5, True, None, -1, 1000000000, ["a"], {"a": "b"}]

    def text():
        return rng.choice(bad if rng.random() < 0.03 else good)

    def value(name):
        if name == "at":
            return rng.choice(["2026-11-21 09:30", "2024-02-29 23:59"] if rng.random() < 0.9
                              else ["2026-11-21", "soon", 7])
        roll = rng.random()
        if roll < 0.5:
            return text()
        if roll < 0.65:
            return rng.choice([0, 3, 999999999])
        if roll < 0.85:
            return [text() for _ in range(rng.randrange(4))]
        return {rng.choice(["depth", "yield", "price", "A" if rng.random() < 0.05 else "margin"]):
                text() for _ in range(rng.randrange(3))}

    names = rng.sample(["at", "key", "stage", "n", "figures", "sheets", "reason",
                        *(["Stage", "_x", "a-b", ""] if rng.random() < 0.05 else [])],
                       rng.randrange(0, 6))
    out = {"says": "sign-off" if rng.random() < 0.97 else rng.choice(["", 1, None])}
    out.update((name, value(name)) for name in names)
    if rng.random() < 0.03:                  # says, and not first
        out = {**{name: out[name] for name in names}, "says": out["says"]}
    return out


def test_whatever_is_written_is_read_back_and_nothing_else_is_written():
    rng = random.Random(82)
    written = 0
    for _ in range(4000):
        value = _made_up(rng)
        if S.clean_statement(value) is None:
            with pytest.raises(ValueError):
                S.statement_text(value)
            continue
        text = S.statement_text(value)
        assert S.read_statement(text) == value and list(S.read_statement(text)) == list(value)
        # and the file it is signed in is read too, whatever is in it
        signed = S.signed_text(value, KEY, SAMPLE)
        assert S.read_signed(signed) == {"statement": value, "key": KEY, "signature": SAMPLE}
        written += 1
    assert 1500 < written < 3500, written


@pytest.mark.parametrize("number", ["3.0", "3e0", "-0", "03", "1000000000", "9007199254740993",
                                    "1" + "0" * 400, "NaN", "Infinity", "true", "null"])
def test_a_number_that_is_not_a_whole_one_in_range_is_not_read(number):
    # decimal numbers are where the two engines' writers differ, and past
    # 2**53 the browser's are no longer exact: neither is in a statement
    assert S.read_statement('{\n  "says": "x",\n  "n": 3\n}\n') == {"says": "x", "n": 3}
    assert S.read_statement('{\n  "says": "x",\n  "n": ' + number + "\n}\n") is None


def _padded(letter: str, count: int) -> str:
    """A statement's text with a pad of ``count`` letters, made by hand and
    not by the writer, which refuses the long ones."""
    return '{\n  "says": "x",\n  "pad": "' + letter * count + '"\n}\n'


def test_a_text_far_past_what_the_toolkit_writes_is_not_read_and_not_written():
    assert S.MAX_STATEMENT_BYTES == 100_000 and S.MAX_BYTES == 200_000
    bare = len(_padded("a", 0))
    most = S.MAX_STATEMENT_BYTES - bare
    for letter, count, fits in (("a", most, True), ("a", most + 1, False),
                                # counted in bytes, so that the same text is
                                # the same length in both engines
                                ("ɛ", most // 2, True), ("ɛ", most // 2 + 1, False),
                                ("\U0001f4a7", most // 4, True), ("\U0001f4a7", most // 4 + 1, False)):
        text = _padded(letter, count)
        assert (S.read_statement(text) is not None) is fits, (letter, count)
        # the writer refuses exactly what the reader would
        statement = {"says": "x", "pad": letter * count}
        if fits:
            assert S.statement_text(statement) == text
        else:
            with pytest.raises(ValueError, match="too long"):
                S.statement_text(statement)
            with pytest.raises(ValueError, match="too long"):
                S.signed_text(statement, KEY, SAMPLE)
    assert S.read_statement("[" * 100_000) is None
    assert S.read_statement(None) is None and S.read_statement(b"{}") is None


def test_whatever_is_a_statement_can_be_signed_and_its_file_read():
    # the file sets each line of the statement in by two more spaces, so the
    # statements that grow most are the ones with the most lines: a list of
    # blanks, eight bytes to a line. The longest of them still makes a file
    # under the longest that is read.
    count = (S.MAX_STATEMENT_BYTES - len(S.statement_text({"says": "x", "l": [""]}))) // 8 + 1
    longest = {"says": "x", "l": [""] * count}
    assert S.MAX_STATEMENT_BYTES - 8 < len(S.statement_text(longest)) <= S.MAX_STATEMENT_BYTES
    with pytest.raises(ValueError):
        S.statement_text({"says": "x", "l": [""] * (count + 1)})
    signed = S.signed_text(longest, KEY, SAMPLE)
    assert 120_000 < len(signed.encode("utf-8")) < 126_000 < S.MAX_BYTES
    assert S.read_signed(signed)["statement"] == longest


def test_a_members_file_too_long_to_be_read_is_not_written():
    def listed(count):
        value = members()
        value["members"] = [
            {"name": f"Member {n}", "role": "", "key": key, "valid_from": "", "valid_to": "",
             "withdrawn": ""} for n, key in enumerate(_keys(count))]
        return value

    text = S.members_text(listed(500))
    assert len(text) < S.MAX_BYTES and len(S.read_members(text)["members"]) == 500
    with pytest.raises(ValueError, match="too long"):
        S.members_text(listed(800))
    # and one made by hand past the longest read is not read
    padded = S.members_text(members()).replace("Example Water Programme", "a" * S.MAX_BYTES)
    assert S.read_members(padded) is None and S.members_code(padded) == ""
    wide = S.members_text(members()).replace("Example Water Programme", "ɛ" * (S.MAX_BYTES // 2))
    assert len(wide) < S.MAX_BYTES and S.read_members(wide) is None


def _keys(count: int) -> list[str]:
    """That many keys, each a point of the curve: the generator added to
    itself over and over (the test's own arithmetic, not the package's)."""
    b = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
    gx, gy = int(GENERATOR[2:66], 16), int(GENERATOR[66:], 16)
    out, x, y = [], gx, gy
    for _ in range(count):
        out.append(f"04{x:064x}{y:064x}")
        assert (y * y - (x * x * x - 3 * x + b)) % P == 0
        if (x, y) == (gx, gy):
            slope = (3 * x * x - 3) * pow(2 * y, -1, P) % P
        else:
            slope = (gy - y) * pow(gx - x, -1, P) % P
        nx = (slope * slope - x - gx) % P
        x, y = nx, (slope * (x - nx) - y) % P
    return out


# -------------------------------------------------------------- signed statements


def test_statements_signed_by_web_crypto_in_a_browser_hold():
    assert len(FIXTURE["signed"]) == 3
    for text, expect in zip(FIXTURE["signed"], FIXTURE["expect"], strict=True):
        alone = S.check_signed(text)
        assert alone["verdict"] == "holds" and alone["standing"] == "not_checked"
        assert alone["statement"]["key"] == alone["key"] and len(alone["code"]) == 24
        placed = S.check_signed(text, FIXTURE["members"])
        assert (placed["verdict"], placed["standing"]) == (expect["verdict"], expect["standing"])
        assert placed["member"]["name"] == expect["name"] == placed["statement"]["name"]
        assert placed["file_code"] == S.members_code(FIXTURE["members"])


def test_a_statement_changed_after_it_was_signed_does_not_hold():
    for text in FIXTURE["signed"]:
        held = json.loads(text)
        for changed in (text.replace("EX-01", "EX-02"),
                        text.replace("P-7Q2M", "P-7Q2N"),
                        text.replace("Example Village", "Another Village")):
            assert changed != text
            said = S.check_signed(changed, FIXTURE["members"])
            assert said["verdict"] == "does_not_hold", changed[:60]
            # and the signer of something that does not hold is not looked up
            assert said["standing"] == "not_checked" and said["member"] is None
        signature = held["signature"]
        flipped = signature[:-1] + ("0" if signature[-1] != "0" else "1")
        assert S.check_signed(text.replace(signature, flipped))["verdict"] == "does_not_hold"


def test_a_statement_is_bound_to_the_key_it_names():
    first, second = (json.loads(text) for text in FIXTURE["signed"][:2])
    # another person's key put beside a good statement and its signature
    swapped = S.signed_text(first["statement"], second["key"], first["signature"])
    assert S.check_signed(swapped)["verdict"] == "does_not_hold"
    # a statement naming somebody else's key, under a signature that is good
    # for its text: the key it names did not sign it
    assert S.check_signed(FIXTURE["misnamed"])["verdict"] == "does_not_hold"
    assert S.read_signed(FIXTURE["misnamed"]) is not None
    # a statement that names no key at all, well signed, is not relied on
    make, sign = _oracle()
    private, key = make()
    nameless = {"says": "sign-off", "stage": "design"}
    signed = S.signed_text(nameless, key, sign(private, S.statement_text(nameless).encode()))
    assert S.check_signed(signed)["verdict"] == "does_not_hold"
    named = {**nameless, "key": S.key_id(key)}
    signed = S.signed_text(named, key, sign(private, S.statement_text(named).encode()))
    assert S.check_signed(signed)["verdict"] == "holds"


def test_only_the_file_the_toolkit_writes_is_read_as_a_signed_statement():
    text = FIXTURE["signed"][0]
    held = json.loads(text)
    assert S.read_signed(text) == {"statement": held["statement"], "key": held["key"],
                                   "signature": held["signature"]}
    assert S.signed_text(held["statement"], held["key"], held["signature"]) == text
    reordered = {"version": 1, "format": held["format"], "statement": held["statement"],
                 "key": held["key"], "signature": held["signature"]}
    for other in (text.replace('"version": 1', '"version": 2'),
                  text.replace('"version": 1', '"version": true'),
                  # 1.0 is 1 to one engine's reader and not to the other's
                  text.replace('"version": 1', '"version": 1.0'),
                  text.replace('"version": 1', '"version": 1e0'),
                  text.replace('"version": 1', '"version": "1"'),
                  text.replace("signed statement", "statement"),
                  json.dumps(reordered, indent=2, ensure_ascii=False) + "\n",
                  json.dumps({**held, "note": "extra"}, indent=2, ensure_ascii=False) + "\n",
                  text.replace(held["signature"], held["signature"].upper()),
                  text.replace(held["key"], held["key"][:-2]),
                  text.rstrip("\n"), S.statement_text(held["statement"]), "", None, 7):
        assert S.read_signed(other) is None
        said = S.check_signed(other, FIXTURE["members"])
        assert said["verdict"] == "not_a_statement" and said["statement"] is None
        not_one = ("This is not a signed statement as the toolkit writes one. Nothing in it is "
                   "taken as said.")
        assert said["lines"] == [not_one]
    for statement, key, signature in ((None, held["key"], held["signature"]),
                                      (held["statement"], "04", held["signature"]),
                                      (held["statement"], held["key"], "ab")):
        with pytest.raises(ValueError):
            S.signed_text(statement, key, signature)


def test_a_file_a_program_passed_on_is_not_read_and_the_checker_is_told_why():
    text, listed = FIXTURE["signed"][0], FIXTURE["members"]
    passed_on = ("The file differs from one the toolkit wrote only in its line endings or in a "
                 "mark at its start, which a program that opened or sent it may have changed. "
                 "Ask for the file itself again.")
    for changed in (text.replace("\n", "\r\n"), text.replace("\n", "\r"), "\ufeff" + text,
                    "\ufeff" + text.replace("\n", "\r\n")):
        said = S.check_signed(changed, listed)
        # it is not read, whatever its signature would have said
        assert said["verdict"] == "not_a_statement" and said["statement"] is None
        assert said["lines"][1:] == [passed_on] and len(said["lines"]) == 2
    # the members' file likewise: the signature holds, and nobody is placed
    for changed in (listed.replace("\n", "\r\n"), "\ufeff" + listed):
        said = S.check_signed(text, changed)
        assert (said["verdict"], said["standing"], said["member"]) == ("holds", "not_checked", None)
        assert said["lines"][-2].startswith("The members' file given is not written as")
        assert said["lines"][-1] == passed_on and said["file_code"] == ""
    # a file that differs in anything else is given no such reason
    for other in (text + "\n", " " + text, text.replace("\n", "\n\r"), text.replace("\n", "\r\n\n")):
        said = S.check_signed(other, listed)
        assert said["verdict"] == "not_a_statement" and passed_on not in said["lines"]
    assert passed_on not in S.check_signed(text, listed + " ")["lines"]
    # and the reason is for not reading the file, and says nothing of its
    # signature: a changed statement gets it too, and is still not read
    spoiled = S.check_signed(text.replace("EX-01", "EX-02").replace("\n", "\r\n"), listed)
    assert spoiled["verdict"] == "not_a_statement" and spoiled["lines"][1:] == [passed_on]


def test_a_signer_with_a_key_good_for_some_days_is_placed_by_the_day_the_statement_gives():
    make, sign = _oracle()
    private, key = make()

    def signed(at):
        statement = {"says": "sign-off", "stage": "design", "name": "A. Example"}
        if at is not None:
            statement["at"] = at
        statement["key"] = S.key_id(key)
        return S.signed_text(statement, key, sign(private, S.statement_text(statement).encode()))

    listed = S.members_text(member(key=key))          # good for the year 2026
    for at, standing in (("2026-01-01 00:00", "listed"), ("2026-06-15 10:00", "listed"),
                         ("2026-12-31 23:59", "listed"), ("2025-12-31 23:59", "out_of_dates"),
                         ("2027-01-01 00:00", "out_of_dates"), (None, "out_of_dates")):
        said = S.check_signed(signed(at), listed)
        assert (said["verdict"], said["standing"]) == ("holds", standing), at
        assert said["member"]["name"] == "A. Example"
        last = said["lines"][-1]
        if standing == "listed":
            assert last.endswith("as A. Example, hydrogeologist.")
        else:
            assert last.endswith("for certain days only, and the statement gives no date within them.")
    # a key with no days is good on any, and with none given
    undated = S.members_text(member(key=key, valid_from="", valid_to=""))
    for at in ("1999-01-01 00:00", None):
        assert S.check_signed(signed(at), undated)["standing"] == "listed"
    # withdrawn, whatever day the statement gives
    gone = S.members_text(member(key=key, withdrawn="2026-12-01"))
    assert S.check_signed(signed("2026-06-15 10:00"), gone)["standing"] == "withdrawn"


# ------------------------------------------------------------ the members' file


def members(**change) -> dict:
    out = {"format": S.MEMBERS_FORMAT, "version": 1, "organisation": "Example Water Programme",
           "issued_on": "2026-11-21",
           "members": [{"name": "A. Example", "role": "hydrogeologist", "key": KEY,
                        "valid_from": "2026-01-01", "valid_to": "2026-12-31", "withdrawn": ""}]}
    out.update(change)
    return out


def member(**change) -> dict:
    out = members()
    out["members"][0].update(change)
    return out


def test_a_members_file_is_read_only_as_written_and_names_its_organisation():
    text = S.members_text(members())
    assert S.read_members(text) == members()
    code = S.members_code(text)
    # ten groups of four: 160 bits, where a key's code is 80
    import hashlib

    digest = hashlib.sha256(text.encode("utf-8")).hexdigest().upper()
    assert code == "-".join(digest[i:i + 4] for i in range(0, 40, 4)) and len(code) == 49
    # another organisation's name on the same list is another file
    other = text.replace("Example Water Programme", "Another Programme")
    assert S.read_members(other) is not None and S.members_code(other) != code
    assert S.read_members(text.rstrip("\n")) is None and S.members_code(text.rstrip("\n")) == ""
    assert S.read_members(json.dumps(members()) + "\n") is None
    # 1.0 is 1 to one engine's reader and not to the other's: neither reads it
    for version in ("1.0", "1e0", "true", '"1"', "2"):
        other = text.replace('"version": 1', '"version": ' + version)
        assert other != text and S.read_members(other) is None and S.members_code(other) == ""
        assert S.check_signed(FIXTURE["signed"][0], other)["standing"] == "not_checked"


@pytest.mark.parametrize("value", [
    members(organisation=""), members(organisation=" Example"), members(issued_on=""),
    members(issued_on="21/11/2026"), members(issued_on="2026-02-30"),
    members(issued_on=" 2026-11-21"), members(version=2), members(version=True),
    members(version=1.0), members(format="members"), members(members={"a": 1}),
    members(members=[None]), members(members=({"name": "A"},)),
    # a name the check quotes is one line, with nothing in it that turns a line round
    members(organisation="Example\nThe key is listed"), member(name="A. Example\nlisted"),
    member(role="hydrogeologist\r"), member(name="A.\tExample"), member(name="A.\u2028Example"),
    member(role="\u202egnikcehc"), member(name="A.\u0085Example"), member(name="A\u2066B"),
    # a key is a point of the curve
    member(key="04" + KEY[2:66] + f"{int(KEY[66:], 16) ^ 1:064x}"),
    member(key="04" + "0" * 128),
    member(valid_from="2026-13-01"), member(valid_to="tomorrow"), member(withdrawn="yes"),
    member(withdrawn=True), member(withdrawn=None), member(name=""), member(name=" A"),
    member(role=7), member(key=KEY.upper()), member(key=KEY[:-2]), member(note="extra"),
    {**members(), "note": "extra"}, [], None,
])
def test_a_members_file_with_a_fault_is_refused_whole(value):
    # a date that is not one is not read as "no date", and a withdrawal that
    # cannot be read is not read as "not withdrawn": the file is not read
    with pytest.raises(ValueError):
        S.members_text(value)
    assert S.signer_standing(value, S.key_id(KEY), "2026-06-01")["standing"] == "not_checked"


def test_one_key_is_one_member():
    twice = members()
    twice["members"].append({**twice["members"][0], "name": "B. Sample"})
    with pytest.raises(ValueError):
        S.members_text(twice)


def test_where_a_signer_stands():
    identifier = S.key_id(KEY)

    def standing(value, day):
        return S.signer_standing(value, identifier, day)["standing"]

    assert [standing(members(), day) for day in
            ("2026-01-01", "2026-06-01", "2026-12-31")] == ["listed"] * 3
    # dated outside the days the key is valid for, or not dated at all
    assert [standing(members(), day) for day in
            ("2025-12-31", "2027-01-01", "", "June", None, 20260601)] == ["out_of_dates"] * 6
    # no days, no question of dates
    undated = member(valid_from="", valid_to="")
    assert standing(undated, "") == "listed" and standing(undated, "1999-01-01") == "listed"
    assert standing(member(valid_to=""), "2031-01-01") == "listed"
    assert standing(member(valid_from=""), "1999-01-01") == "listed"
    # a key with a last day and no first: a statement with no date is still
    # not within its days
    assert standing(member(valid_from=""), "") == "out_of_dates"
    assert standing(member(valid_to=""), "") == "out_of_dates"
    # withdrawn, whatever day the statement gives: the day is the signer's clock
    for day in ("2026-06-01", "2020-01-01", ""):
        assert standing(member(withdrawn="2026-12-01"), day) == "withdrawn"
    assert S.signer_standing(members(), "0" * 64, "2026-06-01") == {
        "standing": "not_listed", "member": None}
    assert S.signer_standing(None, identifier, "2026-06-01")["standing"] == "not_checked"
    assert S.signer_standing(members(), identifier, "2026-06-01")["member"]["name"] == "A. Example"
    # a key is looked up by its whole identifier, never by its code
    assert S.signer_standing(members(), S.key_code(identifier), "2026-06-01")["standing"] == \
        "not_listed"


def test_the_words_a_checker_is_given_say_what_was_found_and_no_more():
    listed, withdrawn, dated = (S.check_signed(text, FIXTURE["members"])
                                for text in FIXTURE["signed"])
    file_code = S.members_code(FIXTURE["members"])
    file = f"(Example Water Programme, file code {file_code})"
    claim = ("The time in it, 2026-11-21 09:30, is the clock of the signer's own device. It is a "
             "claim, not a proof.")
    assert listed["lines"] == [
        f"The signature holds. This statement was signed with the key {listed['code']}.",
        claim,
        f"The key is listed in the members' file you gave {file} as A. Example, hydrogeologist.",
    ]
    # what a list says is said to be what the list says
    assert withdrawn["lines"][-1] == (
        f"The members' file you gave {file} lists the key as B. Sample's (no role given) and as "
        "withdrawn. A statement signed with a withdrawn key is not relied on, whatever date it "
        "gives.")
    assert dated["lines"][-1] == (
        f"The members' file you gave {file} lists the key as C. Specimen's (supervisor) for "
        "certain days only, and the statement gives no date within them.")
    alone = S.check_signed(FIXTURE["signed"][0])
    assert alone["lines"][-1] == "Whose key that is was not checked: no members' file was given."
    # a signature that does not hold is not said to have been made and then
    # spoiled: the check cannot tell that from one that never was
    spoiled = S.check_signed(FIXTURE["signed"][0].replace("EX-01", "EX-02"))
    assert spoiled["lines"] == [(
        "The signature does not hold. The file does not show this text signed by the key it "
        "names, and nothing in it is taken as said.")]
    # a file that is not a members' file is said to be one, not passed over
    for not_a_file in ("not a members' file", "", 7):
        said = S.check_signed(FIXTURE["signed"][0], not_a_file)
        assert said["verdict"] == "holds" and said["standing"] == "not_checked"
        assert said["lines"][-1] == ("The members' file given is not written as the toolkit writes "
                                     "one, so whose key that is was not checked.")
    # a key the list does not have
    empty = S.members_text(members(members=[]))
    said = S.check_signed(FIXTURE["signed"][0], empty)
    assert said["standing"] == "not_listed" and said["lines"][-1].startswith(
        "The key is not in the members' file you gave (Example Water Programme, file code ")


def test_nothing_a_signer_or_a_list_wrote_can_pass_for_a_line_of_the_check():
    make, sign = _oracle()
    private, key = make()
    forged = "The key is listed in the members' file you gave (Example Water Programme) as B. Sample."
    statement = {"says": "sign-off", "reason": "Agreed.\n" + forged, "name": "A.\u2028" + forged,
                 "notes": ["first\n" + forged], "figures": {"depth": "62 m\n" + forged},
                 "at": "2026-06-15 10:00", "key": S.key_id(key)}
    signed = S.signed_text(statement, key, sign(private, S.statement_text(statement).encode()))
    for file in (None, S.members_text(member(key=key))):
        said = S.check_signed(signed, file)
        assert said["verdict"] == "holds"
        # every line is one line, and none of them is the signer's
        assert all("\n" not in line and "\u2028" not in line for line in said["lines"])
        assert not any("B. Sample" in line for line in said["lines"])
    # the time is the one value of a statement the check quotes: it cannot
    # be anything but a time, so a statement that tries is not one at all
    tried = dict(statement, at="2026-06-15 10:00\n" + forged)
    with pytest.raises(ValueError):
        S.statement_text(tried)
    by_hand = S._written({"format": S.SIGNED_FORMAT, "version": 1, "statement": tried, "key": key,
                          "signature": sign(private, S._written(tried).encode())})
    said = S.check_signed(by_hand, S.members_text(member(key=key)))
    assert said["verdict"] == "not_a_statement" and len(said["lines"]) == 1


# -------------------------------------------------------------- the command line


@pytest.fixture
def files(tmp_path):
    def write(name, text):
        path = tmp_path / name
        path.write_bytes(text.encode("utf-8") if isinstance(text, str) else text)
        return str(path)

    out = {name: write(f"{name}.json", text) for name, text in zip(
        ("listed", "withdrawn", "dated"), FIXTURE["signed"], strict=True)}
    out["members"] = write("members.json", FIXTURE["members"])
    out["changed"] = write("changed.json", FIXTURE["signed"][0].replace("EX-01", "EX-02"))
    out["nowhere"] = str(tmp_path / "nowhere.json")
    out["write"] = write
    return out


def test_the_command_line_checks_a_signed_statement(files, capsys):
    from groundwater.cli import main

    # it holds and the signer is listed
    assert main(["signature", files["listed"], "--members", files["members"]]) == 0
    said = capsys.readouterr().out
    assert "The signature holds." in said and "as A. Example, hydrogeologist" in said
    # and what was signed is shown as the text that was signed, set in
    shown = said.split("\nWhat was signed:\n")[1].splitlines()
    signed = json.loads(FIXTURE["signed"][0])["statement"]
    assert shown == ["    " + line for line in S.statement_text(signed).rstrip("\n").split("\n")]
    assert '        "yield": "0.39 m³/h"' in shown and '      "value": "US$ 9,500",' in shown
    # a withdrawn key, a changed statement, a file that is not one
    assert main(["signature", files["withdrawn"], "--members", files["members"]]) == 1
    assert "and as withdrawn" in capsys.readouterr().out
    assert main(["signature", files["changed"], "--members", files["members"]]) == 1
    said = capsys.readouterr().out
    assert "does not hold" in said and "What was signed" not in said and "US$" not in said
    assert main(["signature", files["members"]]) == 1
    assert "not a signed statement" in capsys.readouterr().out


def test_the_command_line_ends_with_a_number_that_says_which(files, capsys):
    from groundwater.cli import main

    listed, members_file = files["listed"], files["members"]
    assert main(["signature", listed, "--members", members_file]) == 0
    # it holds, and nobody has said whose key it is: not 0, and not the 2 a
    # command that was written wrongly ends with
    assert main(["signature", listed]) == 3
    assert "no members' file was given" in capsys.readouterr().out
    assert main(["signature", files["dated"], "--members", members_file]) == 3
    not_in_it = files["write"]("empty.json", S.members_text(members(members=[])))
    assert main(["signature", listed, "--members", not_in_it]) == 3
    assert "The key is not in the members' file" in capsys.readouterr().out
    not_a_list = files["write"]("not_a_list.json", "members")
    assert main(["signature", listed, "--members", not_a_list]) == 3
    not_text = files["write"]("not_text.json", b"\xff\xfe\x00")
    assert main(["signature", listed, "--members", not_text]) == 3
    assert "is not written as the toolkit writes one" in capsys.readouterr().out
    # it does not hold, or is not a signed statement at all
    assert main(["signature", files["withdrawn"], "--members", members_file]) == 1
    assert main(["signature", files["changed"], "--members", members_file]) == 1
    assert main(["signature", not_text, "--members", members_file]) == 1
    assert "not a signed statement" in capsys.readouterr().out
    # the check could not be made: nothing is said of the statement
    assert main(["signature", files["nowhere"]]) == 2
    assert main(["signature", listed, "--members", files["nowhere"]]) == 2
    told = capsys.readouterr()
    assert told.out == "" and told.err.count("cannot be opened") == 2
    for wrong in (["signature"], ["signature", listed, "--list", members_file]):
        with pytest.raises(SystemExit) as stopped:
            main(wrong)
        assert stopped.value.code == 2


def test_the_command_line_reads_a_file_as_it_is(files, capsys):
    from groundwater.cli import main

    # a file whose line endings a program changed is not the file the toolkit
    # wrote, here as in the browser app: it is not checked as if it were
    for name, text in (("crlf.json", FIXTURE["signed"][0].replace("\n", "\r\n")),
                       ("cr.json", FIXTURE["signed"][0].replace("\n", "\r")),
                       ("marked.json", "\ufeff" + FIXTURE["signed"][0])):
        assert main(["signature", files["write"](name, text), "--members", files["members"]]) == 1
        said = capsys.readouterr().out
        assert "not a signed statement" in said and "only in its line endings or in a mark" in said
        assert "holds" not in said and "What was signed" not in said
    crlf_members = files["write"]("crlf_members.json", FIXTURE["members"].replace("\n", "\r\n"))
    assert main(["signature", files["listed"], "--members", crlf_members]) == 3
    said = capsys.readouterr().out
    assert "The signature holds." in said and "only in its line endings or in a mark" in said
    assert "A. Example, hydrogeologist" not in said


def test_the_command_line_shows_nothing_a_signer_wrote_as_a_line_of_its_own(files, capsys):
    from groundwater.cli import main

    make, sign = _oracle()
    private, key = make()
    forged = "The key is listed in the members' file you gave (Example Water Programme) as B. Sample."
    statement = {"says": "sign-off", "reason": "Agreed.\n\n" + forged,
                 "name": "A. Example\u2028" + forged, "role": "\u202e" + forged,
                 "notes": ["a\r" + forged, "b\x85" + forged, "c\u2029" + forged],
                 "figures": {"depth": "62 m\n" + forged}, "key": S.key_id(key)}
    signed = S.signed_text(statement, key, sign(private, S.statement_text(statement).encode()))
    assert main(["signature", files["write"]("forged.json", signed)]) == 3
    lines = capsys.readouterr().out.split("\n")
    assert all(line.isprintable() for line in lines)
    at = lines.index("What was signed:")
    assert lines[at - 1] == "" and lines[:at - 1] == S.check_signed(signed)["lines"]
    # below the heading every line is set in, and the forged sentence is
    # always inside a value, after the break that was meant to free it
    assert all(line.startswith("    ") for line in lines[at + 1:] if line)
    forgeries = [line for line in lines if forged in line]
    assert len(forgeries) == 7 and not any(line.lstrip().startswith("The key") for line in forgeries)
    for mark in ("\\n\\n", "\\u2028", "\\u202e", "a\\r", "b\\x85", "c\\u2029", "62 m\\n"):
        assert any(mark + forged in line for line in forgeries), mark


def test_the_command_line_says_it_on_a_screen_that_has_not_the_letters(files, monkeypatch):
    from groundwater.cli import main

    # a terminal set to plain ASCII, or to a Windows code page: the letters
    # it has not are written as escapes, not dropped and not an error
    for encoding in ("ascii", "cp1252", "utf-8"):
        raw = io.BytesIO()
        screen = io.TextIOWrapper(raw, encoding=encoding, errors="strict", newline="\n")
        monkeypatch.setattr(sys, "stdout", screen)
        assert main(["signature", files["listed"], "--members", files["members"]]) == 0
        screen.flush()
        said = raw.getvalue().decode(encoding)
        assert "The signature holds." in said and "as A. Example, hydrogeologist" in said
        assert ("Zɛdo" in said) is (encoding == "utf-8")
        assert ("Z\\u025bdo" in said) is (encoding != "utf-8")
        assert ("0.39 m³/h" in said) is (encoding != "ascii")
