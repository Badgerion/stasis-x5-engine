# QuickJS-ng derived compiler variable index

The compiler-only global declaration hash index is adapted from the
variable index in the maintained QuickJS-ng source at commit
[56499f410f593162fe2b64c782ca684fe0a3617d](https://github.com/quickjs-ng/quickjs/tree/56499f410f593162fe2b64c782ca684fe0a3617d),
in `quickjs.c` (`update_var_htab` / `find_var_htab`) and `cutils.h`
(`hash32`). Stasis adapts the open-addressing quadratic-probe algorithm to
global declarations, retains first-occurrence semantics and a bounded
explicit capacity, and does not import the rest of the QuickJS-ng fork.

The following license applies to the borrowed implementation:

The MIT License (MIT)
 
Copyright (c) 2017-2026 Fabrice Bellard
Copyright (c) 2017-2024 Charlie Gordon
Copyright (c) 2023-2026 Ben Noordhuis
Copyright (c) 2023-2026 Saúl Ibarra Corretgé

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
