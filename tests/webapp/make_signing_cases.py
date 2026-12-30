"""Signatures made to order: ``fixtures/signing_special.json``.

A signature check written out by hand has a handful of lines that no
ordinary signature ever reaches: the test that a key is a point of the curve
at all, the two that keep a coordinate inside the field, the reduction of a
point's x before it is compared with ``r``, the case where the two halves of
the sum are the same point and the one where they cancel. Take any of them
out and every signature a library or a browser makes is still accepted and
every changed one still refused. So the cases here are built backwards, each
to reach one of those lines, and each says what it expects and why.

The arithmetic in this file is its own, not the package's: a case made with
the code it is meant to test would agree with it whatever that code did.
Nothing here is random. Where a number is needed it is the SHA-256 of a
phrase, so the file is the same every time it is made.

    python tests/webapp/make_signing_cases.py           # write the file
    python tests/webapp/make_signing_cases.py --check   # is it what this makes?

Two of the cases use a key whose private half nobody here knows, with a
signature that holds all the same. That is not a forgery: the key was worked
back from the signature (``Q = (s.R - e.G) / r``), which anyone can do for a
key of their own choosing and nobody can do for somebody else's.

One key is not made here: the one with a small ``y``, with a signature of
its own, is Project Wycheproof's (``fixtures/wycheproof/``, test 247).
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent / "fixtures"
OUT = FIXTURES / "signing_special.json"
WYCHEPROOF = FIXTURES / "wycheproof" / "ecdsa_secp256r1_sha256_p1363_test.json"

# NIST P-256: y^2 = x^3 - 3x + b over the field of P, a group of order N
P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
     0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)
MESSAGE = "sample"


def add(a, b):
    if a is None:
        return b
    if b is None:
        return a
    if a[0] == b[0]:
        if (a[1] + b[1]) % P == 0:
            return None
        slope = (3 * a[0] * a[0] - 3) * pow(2 * a[1], -1, P) % P
    else:
        slope = (b[1] - a[1]) * pow(b[0] - a[0], -1, P) % P
    x = (slope * slope - a[0] - b[0]) % P
    return x, (slope * (a[0] - x) - a[1]) % P


def times(k, point):
    total = None
    k %= N
    while k:
        if k & 1:
            total = add(total, point)
        point = add(point, point)
        k >>= 1
    return total


def opposite(point):
    return point[0], (-point[1]) % P


def lifted(x):
    """The point of the curve with this x and the y the square root gives,
    or None where there is none."""
    right = (x * x * x - 3 * x + B) % P
    y = pow(right, (P + 1) // 4, P)
    return (x, y) if y * y % P == right else None


def first_point(x):
    while lifted(x) is None:
        x += 1
    return lifted(x)


def key(point) -> str:
    return f"04{point[0]:064x}{point[1]:064x}"


def signature(r, s) -> str:
    return f"{r:064x}{s:064x}"


def number(phrase: str) -> int:
    digest = hashlib.sha256(("groundwater-toolkit signing case: " + phrase).encode()).digest()
    return int.from_bytes(digest, "big") % N


def worked_back(r, s, point, e):
    """The key under which (r, s) signs the message whose hash is e, given
    the point R the signature was to come to: Q = (s.R - e.G) / r."""
    return times(pow(r, -1, N), add(times(s, point), opposite(times(e, G))))


def cases() -> dict:
    e = int.from_bytes(hashlib.sha256(MESSAGE.encode()).digest(), "big")
    out = []

    def case(name, why, the_key, sig, holds, message=MESSAGE):
        out.append({"name": name, "why": why, "key": the_key, "message": message,
                    "signature": sig, "holds": holds})

    # --- a "key" that is no point of the curve
    # (1, 0) doubled is nothing, in the arithmetic of either engine. So with
    # an even number of it in the sum, the check would see only its own half:
    # r is the x of k.G, s = e/k, and k is taken until r/s comes out even.
    tried = 0
    while True:
        k = number(f"not on the curve {tried}")
        r = times(k, G)[0] % N
        s = e * pow(k, -1, N) % N
        if r and s and (r * pow(s, -1, N) % N) % 2 == 0:
            break
        tried += 1
    case("not_on_the_curve",
         "The key (1, 0) is not a point of the curve. Were that not checked, this signature "
         "would pass for it, and one like it for any message.",
         f"04{1:064x}{0:064x}", signature(r, s), False)

    # --- the x of the point is past the order of the group
    point = first_point(N)
    assert N <= point[0] < P
    r, s = point[0] - N, number("x past the order")
    there = worked_back(r, s, point, e)
    case("x_past_the_order",
         "The point the check comes to has an x between the order of the group and the size "
         "of the field. r is that x less the order, and holds only if the x is reduced "
         "before the two are compared.",
         key(there), signature(r, s), True)
    case("x_past_the_order_unreduced",
         "The same, with the x itself for r: it is past the order, and no r is.",
         key(there), signature(point[0], s), False)

    # --- s and r that still fit in 32 bytes with the order added
    point = times(number("small s"), G)
    r, s = point[0] % N, 5
    there = worked_back(r, s, point, e)
    assert s + N < 2 ** 256
    case("small_s", "A signature with s = 5, which holds.", key(there), signature(r, s), True)
    case("s_plus_the_order",
         "The same with the order added to s. It is the same number to the arithmetic, and "
         "is refused for being out of range: a signature has one spelling of s.",
         key(there), signature(r, s + N), False)
    point = first_point(2)
    r, s = point[0], number("small r")
    there = worked_back(r, s, point, e)
    assert r + N < 2 ** 256
    case("small_r", "A signature with a small r, which holds.", key(there), signature(r, s), True)
    case("r_plus_the_order", "The same with the order added to r.",
         key(there), signature(r + N, s), False)

    # --- the two halves of the sum are the same point
    k = number("the same point twice")
    r = times(k, G)[0] % N
    d = e * pow(r, -1, N) % N
    s = pow(k, -1, N) * (e + r * d) % N
    case("the_same_point_twice",
         "The private key is e/r, so the two points the check adds are one and the same, "
         "and the sum is a doubling. It is an ordinary signature and holds.",
         key(times(d, G)), signature(r, s), True)

    # --- and they cancel
    d = (-e) * pow(r, -1, N) % N
    case("the_sum_is_nothing",
         "The private key is -e/r, so the two points the check adds are opposite and the sum "
         "is no point at all, whatever s is. Refused, and not an error.",
         key(times(d, G)), signature(r, number("the sum is nothing")), False)

    # --- a coordinate with the size of the field added to it
    held = json.loads(WYCHEPROOF.read_text(encoding="utf-8"))
    for group in held["testGroups"]:
        x, y = (int(group["publicKey"][name], 16) for name in ("wx", "wy"))
        if y + P < 2 ** 256:
            test = next(t for t in group["tests"] if t["result"] == "valid")
            message = bytes.fromhex(test["msg"]).decode("ascii")
            case("small_y", f"Project Wycheproof's key with a small y, and its signature "
                 f"(test {test['tcId']}), which holds.", key((x, y)), test["sig"], True, message)
            case("y_plus_the_field",
                 "The same key with the size of the field added to y. It is the same point "
                 "to the arithmetic and a different text, with a different identifier: it "
                 "is not a key. (Some libraries reduce it and accept.)",
                 f"04{x:064x}{y + P:064x}", test["sig"], False, message)
            break
    else:
        raise SystemExit("no key with a small y in the Wycheproof file")

    small = first_point(5)
    assert small[0] + P < 2 ** 256
    keys = [
        {"name": "small_x", "why": "A point of the curve with a small x.", "key": key(small),
         "is_key": True},
        {"name": "x_plus_the_field",
         "why": "The same with the size of the field added to x: not a key.",
         "key": f"04{small[0] + P:064x}{small[1]:064x}", "is_key": False},
    ]
    return {
        "about": "Signatures and keys built to reach the lines of the signature check that no "
                 "ordinary signature reaches. Written by tests/webapp/make_signing_cases.py, "
                 "which says how each was made; nothing in it is random.",
        "cases": out,
        "keys": keys,
    }


def main(argv) -> int:
    text = json.dumps(cases(), indent=1) + "\n"
    if "--check" in argv:
        if OUT.read_text(encoding="utf-8") != text:
            print(f"{OUT.name} is not what make_signing_cases.py makes", file=sys.stderr)
            return 1
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
