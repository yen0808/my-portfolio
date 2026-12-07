# 替身機器人：人形科技感機器人（白色外殼＋深色關節＋黑色面罩）＋骨架（Blender 4.2 以上 / 5.x）
# 在 Blender 的 Scripting 分頁按「執行」即可；完成後在「下載/avatar-robot」產生 .glb 與 .blend
# 骨架與 my-portfolio /avatar-bot/ 的機器人節點完全相同（關節位置、名稱一樣），網頁直接一對一套用
# 每塊外殼都是硬殼，100% 跟著一根骨頭走，所以彎手肘、彎腰時不會像橡皮一樣變形
import bpy, bmesh, math, os
from mathutils import Vector, Matrix

OUT_DIR = os.environ.get("AVATAR_OUT") or os.path.join(os.path.expanduser("~"), "Downloads", "avatar-robot")

# ---------- 清空場景 ----------
if bpy.context.object and bpy.context.object.mode != 'OBJECT':
    bpy.ops.object.mode_set(mode='OBJECT')
for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)
for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.materials):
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
THUMB_DIR = Vector((0.70, -0.25, 0.65)).normalized()   # (沿手指, 掌法線(+y=手背), 拇指側)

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

def finger_chain(s, f):
    hx, hy, hz = J["hand_" + SIDES[s]]
    b = f["base"]
    p = Vector((hx + s * b[0], hy + b[2], hz + b[1]))
    d = Vector((s * THUMB_DIR.x, THUMB_DIR.y, THUMB_DIR.z)) if f["name"] == "thumb" else Vector((s, 0, 0))
    pts = [p.copy()]
    for L in f["len"]:
        p = p + d * L
        pts.append(p.copy())
    return pts, d

# ================= 材質 =================
def material(name, color, metal, rough, emit=None):
    m = bpy.data.materials.new(name)
    if not m.use_nodes:
        m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = color
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = emit
        b.inputs["Emission Strength"].default_value = 3.0
    return m

MAT = {
    "shell": material("Shell", (0.86, 0.88, 0.91, 1), 0.15, 0.26),     # 白色外殼
    "trim":  material("Trim",  (0.42, 0.45, 0.50, 1), 0.55, 0.35),     # 灰色飾板
    "dark":  material("Joint", (0.035, 0.04, 0.05, 1), 0.65, 0.38),    # 深色關節、腰
    "visor": material("Visor", (0.005, 0.006, 0.01, 1), 0.9, 0.08),    # 黑色面罩
    "glow":  material("Glow",  (0.18, 0.77, 1.0, 1), 0.0, 0.4, (0.18, 0.77, 1.0, 1)),  # 發光條（網頁會換成配色）
}

# ================= 幾何小工具（全部用 three 座標寫）=================
def frame(o, along, up=(0, 1, 0)):
    """以 o 為原點、along 為 x 軸、儘量朝 up 為 y 軸的座標系"""
    a = Vector(along).normalized()
    u = Vector(up)
    if abs(a.dot(u.normalized())) > 0.95:
        u = Vector((0, 0, 1))
    z = a.cross(u).normalized()
    u = z.cross(a).normalized()
    M = Matrix((a, u, z)).transposed().to_4x4()
    M.translation = Vector(o)
    return M

IDENT = Matrix.Identity(4)

def rbox(size, r, seg=3, at=(0, 0, 0), M=IDENT, taper=None):
    """圓角方塊；size 為 (x, y, z) 全長；taper(local) 可改形"""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    r = min(r, min(size) * 0.49)
    bmesh.ops.bevel(bm, geom=list(bm.verts) + list(bm.edges), offset=r, segments=seg,
                    affect='EDGES', profile=0.5)
    if taper:
        for v in bm.verts:
            v.co = taper(v.co.copy(), size)
    for v in bm.verts:
        v.co = M @ (v.co + Vector(at))
    return bm

def lathe(prof, M=IDENT, seg=28, flat=1.0, wide=1.0):
    """沿 x 軸旋轉成形；prof = [(x, 半徑)...]，頭尾半徑為 0 會封口；flat 壓扁 y、wide 放大 z"""
    bm = bmesh.new()
    rings = []
    for x, r in prof:
        if r < 1e-6:
            rings.append([bm.verts.new(M @ Vector((x, 0, 0)))])
            continue
        ring = []
        for k in range(seg):
            t = 2 * math.pi * k / seg
            ring.append(bm.verts.new(M @ Vector((x, math.sin(t) * r * flat, math.cos(t) * r * wide))))
        rings.append(ring)
    for A, B in zip(rings, rings[1:]):
        if len(A) == 1 and len(B) == 1:
            continue
        if len(A) == 1:
            for k in range(seg):
                bm.faces.new((A[0], B[k], B[(k + 1) % seg]))
        elif len(B) == 1:
            for k in range(seg):
                bm.faces.new((A[k], A[(k + 1) % seg], B[0]))
        else:
            for k in range(seg):
                bm.faces.new((A[k], A[(k + 1) % seg], B[(k + 1) % seg], B[k]))
    for ring in (rings[0], rings[-1]):          # 沒封口的那端補平面
        if len(ring) > 1:
            bm.faces.new(ring)
    return bm

def shell_prof(x0, x1, rs, bev, n=4, steps=10):
    """圓筒外殼的輪廓：中段半徑依 rs 內插，兩端用圓角收邊、平面封口"""
    def R(t):
        k = t * (len(rs) - 1); i = min(int(k), len(rs) - 2); f = k - i
        return rs[i] * (1 - f) + rs[i + 1] * f
    prof = [(x0, 0)]
    for i in range(n + 1):
        a = math.pi / 2 * i / n
        prof.append((x0 + bev * (1 - math.cos(a)), R(0) - bev + bev * math.sin(a)))
    for i in range(1, steps):
        t = i / steps
        prof.append((x0 + bev + (x1 - x0 - 2 * bev) * t, R(t)))
    for i in range(n + 1):
        a = math.pi / 2 * i / n
        prof.append((x1 - bev + bev * math.sin(a), R(1) - bev + bev * math.cos(a)))
    prof.append((x1, 0))
    return prof

def sphere(r, at, sx=1, sy=1, sz=1, M=IDENT):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=14, radius=r)
    for v in bm.verts:
        v.co = M @ (Vector((v.co.x * sx, v.co.z * sy, v.co.y * sz)) + Vector(at))
    return bm

def cyl(r, L, M=IDENT, at=(0, 0, 0), seg=28, bev=0.004):
    """沿 x 軸、置中的圓柱，邊緣小圓角"""
    bev = min(bev, r * 0.3, L * 0.3)
    prof = [(-L / 2, 0), (-L / 2, r - bev), (-L / 2 + bev * 0.3, r - bev * 0.3), (-L / 2 + bev, r),
            (L / 2 - bev, r), (L / 2 - bev * 0.3, r - bev * 0.3), (L / 2, r - bev), (L / 2, 0)]
    bm = lathe(prof, IDENT, seg)
    for v in bm.verts:
        v.co = M @ (v.co + Vector(at))
    return bm

PARTS = []
def part(bm, bone, mat, smooth_angle=34):
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for v in bm.verts:
        v.co = P(*v.co)
    me = bpy.data.meshes.new(f"{bone}_{mat}")
    bm.to_mesh(me); bm.free()
    for p in me.polygons:
        p.use_smooth = True
    if smooth_angle:
        me.set_sharp_from_angle(angle=math.radians(smooth_angle))
    ob = bpy.data.objects.new(me.name, me)
    scene.collection.objects.link(ob)
    ob.vertex_groups.new(name=bone).add(list(range(len(me.vertices))), 1.0, 'REPLACE')
    me.materials.append(MAT[mat])
    PARTS.append(ob)
    return ob

def T(x, y, z):
    return Matrix.Translation(Vector((x, y, z)))

def taper_y(lo, hi=1.0, zlo=None):
    """越往下越窄：x（與 z）在底部乘 lo、頂部乘 hi"""
    def f(c, size):
        t = (c.y + size[1] / 2) / size[1]
        k = lo + (hi - lo) * t
        c.x *= k
        if zlo is not None:
            c.z *= zlo + (1 - zlo) * t
        return c
    return f

# ================= 軀幹 =================
Y = HIP_H
# 骨盆（hips）
part(rbox((0.25, 0.12, 0.17), 0.04, at=(0, Y - 0.025, 0)), "hips", "dark")
part(rbox((0.31, 0.13, 0.205), 0.05, 4, at=(0, Y - 0.055, 0.004), taper=taper_y(0.62, 1.0, 0.85)), "hips", "shell")
part(rbox((0.10, 0.05, 0.03), 0.012, at=(0, Y - 0.085, 0.098), taper=taper_y(0.5)), "hips", "trim")
part(rbox((0.10, 0.008, 0.008), 0.003, at=(0, Y - 0.002, 0.103)), "hips", "glow")
# 腰椎（spine1）：深色波紋腰
part(lathe(shell_prof(-0.07, 0.10, [0.094, 0.088, 0.096], 0.01), frame((0, Y + 0.02, 0), (0, 1, 0), (0, 0, 1)), flat=1.0, wide=1.0), "spine1", "dark")
for dy in (0.035, 0.075):
    part(cyl(0.115, 0.016, frame((0, Y + dy, 0), (0, 1, 0), (0, 0, 1)), bev=0.006), "spine1", "dark")
# 下胸（spine2）：腹甲
part(rbox((0.24, 0.115, 0.185), 0.045, 4, at=(0, Y + 0.215, 0.004), taper=taper_y(0.86, 1.0)), "spine2", "shell")
part(cyl(0.112, 0.016, frame((0, Y + 0.155, 0), (0, 1, 0), (0, 0, 1)), bev=0.006), "spine2", "dark")
for x in (-0.042, 0.042):
    part(rbox((0.07, 0.04, 0.02), 0.01, at=(x, Y + 0.215, 0.093)), "spine2", "shell")
# 胸廓（chest）
CY = Y + 0.27
part(rbox((0.355, 0.26, 0.215), 0.075, 4, at=(0, CY + 0.115, 0), taper=taper_y(0.78, 1.0, 0.9)), "chest", "shell")
for s in (1, -1):
    part(rbox((0.135, 0.115, 0.045), 0.022, 3, at=(s * 0.078, CY + 0.14, 0.088), taper=taper_y(0.85)), "chest", "shell")
    part(cyl(0.058, 0.06, frame((s * 0.185, HAND_Y, 0), (1, 0, 0)), bev=0.008), "chest", "dark")   # 肩關節座
part(rbox((0.014, 0.12, 0.03), 0.005, at=(0, CY + 0.11, 0.105)), "chest", "dark")                   # 胸口中縫
part(rbox((0.17, 0.008, 0.008), 0.003, at=(0, CY + 0.06, 0.1)), "chest", "glow")                     # 胸下發光條
part(cyl(0.022, 0.012, frame((0, CY + 0.2, 0.108), (0, 0, 1)), bev=0.003), "chest", "glow")           # 胸口核心
part(rbox((0.21, 0.055, 0.14), 0.025, at=(0, CY + 0.245, -0.012)), "chest", "dark")                   # 斜方肌
part(rbox((0.23, 0.19, 0.07), 0.03, at=(0, CY + 0.12, -0.105), taper=taper_y(0.8)), "chest", "trim")   # 背包
for x in (-0.06, 0.06):
    part(rbox((0.008, 0.12, 0.008), 0.003, at=(x, CY + 0.12, -0.142)), "chest", "glow")

# 頸（neck）
NY = Y + 0.51
part(lathe(shell_prof(-0.035, 0.1, [0.04, 0.037, 0.04], 0.008), frame((0, NY, 0), (0, 1, 0), (0, 0, 1))), "neck", "dark")
for dy in (0.01, 0.045):
    part(cyl(0.046, 0.012, frame((0, NY + dy, 0), (0, 1, 0), (0, 0, 1)), bev=0.004), "neck", "dark")

# 頭（head）
HY = Y + 0.58
part(rbox((0.185, 0.225, 0.215), 0.08, 5, at=(0, HY + 0.115, -0.012), taper=taper_y(0.8, 1.0, 0.92)), "head", "shell")
part(rbox((0.152, 0.175, 0.06), 0.035, 4, at=(0, HY + 0.108, 0.072), taper=taper_y(0.72, 1.0)), "head", "visor")
part(rbox((0.1, 0.007, 0.006), 0.0028, at=(0, HY + 0.135, 0.103)), "head", "glow")                    # 眼睛發光條
part(rbox((0.06, 0.012, 0.06), 0.006, at=(0, HY + 0.232, -0.01)), "head", "trim")                     # 頭頂飾板
for s in (1, -1):
    part(cyl(0.036, 0.026, frame((s * 0.094, HY + 0.11, -0.012), (1, 0, 0)), bev=0.006), "head", "dark")  # 耳
    part(cyl(0.021, 0.006, frame((s * 0.108, HY + 0.11, -0.012), (1, 0, 0)), bev=0.002), "head", "glow")

# ================= 手臂 =================
for s, n in SIDES.items():
    ax = (s, 0, 0)
    o = Vector(J["upperarm_" + n])
    Mua = frame(o, ax)                     # 上臂：x 沿手臂、y 朝上、z 朝前（左右鏡像時 z 反向）
    part(sphere(0.06, (0, 0, 0), M=Mua), "upperarm_" + n, "dark")
    # 肩甲：圓頂罩在肩上
    part(rbox((0.13, 0.085, 0.155), 0.045, 4, at=(0.04, 0.03, 0), M=Mua, taper=lambda c, sz: Vector((c.x, c.y, c.z * (1 - 0.12 * (c.y + sz[1] / 2) / sz[1])))), "upperarm_" + n, "shell")
    part(lathe(shell_prof(0.075, 0.245, [0.049, 0.051, 0.045], 0.012), Mua), "upperarm_" + n, "shell")
    part(cyl(0.041, 0.04, Mua, at=(0.262, 0, 0), bev=0.006), "upperarm_" + n, "dark")
    # 前臂
    Mfa = frame(Vector(J["forearm_" + n]), ax)
    part(sphere(0.045, (0, 0, 0), M=Mfa), "forearm_" + n, "dark")
    part(cyl(0.049, 0.05, frame(Vector(J["forearm_" + n]), (0, 0, 1)), bev=0.008), "forearm_" + n, "dark")   # 肘鉸鏈
    part(lathe(shell_prof(0.035, 0.215, [0.047, 0.043, 0.034], 0.012), Mfa, flat=0.8), "forearm_" + n, "shell")
    part(rbox((0.11, 0.006, 0.01), 0.0025, at=(0.12, 0.036, 0), M=Mfa), "forearm_" + n, "glow")
    part(cyl(0.031, 0.035, Mfa, at=(0.235, 0, 0), bev=0.005), "forearm_" + n, "dark")
    # 手掌
    Mh = frame(Vector(J["hand_" + n]), ax)
    part(sphere(0.026, (0.004, 0, 0), sy=0.85, M=Mh), "hand_" + n, "dark")
    def palm_taper(c, sz):
        t = (c.x + sz[0] / 2) / sz[0]
        c.z *= 0.76 + 0.24 * t
        return c
    part(rbox((0.098, 0.026, 0.084), 0.011, at=(0.051, -0.002, 0), M=Mh, taper=palm_taper), "hand_" + n, "dark")
    part(rbox((0.084, 0.012, 0.078), 0.006, at=(0.054, 0.014, 0), M=Mh, taper=palm_taper), "hand_" + n, "shell")
    part(sphere(0.03, (0.035, -0.01, 0.026 * s), sy=0.5, sz=0.7, M=Mh), "hand_" + n, "dark")   # 大魚際
    # 手指：每節＝深色指節球＋白色硬殼
    for f in FINGERS:
        pts, d = finger_chain(s, f)
        thumb = f["name"] == "thumb"
        for j in range(3):
            bn = f"{f['name']}{j + 1}_{n}"
            L = f["len"][j]
            r = f["r"] * (1 - 0.08 * j) * (1.25 if thumb else 1.0)
            Mf = frame(pts[j], d)
            part(sphere(r * 1.02, (0, 0, 0), M=Mf), bn, "dark")
            tip = j == 2
            part(rbox((L * (0.92 if tip else 0.74), r * 1.75, r * 1.9), r * (0.8 if tip else 0.5), 3,
                      at=(L * (0.52 if tip else 0.5), 0.0005, 0), M=Mf), bn, "shell")

# ================= 腿 =================
for s, n in SIDES.items():
    down = (0, -1, 0)
    Mth = frame(Vector(J["thigh_" + n]), down, (0, 0, 1))      # x 朝下、y 朝前
    part(sphere(0.066, (0, 0, 0), M=Mth), "hipjoint_" + n, "dark")
    part(lathe(shell_prof(0.05, 0.4, [0.074, 0.078, 0.07, 0.058], 0.016), Mth), "thigh_" + n, "shell")
    part(rbox((0.2, 0.02, 0.06), 0.008, at=(0.2, 0.072, 0), M=Mth), "thigh_" + n, "trim")
    Msh = frame(Vector(J["shin_" + n]), down, (0, 0, 1))
    part(sphere(0.054, (0, 0, 0), M=Msh), "shin_" + n, "dark")
    part(cyl(0.058, 0.115, frame(Vector(J["shin_" + n]), (1, 0, 0)), bev=0.01), "shin_" + n, "dark")   # 膝鉸鏈
    part(rbox((0.085, 0.034, 0.08), 0.016, at=(0.005, 0.052, 0), M=Msh), "shin_" + n, "shell")          # 膝蓋骨
    part(lathe(shell_prof(0.05, 0.37, [0.058, 0.061, 0.05, 0.041], 0.014), Msh), "shin_" + n, "shell")
    part(rbox((0.15, 0.006, 0.009), 0.0028, at=(0.2, 0.056, 0), M=Msh), "shin_" + n, "glow")
    part(cyl(0.041, 0.04, Msh, at=(0.39, 0, 0), bev=0.006), "shin_" + n, "dark")
    # 腳
    fx = s * 0.1
    part(sphere(0.042, J["foot_" + n]), "foot_" + n, "dark")
    def foot_taper(c, sz):
        t = (c.z + sz[2] / 2) / sz[2]          # 0 腳跟 → 1 腳尖
        if c.y > 0:
            c.y *= 1 - 0.55 * max(0, t - 0.35) / 0.65
        c.x *= 0.88 + 0.12 * math.sin(math.pi * min(1, t * 1.2))
        return c
    part(rbox((0.105, 0.07, 0.255), 0.03, 4, at=(fx, 0.052, 0.045), taper=foot_taper), "foot_" + n, "shell")
    part(rbox((0.11, 0.02, 0.262), 0.008, at=(fx, 0.01, 0.045)), "foot_" + n, "dark")
    part(rbox((0.06, 0.006, 0.006), 0.0025, at=(fx, 0.04, 0.17)), "foot_" + n, "glow")

# ================= 骨架（與真人版／網頁完全相同）=================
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
for s, n in SIDES.items():
    bone("upperarm_" + n, J["upperarm_" + n], J["forearm_" + n], "chest")
    bone("forearm_" + n, J["forearm_" + n], J["hand_" + n], "upperarm_" + n)
    hx, hy, hz = J["hand_" + n]
    bone("hand_" + n, J["hand_" + n], (hx + s * 0.097, hy, hz + 0.01), "forearm_" + n)
    for f in FINGERS:
        pts, d = finger_chain(s, f)
        parent = "hand_" + n
        for j in range(3):
            bn = f"{f['name']}{j + 1}_{n}"
            bone(bn, P(*pts[j]), P(*pts[j + 1]), parent)
            parent = bn
    bone("shoulder_" + n, J["upperarm_" + n], (s * 0.33, HAND_Y, 0), "chest")
    bone("thigh_" + n, J["thigh_" + n], J["shin_" + n], "hips")
    bone("hipjoint_" + n, J["thigh_" + n], (s * 0.1, 0.80, 0), "hips")
    bone("shin_" + n, J["shin_" + n], J["foot_" + n], "thigh_" + n)
    bone("foot_" + n, J["foot_" + n], J["foot_end_" + n], "shin_" + n)
for b in eb:
    b.align_roll(Vector((0, 0, 1)) if abs(b.vector.normalized().z) < 0.9 else Vector((0, -1, 0)))
bpy.ops.object.mode_set(mode='OBJECT')
for s, n in SIDES.items():
    for helper, src in (("shoulder_" + n, "upperarm_" + n), ("hipjoint_" + n, "thigh_" + n)):
        c = rig.pose.bones[helper].constraints.new('COPY_ROTATION')
        c.target = rig; c.subtarget = src
        c.owner_space = c.target_space = 'LOCAL'
        c.influence = 0.5

# ================= 合併成一個網格、綁骨架 =================
bpy.ops.object.select_all(action='DESELECT')
for ob in PARTS:
    ob.select_set(True)
body = PARTS[0]
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
body.name = "AvatarRobot"; body.data.name = "AvatarRobot"
body.parent = rig
mod = body.modifiers.new("Armature", 'ARMATURE'); mod.object = rig

# ================= 匯出 =================
os.makedirs(OUT_DIR, exist_ok=True)
bpy.ops.object.select_all(action='DESELECT')
body.select_set(True); rig.select_set(True)
bpy.context.view_layer.objects.active = rig
glb = os.path.join(OUT_DIR, "avatar_robot.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=True,
                          export_animations=False, export_yup=True)

# 存 .blend 前擺個自然站姿（不影響 glb）
bpy.ops.object.mode_set(mode='POSE')
pb = rig.pose.bones
for s, n in SIDES.items():
    q = Vector((s, 0, 0)).rotation_difference(Vector((s * 0.18, 0, -1)).normalized())
    pb["upperarm_" + n].rotation_mode = 'QUATERNION'
    bm_ = pb["upperarm_" + n].bone.matrix_local.to_quaternion()
    pb["upperarm_" + n].rotation_quaternion = bm_.inverted() @ q @ bm_
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT_DIR, "avatar_robot.blend"))
print("AVATAR_DONE", glb, len(body.data.vertices), "verts", len(rig.data.bones), "bones")
