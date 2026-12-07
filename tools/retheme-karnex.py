"""Turn the studio's dark CSS into the light KARNEX theme, in place.
Colours are rewritten by the property they sit in: backgrounds go light,
text and lines go dark, brand-like blues become the KARNEX blue, and the
hardware viewer (board, 3D, wiring drawings) keeps its dark look."""
import re, sys, colorsys

NAVY_H = 228/360  # KARNEX blue hue
SKIP_SEL = re.compile(r'(^|[\s,>+~(])\.(pcb|stage3d|wire|ecu-|hsim|simb|sim3d|board3d|harn)')
HEX = re.compile(r'#([0-9a-fA-F]{3,8})\b')
RGBA = re.compile(r'rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+%?)\s*)?\)')

def parse_hex(h):
    if len(h) in (3, 4): h = ''.join(c*2 for c in h)
    r, g, b = (int(h[i:i+2], 16) for i in (0, 2, 4))
    a = int(h[6:8], 16)/255 if len(h) == 8 else 1.0
    return r, g, b, a

def fmt(r, g, b, a):
    r, g, b = (max(0, min(255, round(x))) for x in (r, g, b))
    if a >= .999: return '#%02x%02x%02x' % (r, g, b)
    return 'rgba(%d, %d, %d, %s)' % (r, g, b, ('%.3f' % a).rstrip('0').rstrip('.'))

def hls(r, g, b): return colorsys.rgb_to_hls(r/255, g/255, b/255)
def rgb(h, l, s): return [x*255 for x in colorsys.hls_to_rgb(h, l, s)]

def kind_of(prop):
    p = prop.lower()
    if 'shadow' in p: return 'shadow'
    if p.startswith('background') or p in ('--bg', ) : return 'bg'
    if p in ('color', 'fill', 'stroke', 'caret-color', 'text-decoration-color', '-webkit-text-fill-color'): return 'fg'
    if 'border' in p or 'outline' in p: return 'line'
    return 'fg'

def conv(r, g, b, a, kind):
    out = list(_conv(r, g, b, a, kind))
    return out if len(out) == 4 else out + [a]

def _conv(r, g, b, a, kind):
    h, l, s = hls(r, g, b)
    sat = s if 0 < l < 1 else 0
    neutral = sat < .28 or (l < .14) or (l > .92)
    if kind == 'shadow':
        return 20, 32, 74, min(a, 1) * .35
    if a < .999:  # translucent overlays
        if l > .6:   # white glass on dark -> navy tint on light
            if kind == 'bg':  return 39, 60, 143, min(a * .55, .5)
            return 39, 60, 143, min(a * 1.1 + .04, .9)
        if l < .2:   # dark wells / backdrops
            if kind == 'bg':
                if a > .7: return 255, 255, 255, .9   # solid-ish panels -> white
                return 20, 32, 74, a * .22           # dim backdrops / wells
            return 20, 32, 74, a * .5
        # tinted (accent) translucent fills keep hue, softer on light
        if kind == 'bg': return (*rgb(h, max(l, .45), sat), min(a * .9, .35))
        nl = min(l, .42)
        return (*rgb(h, nl, max(sat, .5)), min(a + .15, 1))
    if neutral:
        if kind == 'bg':
            nl = 1 - l * .28 if l < .5 else 1 - (1 - l) * .2
            return rgb(NAVY_H, min(.995, max(.9, nl)), .35)
        if kind == 'line':
            return rgb(NAVY_H, .86 if l < .5 else .55, .3)
        # text: light -> dark navy, dark -> light
        nl = 1 - l
        nl = min(.5, .12 + (1 - l)) if l > .5 else max(.75, nl)
        return rgb(NAVY_H, nl, .45)
    # saturated colours
    if kind == 'bg':
        if l < .35:  # dark tinted chips/badges -> pale tint
            return rgb(h, .93, min(.75, sat + .2))
        return rgb(h, min(l, .55), sat)       # solid accent fills stay vivid
    if kind == 'line':
        return rgb(h, min(max(l, .5), .62) if l < .35 else min(l, .58), sat)
    return rgb(h, min(l, .36), min(1, sat + .1))  # text: dark enough on white

def conv_value(prop, val):
    kind = kind_of(prop)
    def h_sub(m):
        return fmt(*conv(*parse_hex(m.group(1)), kind))
    def r_sub(m):
        a = m.group(4); a = 1.0 if a is None else (float(a[:-1])/100 if a.endswith('%') else float(a))
        return fmt(*conv(float(m.group(1)), float(m.group(2)), float(m.group(3)), a, kind))
    val = HEX.sub(h_sub, val)
    return RGBA.sub(r_sub, val)

def run(text):
    out, i, stack = [], 0, []
    sel_start = 0
    n = len(text)
    buf = ''
    # simple scanner: track selectors and rewrite declarations inside rule blocks
    pos = 0
    res = []
    while pos < n:
        if text.startswith('/*', pos):
            e = text.find('*/', pos + 2); e = n if e < 0 else e + 2
            res.append(text[pos:e]); pos = e; continue
        c = text[pos]
        if c == '{':
            prelude = ''.join(res[sel_start:]) if False else None
            stack.append(buf.strip()); buf = ''; res.append(c); pos += 1; continue
        if c == '}':
            if stack: stack.pop()
            buf = ''; res.append(c); pos += 1; continue
        if stack and not stack[-1].startswith('@') :
            # inside a rule: read a declaration up to ; or }
            m = re.match(r'\s*([-\w]+)\s*:\s*', text[pos:])
            if m:
                end = pos + m.end()
                depth = 0; j = end
                while j < n:
                    ch = text[j]
                    if ch == '(': depth += 1
                    elif ch == ')': depth -= 1
                    elif ch in ';}' and depth == 0: break
                    j += 1
                prop, val = m.group(1), text[end:j]
                sel = stack[-1]
                if not SKIP_SEL.search(sel) and not prop.startswith('--light') and prop not in ('--env-0','--env-1'):
                    val = conv_value(prop, val)
                res.append(text[pos:end] + val); pos = j; continue
        buf += c; res.append(c); pos += 1
    return ''.join(res)

for f in sys.argv[1:]:
    t = open(f, encoding='utf-8').read()
    open(f, 'w', encoding='utf-8').write(run(t))
    print('rethemed', f)
