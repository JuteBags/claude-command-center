# Draws icon.ico (two linked rings on a dark tile). Run: python3 icon.py
import struct, zlib
def png(n):
    k = 4; rows = []
    def at(x, y):  # colour at a point of the unit square
        q = max(abs(x - .5) - .27, 0), max(abs(y - .5) - .27, 0)
        d = (q[0]**2 + q[1]**2) ** .5
        if d > .2: return (0, 0, 0, 0)
        for cx in (.375, .625):
            if abs(((x - cx)**2 + (y - .5)**2) ** .5 - .155) < .04: return (0xf3, 0xf2, 0xee, 255)
        return (0x74, 0x76, 0x7e, 255) if d > .18 else (0x1c, 0x1d, 0x21, 255)
    for y in range(n):
        r = b'\0'
        for x in range(n):
            p = [at((x + (i + .5) / k) / n, (y + (j + .5) / k) / n) for i in range(k) for j in range(k)]
            a = sum(c[3] for c in p)
            r += bytes([sum(c[i] * c[3] for c in p) // a if a else 0 for i in range(3)] + [a // len(p)])
        rows.append(r)
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0)) + ch(b'IDAT', zlib.compress(b''.join(rows), 9)) + ch(b'IEND', b'')
S = [16, 20, 24, 32, 48, 64, 256]; P = [png(n) for n in S]; o = 6 + 16 * len(S); h = struct.pack('<HHH', 0, 1, len(S)); b = b''
for n, p in zip(S, P): h += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(p), o + len(b)); b += p
open('icon.ico', 'wb').write(h + b)
