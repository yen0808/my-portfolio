# 從 McBopomofo（MIT）資料產生眼控注音用的精簡字典
import json, re, math, collections, sys
import os
D = os.environ.get("MCBOPOMOFO_DATA", "McBopomofo/Source/Data/")   # McBopomofo 的 Source/Data 資料夾
TONES = "ˊˇˋ˙"
strip = lambda z: z.translate({ord(t): None for t in TONES})
ZY = set("ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙㄧㄨㄩㄚㄛㄜㄝㄞㄟㄠㄡㄢㄣㄤㄥㄦ")
occ = {}
for line in open(D+"phrase.occ", encoding="utf-8"):
    p = line.split()
    if len(p) == 2 and p[1].isdigit(): occ[p[0]] = int(p[1])
# 字 → 讀音（僅 big5 常用字）
readings = collections.defaultdict(set)
for line in open(D+"BPMFBase.txt", encoding="utf-8"):
    p = line.split()
    if len(p) < 5 or p[-1] != "big5" or len(p[0]) != 1: continue
    s = strip(p[1])
    if not s or any(c not in ZY for c in s): continue
    readings[p[0]].add(s)
# 讀音頻率：用詞語的注音把詞頻分給每個字的讀音
rf = collections.Counter()
for line in open(D+"BPMFMappings.txt", encoding="utf-8"):
    p = line.split()
    w, zs = p[0], p[1:]
    if len(w) != len(zs) or w not in occ: continue
    for ch, z in zip(w, zs): rf[(ch, strip(z))] += occ[w]
syl = collections.defaultdict(list)
for ch, rs in readings.items():
    f = occ.get(ch, 0)
    if f < 3: continue
    tot = sum(rf[(ch, r)] for r in rs)
    for r in rs:
        share = (rf[(ch, r)] + 1) / (tot + len(rs)) if tot else 1/len(rs)
        if len(rs) > 1 and tot > 50 and share < 0.02: continue      # 很罕用的破音讀法不列
        syl[r].append((f*share, ch))
sylout = {s: "".join(c for _, c in sorted(v, reverse=True)[:60]) for s, v in syl.items()}
# 下一字：兩字詞頻 → 每個首字最常接的字
chars = set(ch for v in syl.values() for _, ch in v)
nxt = collections.defaultdict(collections.Counter)
for w, c in occ.items():
    if len(w) == 2 and w[0] in chars and w[1] in chars: nxt[w[0]][w[1]] += c
firsts = sorted(nxt, key=lambda ch: -occ.get(ch, 0))[:3500]
biout = {ch: "".join(c for c, _ in nxt[ch].most_common(24)) for ch in firsts}
start = "".join(sorted(chars, key=lambda ch: -occ.get(ch, 0))[:40])
rank = "".join(sorted(chars, key=lambda ch: -occ.get(ch, 0)))
out = {"v":1, "src":"Derived from McBopomofo data, MIT License, (c) 2011-2026 Mengjuei Hsieh et al.", "syl":sylout, "bi":biout, "rank":rank}
js = json.dumps(out, ensure_ascii=False, separators=(",",":"))
open(sys.argv[1], "w", encoding="utf-8").write(js)
print("syllables", len(sylout), "chars", len(chars), "bi", len(biout), "bytes", len(js.encode()))
print("ㄨㄛ", sylout.get("ㄨㄛ","")[:12], "| ㄇㄣ", sylout.get("ㄇㄣ","")[:8], "| ㄉㄜ", sylout.get("ㄉㄜ","")[:8], "| ㄌㄧㄠ", sylout.get("ㄌㄧㄠ","")[:8], "| ㄎㄜ", sylout.get("ㄎㄜ","")[:8])
print("我→", biout.get("我"), "| 口→", biout.get("口"), "| 幫→", biout.get("幫"))
