r"""Compare ordered plain compositing with the immediate draw walk.

Set VSFILTERMOD_DLL and run python -B tests/t_plain_batch.py on Win64 AVX2.
The offscreen \cast0 entry sets a scene flag, disabling plain batching
without changing the layers or the dither indices of the visible lines.
"""
import ctypes as C
import numpy as np
from csri import Dll, Frame
from head import head


W, H = 429, 237
DLL = Dll()
LINE = 'Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,'
MARKER = LINE + r'{\an7\pos(-800,-800)\cast0}x' + '\n'
BACK = np.random.default_rng(51).integers(0, 256, (H, W, 4), np.uint8)


def draw(script, ms, reverse):
    storage = np.full((H + 2, W + 7, 4), 109, np.uint8)
    view = storage[1:-1, 3:-4]
    if reverse:
        view = view[::-1]
    view[:] = BACK
    frame = Frame(0x102)
    frame.planes[0], frame.strides[0] = view.ctypes.data, view.strides[0]
    script.d.csri_render(script.p, C.byref(frame), ms / 1000.)
    assert (storage[[0, -1]] == 109).all()
    assert (storage[:, :3] == 109).all() and (storage[:, -4:] == 109).all()
    assert np.any(view != BACK)
    return view


def compare(name, lines):
    text = head(W, H, '') + ''.join(LINE + line + '\n' for line in lines)
    a, b = [DLL.open((text + extra).encode('utf-8-sig'), None, W, H) for extra in ('', MARKER)]
    try:
        for i, ms in enumerate((0, 177, 742, 1380, 1979, 742, 742, 120)):
            got, ref = [draw(s, ms, i % 2) for s in (a, b)]
            assert np.array_equal(got, ref), (name, ms, np.count_nonzero(got != ref))
        print('ok', name)
    finally:
        a.close()
        b.close()


base = r'{\move(111,68,283,166)\bord7\shad3\alpha&H58&\frz13\1c&HBA3051&}Blend'
song = r'{\pos(202,116)\1a&H32&\2a&H90&\bord4\kf163}Sing{\kf37}!'
phase = r'{\pos(222,89)\xshad3.5\yshad-4.25\clip(2,63,427,124)\bord6}Phase'
compare('split, clip and replacement', [base, song, phase, base, song])
for effect in (r'\dither1\blur2', r'\clip(m 0 0 l 388 9 393 230 30 210)', r'\blend(add)'):
    compare(effect, [base, song, r'{\pos(209,103)' + effect + '}Tint', phase])
compare('queue boundary', [
    r'{\pos(%d,%d)\fs41\bord2\alpha&H60&\1c&H%06X&}AB' %
    (12 + 37 * (i % 12), 13 + 29 * (i % 8), i * 39127) for i in range(80)
])

# Cross both the inline queue boundary and the bounded extension.
# Keep the masks overlapping, with an opaque and a translucent paint.
for length in (191, 192, 193, 1023, 1024, 1025, 1535, 1536, 1537):
    lines = []
    for i in range(length):
        x, y = 6 + i * 23 % 393, 7 + i * 43 % 197
        tags = (r'{\an7\move(%d,%d,%d,%d)\p1\bord0\shad0\1c&H%06X&\1a&H%02X&}'
                % (x, y, x+8, y+5, i*39127 & 0xffffff, i*17 % 251))
        lines.append(tags + 'm 0 0 l 24 0 24 27 0 27')
    compare('moving solids %d' % length, lines)
