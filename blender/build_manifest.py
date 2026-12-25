"""
Parse the exported GLBs (pure Python, no Blender) and write
public/models/manifest.json with measured geometry statistics, node hierarchy,
pivots, bounding boxes and the animation conventions used by the Three.js client.
"""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
MODELS = PROJECT / "public" / "models"
MANIFEST = MODELS / "manifest.json"


# ---------------------------------------------------------------------------
# small linear algebra helpers (row-major 4x4 matrices, glTF conventions)
# ---------------------------------------------------------------------------
def mat_identity():
    return [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]


def mat_mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def mat_from_trs(t, r, s):
    x, y, z, w = r
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return [
        [(1 - 2 * (yy + zz)) * s[0], (2 * (xy - wz)) * s[1], (2 * (xz + wy)) * s[2], t[0]],
        [(2 * (xy + wz)) * s[0], (1 - 2 * (xx + zz)) * s[1], (2 * (yz - wx)) * s[2], t[1]],
        [(2 * (xz - wy)) * s[0], (2 * (yz + wx)) * s[1], (1 - 2 * (xx + yy)) * s[2], t[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def mat_from_node(n):
    if "matrix" in n:
        m = n["matrix"]  # column-major
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    t = n.get("translation", [0, 0, 0])
    r = n.get("rotation", [0, 0, 0, 1])
    s = n.get("scale", [1, 1, 1])
    return mat_from_trs(t, r, s)


def transform_point(m, p):
    return [
        m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
        m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
        m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3],
    ]


def round_list(vals, nd=4):
    return [round(float(v), nd) for v in vals]


class Glb:
    def __init__(self, path: Path):
        data = path.read_bytes()
        magic, version, length = struct.unpack_from("<4sII", data, 0)
        assert magic == b"glTF" and version == 2, f"not a GLB2: {path}"
        off = 12
        self.json = None
        self.bin = b""
        while off < len(data):
            clen, ctype = struct.unpack_from("<II", data, off)
            chunk = data[off + 8: off + 8 + clen]
            if ctype == 0x4E4F534A:
                self.json = json.loads(chunk.decode("utf-8"))
            elif ctype == 0x004E4942:
                self.bin = chunk
            off += 8 + clen + ((4 - clen % 4) % 4)
        assert self.json is not None
        self.path = path
        self.bytes = len(data)
        self.nodes = self.json.get("nodes", [])
        self.parents = {}
        for i, n in enumerate(self.nodes):
            for c in n.get("children", []):
                self.parents[c] = i
        self.world = {}
        for i in range(len(self.nodes)):
            self._world(i)

    def _world(self, i):
        if i in self.world:
            return self.world[i]
        local = mat_from_node(self.nodes[i])
        if i in self.parents:
            w = mat_mul(self._world(self.parents[i]), local)
        else:
            w = local
        self.world[i] = w
        return w

    def node_index(self, name):
        for i, n in enumerate(self.nodes):
            if n.get("name") == name:
                return i
        raise KeyError(f"node {name!r} not found in {self.path.name}")

    def node_world_pos(self, name):
        i = self.node_index(name)
        m = self.world[i]
        return [m[0][3], m[1][3], m[2][3]]

    def node_path(self, name):
        i = self.node_index(name)
        path = []
        while True:
            path.append(self.nodes[i].get("name", f"node{i}"))
            if i not in self.parents:
                break
            i = self.parents[i]
        return list(reversed(path))

    def stats(self):
        accessors = self.json.get("accessors", [])
        meshes = self.json.get("meshes", [])
        mats = self.json.get("materials", [])
        node_infos = {}
        total_tris = 0
        total_verts = 0
        total_prims = 0
        mat_names = []
        minb = [1e9, 1e9, 1e9]
        maxb = [-1e9, -1e9, -1e9]
        for i, n in enumerate(self.nodes):
            w = self.world[i]
            info = {
                "parent": self.nodes[self.parents[i]].get("name") if i in self.parents else None,
                "path": "/".join(self.node_path(n.get("name", f"node{i}"))),
                "type": "mesh" if "mesh" in n else ("empty" if "children" in n or not n.get("mesh") else "node"),
                "worldPosition": round_list([w[0][3], w[1][3], w[2][3]]),
                "localTranslation": round_list(n.get("translation", [0, 0, 0])),
                "localRotationQuat": round_list(n.get("rotation", [0, 0, 0, 1]), 5),
                "localScale": round_list(n.get("scale", [1, 1, 1])),
            }
            if "mesh" in n:
                mesh = meshes[n["mesh"]]
                tris = verts = 0
                mn = [1e9, 1e9, 1e9]
                mx = [-1e9, -1e9, -1e9]
                prim_mats = []
                for p in mesh.get("primitives", []):
                    total_prims += 1
                    acc = accessors[p["attributes"]["POSITION"]]
                    verts += acc["count"]
                    if "indices" in p:
                        tris += accessors[p["indices"]]["count"] // 3
                    else:
                        tris += acc["count"] // 3
                    if "min" in acc and "max" in acc:
                        lo, hi = acc["min"], acc["max"]
                        for cx in (lo[0], hi[0]):
                            for cy in (lo[1], hi[1]):
                                for cz in (lo[2], hi[2]):
                                    q = transform_point(w, (cx, cy, cz))
                                    for k in range(3):
                                        mn[k] = min(mn[k], q[k])
                                        mx[k] = max(mx[k], q[k])
                    if "material" in p:
                        mname = mats[p["material"]].get("name", f"material{p['material']}")
                        prim_mats.append(mname)
                        if mname not in mat_names:
                            mat_names.append(mname)
                inf = {"triangles": tris, "vertices": verts, "primitiveCount": len(mesh.get("primitives", [])),
                       "materials": prim_mats, "bboxWorld": {"min": round_list(mn), "max": round_list(mx)}}
                info.update(inf)
                total_tris += tris
                total_verts += verts
                for k in range(3):
                    minb[k] = min(minb[k], mn[k])
                    maxb[k] = max(maxb[k], mx[k])
            node_infos[n.get("name", f"node{i}")] = info
        images = self.json.get("images", [])
        return {
            "bytes": self.bytes,
            "sizeMB": round(self.bytes / (1024 * 1024), 2),
            "triangles": total_tris,
            "vertices": total_verts,
            "meshCount": len([n for n in self.nodes if "mesh" in n]),
            "meshDefinitions": len(meshes),
            "primitiveCount": total_prims,
            "nodeCount": len(self.nodes),
            "materialCount": len(mats),
            "textureCount": len(self.json.get("textures", [])),
            "imageCount": len(images),
            "materials": mat_names,
            "bbox": {"min": round_list(minb), "max": round_list(maxb), "size": round_list([maxb[k] - minb[k] for k in range(3)])},
            "nodes": node_infos,
        }


# ---------------------------------------------------------------------------
# hand-authored integration metadata
# ---------------------------------------------------------------------------
def crane_meta(dual: bool):
    name = "SC-03" if dual else "SC-01"
    return {
        "description": f"{name} {'双立柱' if dual else '单立柱'}巷道堆垛机 / {'dual-mast' if dual else 'single-mast'} aisle stacker crane",
        "units": "m",
        "upAxis": "+Y",
        "origin": "轨道安装平面、立柱中心线（base center / track plane, y=0）",
        "forwardAxis": "+X（沿地轨行进方向 / crane travel）",
        "forkAxis": "±Z（glTF）；+Z 对应 Blender -Y、在现场可由场景绕 Y 旋转对齐货架",
        "height": 19.55,
        "envelope": {
            "size": [1.354, 19.55, 6.70],
            "note": "整机包络（X 跨巷道 1.354 m × Y 高 19.55 m × Z 沿轨 6.70 m，含 6.7 m 地轨段）。DWG 图纸块「双工位堆垛机」实测包络 5069 × 1353 mm，本模型沿轨段按 GLB 自带轨道取 6.70 m；跨巷道 1.354 m 与图纸 1353 mm 相差 1 mm。",
            "source": "tutorial/AGV/重庆恒安编号图纸.dwg 块 双工位堆垛机（handle 2593589）+ public/models/crane_single.glb 实测",
        },
        "root": "CraneDual" if dual else "CraneSingle",
        "staticNodes": ["FloorRail", "CraneStructure"],
        "performance": {
            "staticPrimitives": 18,
            "staticMaterials": 12,
            "totalPrimitives": 41,
            "totalMaterials": 17,
            "note": "静态优化后：CraneStructure 12 prims + FloorRail 6 prims（材质并集 12）；原版 69 prims / 31 mats。标签合并至 2048² CraneLabels atlas，少量小材质映射到既有 PBR 材质；Beacon*/WorkLight 保持独立。"
        },
        "animatedNodes": {
            "Carriage": {
                "path": "Carriage.position.y",
                "initial": [0.0, 1.56, 0.0],
                "range": [1.20, 17.80],
                "initialLocalY": 1.56,
                "units": "m",
                "motion": "沿世界 +Y 上下升降（局部 Y）。Carriage 原点是载货台下框架参考面（lower frame reference），载货台顶栏约高出 +1.2 m。",
                "telemetryMapping": "worldY = 1.20 + (lift_m - 1.0) / 16.5 * 16.60；即 lift 1.0..17.5 m 映射到 Y 1.20..17.80 m。若直接以初始位置 1.56 为基准：worldY = clamp(1.56 + (lift_m - 1.56), 1.20, 17.80)。",
                "telemetryRangeM": [1.0, 17.5],
                "suggestedEasing": "按物理速度限幅（建议 0.6–0.9 m/s，加减速 0.6 m/s²），不要线性瞬移。",
            },
            "Fork": {
                "path": "Fork.position.z",
                "parent": "Carriage",
                "initial": [0.0, 0.0, 0.0],
                "range": [-1.30, 1.30],
                "units": "m",
                "motion": "沿父节点 Carriage 的局部 Z 平移。Fork 初始与 Carriage 同原点；tines 为双端伸缩结构，Z=0 收拢（叉尖各露出 0.625 m），+Z 向一侧伸出 1.3 m，-Z 向另一侧伸出 1.3 m。",
                "telemetryMapping": "fork_m ∈ [-0.9, 0.9] 为现场归一化值，乘以行程 1.3 m 得到 position.z（Three.js 客户端即 clamp(tt.fork, -0.9, 0.9) × 1.3，见 src/three/buildEquipment.ts 的 FORK_TRAVEL）；也可直接 clamp 到 ±1.3。",
                "travelLimitNote": "行程上限由巷道净宽反算：内排面距巷道中心 0.75 m、货架进深 1.2 m，外缘 1.95 m；叉尖 = 0.625 + |fork| × 1.3 ≤ 1.80 m，留 150 mm 余量，保证不出货架背面。",
                "suggestedEasing": "取货/放货时先升到货位层再伸叉；建议行程 1.2–2.2 s，取出后先收叉回 0 再升降/行走。",
            },
            "BeaconRed": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "BeaconRed",
                "initial": "on (emissive)",
                "nodeType": "mesh",
                "suggestedUse": "故障 / 急停 / 超限（红）",
            },
            "BeaconAmber": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "BeaconAmber",
                "initial": "off / dim",
                "nodeType": "mesh",
                "suggestedUse": "自动运行 / 注意（黄）",
            },
            "BeaconGreen": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "BeaconGreen",
                "initial": "off / dim",
                "nodeType": "mesh",
                "suggestedUse": "就绪 / 正常（绿）",
            },
            "WorkLight": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "WorkLight",
                "nodeType": "mesh",
                "suggestedUse": "载货台前部作业灯带，可与 Carriage 升降联动开关或始终保持常亮。",
            },
        },
        "nodesOfInterest": {
            "Carriage": "载货台整体（网架、导轨、电控箱、护栏、行走/升降驱动细节）；可整体上下移动。",
            "Fork": "双端伸缩货叉（每侧两根三级伸缩叉齿）。独立节点，可沿局部 Z 动画；tines 初始收拢在载货台上。",
            "BeaconRed/Amber/Green": "独立发光网格节点，各自只有一种材质（BeaconRed / BeaconAmber / BeaconGreen），三色位置沿 +Y 自上而下: Red 1.490, Amber 1.390, Green 1.290（Carriage 局部 Z）。",
            "WorkLight": "作业灯带独立网格，材质 WorkLight。",
            "FloorRail": "地轨、压板、化学锚栓与端部缓冲挡块，长度 6.70 m（随模型行走会变成“移动的轨道”）。现场由场景统一铺设通长地轨（src/three/buildRacks.ts 的 crane-floor-rails，剖面 0.29 × 0.10 m 与本体一致），因此 Three.js 客户端用 buildInstancedRig(..., skipNodes: ['FloorRail']) 跳过该节点；本节点保留在 GLB 内供离线渲染与校验使用。",
            "CraneStructure": "静态合并网格：地轨行走底梁/轮组/驱动器/缓冲器/电控箱/安全激光扫描器、立柱主体/加劲肋/拼接板/编码条/拖链/提升带/品牌与警示牌/护柱、顶部横梁/天轨导向轮/起升电机/卷筒、检修爬梯与护笼。",
        },
        "notes": [
            "Y-up；长度单位米。行走方向 +X；载货台沿 +Y 升降；货叉沿 ±Z 伸缩。",
            "初始 Carriage 处于低位：position=(0, 1.56, 0)；Carriage 是一个 Mesh 节点，原点在载货台下框架参考面（世界 Y=1.56 m）。",
            "Fork 是 Carriage 的直接子节点且初始局部变换为单位变换；直接对 Fork.position.z 赋值即可（Three.js 中无需再换算轴）。",
            "本模型是双端伸缩货叉：收拢时 tines 两端各露出载货台边缘约 0.2 m；朝 +Z 移动时 +Z 端伸出并搭到货位，反向同理。",
            "性能优化：静态部分 CraneStructure+FloorRail 已合并到 18 primitives / 12 材质（整机 41 prims / 17 mats）；12 台克隆时请共享材质并复用几何缓存。若还需再减 draw call，可将 FloorRail 合并进 CraneStructure（−6 prims，轨道不可单独隐藏）。",
            "所有警示灯/工作灯网格与本体分离且材质独立；若要切换灯光，请改 node.material.emissive / emissiveIntensity，并把其他灯调暗（材质不会自动互斥）。",
            "建议材质的 envMapIntensity 约 1.0；涂漆钢 metallic≈0.2–0.3、粗糙度≈0.4；金属件 metallic≈1.0、粗糙度≈0.25–0.42；橡胶粗糙度≈0.8。",
        ],
    }


def arm_meta(glb: Glb):
    joints = [
        ("J1", "底座回转（Yaw）", [0, 1, 0], 0.0, [-170, 170], "绕局部 +Y（竖直轴）旋转；从 +Y 向下看，+ 为逆时针，即零位时工具从 +X 转向 −Z。"),
        ("J2", "大臂俯仰（Shoulder pitch）", [0, 0, 1], 62.0, [-20, 78], "绕局部 +Z 旋转；+ 使大臂向上抬起。初始 +62°（斜上）。"),
        ("J3", "小臂俯仰（Elbow pitch）", [0, 0, 1], -52.0, [-135, 15], "绕局部 +Z 旋转；负值使小臂相对大臂向下折。初始 -52°（前臂微仰 +10°，向前上方）。"),
        ("J4", "前臂回转（Forearm roll）", [1, 0, 0], 0.0, [-180, 180], "绕局部 +X（前臂/工具轴）旋转；用于翻转纸箱或姿态对齐。"),
        ("J5", "腕部俯仰（Wrist pitch）", [0, 0, 1], 8.0, [-110, 70], "绕局部 +Z 旋转；+ 使夹爪向上抬。初始 +8°，夹爪朝向约 +16°（前上方）。"),
        ("J6", "法兰回转（Tool roll）", [1, 0, 0], 0.0, [-360, 360], "绕局部 +X（工具轴）旋转；驱动夹具/吸盘旋转。"),
    ]
    joint_infos = {}
    for node, label, axis, angle, rng, desc in joints:
        i = glb.node_index(node)
        n = glb.nodes[i]
        joint_infos[node] = {
            "label": label,
            "parent": glb.nodes[glb.parents[i]].get("name") if i in glb.parents else None,
            "localAxis": axis,
            "initialAngleDeg": angle,
            "initialLocalRotationQuat": round_list(n.get("rotation", [0, 0, 0, 1]), 6),
            "initialLocalTranslation": round_list(n.get("translation", [0, 0, 0])),
            "worldPivot": round_list(glb.node_world_pos(node)),
            "recommendedRangeDeg": rng,
            "description": desc,
        }
    tool_tip = None
    if any(n.get("name") == "ToolTip" for n in glb.nodes):
        tool_tip = round_list(glb.node_world_pos("ToolTip"))
    return {
        "description": "HA-410 六轴关节码垛机械臂 / 6-axis palletizing robot (original HENGAN design)",
        "units": "m",
        "upAxis": "+Y",
        "origin": "底座地面中心（base ground center），y=0；底座脚在 x=0,z=0",
        "forwardAxis": "+X（零位姿态：大臂/前臂/夹具沿 +X 伸展）；零位时最大水平作业半径（至吸盘工作面）约 3.19 m，初始姿态包络约 3.4 m 宽 × 3.2 m 高",
        "root": "ArmRoot",
        "position": "放在林地上/设备基座上时，将 ArmRoot.position 设为地面坐标即可，底座有 8 颗化学锚栓与地脚板。",
        "heightInitial": "约 3.2 m（初始姿态）；最大高度以初始姿态包围盒为准。",
        "jointOrder": ["ArmRoot", "J1", "J2", "J3", "J4", "J5", "J6", "Gripper"],
        "joints": joint_infos,
        "gripper": {
            "node": "Gripper",
            "parent": "J6",
            "worldPivot": round_list(glb.node_world_pos("Gripper")),
            "toolTipWorld": tool_tip,
            "type": "真空吸盘 + 两侧气动夹爪混合夹具（6 吸盘，3×2 阵列 + 侧向夹持臂）",
        },
        "initialPoseDeg": {j[0]: j[3] for j in joints},
        "zeroPose": "所有关节 rotation=(0,0,0,1) 时，大臂沿 +X 水平、前臂沿 +X 水平、夹具朝 +X 伸出；便于用固定关节角插值做码垛循环。",
        "animationHint": "每帧只需给 J1..J6 设置局部四元数：q_i = Quaternion.setFromAxisAngle(localAxis_i, angle_i)。注意轴是各关节的局部轴：J1=+Y, J2=+Z, J3=+Z, J4=+X, J5=+Z, J6=+X（glTF/Three.js 坐标系）。",
        "suggestedCycleTipPositions": "按本 manifest 的 suggestedCycle 与节点变换做正向运动学验证：ToolTip 在各关键帧的 (x,y,z) 均有限且高于地面（最低 Y≈0.545 m）；J1>0 时 ToolTip 向 −Z 侧摆动（J1=+36° 时 z≈−1.6 m），请据此决定整臂根节点的朝向/镜像。",
        "suggestedCycle": {
            "name": "纸箱码垛循环（示例，可按节拍缩放）",
            "durationSec": 6.4,
            "keys": [
                {"t": 0.0, "J1": 0, "J2": 60, "J3": -52, "J4": 0, "J5": 8, "J6": 0, "label": "初始 / 高位待命"},
                {"t": 0.8, "J1": -28, "J2": 46, "J3": -42, "J4": 0, "J5": 20, "J6": 0, "label": "取箱准备（转向供料线）"},
                {"t": 1.6, "J1": -28, "J2": 20, "J3": -78, "J4": 0, "J5": 30, "J6": 0, "label": "下降吸箱"},
                {"t": 2.0, "J1": -28, "J2": 24, "J3": -76, "J4": 0, "J5": 28, "J6": 0, "label": "吸附 / 夹持"},
                {"t": 3.0, "J1": 16, "J2": 68, "J3": -50, "J4": 0, "J5": 8, "J6": 0, "label": "抬起并转向码垛位"},
                {"t": 4.0, "J1": 36, "J2": 42, "J3": -64, "J4": 0, "J5": 12, "J6": 0, "label": "对准垛位"},
                {"t": 4.8, "J1": 36, "J2": 24, "J3": -78, "J4": 0, "J5": 24, "J6": 0, "label": "下降放置"},
                {"t": 5.2, "J1": 36, "J2": 22, "J3": -80, "J4": 0, "J5": 26, "J6": 0, "label": "释放"},
                {"t": 6.4, "J1": 0, "J2": 60, "J3": -52, "J4": 0, "J5": 8, "J6": 0, "label": "回到初始"},
            ],
            "note": "该轨迹为建议值，需在目标工位校核碰撞与夹具朝向；实际码垛需要按纸箱尺寸加 J4/J6 旋转与 J1 角度。",
        },
        "notes": [
            "J1..J6 每个节点都是 Mesh 对象且原点位于旋转轴心；父子链：ArmRoot → J1 → J2 → J3 → J4 → J5 → J6 → Gripper。",
            "初始姿态非零姿态：J2=+60°、J3=-52°、J5=+8°，其余为 0°；初始局部四元数见 joints[*].initialLocalRotationQuat。",
            "给关节直接赋局部四元数/欧拉角即可；不要用 world 旋转覆盖，除非自行换算父链。",
            "Gripper 是 J6 的子节点，原点在快换盘中心；ToolTip 空节点位于吸盘工作面中心。整个夹具（6 吸盘 + 侧夹爪 + 气动执行器 + 气管）合并为一个 Gripper Mesh；若需夹指开合动画，请另行拆件或在 Three.js 中以缩放/替换件表达。",
            "性能：8 个 mesh 节点（ArmRoot + J1..J6 + Gripper），81 primitives / 23 材质；J 节点每级都是独立 Mesh，便于逐关节动画。",
        ],
    }


def agv_lift_meta():
    return {
        "description": "AGV-L03 潜伏顶升式 AGV / latent lifting AGV",
        "units": "m",
        "upAxis": "+Y",
        "origin": "地面中心（ground center），y=0；前进方向 +X",
        "forwardAxis": "+X",
        "root": "Root",
        "size": {"note": "长 1.35 m（X）× 宽约 0.95 m（Z，含轮毂螺栓外包络 1.02 m）× 高约 0.56 m（Y，顶盘定位帽；顶升 +60 mm 后约 0.62 m）"},
        "animatedNodes": {
            "LiftPlate": {
                "path": "LiftPlate.position.y",
                "initial": "LiftPlate.position = (-0.02, 0.500, 0.0)（glTF 米），顶盘工作面约 Y=0.533 m，定位帽顶约 Y=0.560 m",
                "yRangeOffset": [0.0, 0.06],
                "absoluteYRange": [0.500, 0.560],
                "units": "m",
                "motion": "沿世界 +Y 顶升；初始在低位，向上 +0.06 m（LiftPlate.position.y = 0.500 + lift * 0.06）。建议保持 x=-0.02、z=0 不变。",
                "suggestedEasing": "0.4–0.7 s 顶升/回落，带轻微缓入缓出；顶升完成后才允许行走。",
                "contains": "顶部圆形防滑顶升盘 + 中央旋转定位/举升头（节点原点在顶盘中心，便于只改 position.y）。",
            },
            "Beacon": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "AGVBeacon",
                "initial": "on (cyan-blue emissive)",
                "nodeType": "mesh",
                "suggestedUse": "状态灯带（青蓝=自动/任务、黄=避障、红=故障）",
            },
        },
        "nodesOfInterest": {
            "Root": "顶层空节点（地面中心），所有几何为其子节点；移动/旋转整个 AGV 请操作 Root。",
            "Body": "静态合并网格：底盘、轮组、激光雷达、安全触边、急停、充电触点、散热格栅、品牌与铭牌、急停与状态显示等（多材质槽）。",
            "LiftPlate": "可升降顶盘（独立网格节点，材质独立），初始位于低位；原点在顶盘中心。",
            "Beacon": "前沿/侧沿状态灯带独立发光网格，材质 AGVBeacon。",
        },
        "notes": [
            "只保留 3 个动画相关节点名：Root / LiftPlate / Beacon；其余全部合并在 Body 内，draw call 数量 = Body 的材质槽数 + 2。",
            "整机外形约 1.35 × 0.95 × 0.55 m（含顶升盘低位），不含天线；前进方向 +X，原点地面中心。",
            "LiftPlate 初始 position=(-0.02, 0.500, 0.0)；顶盘工作面 Y≈0.533 m、定位帽顶 Y≈0.560 m；顶升行程 +0.06 m 后约 0.593 / 0.620 m。",
            "顶面默认可承载托盘；如需与 pallet 组合，将 pallet 放在顶盘上，中心对齐，并随 LiftPlate 的位移叠加。",
            "Lidar 前方安全扫描器/触边均在 +X 侧；背侧为充电触点与急停。",
        ],
    }


def agv_mover_meta():
    return {
        "description": "AGV-M07 辊筒托盘搬运 AGV / roller pallet mover",
        "units": "m",
        "upAxis": "+Y",
        "origin": "地面中心（ground center），y=0；前进方向 +X",
        "forwardAxis": "+X",
        "root": "Root",
        "size": {"note": "长 1.81 m（X）× 宽 1.19 m（Z）× 高 0.56 m（Y）；顶面辊筒线约在 Y=0.532 m"},
        "rollerDeck": {
            "node": "RollerDeck",
            "rollerCount": 17,
            "rollerCentersX": [round(-0.72 + i * 0.09, 2) for i in range(17)],
            "rollerAxis": "Z (glTF) / cylinder axis; rollers span y≈0.52, radius 0.052 m, center height Y=0.480 m",
            "rollerTopY": 0.532,
            "pitch": 0.09,
            "note": "所有辊筒合并为一个 RollerDeck Mesh（静态）。如需旋转动画，可用 shader/贴图滚动，或在 Three.js 按以上 centers 生成独立辊筒；不建议再次拆节点。",
        },
        "animatedNodes": {
            "Beacon": {
                "path": "material.emissive / material.emissiveIntensity",
                "material": "AGVBeacon",
                "initial": "on (cyan-blue emissive)",
                "nodeType": "mesh",
                "suggestedUse": "状态灯带",
            }
        },
        "nodesOfInterest": {
            "Root": "顶层空节点（地面中心）。",
            "Body": "静态合并网格：低矮宽体底盘、橙色防撞包边、轮组、激光雷达、急停、充电触点、品牌/铭牌、急停与气动/电控细节。",
            "RollerDeck": "顶部辊筒输送床（独立节点，含 17 根不锈钢辊筒、侧导轨、挡停块与链条护罩），可单独显示或整体替换；若需逐根辊筒旋转，可按 rollerDeck.rollerCentersX 生成动画或用 shader 法线/UV 流动替代。",
            "Beacon": "前后灯带独立发光网格，材质 AGVBeacon。",
        },
        "notes": [
            "与 AGV-L03 同一设计语言（深灰机身 + 安全橙 + 青色状态灯 + 激光雷达），但轮廓明显不同：更长、更宽、更低的辊筒输送台面。",
            "顶面辊筒中心高度 Y=0.480 m、辊顶 Y=0.532 m；托盘（pallet_*）可置于辊筒面上，中心对齐（请以实际包围盒为准微调）。",
            "前进方向 +X，原点地面中心；与 AGV-L03 共用控制/材质约定。",
        ],
    }


def agv_real_meta(model):
    info = {
        "C10": (
            "C10 低平台 AGV（3F 成品入库）",
            "1147.5 × 820 × 255.8 mm（X×Z×Y；DWG 标注：1147.5 长 / 820 车体宽 / 255.8 高 / 离地 25）",
            "珍珠白直立高腰线注塑壳（车体 1125×820、四角 R220，含碰撞条 1147.5）+ 左右两只 Ø208 驱动轮（真实轮拱开口 + 深灰轮腔衬盘 + 合金轮辋）+ 四只 Ø76 万向轮 + Ø300 转盘机构（含外露黄铜齿轮）+ 真实开孔石墨工具顶板（1035×770，12 个 Ø22 大孔、8 个 Ø8.4 定位孔、中心 74×74 举升方孔，孔底沉头金属面）+ 前右 LiDAR/侧控制面板（6 按键 + 4 状态灯）/青色竖向示廓灯/四角红色急停/前后橡胶防撞条；无门架。",
        ),
        "E10TC": (
            "E10TC 超薄叉臂 AGV（1F 成品出库 / 2F 成品拣选）",
            "1283.55 × 1069 × 178.5 mm（X×Z×Y；DWG：1284 包络 / 1250 车体 / 170 台面高）",
            "钴蓝超薄底盘 + 石墨色三叉梳状顶板（按 DWG 俯视：两条外叉 1229.5×222 全长、中叉 942×255 全长、后横板 632 宽），两条 185 mm 宽长槽从前端贯穿并实际镂空，槽内为拉丝铝承托板 + 纵向导向条 + 沉头螺钉 + 端部铝停止块；叉臂两侧 8 只滚轮凸轮、钴蓝叉尖护罩 + 绿色灯条 + 红色急停 + 琥珀警示三角、四角绿色包角灯管、后部石键盘与检修口、TUSK 中叉标牌。",
        ),
        "E10TH": (
            "E10TH 门架举升式 AGV（2F/3F 辅助车间）",
            "1394 × 1069 × 1880.4 mm（X×Z×Y；DWG：1394 长 / 1102 含护角 / 1880.4 至顶传感器）",
            "钴蓝三叉底盘（与 E10TC 共用叉臂架构）+ 后部单根举升门架：蓝色 U 形下护罩（6 颗螺栓 + 红色复位按钮）、双深灰挤出导轨（53×60，顶 1711）+ 铝制直线导轨与紧固件 + 外侧面绿色状态灯条、−Y 侧导轨 HMI、铝颈环 + 石墨帽 + 蓝色顶盖前后绿色灯带 + 顶部测距传感器、四角橡胶防撞块与绿色包角灯管、后部驱动/转向块（Ø100 检修盖 + Ø94 副盖）。",
        ),
    }[model]
    return {
        "description": info[0] + " / TUSK site AGV",
        "units": "m",
        "upAxis": "+Y",
        "origin": "地面中心（ground center），y=0；前进方向 +X",
        "forwardAxis": "+X",
        "root": "Root",
        "size": {
            "note": info[1],
            "source": "tutorial/AGV/AGV图块.dwg DIMENSION_LINEAR + 现场视频/参考图片",
        },
        "textureSource": "编号由 Three.js 侧按 Excel 车辆编号绘制（agv-fleet-real.json），不烘进 GLB。",
        "animatedNodes": {
            "Beacon": {
                "path": "material.emissive / material.emissiveIntensity",
                "nodeType": "mesh",
                "suggestedUse": "状态灯带（绿=运行、红=故障/急停）",
            }
        },
        "nodesOfInterest": {
            "Root": "顶层空节点（地面中心）；移动/旋转整车请操作 Root。",
            "Body": "静态合并网格：车壳、顶板/货叉/门架、轮组、传感器与品牌细节。",
            "Beacon": "独立发光灯带网格。",
        },
        "notes": [
            info[2],
            "现场 146 台编号分布与车型映射见 data-source/agv-fleet-real.json（由设备ID设备类型所属楼层对应表.xlsx 生成）。",
            "同一型号共用一份 GLB；车号通过编号牌贴字覆盖，不能把车型号当成车辆编号。",
        ],
    }


def pallet_meta(kind):
    names = {
        "tissue": ("纸品托盘 · 抽纸成品（云感柔肤 / 茶语 / 纯棉 / 清新）", "HENGAN 抽纸印刷箱 + 透明拉伸缠绕膜"),
        "kraft": ("牛皮纸品托盘 · 牛皮纸箱 + 牛皮纸卷", "牛皮纸箱 / 牛皮纸卷 + 透明拉伸缠绕膜"),
        "roll": ("卷纸托盘 · 大卷纸", "4 卷立式大卷纸 + HENGAN 装饰/说明围带 + 透明拉伸缠绕膜"),
    }
    return {
        "description": names[kind][0] + " / stretch-wrapped pallet load",
        "units": "m",
        "upAxis": "+Y",
        "origin": "托盘底面中心（bottom center），y=0；可 90° 旋转贴靠货架",
        "root": "Pallet" + kind.capitalize(),
        "contents": names[kind][1],
        "nodesOfInterest": {
            "Pallet" + kind.capitalize(): "顶层空节点（底面中心）。",
            "Load": "静态合并网格：木托盘、纸箱/纸卷、胶带、标签、钉头等（多材质槽，单网格节点）。可 InstancedMesh 化，按材质槽拆分为多个实例批。",
            "WrapFilm": "透明拉伸缠绕膜（独立网格节点、材质 Film，alpha 混合、双面）；可隐藏以展示未包膜状态，或替换为自定义材质。",
        },
        "notes": [
            "每个托盘仅 2 个 mesh 节点（Load、WrapFilm）；材质 primitive 数：tissue 7、kraft 8、roll 8（含 Film），InstancedMesh 时请按每个 primitive/material 拆分批次。",
            "WrapFilm 使用 glTF alphaMode=BLEND、双面，半透明高光 + 法线褶皱；Three.js 中建议 material.transparent=true, depthWrite=false，并按需提高 envMapIntensity=1.0–1.4，或使用 transmission/clearcoat 增强。",
            "托盘木纹、纸箱印刷、标签、薄膜法线/粗糙度均内嵌在 GLB 中；若做近景可开启各向异性过滤（renderer.capabilities.getMaxAnisotropy()）。",
            "所有 pallet 变体的旋转对称方向沿 X（1.15 m 长边），可旋转 90° 摆放；原点在底面中心。",
        ],
    }


def cabinet_meta():
    return {
        "description": "CP-03 智能立库现场控制柜 / local control cabinet (optional asset)",
        "units": "m", "upAxis": "+Y", "origin": "底面中心（地面），y=0；正面朝 +X（HMI 侧）",
        "forwardAxis": "+X", "root": "CabinetRoot",
        "notes": [
            "约 1.08 m 宽（Y）× 0.91 m 深（X，含门把/侧把手与后部电缆）× 2.12 m 高（Y，含屋顶电缆接头）；落地安装，正面朝 +X。",
            "节点：CabinetRoot（空）→ CabinetBody（静态合并网格）+ HMI（独立屏幕平面 Mesh，材质 HMI，可替换为动态 CanvasTexture）；2 个 mesh 节点；22 primitives / 22 材质（含多块铭牌/警示牌）；可选资产，未按实例化优化。",
        ],
    }


def hmi_meta():
    return {
        "description": "HMI-P02 工位操作终端 / stainless HMI pedestal (optional asset)",
        "units": "m", "upAxis": "+Y", "origin": "底座地面中心，y=0；屏幕正面朝 +X",
        "forwardAxis": "+X", "root": "HMIRoot",
        "notes": [
            "约 0.60 m 宽（Z）× 0.64 m 深（X）× 1.55 m 高（Y）；正面朝 +X，底面中心为原点；1.2 cm 厚钢底板 + 4 颗地脚螺栓。",
            "节点：HMIRoot（空）→ HMIBody（静态合并）+ HMI（独立屏幕 Mesh，材质 HMI）；约 18 primitives / 18 材质。",
            "不锈钢方管立柱 + 倾斜 15″ HMI + 3 按钮 + 旋钮 + 急停 + 读卡器 + 推手；HMI 节点局部带 −0.34 rad 的 Y 轴俯仰旋转。",
        ],
    }


def main():
    entries = {}
    glbs = {
        "crane_single": ("crane_single.glb", lambda g: crane_meta(False)),
        "crane_dual": ("crane_dual.glb", lambda g: crane_meta(True)),
        "robot_arm": ("robot_arm.glb", arm_meta),
        "agv_c10": ("agv_c10.glb", lambda g: agv_real_meta("C10")),
        "agv_e10tc": ("agv_e10tc.glb", lambda g: agv_real_meta("E10TC")),
        "agv_e10th": ("agv_e10th.glb", lambda g: agv_real_meta("E10TH")),
        "pallet_tissue": ("pallet_tissue.glb", lambda g: pallet_meta("tissue")),
        "pallet_kraft": ("pallet_kraft.glb", lambda g: pallet_meta("kraft")),
        "pallet_roll": ("pallet_roll.glb", lambda g: pallet_meta("roll")),
        "control_cabinet": ("control_cabinet.glb", lambda g: cabinet_meta()),
        "hmi_pedestal": ("hmi_pedestal.glb", lambda g: hmi_meta()),
    }
    for key, (fname, meta_fn) in glbs.items():
        path = MODELS / fname
        if not path.exists():
            print("skip missing", fname)
            continue
        g = Glb(path)
        st = g.stats()
        meta = meta_fn(g)
        entry = {"file": fname}
        entry.update(meta)
        entry["measured"] = st
        entries[key] = entry
        print(f"{key:16s} {st['sizeMB']:5.2f} MB  tris={st['triangles']:6d}  meshes={st['meshCount']:2d}  prims={st['primitiveCount']:2d}  mats={st['materialCount']:2d}  nodes={st['nodeCount']:2d}  bbox={st['bbox']['size']}")
    manifest = {
        "schema": "hengan-asset-manifest/1.0",
        "project": "恒安纸业重庆三期纸品立体库 · 高端写实数字孪生",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "units": "m",
        "upAxis": "+Y",
        "handedness": "right-handed glTF 2.0",
        "axisConvention": {
            "gltf": "+Y up; +X forward / travel; +Z right (Blender: +X, +Z, -Y respectively)",
            "crane": "root at track plane + mast center; travel +X; carriage lifts +Y; fork extends ±Z",
            "robot_arm": "ArmRoot at ground center; forward +X; J1 rotates about +Y; J2,J3,J5 about local +Z; J4,J6 about local +X",
            "agv": "Root at ground center; forward +X",
            "pallet": "root at bottom center; 1.15 m long edge along X",
        },
        "performanceBudgets": {"crane": 90000, "robot_arm": 70000, "agv": 35000, "pallet": 15000, "singleFileMB": 8.0},
        "usage": {
            "threejs": "Use GLTFLoader; models already carry node names and local pivots. Do not call recenter() for animated assets. For instancing pallets, clone or use InstancedMesh per primitive/material; hide WrapFilm or keep its alpha blend/depthWrite=false.",
            "materials": "PBR metallic-roughness with embedded JPEG textures; emissive nodes have dedicated materials (Beacon*, WorkLight, AGVBeacon). Adjust material.emissive / emissiveIntensity at runtime.",
            "previewImages": "../deliverables/asset-previews/",
            "contactSheet": "../deliverables/asset-previews/contact-sheet.png",
            "previewReadme": "../deliverables/asset-previews/README.md",
        },
        "models": entries,
    }
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("WROTE", MANIFEST, MANIFEST.stat().st_size, "bytes")
    return manifest


if __name__ == "__main__":
    main()
