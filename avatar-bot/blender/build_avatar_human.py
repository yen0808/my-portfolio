# 替身機器人：寫實比例人形＋骨架（Blender 4.x / 5.x）
# 在 Blender 的 Scripting 分頁按「執行」即可；完成後在「下載/avatar-human」產生 .glb 與 .blend
# 骨架關節位置與 my-portfolio /avatar-bot/ 的機器人節點完全相同，網頁可直接一對一套用
import bpy, bmesh, math, os
import numpy as np
from mathutils import Vector, Quaternion, Matrix

OUT_DIR = os.environ.get("AVATAR_OUT") or os.path.join(os.path.expanduser("~"), "Downloads", "avatar-human")
SKIN = (0.80, 0.66, 0.55, 1.0)     # 中性膚色
RES = 0.003                        # 身體曲面解析度（公尺）
SMOOTH_IT = 80                     # 權重抹勻次數

# ---------- 清空場景 ----------
if bpy.context.object and bpy.context.object.mode != 'OBJECT':
    bpy.ops.object.mode_set(mode='OBJECT')
for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)
for coll in (bpy.data.meshes, bpy.data.metaballs, bpy.data.armatures, bpy.data.materials):
    for d in list(coll):
        if d.users == 0:
            coll.remove(d)
scene = bpy.context.scene

# three.js 座標（y 朝上、角色面向 +z）→ Blender（z 朝上、面向 -y）
def P(x, y, z):
    return Vector((x, -z, y))

# ---------- 與網頁相同的骨架尺寸 ----------
TH, SH, ANK = 0.44, 0.43, 0.09
HIP_H = TH + SH + ANK + 0.04
UA, FA = 0.28, 0.26
FINGERS = [  # base = [沿手指, 拇指側, 手掌法線]
    dict(name="thumb",  base=(0.022, 0.03, -0.01), len=(0.042, 0.032, 0.026), r=0.0108),
    dict(name="index",  base=(0.092, 0.031, 0.0),  len=(0.040, 0.024, 0.019), r=0.0092),
    dict(name="middle", base=(0.097, 0.010, 0.0),  len=(0.045, 0.028, 0.020), r=0.0095),
    dict(name="ring",   base=(0.093, -0.011, 0.0), len=(0.042, 0.026, 0.019), r=0.0090),
    dict(name="pinky",  base=(0.083, -0.030, 0.0), len=(0.032, 0.019, 0.017), r=0.0080),
]
SIDES = {1: "L", -1: "R"}
HAND_Y = HIP_H + 0.06 + 0.11 + 0.10 + 0.17      # 肩、手的高度 = 1.44
# 模型的拇指自然朝前外、微朝掌心（網頁中拇指以方向對齊，不受這個靜止角度影響）
THUMB_DIR = Vector((0.70, -0.25, 0.65)).normalized()   # (沿手指, 掌法線(+y=手背), 拇指側)

# 關節（three 座標）
J = {}
J["hips"] = (0, HIP_H, 0)
J["spine1"] = (0, HIP_H + 0.06, 0)
J["spine2"] = (0, HIP_H + 0.17, 0)
J["chest"] = (0, HIP_H + 0.27, 0)
J["neck"] = (0, HIP_H + 0.51, 0)
J["head"] = (0, HIP_H + 0.58, 0)
J["head_end"] = (0, HIP_H + 0.80, 0)
for s, n in SIDES.items():
    J["upperarm_" + n] = (s * 0.215, HAND_Y, 0)
    J["forearm_" + n] = (s * (0.215 + UA), HAND_Y, 0)
    J["hand_" + n] = (s * (0.215 + UA + FA), HAND_Y, 0)
    J["thigh_" + n] = (s * 0.1, HIP_H - 0.04, 0)
    J["shin_" + n] = (s * 0.1, HIP_H - 0.04 - TH, 0)
    J["foot_" + n] = (s * 0.1, HIP_H - 0.04 - TH - SH, 0)
    J["foot_end_" + n] = (s * 0.1, 0.02, 0.17)

# 手指每一節的起點（three 座標）與方向
def finger_chain(s, f):
    hx, hy, hz = J["hand_" + SIDES[s]]
    b = f["base"]
    p = Vector((hx + s * b[0], hy + b[2], hz + b[1]))
    if f["name"] == "thumb":
        d = Vector((s * THUMB_DIR.x, THUMB_DIR.y, THUMB_DIR.z))
    else:
        d = Vector((s, 0, 0))
    pts = [p.copy()]
    for L in f["len"]:
        p = p + d * L
        pts.append(p.copy())
    return pts, d

# ================= 身體（metaball）=================
mb = bpy.data.metaballs.new("BodyMeta")
mb.resolution = RES
mb.render_resolution = RES
mb.threshold = 0.6
mb_ob = bpy.data.objects.new("BodyMeta", mb)
scene.collection.objects.link(mb_ob)
K = 1 / 0.575   # 單一元素：曲面約在 0.575 × radius

def ell(c, ax, rot=None, neg=False):
    e = mb.elements.new(type='ELLIPSOID')
    e.use_negative = neg
    e.co = P(*c)
    e.radius = K
    e.size_x, e.size_y, e.size_z = ax[0], ax[2], ax[1]   # three (x, y, z) 半軸 → Blender (x, 深度, 高度)
    if rot:
        e.rotation = rot

def cap(a, b, r):
    A, B = P(*a), P(*b)
    v = B - A
    e = mb.elements.new(type='CAPSULE')
    e.co = (A + B) / 2
    e.radius = r * K
    e.size_x = v.length / 2
    e.rotation = Vector((1, 0, 0)).rotation_difference(v.normalized())

# 軀幹
ell((0, 0.965, -0.01), (0.140, 0.085, 0.092))      # 骨盆
ell((0, 1.025, 0.02), (0.118, 0.065, 0.080))       # 下腹
ell((0, 1.115, 0.0), (0.112, 0.090, 0.080))        # 腰
ell((0, 1.265, 0.0), (0.135, 0.150, 0.095))        # 胸廓
ell((0, 1.38, -0.01), (0.155, 0.058, 0.080))       # 肩帶
ell((0, 1.445, -0.03), (0.095, 0.045, 0.052))      # 斜方肌
cap((0, 1.44, -0.02), (0, 1.60, 0.0), 0.058)       # 頸
for s in (1, -1):
    ell((s * 0.07, 0.93, -0.055), (0.072, 0.082, 0.062))   # 臀
    ell((s * 0.068, 1.33, 0.045), (0.070, 0.052, 0.045))   # 胸大肌
    ell((s * 0.205, 1.42, 0.0), (0.050, 0.054, 0.052))     # 三角肌
# 頭
ell((0, 1.712, -0.015), (0.078, 0.090, 0.098))     # 顱
ell((0, 1.662, 0.030), (0.064, 0.074, 0.068))      # 臉
ell((0, 1.720, 0.042), (0.064, 0.046, 0.052))      # 額
ell((0, 1.618, 0.035), (0.054, 0.034, 0.056))      # 下顎
ell((0, 1.598, 0.074), (0.022, 0.018, 0.018))      # 下巴
ell((0, 1.700, 0.072), (0.050, 0.012, 0.020))      # 眉弓
cap((0, 1.692, 0.090), (0, 1.657, 0.104), 0.0080)  # 鼻樑
ell((0, 1.652, 0.099), (0.013, 0.011, 0.012))      # 鼻頭
ell((0, 1.626, 0.090), (0.020, 0.008, 0.008))      # 嘴唇
for s in (1, -1):
    ell((s * 0.077, 1.665, -0.005), (0.012, 0.028, 0.019))  # 耳
# 手臂
for s in (1, -1):
    x0 = 0.215
    cap((s * (x0 + 0.005), HAND_Y, 0), (s * (x0 + UA - 0.015), HAND_Y, 0), 0.040)
    ell((s * 0.34, HAND_Y, 0.012), (0.090, 0.044, 0.040))      # 肱二頭肌
    ell((s * 0.33, HAND_Y + 0.004, -0.018), (0.100, 0.040, 0.034))  # 肱三頭肌
    ell((s * (x0 + UA), HAND_Y, -0.006), (0.036, 0.036, 0.036))     # 肘
    ell((s * 0.565, HAND_Y, 0.0), (0.085, 0.044, 0.041))      # 前臂近端
    cap((s * 0.50, HAND_Y, 0), (s * 0.74, HAND_Y, 0), 0.027)  # 前臂
    hx = 0.215 + UA + FA
    ell((s * (hx - 0.002), HAND_Y, 0), (0.020, 0.017, 0.026))       # 手腕
    ell((s * (hx + 0.048), HAND_Y, 0.0), (0.050, 0.015, 0.043))     # 手掌
    ell((s * (hx + 0.036), HAND_Y - 0.010, 0.026), (0.032, 0.015, 0.020))  # 大魚際
    ell((s * (hx + 0.045), HAND_Y - 0.008, -0.030), (0.034, 0.012, 0.015)) # 小魚際
# 腿
for s in (1, -1):
    hy = HIP_H - 0.04
    ell((s * 0.095, 0.80, 0.005), (0.082, 0.170, 0.085))     # 大腿
    cap((s * 0.1, hy - 0.01, 0), (s * 0.1, hy - TH + 0.01, 0), 0.052)
    ell((s * 0.1, 0.63, 0.008), (0.060, 0.090, 0.062))     # 大腿下段
    ell((s * 0.1, hy - TH, 0.010), (0.037, 0.040, 0.038))    # 膝
    ell((s * 0.1, 0.38, -0.02), (0.055, 0.110, 0.058))       # 小腿肚
    cap((s * 0.1, hy - TH - 0.02, 0), (s * 0.1, 0.11, 0), 0.037)
    ell((s * 0.1, 0.085, -0.005), (0.032, 0.034, 0.034))     # 踝
    ell((s * 0.1, 0.045, -0.035), (0.031, 0.040, 0.040))     # 腳跟
    ell((s * 0.1, 0.036, 0.060), (0.041, 0.029, 0.100))      # 足背
    ell((s * 0.1, 0.020, 0.150), (0.041, 0.017, 0.034))      # 腳趾

bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()
body_me = bpy.data.meshes.new_from_object(mb_ob.evaluated_get(dg))
bpy.data.objects.remove(mb_ob, do_unlink=True)
bpy.data.metaballs.remove(mb)
body = bpy.data.objects.new("Body", body_me)
scene.collection.objects.link(body)

bm = bmesh.new(); bm.from_mesh(body_me)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=RES * 0.05)
bm.to_mesh(body_me); bm.free()

def apply_mod(ob, mod):
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    bpy.ops.object.modifier_apply(modifier=mod.name)

m = body.modifiers.new("Smooth", 'SMOOTH'); m.factor = 0.5; m.iterations = 4
apply_mod(body, m)
# 軀幹與腿再多抹平一些，去掉橢球堆疊的環紋（臉和手不動）
zone = body.vertex_groups.new(name="smoothzone")
for v in body_me.vertices:
    x, y, z = v.co.x, v.co.z, -v.co.y
    w = 0.0
    if 0.15 < y < 1.40 and abs(x) < 0.24:
        w = 1.0
    if w:
        zone.add([v.index], w, 'REPLACE')
m = body.modifiers.new("Smooth2", 'SMOOTH'); m.factor = 0.8; m.iterations = 30; m.vertex_group = "smoothzone"
apply_mod(body, m)
vg = body.vertex_groups.get("smoothzone")
if vg:
    body.vertex_groups.remove(vg)
m = body.modifiers.new("Decimate", 'DECIMATE'); m.ratio = min(1.0, 40000 / max(1, len(body_me.polygons)))
apply_mod(body, m)

# ================= 手指（每根一條漸細管，根部埋進手掌）=================
SEG = 14
def finger_mesh(s, f):
    pts, d = finger_chain(s, f)
    d = d.normalized()
    up = Vector((0, 1, 0))                     # three：手背朝 +y
    side = d.cross(up).normalized()
    up = side.cross(d).normalized()
    total = sum(f["len"])
    thumb = f["name"] == "thumb"
    r0 = f["r"] * (1.45 if thumb else 1.0)
    start = -0.014 if not thumb else -0.004
    # 半徑沿長度：關節處微凸、指尖收細
    def radius(t):
        ts = [0, f["len"][0], f["len"][0] + f["len"][1], total]
        base = r0 * (1 - 0.32 * max(0, t) / total)
        if thumb:
            base = r0 * (1 - 0.45 * max(0, t) / total)
        bump = sum(0.06 * math.exp(-((t - j) / 0.006) ** 2) for j in ts[1:3])
        return base * (1 + bump)
    stations = []
    n = 34
    for i in range(n + 1):
        stations.append(start + (total - start) * i / n)
    verts, faces, tvals = [], [], []
    for t in stations:
        r = radius(t)
        c = pts[0] + d * t
        for k in range(SEG):
            a = 2 * math.pi * k / SEG
            v = c + side * math.cos(a) * r + up * math.sin(a) * r * 0.86
            verts.append(v); tvals.append(t)
    # 指尖半球
    rt = radius(total)
    tip_rings = 5
    for i in range(1, tip_rings + 1):
        ang = (math.pi / 2) * i / (tip_rings + 1)
        r = rt * math.cos(ang)
        c = pts[0] + d * (total + rt * 0.9 * math.sin(ang))
        for k in range(SEG):
            a = 2 * math.pi * k / SEG
            verts.append(c + side * math.cos(a) * r + up * math.sin(a) * r * 0.86); tvals.append(total)
    tip = len(verts); verts.append(pts[0] + d * (total + rt * 0.9)); tvals.append(total)
    rings = n + 1 + tip_rings
    for i in range(rings - 1):
        for k in range(SEG):
            a = i * SEG + k; b = i * SEG + (k + 1) % SEG
            faces.append((a, b, b + SEG, a + SEG))
    last = (rings - 1) * SEG
    for k in range(SEG):
        faces.append((last + k, last + (k + 1) % SEG, tip))
    root = len(verts); verts.append(pts[0] + d * (start - 0.002)); tvals.append(start)
    for k in range(SEG):
        faces.append(((k + 1) % SEG, k, root))
    if s < 0:   # 鏡像後翻轉面向
        faces = [tuple(reversed(fc)) for fc in faces]
    me = bpy.data.meshes.new(f"{f['name']}_{SIDES[s]}")
    me.from_pydata([P(*v) for v in verts], [], faces)
    me.update()
    ob = bpy.data.objects.new(me.name, me)
    scene.collection.objects.link(ob)
    return ob, tvals

finger_objs = []
for s in (1, -1):
    for f in FINGERS:
        ob, tv = finger_mesh(s, f)
        finger_objs.append((ob, s, f, tv))

# ================= 骨架 =================
arm_data = bpy.data.armatures.new("AvatarRig")
rig = bpy.data.objects.new("AvatarRig", arm_data)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
for o in bpy.context.selected_objects:
    o.select_set(False)
rig.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
eb = arm_data.edit_bones
def bone(name, head, tail, parent=None):
    b = eb.new(name)
    b.head = P(*head) if not isinstance(head, Vector) else head
    b.tail = P(*tail) if not isinstance(tail, Vector) else tail
    b.roll = 0
    if parent:
        b.parent = eb[parent]; b.use_connect = False
    return b
bone("hips", J["hips"], J["spine1"])
bone("spine1", J["spine1"], J["spine2"], "hips")
bone("spine2", J["spine2"], J["chest"], "spine1")
bone("chest", J["chest"], J["neck"], "spine2")
bone("neck", J["neck"], J["head"], "chest")
bone("head", J["head"], J["head_end"], "neck")
FINGER_BONES = {}
for s, n in SIDES.items():
    bone("upperarm_" + n, J["upperarm_" + n], J["forearm_" + n], "chest")
    bone("forearm_" + n, J["forearm_" + n], J["hand_" + n], "upperarm_" + n)
    hx, hy, hz = J["hand_" + n]
    bone("hand_" + n, J["hand_" + n], (hx + s * 0.097, hy, hz + 0.01), "forearm_" + n)
    for f in FINGERS:
        pts, d = finger_chain(s, f)
        parent = "hand_" + n
        names = []
        for j in range(3):
            bn = f"{f['name']}{j + 1}_{n}"
            bone(bn, P(*pts[j]), P(*pts[j + 1]), parent)
            parent = bn; names.append(bn)
        FINGER_BONES[(s, f["name"])] = names
    bone("shoulder_" + n, J["upperarm_" + n], (s * 0.33, HAND_Y, 0), "chest")      # 輔助骨：轉上臂的一半
    bone("thigh_" + n, J["thigh_" + n], J["shin_" + n], "hips")
    bone("hipjoint_" + n, J["thigh_" + n], (s * 0.1, 0.80, 0), "hips")              # 輔助骨：轉大腿的一半
    bone("shin_" + n, J["shin_" + n], J["foot_" + n], "thigh_" + n)
    bone("foot_" + n, J["foot_" + n], J["foot_end_" + n], "shin_" + n)
# 每根骨頭的 roll 設成 Z 軸最接近世界上方／前方，讓 Blender 裡好操作
for b in eb:
    b.align_roll(Vector((0, 0, 1)) if abs(b.vector.normalized().z) < 0.9 else Vector((0, -1, 0)))
bone_segments = {b.name: (b.head.copy(), b.tail.copy()) for b in eb}
bpy.ops.object.mode_set(mode='OBJECT')

# Blender 裡也讓輔助骨自動轉一半（網頁另外用程式算）
for s, n in SIDES.items():
    for helper, src in (("shoulder_" + n, "upperarm_" + n), ("hipjoint_" + n, "thigh_" + n)):
        c = rig.pose.bones[helper].constraints.new('COPY_ROTATION')
        c.target = rig; c.subtarget = src
        c.owner_space = c.target_space = 'LOCAL'
        c.influence = 0.5

# ================= 權重 =================
def ss(x):
    x = np.clip(x, 0, 1); return x * x * (3 - 2 * x)

def seg_dist(V, a, b):
    a = np.array(a); b = np.array(b); ab = b - a
    t = np.clip(((V - a) @ ab) / (ab @ ab), 0, 1)
    return np.linalg.norm(V - (a + t[:, None] * ab), axis=1)

def body_weights(ob):
    me = ob.data
    Vb = np.array([v.co[:] for v in me.vertices])
    # 轉回 three 座標好寫遮罩
    x, y, z = Vb[:, 0], Vb[:, 2], -Vb[:, 1]
    names, cols, masks = [], [], []
    def add(name, mask):
        a, b = bone_segments[name]
        d = np.maximum(seg_dist(Vb, a, b), 0.004)
        names.append(name); cols.append(mask / d ** 6); masks.append(mask)
    one = np.ones_like(x)
    add("head", ss((y - 1.56) / 0.04))
    add("neck", ss((y - 1.40) / 0.05) * ss((1.66 - y) / 0.04) * ss((0.12 - np.abs(x)) / 0.05))
    add("chest", ss((y - 1.15) / 0.06) * ss((1.62 - y) / 0.04) * ss((0.30 - np.abs(x)) / 0.06))
    add("spine2", ss((y - 1.05) / 0.05) * ss((1.42 - y) / 0.05) * ss((0.25 - np.abs(x)) / 0.05))
    add("spine1", ss((y - 0.95) / 0.05) * ss((1.30 - y) / 0.05))
    add("hips", ss((1.17 - y) / 0.05) * ss((y - 0.72) / 0.08))
    for s, n in SIDES.items():
        xs = x * s
        add("upperarm_" + n, ss((xs - 0.09) / 0.17) * ss((y - 1.22) / 0.08))
        add("forearm_" + n, ss((xs - 0.40) / 0.05))
        add("hand_" + n, ss((xs - 0.66) / 0.05))
        add(FINGER_BONES[(s, "thumb")][0], ss((xs - 0.74) / 0.02) * ss(z / 0.01))
        add("thigh_" + n, ss((xs + 0.02) / 0.03) * ss((1.0 - y) / 0.06))
        add("shin_" + n, ss((xs + 0.0) / 0.02) * ss((0.66 - y) / 0.05))
        add("foot_" + n, ss(xs / 0.02) * ss((0.2 - y) / 0.05))
    W = np.stack(cols, axis=1)
    M = np.stack(masks, axis=1)
    W = W / np.maximum(W.sum(axis=1, keepdims=True), 1e-30)
    # 沿網格把權重抹勻，關節彎曲時不會撕裂
    E = np.array([e.vertices[:] for e in me.edges])
    deg = np.bincount(E.ravel(), minlength=len(Vb)).astype(float)[:, None]
    for _ in range(SMOOTH_IT):
        acc = np.zeros_like(W)
        np.add.at(acc, E[:, 0], W[E[:, 1]]); np.add.at(acc, E[:, 1], W[E[:, 0]])
        W = 0.5 * W + 0.5 * acc / np.maximum(deg, 1)
        W = W * (M > 0.001)
        W = W / np.maximum(W.sum(axis=1, keepdims=True), 1e-30)
    # 肩與臀：把靠近軀幹那段的權重交給「半轉」輔助骨，舉手、抬腿時不凹陷
    for s, n in SIDES.items():
        xs = x * s
        ja = names.index("upperarm_" + n)
        h = ss((0.34 - xs) / 0.13)
        names.append("shoulder_" + n); W = np.column_stack([W, W[:, ja] * h]); W[:, ja] *= 1 - h
        jt = names.index("thigh_" + n)
        h = ss((y - 0.76) / 0.18)
        names.append("hipjoint_" + n); W = np.column_stack([W, W[:, jt] * h]); W[:, jt] *= 1 - h
    W[W < 0.02] = 0
    # 每點最多 4 根骨頭
    if W.shape[1] > 4:
        idx = np.argsort(-W, axis=1)[:, 4:]
        np.put_along_axis(W, idx, 0, axis=1)
    W = W / np.maximum(W.sum(axis=1, keepdims=True), 1e-30)
    groups = {nm: ob.vertex_groups.new(name=nm) for nm in names}
    for j, nm in enumerate(names):
        g = groups[nm]
        nz = np.nonzero(W[:, j])[0]
        for i in nz:
            g.add([int(i)], float(W[i, j]), 'REPLACE')

def finger_weights(ob, s, f, tvals):
    bones = FINGER_BONES[(s, f["name"])]
    hand = "hand_" + SIDES[s]
    gs = {nm: ob.vertex_groups.new(name=nm) for nm in [hand] + bones}
    L = f["len"]; j1, j2 = L[0], L[0] + L[1]
    bw = 0.006
    for i, t in enumerate(tvals):
        # 根部（埋在手掌裡）與手掌混合
        w_hand = float(ss((0.004 - t) / 0.012)) if f["name"] != "thumb" else 0.0
        a = float(ss((t - (j1 - bw)) / (2 * bw)))
        b = float(ss((t - (j2 - bw)) / (2 * bw)))
        w = [(1 - a), a * (1 - b), b]
        rest = 1 - w_hand
        gs[hand].add([i], w_hand, 'REPLACE') if w_hand > 0.01 else None
        for nm, wv in zip(bones, w):
            if wv * rest > 0.01:
                gs[nm].add([i], wv * rest, 'REPLACE')

body_weights(body)
for ob, s, f, tv in finger_objs:
    finger_weights(ob, s, f, tv)

# 合併成一個網格
bpy.ops.object.select_all(action='DESELECT')
for ob, *_ in finger_objs:
    ob.select_set(True)
body.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
for p in body.data.polygons:
    p.use_smooth = True
body.name = "AvatarHuman"; body.data.name = "AvatarHuman"

mat = bpy.data.materials.new("Skin")
if not mat.use_nodes:
    mat.use_nodes = True
bsdf = mat.node_tree.nodes.get("Principled BSDF")
bsdf.inputs["Base Color"].default_value = SKIN
bsdf.inputs["Roughness"].default_value = 0.55
body.data.materials.append(mat)

body.parent = rig
mod = body.modifiers.new("Armature", 'ARMATURE'); mod.object = rig

# ================= 匯出 =================
os.makedirs(OUT_DIR, exist_ok=True)
bpy.ops.object.select_all(action='DESELECT')
body.select_set(True); rig.select_set(True)
bpy.context.view_layer.objects.active = rig
glb = os.path.join(OUT_DIR, "avatar_human.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=True,
                          export_animations=False, export_yup=True)

# 存 .blend 前擺個自然站姿（不影響 glb）
bpy.ops.object.mode_set(mode='POSE')
pb = rig.pose.bones
for s, n in SIDES.items():
    pb["upperarm_" + n].rotation_mode = 'XYZ'
    q = Vector((s, 0, 0)).rotation_difference(Vector((s * 0.18, 0, -1)).normalized())
    pb["upperarm_" + n].rotation_mode = 'QUATERNION'
    # 世界旋轉 → 骨頭區域旋轉
    bm_ = pb["upperarm_" + n].bone.matrix_local.to_quaternion()
    pb["upperarm_" + n].rotation_quaternion = bm_.inverted() @ q @ bm_
    for f in FINGERS:
        for j, bn in enumerate(FINGER_BONES[(s, f["name"])]):
            pb[bn].rotation_mode = 'XYZ'
            pb[bn].rotation_euler = (0.25 if f["name"] == "thumb" else 0.3 + 0.05 * j, 0, 0)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT_DIR, "avatar_human.blend"))
print("AVATAR_DONE", glb, len(body.data.vertices), "verts", len(rig.data.bones), "bones")
