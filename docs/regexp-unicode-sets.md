# UnicodeSets literal punctuation

The vendored regex parser's shared get_class_atom routine is used both
inside and outside bracketed character classes. Its ES UnicodeSets mode
previously applied two class-only reserved punctuation checks even when
parsing ordinary regex atoms. Thus the actual public JSON Editor Online
JSONPath module failed compilation on literal hyphens and repeated
semicolons outside classes; V8 accepts those expressions.

The native parser now applies those checks only inside a character class.
It continues to reject unescaped reserved class punctuation (including
[a-], [()], [;;], and [!!]) while preserving existing class-set intersection
and normal regex semantics. Tests compare literal matching behavior with
V8 and cover native guest snapshot/restore. The application source is not
rewritten and UnicodeSets mode is not stripped.
