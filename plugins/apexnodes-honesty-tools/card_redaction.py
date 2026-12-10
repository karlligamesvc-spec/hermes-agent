"""hc-1373: payment card numbers, expiry dates and security codes in text that becomes a memory.

One pure function, ``redact_card_data``, standard library only. The same file, byte for byte, is
``app/runtime_plugins/apexnodes-honesty-tools/card_redaction.py`` (the cloud agents' and APEX
Desktop's write guard), so the server and both ends replace the same things the same way.

What counts as a card number: 15 to 19 digits, written in one run or in the groups printed on a card
(4-4-4-4 with an optional last group of 1-3 digits; American Express 4-6-5), with spaces, hyphens or
full-width spaces between groups. Full-width digits count. A run glued to a letter or digit, or right
after ``/ = ? & #`` (an id inside a link), is not a candidate. A candidate must then fit a card
network's number range and length, and pass the Luhn check. An 18-digit run that is a valid Chinese
resident ID number (region, birth date, check digit) is left alone: it is not a card, and callers that
refuse ID numbers still see it. The 16 digits in front of a trailing short group are tried on their
own when the whole run does not fit (``4111 1111 1111 1111 12/28``: the 12 is the expiry month).

A card number becomes ``[卡号已隐去·尾号1111]``. Square brackets, because the memory ledger strips
【】 and <>. Expiry dates (MM/YY, MM/YYYY) and security codes (3-4 digits) are replaced only in three
cases, so 「优惠券有效期 12/31」 stays as it is:

* right after a word that names them (CVV, CVC, 安全码, security code; EXP, valid thru);
* the same text already had a card number;
* the text says 卡 and also 有效期 or 到期.

In the last two cases a 3-4 digit number counts as a security code only when it comes right after a
replaced expiry date.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date

CARD_PLACEHOLDER = "[卡号已隐去·尾号{last4}]"
EXPIRY_PLACEHOLDER = "[有效期已隐去]"
CVV_PLACEHOLDER = "[安全码已隐去]"

_SEP = r"[ \u00a0\u3000\-\u2010\u2013\uff0d]{1,3}"
_NOT_BEFORE = r"(?<![A-Za-z\uff21-\uff3a\uff41-\uff5a\d/=?&#_])"
_NOT_AFTER = r"(?![A-Za-z\uff21-\uff3a\uff41-\uff5a\d])"
_CANDIDATE = re.compile(
    _NOT_BEFORE
    + r"(?:(?P<grouped>\d{4}(?:" + _SEP + r"\d{4}){3})(?P<tail>" + _SEP + r"\d{1,3})?"
    + r"|(?P<amex>\d{4}" + _SEP + r"\d{6}" + _SEP + r"\d{5})"
    + r"|(?P<run>\d{15,19}))"
    + _NOT_AFTER
)

# (first digits low, high, allowed lengths). Every prefix in a row has the same number of digits.
_NETWORKS = (
    ("4", "4", (16, 19)),  # Visa
    ("51", "55", (16,)),  # Mastercard
    ("2221", "2720", (16,)),  # Mastercard 2-series
    ("34", "34", (15,)),  # American Express
    ("37", "37", (15,)),
    ("62", "62", (16, 17, 18, 19)),  # UnionPay
    ("6011", "6011", (16, 17, 18, 19)),  # Discover
    ("644", "649", (16, 17, 18, 19)),
    ("65", "65", (16, 17, 18, 19)),
    ("3528", "3589", (16, 17, 18, 19)),  # JCB
    ("300", "305", (16, 17, 18, 19)),  # Diners Club
    ("3095", "3095", (16, 17, 18, 19)),
    ("36", "36", (16, 17, 18, 19)),
    ("38", "39", (16, 17, 18, 19)),
    ("2200", "2204", (16, 17, 18, 19)),  # Mir
)

# Mainland, Hong Kong, Macau and Taiwan province-level codes: the first two digits of an ID number.
_ID_PROVINCES = frozenset(
    "11 12 13 14 15 21 22 23 31 32 33 34 35 36 37 41 42 43 44 45 46 50 51 52 53 54 61 62 63 64 65 71 81 82 91".split()
)
_ID_WEIGHTS = (7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
_ID_CHECK = "10X98765432"

_EXPIRY = r"(?<![\d/\-])(?:0[1-9]|1[0-2])[ \u3000]?[/\uff0f\-][ \u3000]?(?:20)?\d{2}(?![\d/\-])"
_CVV_WORD = r"(?:CVV2?|CVC2?|CVN2?|CSC|安全码|security[ \u3000]*code)"
_EXP_WORD = r"(?:exp(?:iry|iration)?(?:[ \u3000]*date)?|valid[ \u3000]*(?:thru|through)|good[ \u3000]*thru)"
_JOIN = r"[ \u3000]*(?:[:\uff1a=]|是|为|is)?[ \u3000]*"
_CVV_AFTER_WORD = re.compile(r"(" + _CVV_WORD + _JOIN + r")(?<![\d])(\d{3,4})(?!\d)", re.IGNORECASE)
_EXPIRY_AFTER_WORD = re.compile(r"(" + _EXP_WORD + _JOIN + r")(" + _EXPIRY + r")", re.IGNORECASE)
_EXPIRY_ANY = re.compile(_EXPIRY)
_CVV_AFTER_EXPIRY = re.compile(
    r"(" + re.escape(EXPIRY_PLACEHOLDER) + r"[ \u3000,\uff0c;\uff1b/]*)(?<![\d])(\d{3,4})(?!\d)"
)


def _ascii_digits(text: str) -> str:
    return "".join(str(unicodedata.decimal(ch)) for ch in text if unicodedata.decimal(ch, None) is not None)


def luhn_ok(digits: str) -> bool:
    total = 0
    for index, ch in enumerate(reversed(digits)):
        value = int(ch)
        if index % 2:
            value = value * 2 - 9 if value > 4 else value * 2
        total += value
    return total % 10 == 0


def in_card_range(digits: str) -> bool:
    """The number fits a card network's leading digits and length."""
    for low, high, lengths in _NETWORKS:
        if len(digits) in lengths and low <= digits[: len(low)] <= high:
            return True
    return False


def is_resident_id(digits: str) -> bool:
    """An 18-character Chinese resident ID number: province code, a real birth date, MOD 11-2 check."""
    if len(digits) != 18 or not digits[:17].isdigit() or digits[:2] not in _ID_PROVINCES:
        return False
    try:
        born = date(int(digits[6:10]), int(digits[10:12]), int(digits[12:14]))
    except ValueError:
        return False
    if born.year < 1900 or born > date.today():
        return False
    check = _ID_CHECK[sum(int(d) * w for d, w in zip(digits[:17], _ID_WEIGHTS)) % 11]
    return digits[17].upper() == check


def is_card_number(digits: str) -> bool:
    """ASCII digits that read as a payment card number."""
    if not 15 <= len(digits) <= 19 or not digits.isdigit():
        return False
    if len(digits) == 18 and is_resident_id(digits):
        return False
    return in_card_range(digits) and luhn_ok(digits)


def _card_digits(match: re.Match) -> tuple[str, int] | None:
    """(digits, end of the matched card in the text) for a candidate, or None."""
    if match.group("grouped") and match.group("tail"):
        whole = _ascii_digits(match.group(0))
        if is_card_number(whole):
            return whole, match.end()
        head = _ascii_digits(match.group("grouped"))
        return (head, match.end("grouped")) if is_card_number(head) else None
    digits = _ascii_digits(match.group(0))
    return (digits, match.end()) if is_card_number(digits) else None


def redact_cards(text: str) -> tuple[str, int]:
    """Card numbers replaced; returns the text and how many were replaced."""
    out: list[str] = []
    found = 0
    pos = 0
    for match in _CANDIDATE.finditer(text):
        card = _card_digits(match)
        if card is None:
            continue
        digits, end = card
        out.append(text[pos : match.start()])
        out.append(CARD_PLACEHOLDER.format(last4=digits[-4:]))
        pos = end
        found += 1
    out.append(text[pos:])
    return "".join(out), found


def redact_card_data(text: str) -> str:
    """Card numbers, and the expiry dates and security codes that go with them, replaced by placeholders.

    Text without any of them comes back unchanged. Running it twice changes nothing more.
    """
    if not isinstance(text, str) or not text:
        return text
    redacted, cards = redact_cards(text)
    redacted = _CVV_AFTER_WORD.sub(lambda m: m.group(1) + CVV_PLACEHOLDER, redacted)
    redacted = _EXPIRY_AFTER_WORD.sub(lambda m: m.group(1) + EXPIRY_PLACEHOLDER, redacted)
    if cards or ("卡" in text and ("有效期" in text or "到期" in text)):
        redacted = _EXPIRY_ANY.sub(EXPIRY_PLACEHOLDER, redacted)
        redacted = _CVV_AFTER_EXPIRY.sub(lambda m: m.group(1) + CVV_PLACEHOLDER, redacted)
    return redacted
