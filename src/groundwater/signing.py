"""Signed statements (PLAN.md step 8.2): what a person decided, in a text
that can be checked against their key by anyone, with no network.

A sign-off and a readiness override used to be a name somebody typed. A
*signed statement* is a small text saying what one person decided, on which
figures, with a signature over that exact text made by the key only they
hold. This module is the part both engines share and neither needs a
browser for: how a statement is written so that both engines write the same
bytes, how it is read back (strictly: a text the toolkit did not write is not
read at all), how a signature over it is checked, and how a signer is placed
against the list of keys an organisation publishes. ``gwt-core.js`` has the
same rules in ``585-signing.js``, held to these by the parity suite.

**Nothing in the toolkit signs yet.** This is the first of the step's three
stages: the text and the check. Signing is to be done in the browser app,
with Web Crypto (``docs/decisions/0002-signed-sign-offs.md``), and until it
is, the only signed statements are the ones the tests make. Nothing here
makes a signature or holds a private key, and nothing here is meant to: what
this module does is verify.

What a signature shows, and what it does not
--------------------------------------------

- It shows that the holder of a key approved exactly this text. The text
  names the key, so no other key can claim it.
- It does not show who holds the key. That is what the organisation's
  members' file is for: a signer is "listed" when their key is in the file
  the checker was given, in date and not withdrawn. The file is only as
  good as the way the checker came by it.
- The time in a statement is the signer's own device's. It is a claim.
- It does not show that a document quoting the statement is the toolkit's
  own or unchanged: that is the document's manifest and its issue record
  (``verification.py``).

The text
--------

A statement is a JSON object whose first key is ``says``, with values that
are text, whole numbers from 0 to 999,999,999, lists of text, or one level
of named text (the figures a person approved). One name is kept for one
thing: ``at``, where a statement has it, is the signer's clock as
``YYYY-MM-DD HH:MM`` and nothing else, because the check quotes it. It is
written exactly as
``manifest.json`` is (``bundle.bundle_manifest``): two-space indents, keys in
the order given, text as it is, a newline at the end. There are no decimal
numbers in it, which is where the two engines' writers differ; a figure is
written as the text the person saw. Every text is cleaned as a manifest's
is. A reader accepts a text only if writing what it read gives the same
text again, and a writer writes nothing its reader would refuse: a
statement's text is at most 100,000 bytes, which keeps the file it is signed
in under the 200,000 that any file here is read to.

The signature is ECDSA over P-256 with SHA-256, the 64 bytes ``r || s``
that Web Crypto makes, as 128 hexadecimal digits. The key is the public
point, uncompressed (``04``, x, y), as 130 hexadecimal digits. The check is
written out here with whole-number arithmetic and the standard library's
SHA-256, as the QR encoder's field arithmetic is: the package gains no
dependency, and the check runs wherever Python does. It is verification
only, of public values, so it need not run in constant time.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from .registry import iso_date
from .text import phrase
from .verification import _text

__all__ = [
    "MEMBERS_FORMAT",
    "SIGNED_FORMAT",
    "check_signed",
    "clean_statement",
    "is_key",
    "key_code",
    "key_id",
    "members_code",
    "members_text",
    "read_members",
    "read_signed",
    "read_statement",
    "signed_text",
    "signer_standing",
    "statement_text",
    "verify_p256",
]

#: What a signed statement's file says it is, and the version of its layout.
SIGNED_FORMAT = "groundwater-toolkit signed statement"
#: What an organisation's file of its members' keys says it is.
MEMBERS_FORMAT = "groundwater-toolkit members' keys"
FORMAT_VERSION = 1

#: The largest whole number a statement holds. Above it the two engines'
#: readers stop agreeing (JavaScript's numbers stop being exact at 2**53),
#: and nothing a statement counts comes near it.
MAX_NUMBER = 999_999_999
#: The longest file read or written, in bytes: a signed statement's or a
#: members' list. A file far past what the toolkit writes is not read, and
#: the writers refuse what the readers would.
MAX_BYTES = 200_000
#: The longest text of a statement, in bytes. The file a statement is signed
#: in indents each of its lines by two more spaces and adds the key and the
#: signature: a line of a statement is at least eight bytes, so a statement
#: this long makes a file of at most 125,500, under MAX_BYTES. Whatever is a
#: statement can therefore be signed and its file read.
MAX_STATEMENT_BYTES = 100_000

_NAME = re.compile(r"^[a-z][a-z0-9_]{0,39}\Z")
# the signer's clock: a day and a time of day, in ASCII digits
_MOMENT = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2} (?:[01][0-9]|2[0-3]):[0-5][0-9]\Z")
# What ends a line or turns its letters round: control characters, the line
# and paragraph separators, and the marks that override the direction of
# writing. A name the check quotes in a sentence has none of them, so that
# no name can be made to look like a line of the check's own.
_BREAKS = re.compile("[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]")
_KEY = re.compile(r"^04[0-9a-f]{128}\Z")
_SIGNATURE = re.compile(r"^[0-9a-f]{128}\Z")
_KEY_ID = re.compile(r"^[0-9a-f]{64}\Z")


# ---------------------------------------------------------------------------
# The curve
# ---------------------------------------------------------------------------

# NIST P-256 (secp256r1): y^2 = x^3 - 3x + b over the field of _P, with a
# group of prime order _N generated by (_GX, _GY). FIPS 186-4, D.1.2.3.
_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5


def _add(a, b):
    """The sum of two points of the curve; None is the point at infinity."""
    if a is None:
        return b
    if b is None:
        return a
    (x1, y1), (x2, y2) = a, b
    if x1 == x2:
        if (y1 + y2) % _P == 0:
            return None
        slope = (3 * x1 * x1 - 3) * pow(2 * y1, -1, _P) % _P
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, _P) % _P
    x3 = (slope * slope - x1 - x2) % _P
    return x3, (slope * (x1 - x3) - y1) % _P


def _times(k: int, point):
    """``k`` times a point, by doubling and adding."""
    total = None
    while k:
        if k & 1:
            total = _add(total, point)
        point = _add(point, point)
        k >>= 1
    return total


def _point(key: Any):
    """The point of the curve a public key is, or None for anything that is
    not one: 130 hexadecimal digits (``04``, x, y), each of x and y a number
    of the field, the two satisfying the curve's equation."""
    if not (isinstance(key, str) and _KEY.match(key)):
        return None
    x, y = int(key[2:66], 16), int(key[66:], 16)
    # A number past the field is refused, not reduced: reduced, one point
    # would have more than one spelling, and so more than one identifier.
    # A point that is not on the curve is not a key: without this check a
    # made-up point can be chosen to pass for any message.
    if x >= _P or y >= _P or (y * y - (x * x * x - 3 * x + _B)) % _P:
        return None
    return x, y


def is_key(key: Any) -> bool:
    """Whether ``key`` is a public key: a point of the curve, written as 130
    hexadecimal digits (``04``, x, y). The same rule wherever a key is taken:
    in a signed statement's file, in a members' file, and by the check."""
    return _point(key) is not None


def verify_p256(key: Any, message: bytes, signature: Any) -> bool:
    """Whether ``signature`` (128 hexadecimal digits, ``r || s``) is the
    ECDSA P-256 / SHA-256 signature of ``message`` under the public ``key``
    (130 hexadecimal digits: ``04``, x, y). False for anything that is not a
    key on the curve or not a signature in range, never an error."""
    point = _point(key)
    if point is None or not (isinstance(signature, str) and _SIGNATURE.match(signature)
                             and isinstance(message, (bytes, bytearray))):
        return False
    r, s = int(signature[:64], 16), int(signature[64:], 16)
    # The standard's first step. For s it is needed: s past the order is the
    # same number to the arithmetic, and nought has no inverse. For r it is
    # only tidy, since no r out of range can equal an x reduced below.
    if not (1 <= r < _N and 1 <= s < _N):
        return False
    digest = int.from_bytes(hashlib.sha256(bytes(message)).digest(), "big")
    w = pow(s, -1, _N)
    total = _add(_times(digest * w % _N, (_GX, _GY)), _times(r * w % _N, point))
    # r is the x of a point taken modulo the order of the group, which is a
    # little less than the field: so is the x compared with it
    return total is not None and total[0] % _N == r


def key_id(key: Any) -> str:
    """What a statement calls a key: the SHA-256 of the public point's 65
    bytes, as hexadecimal. Blank for anything that is not a key."""
    if not is_key(key):
        return ""
    return hashlib.sha256(bytes.fromhex(key)).hexdigest()


def _grouped(digits: str) -> str:
    return "-".join(digits[i:i + 4] for i in range(0, len(digits), 4)).upper()


def key_code(identifier: Any) -> str:
    """A key's identifier as people read it out: its first 80 bits, in five
    groups of four, short enough to compare by voice.

    Nobody can make a key to match the code of a key somebody else already
    has: that is 2**80 tries. One person can make two keys of their own that
    share a code in about 2**40, which gains them nothing, because every
    check here compares whole identifiers and a code is only ever shown.
    """
    if not (isinstance(identifier, str) and _KEY_ID.match(identifier)):
        return ""
    return _grouped(identifier[:20])


# ---------------------------------------------------------------------------
# The text of a statement
# ---------------------------------------------------------------------------

def _refuse_constant(token: str):
    raise ValueError(token)


# The kinds are exact: text is ``str`` and nothing made from it, a number is
# ``int`` and not ``bool``, and so on. What JSON gives is always one of
# these, and a kind of the caller's own could be written otherwise than it
# was checked.
def _clean_text(value) -> bool:
    return type(value) is str and _text(value) == value


def _one_line(value) -> bool:
    """A clean text with nothing in it that ends a line or turns it round."""
    return _clean_text(value) and not _BREAKS.search(value)


def _whole(value) -> bool:
    return type(value) is int and 0 <= value <= MAX_NUMBER


def _name(value) -> bool:
    return type(value) is str and bool(_NAME.match(value))


def _moment(value) -> bool:
    """The signer's clock as a statement gives it: ``YYYY-MM-DD HH:MM``, of
    a day there is."""
    return type(value) is str and bool(_MOMENT.match(value)) and _day_or_blank(value[:10])


def clean_statement(value: Any) -> dict | None:
    """``value`` if it is a statement as this module writes one, else None:
    named values, ``says`` first and not blank, each a clean text, a whole
    number in range, a list of clean texts, or named clean texts; and
    ``at``, where there is one, the signer's clock as ``YYYY-MM-DD HH:MM``."""
    if type(value) is not dict or not value or next(iter(value)) != "says":
        return None
    if not (_clean_text(value["says"]) and value["says"]):
        return None
    for name, item in value.items():
        if not _name(name):
            return None
        if name == "at":
            # the one value the check puts into a sentence of its own
            if not _moment(item):
                return None
            continue
        if _clean_text(item) or _whole(item):
            continue
        if type(item) is list and all(_clean_text(entry) for entry in item):
            continue
        if type(item) is dict and all(_name(key) and _clean_text(entry)
                                      for key, entry in item.items()):
            continue
        return None
    return value


def _written(value: dict) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def _within(text: str, most: int) -> bool:
    return len(text.encode("utf-8")) <= most


def statement_text(statement: Any) -> str:
    """The text of a statement: what is signed, byte for byte, in both
    engines. Raises ValueError for anything that is not a statement, or is
    one too long to be read back, since a text that cannot be read back
    must not be signed."""
    if clean_statement(statement) is None:
        raise ValueError("signing: this is not a statement the toolkit writes")
    text = _written(statement)
    if not _within(text, MAX_STATEMENT_BYTES):
        raise ValueError("signing: this statement is too long to be read back")
    return text


def _loaded(text: Any, most: int = MAX_BYTES):
    """What a JSON text holds, or None for anything this module would not
    have written: not text, too long, not UTF-8, not JSON."""
    if type(text) is not str:
        return None
    try:
        if not _within(text, most):
            return None
        return json.loads(text, parse_constant=_refuse_constant)
    except (ValueError, RecursionError):
        return None


def read_statement(text: Any) -> dict | None:
    """The statement a text holds, or None unless the text is exactly what
    :func:`statement_text` writes for it."""
    statement = clean_statement(_loaded(text, MAX_STATEMENT_BYTES))
    return statement if statement is not None and _written(statement) == text else None


# ---------------------------------------------------------------------------
# A signed statement
# ---------------------------------------------------------------------------

def signed_text(statement: Any, key: Any, signature: Any) -> str:
    """The file a signed statement is kept in: what it is, the statement,
    the public key and the signature. Raises ValueError for a statement,
    key or signature that is not one. Writing says nothing of whether the
    signature holds."""
    statement_text(statement)
    if not is_key(key):
        raise ValueError("signing: this is not a public key")
    if not (type(signature) is str and _SIGNATURE.match(signature)):
        raise ValueError("signing: this is not a signature")
    text = _written({"format": SIGNED_FORMAT, "version": FORMAT_VERSION,
                     "statement": statement, "key": key, "signature": signature})
    if not _within(text, MAX_BYTES):       # not reached: see MAX_STATEMENT_BYTES
        raise ValueError("signing: this file is too long to be read back")
    return text


def read_signed(text: Any) -> dict | None:
    """What a signed statement's file holds (``statement``, ``key``,
    ``signature``), or None unless the text is exactly what
    :func:`signed_text` writes. Reading says nothing of whether the
    signature holds: :func:`check_signed` does."""
    held = _loaded(text)
    if type(held) is not dict or list(held) != ["format", "version", "statement", "key",
                                                "signature"]:
        return None
    # the version is the whole number 1: not 1.0, which the other engine
    # reads as 1 and writes back otherwise, and not true
    if held["format"] != SIGNED_FORMAT or type(held["version"]) is not int or held[
            "version"] != FORMAT_VERSION:
        return None
    try:
        again = signed_text(held["statement"], held["key"], held["signature"])
    except ValueError:
        return None
    if again != text:
        return None
    return {"statement": held["statement"], "key": held["key"], "signature": held["signature"]}


# ---------------------------------------------------------------------------
# The organisation's members
# ---------------------------------------------------------------------------

_MEMBER = ("name", "role", "key", "valid_from", "valid_to", "withdrawn")


def _day_or_blank(value) -> bool:
    if type(value) is not str:
        return False
    if value == "":
        return True
    day = iso_date(value)
    return day is not None and day.isoformat() == value


def _clean_members(value: Any) -> dict | None:
    if type(value) is not dict or list(value) != ["format", "version", "organisation",
                                                  "issued_on", "members"]:
        return None
    if value["format"] != MEMBERS_FORMAT or type(value["version"]) is not int or value[
            "version"] != FORMAT_VERSION:
        return None
    # a list with no organisation's name on it is nobody's list; and the
    # name, like a member's and a role, is one line, since the check quotes it
    if not (_one_line(value["organisation"]) and value["organisation"]):
        return None
    if not (value["issued_on"] != "" and _day_or_blank(value["issued_on"])):
        return None
    members = value["members"]
    if type(members) is not list:
        return None
    seen = set()
    for member in members:
        if type(member) is not dict or tuple(member) != _MEMBER:
            return None
        if not (_one_line(member["name"]) and member["name"] and _one_line(member["role"])):
            return None
        # a key is a point of the curve here as it is to the check: a list
        # cannot hold what could never have signed anything
        if not is_key(member["key"]):
            return None
        # a date that is not one is not read as "no date": the file is refused
        if not all(_day_or_blank(member[field]) for field in ("valid_from", "valid_to",
                                                              "withdrawn")):
            return None
        # one key, one member: listed twice, which of the two is it?
        if member["key"] in seen:
            return None
        seen.add(member["key"])
    return value


def members_text(members: Any) -> str:
    """The text of an organisation's file of its members' keys. Raises
    ValueError for anything that is not one, or is one too long to be read
    back (past six hundred members or so)."""
    if _clean_members(members) is None:
        raise ValueError("signing: this is not a members' file the toolkit writes")
    text = _written(members)
    if not _within(text, MAX_BYTES):
        raise ValueError("signing: this members' file is too long to be read back")
    return text


def read_members(text: Any) -> dict | None:
    """What a members' file holds, or None unless the text is exactly what
    :func:`members_text` writes: a name for the organisation, the day the
    list was issued, and for each member a name, a role, a key and three
    days that are each a day or blank (valid from, valid to, withdrawn).
    The names and roles are one line each."""
    members = _clean_members(_loaded(text))
    return members if members is not None and _written(members) == text else None


def members_code(text: Any) -> str:
    """The code a members' file is known by: of the SHA-256 of its text, the
    first 160 bits in ten groups of four. Whoever is handed the file compares
    this with the one the organisation gives out, on paper or by voice.

    It is twice as long as a key's code because it has more to withstand.
    Somebody whose words go into the list (a name, a role) could look for
    two lists that share a code, one to be issued and one to pass round in
    its place, and with 80 bits that is about 2**40 tries. With 160 it is
    2**80.
    """
    if read_members(text) is None:
        return ""
    return _grouped(hashlib.sha256(text.encode("utf-8")).hexdigest()[:40])


def signer_standing(members: Any, identifier: Any, day: Any = "") -> dict:
    """Where a key stands in a members' file, on ``day`` (the day the
    statement says it was signed).

    ``standing`` is ``not_checked`` with no file; ``not_listed``; ``withdrawn``
    for a key the organisation has withdrawn, whatever day the statement
    claims, since that day is the signer's own clock; ``out_of_dates`` for a
    statement dated outside the days the key is valid for, or not dated at
    all where the key has such days; else ``listed``. ``member`` is the
    member's entry where the key is in the file. ``identifier`` is a key's
    (:func:`key_id`), whole: a code is never looked up.
    """
    if _clean_members(members) is None:
        return {"standing": "not_checked", "member": None}
    member = next((m for m in members["members"] if key_id(m["key"]) == identifier), None)
    if member is None:
        return {"standing": "not_listed", "member": None}
    if member["withdrawn"]:
        return {"standing": "withdrawn", "member": member}
    if member["valid_from"] or member["valid_to"]:
        on = day if _day_or_blank(day) else ""
        if (not on or (member["valid_from"] and on < member["valid_from"])
                or (member["valid_to"] and on > member["valid_to"])):
            return {"standing": "out_of_dates", "member": member}
    return {"standing": "listed", "member": member}


# ---------------------------------------------------------------------------
# Checking
# ---------------------------------------------------------------------------

def _as_written(text: Any):
    """A file's text as it would be had no program that opened or sent it
    put a mark at its start or changed its line endings. Only ever used to
    say why a file was not read: a file is read as it is or not at all."""
    if type(text) is not str:
        return None
    return text.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n")


def check_signed(text: Any, members_file: Any = None) -> dict:
    """Check a signed statement's file, and its signer against a members'
    file where one is given (its text).

    Returns ``verdict``: ``not_a_statement`` for a text that is not a signed
    statement as the toolkit writes one; ``does_not_hold`` where the
    signature is not the named key's over this text, or the statement names
    another key; else ``holds``. With it: the ``statement``, the ``key``
    identifier and its ``code``, the signer's ``standing`` and ``member``
    (see :func:`signer_standing`), the members' file's ``file_code``, and
    ``lines``, what to tell a person, in the words of the text catalogue,
    which both engines read.

    Each of ``lines`` is one line. What they quote of the files is the
    key's code, the statement's ``at``, and the organisation, name and role
    of the members' file, none of which can hold a line break: nothing a
    signer or a list wrote can pass for a line of the check's own. The
    statement itself is in ``statement``, for the caller to show as what it
    is.
    """
    out: dict[str, Any] = {"verdict": "not_a_statement", "statement": None, "key": "",
                           "code": "", "standing": "not_checked", "member": None,
                           "file_code": "", "lines": []}
    signed = read_signed(text)
    if signed is None:
        out["lines"] = [phrase("signing.not_a_statement")]
        if read_signed(_as_written(text)) is not None:
            out["lines"].append(phrase("signing.passed_on"))
        return out
    statement = signed["statement"]
    identifier = key_id(signed["key"])
    out.update(statement=statement, key=identifier, code=key_code(identifier))
    # the statement names its key, so that the signature binds the key: a
    # second key under which the same signature happened to verify could
    # not claim the statement
    if statement.get("key") != identifier or not verify_p256(
            signed["key"], _written(statement).encode("utf-8"), signed["signature"]):
        out["verdict"] = "does_not_hold"
        out["lines"] = [phrase("signing.does_not_hold")]
        return out
    out["verdict"] = "holds"
    lines = [phrase("signing.holds", code=out["code"])]
    at = statement.get("at")
    if isinstance(at, str) and at:
        lines.append(phrase("signing.time_is_a_claim", at=at))
    members = read_members(members_file) if members_file is not None else None
    if members_file is not None and members is None:
        lines.append(phrase("signing.members_unreadable"))
        if read_members(_as_written(members_file)) is not None:
            lines.append(phrase("signing.passed_on"))
    elif members is None:
        lines.append(phrase("signing.standing_not_checked"))
    else:
        day = at[:10] if isinstance(at, str) else ""
        placed = signer_standing(members, identifier, day)
        out.update(standing=placed["standing"], member=placed["member"],
                   file_code=members_code(members_file))
        given = {"organisation": members["organisation"], "file": out["file_code"]}
        member = placed["member"]
        if member is None:
            lines.append(phrase("signing.standing_not_listed", **given))
        else:
            sentence = {"listed": "signing.standing_listed",
                        "withdrawn": "signing.standing_withdrawn",
                        "out_of_dates": "signing.standing_out_of_dates"}[placed["standing"]]
            lines.append(phrase(sentence, name=member["name"],
                                role=member["role"] or phrase("signing.no_role"), **given))
    out["lines"] = lines
    return out
