"""Tokens that must not appear in a public file of this repository (used by release_check.py and export.py).

The list is stored ROT13-encoded so that this file itself does not carry the tokens it forbids. Decode with
`python3 -I tools/forbidden.py` to print the plain list.
"""
import codecs
import re

# (ROT13 of the token, kind) – kind "word" = whole word; "text" = substring; both case-insensitive
_ENC = [
    ("/Hfref/", "text"),
    ("erfrnepu/", "text"),
    ("fp-vaobhaq", "text"),
    ("fp-fpurzn", "text"),
    ("fbheprf/enj", "text"),
    ("rknzcyr.bet/fp-ers", "text"),
    ("fp-ers", "text"),
    ("fgnapuneg", "text"),
    ("fgnaqneq punegrerq", "text"),
    ("fgenvtug2onax", "text"),
    ("FP-F2O", "text"),
    ("cebonaqn", "text"),
    ("fnsrthneq", "text"),
    ("mvyyvnag", "text"),
    ("snyx", "text"),
    ("tnc Q", "text"),
    ("Q27", "word"),
    ("FP", "word"),
    ("OnaxChoyvpQbphzragf", "text"),
    ("onax choyvp qbphzragf", "text"),
]
# allowed only in LICENSE, LICENSE-DATA, NOTICE and the copyright line of README.md
OWNER = codecs.decode("envairag", "rot13")


# Allowed occurrences: (token, regex the occurrence must match in its line context, file prefixes it may appear in, reason).
# A hit is whitelisted only when the occurrence sits inside a match of the regex, in a file under one of the prefixes.
DATA = ("ontology/", "site/ref/data.js", "site/api/", "site/download/")
WHITELIST = [   # written with character classes so that this file does not carry the tokens
    (codecs.decode("fnsrthneq", "rot13"), r"\b[Ss]afe[g]uard(?:s|ing|ed|in)?\b", DATA,
     "English word in quoted regulatory text; the forbidden token is a name, not this word"),
    (codecs.decode("FP", "rot13"), r"(?:ref:|/ref/|\bref\W{1,3})[s]c\b(?!-)|\b[s]c [S]mart card\b|\"[s]c\"", DATA,
     "the RFC 8176 / RFC 4949 authentication method value for smart card: property ref:<value> and its description"),
]


def tokens():
    """[(plain token, compiled regex)]"""
    out = []
    for enc, kind in _ENC:
        t = codecs.decode(enc, "rot13")
        rx = re.compile(r"(?<![A-Za-z0-9])" + re.escape(t) + r"(?![A-Za-z0-9])", re.I) if kind == "word" else re.compile(re.escape(t), re.I)
        out.append((t, rx))
    return out


def word_tokens():
    """Tokens that can be part of an IRI local name (used by export.py to rename IRIs)."""
    return [t for t, _ in tokens() if re.fullmatch(r"[A-Za-z0-9]+", t) and len(t) > 4]


if __name__ == "__main__":
    for t, _ in tokens():
        print(t)
    print("owner (restricted):", OWNER)
