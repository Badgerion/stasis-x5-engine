#!/usr/bin/env python3
"""Independent surfaceless EGL/OpenGL ES oracle for bounded shader fixtures.
Runs actual compiled GL shaders; no browser/driver result shims.
"""
import ctypes as C
import json
import os
import struct
import sys

os.environ.setdefault("EGL_PLATFORM", "surfaceless")
os.environ.setdefault("LIBGL_ALWAYS_SOFTWARE", "1")
os.environ.setdefault("MESA_SHADER_CACHE_DISABLE", "1")
egl, gl = C.CDLL("libEGL.so.1"), C.CDLL("libGLESv2.so.2")
P, I, U, F, S = C.c_void_p, C.c_int, C.c_uint, C.c_float, C.c_ssize_t
B = C.c_ubyte


def function(lib, name, result, args):
    f = getattr(lib, name)
    f.restype, f.argtypes = result, args
    return f


def e(name, result, args):
    return function(egl, name, result, args)


def g(name, result, args):
    return function(gl, name, result, args)


def check():
    code = g("glGetError", U, [])()
    if code:
        raise RuntimeError(f"native GLES error 0x{code:04x}")


def context():
    d = e("eglGetDisplay", P, [P])(None)
    major, minor = I(), I()
    assert e("eglInitialize", U, [P, C.POINTER(I), C.POINTER(I)])(d, C.byref(major), C.byref(minor))
    cfg, count = P(), I()
    attrs = (I * 13)(0x3033, 1, 0x3040, 0x40, 0x3024, 8, 0x3023, 8, 0x3022, 8, 0x3021, 8, 0x3038)
    assert e("eglChooseConfig", U, [P, C.POINTER(I), C.POINTER(P), I, C.POINTER(I)])(d, attrs, C.byref(cfg), 1, C.byref(count))
    assert count.value
    assert e("eglBindAPI", U, [U])(0x30A0)
    c = e("eglCreateContext", P, [P, P, P, C.POINTER(I)])(d, cfg, None, (I * 3)(0x3098, 3, 0x3038))
    s = e("eglCreatePbufferSurface", P, [P, P, C.POINTER(I)])(d, cfg, (I * 5)(0x3057, 8, 0x3056, 8, 0x3038))
    assert c and s and e("eglMakeCurrent", U, [P, P, P, P])(d, s, s, c)
    get = g("glGetString", C.c_char_p, [U])
    return {"version": get(0x1F02).decode(), "renderer": get(0x1F01).decode()}


def shader(kind, source):
    sid = g("glCreateShader", U, [U])(kind)
    text = C.c_char_p(source.encode())
    g("glShaderSource", None, [U, I, C.POINTER(C.c_char_p), P])(sid, 1, C.byref(text), None)
    g("glCompileShader", None, [U])(sid)
    q = I()
    g("glGetShaderiv", None, [U, U, C.POINTER(I)])(sid, 0x8B81, C.byref(q))
    if not q.value:
        log = C.create_string_buffer(4096)
        g("glGetShaderInfoLog", None, [U, I, P, P])(sid, 4096, None, log)
        raise RuntimeError(log.value.decode())
    return sid


def program(v, f):
    p = g("glCreateProgram", U, [])()
    a, b = shader(0x8B31, v), shader(0x8B30, f)
    attach = g("glAttachShader", None, [U, U])
    attach(p, a)
    attach(p, b)
    g("glLinkProgram", None, [U])(p)
    q = I()
    g("glGetProgramiv", None, [U, U, C.POINTER(I)])(p, 0x8B82, C.byref(q))
    if not q.value:
        log = C.create_string_buffer(4096)
        g("glGetProgramInfoLog", None, [U, I, P, P])(p, 4096, None, log)
        raise RuntimeError(log.value.decode())
    g("glUseProgram", None, [U])(p)
    return p


def gen(name):
    out = U()
    g(name, None, [I, C.POINTER(U)])(1, C.byref(out))
    return out.value


def buffer(target, raw):
    b = gen("glGenBuffers")
    g("glBindBuffer", None, [U, U])(target, b)
    data = C.create_string_buffer(raw)
    g("glBufferData", None, [U, S, P, U])(target, len(raw), data, 0x88E4)
    return b


def attrib(p, name, raw, size, datatype=0x1406, integer=False):
    buffer(0x8892, raw)
    loc = g("glGetAttribLocation", I, [U, C.c_char_p])(p, name.encode())
    assert loc >= 0
    g("glEnableVertexAttribArray", None, [U])(loc)
    if integer:
        g("glVertexAttribIPointer", None, [U, I, U, I, P])(loc, size, datatype, 0, None)
    else:
        g("glVertexAttribPointer", None, [U, I, U, B, I, P])(loc, size, datatype, 0, 0, None)


def draw():
    g("glViewport", None, [I, I, I, I])(0, 0, 8, 8)
    g("glDrawArrays", None, [U, I, I])(4, 0, 3)
    check()


def pixel(x=2, y=2):
    out = (B * 4)()
    g("glReadPixels", None, [I, I, I, I, U, U, P])(x, y, 1, 1, 0x1908, 0x1401, out)
    check()
    return list(out)


POS = struct.pack("<6f", -1, -1, 3, -1, -1, 3)
BLOCK = "layout(std140) uniform Params { vec3 rgb; float alpha; vec2 shift; mat3 transform; } params;"
UBO_V = "#version 300 es\nin vec2 p;" + BLOCK + "void main(){vec3 q=params.transform*vec3(p,1.0);gl_Position=vec4(q.xy+params.shift,0.0,1.0);}"
UBO_F = "#version 300 es\nprecision highp float;" + BLOCK + "out vec4 o;void main(){o=vec4(params.rgb,params.alpha);}"


def ubo():
    p = program(UBO_V, UBO_F)
    attrib(p, "p", POS, 2)
    index = g("glGetUniformBlockIndex", U, [U, C.c_char_p])(p, b"Params")
    assert index != 0xFFFFFFFF
    name = C.create_string_buffer(128)
    g("glGetActiveUniformBlockName", None, [U, U, I, P, P])(p, index, 128, None, name)
    size, count, binding, alignment = I(), I(), I(), I()
    q = g("glGetActiveUniformBlockiv", None, [U, U, U, C.POINTER(I)])
    q(p, index, 0x8A40, C.byref(size))
    q(p, index, 0x8A42, C.byref(count))
    g("glGetIntegerv", None, [U, C.POINTER(I)])(0x8A34, C.byref(alignment))
    assert size.value == 80
    offset = max(32, alignment.value)
    raw = bytearray(offset + size.value)
    struct.pack_into("<4f", raw, offset, .2, .4, .6, .8)
    for i in range(3):
        struct.pack_into("<f", raw, offset + 32 + 16 * i + 4 * i, 1)
    b = buffer(0x8A11, bytes(raw))
    g("glBindBufferRange", None, [U, U, U, S, S])(0x8A11, 3, b, offset, size.value)
    g("glUniformBlockBinding", None, [U, U, U])(p, index, 3)
    q(p, index, 0x8A3F, C.byref(binding))
    draw()
    before = pixel()
    change = C.create_string_buffer(struct.pack("<4f", 1, 0, 0, .4))
    g("glBufferSubData", None, [U, S, S, P])(0x8A11, offset, 16, change)
    draw()
    return {"name": name.value.decode(), "size": size.value, "binding": binding.value, "count": count.value, "alignment": alignment.value, "before": before, "after": pixel()}



MIP_V = "#version 300 es\nin vec2 p;out vec2 uv;void main(){gl_Position=vec4(p,0.0,1.0);uv=(p+1.0)*2.0;}"
MIP_F = "#version 300 es\nprecision highp float;uniform sampler2D tex;uniform float lod;out vec4 o;void main(){o=textureLod(tex,vec2(.25,.25),lod);}"
IMPLICIT_F = "#version 300 es\nprecision highp float;in vec2 uv;uniform sampler2D tex;out vec4 o;void main(){o=texture(tex,uv);}"


def texture_params(min_filter=0x2702):
    param = g("glTexParameteri", None, [U, U, I])
    param(0x0DE1, 0x2801, min_filter)
    param(0x0DE1, 0x2800, 0x2600)
    param(0x0DE1, 0x2802, 0x2901)
    param(0x0DE1, 0x2803, 0x2901)


def texture_image(raw, w, h):
    g("glTexImage2D", None, [U, I, I, I, I, I, U, U, P])(0x0DE1, 0, 0x1908, w, h, 0, 0x1908, 0x1401, C.create_string_buffer(raw))


def texture_update(raw, w, h, level=0):
    g("glTexSubImage2D", None, [U, I, I, I, I, I, U, U, P])(0x0DE1, level, 0, 0, w, h, 0x1908, 0x1401, C.create_string_buffer(raw))


def mip():
    p = program(MIP_V, MIP_F)
    attrib(p, "p", POS, 2)
    loc = g("glGetUniformLocation", I, [U, C.c_char_p])(p, b"lod")
    lod = g("glUniform1f", None, [I, F])
    bind = g("glBindTexture", None, [U, U])
    generate = g("glGenerateMipmap", None, [U])
    tex = gen("glGenTextures")
    bind(0x0DE1, tex)
    texture_params()
    colors = [(240,0,0,255),(0,240,0,255),(0,0,240,255),(240,240,240,255)]
    raw = bytes(x for y in range(4) for x0 in range(4) for x in colors[(y//2)*2+x0//2])
    texture_image(raw,4,4)
    generate(0x0DE1)
    samples=[]
    for value in (1,1.5,2):
        lod(loc, value)
        draw()
        samples.append(pixel())
    texture_update(bytes((0,80,160,255))*16,4,4)
    generate(0x0DE1)
    draw()
    updated=pixel()
    immutable=gen("glGenTextures")
    bind(0x0DE1, immutable)
    texture_params()
    g("glTexStorage2D", None, [U,I,U,I,I])(0x0DE1,3,0x8058,4,4)
    texture_update(bytes((20,40,60,255))*4,2,2,1)
    lod(loc,1)
    draw()
    storage=pixel()
    p2=program(MIP_V,IMPLICIT_F)
    attrib(p2,"p",POS,2)
    tex2=gen("glGenTextures")
    bind(0x0DE1,tex2)
    texture_params(0x2700)
    raw=bytes(c for y in range(4) for x in range(4) for c in ((200,0,0,255) if (x+y)%2 else (0,200,0,255)))
    texture_image(raw,4,4)
    generate(0x0DE1)
    draw()
    implicit=pixel()
    return {"explicit":samples,"updated":updated,"immutable":storage,"implicit":implicit}

INTEGER_V = "#version 300 es\nlayout(location=0) in vec2 p;layout(location=4) in uvec2 ids;layout(location=5) in ivec2 signedData;uniform uint mask;flat out uint tag;flat out int signedTag;void main(){tag=(ids.x&mask)^ids.y;signedTag=signedData.x+signedData.y;gl_Position=vec4(p,0.0,1.0);}"
INTEGER_F = "#version 300 es\nprecision highp float;precision highp int;flat in uint tag;flat in int signedTag;out vec4 o;void main(){if(tag==0xe0d0c0b0u){if(signedTag== -16777214){o=vec4(0,1,0,1);}else{o=vec4(0,0,1,1);}}else{o=vec4(1,0,0,1);}}"


def integer():
    p=program(INTEGER_V,INTEGER_F)
    attrib(p,"p",POS,2)
    attrib(p,"signedData",struct.pack("<6i",0,0,1,1,-16777217,3),2,0x1404,True)
    attrib(p,"ids",struct.pack("<6I",0,0,1,1,0xffffffff,0x10203040),2,0x1405,True)
    mask=g("glGetUniformLocation",I,[U,C.c_char_p])(p,b"mask")
    g("glUniform1ui",None,[I,U])(mask,0xf0f0f0f0)
    draw()
    before=pixel()
    data=C.create_string_buffer(struct.pack("<6I",0,0,1,1,0xffffffff,0x10203041))
    g("glBufferSubData",None,[U,S,S,P])(0x8892,0,24,data)
    draw()
    return {"before":before,"after":pixel(),"unsignedLocation":g("glGetAttribLocation",I,[U,C.c_char_p])(p,b"ids"),"signedLocation":g("glGetAttribLocation",I,[U,C.c_char_p])(p,b"signedData")}

if __name__ == "__main__":
    try:
        result = context()
    except (OSError, AssertionError) as error:
        # Capability unavailable is distinct from a shader, API or pixel
        # failure after a genuine native GLES context has been created.
        print("native EGL/GLES context unavailable", file=sys.stderr)
        sys.exit(77)
    kind = sys.argv[1]
    result[kind] = {"ubo": ubo, "mip": mip, "integer": integer}[kind]()
    print(json.dumps(result))
