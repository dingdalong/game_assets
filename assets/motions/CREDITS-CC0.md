# 内置 3D 骨骼动作资产许可声明（CC0 1.0 公有领域）

本目录（`assets/motions/`）内置的 25 个常用游戏人形 3D 骨骼动作 `.glb` 文件及 1 个共享 13,743 面标准素模蒙皮网格 `mannequin_mesh.glb`（已剥离贴图坐标，渲染时覆写为中性哑光灰陶材质）均提取自以下开源公有领域动作库：

- **原始作者与资产包**：Quaternius — *Universal Animation Library (Standard)*
- **上游镜像仓库**：[J-Ponzo/gltf-universal-animation-library](https://github.com/J-Ponzo/gltf-universal-animation-library)
- **许可协议**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（公有领域献辞，允许个人及商业项目自由复制、修改、重渲染与随工具二次分发，无版权归属限制）

## 包含动作（共 25 套）

| 本地文件 | 分类 | 上游动作名 | 动作说明 | 播放模式 |
| --- | --- | --- | --- | --- |
| `idle.glb` | 移动与闪避 | `Idle_Loop` | 站立呼吸待机 | 循环 |
| `walk.glb` | 移动与闪避 | `Walk_Loop` | 常规游戏行走 | 循环 |
| `jog.glb` | 移动与闪避 | `Jog_Fwd_Loop` | 轻快匀速慢跑 | 循环 |
| `run.glb` | 移动与闪避 | `Sprint_Loop` | 前倾疾跑冲刺 | 循环 |
| `crouch_idle.glb` | 移动与闪避 | `Crouch_Idle_Loop` | 警戒潜行蹲伏 | 循环 |
| `crouch_walk.glb` | 移动与闪避 | `Crouch_Fwd_Loop` | 压低重心潜行移动 | 循环 |
| `jump.glb` | 移动与闪避 | `Jump_Start + Jump_Loop + Jump_Land` | 含真实腾空抛物线的完整跳跃（默认保留离地高度） | 单次归位 |
| `jump_start.glb` | 移动与闪避 | `Jump_Start` | 屈膝蓄力起跳蹬地（引擎物理控高） | 单次归位 |
| `jump_air.glb` | 移动与闪避 | `Jump_Loop` | 空中滞空悬停循环（引擎物理控高） | 循环 |
| `jump_land.glb` | 移动与闪避 | `Jump_Land` | 着陆屈膝缓冲回正（引擎物理控高） | 单次归位 |
| `roll.glb` | 移动与闪避 | `Roll` | 低身前滚闪避 | 单次归位 |
| `swim.glb` | 移动与闪避 | `Swim_Fwd_Loop` | 俯身划水游泳 | 循环 |
| `sword_idle.glb` | 战斗与施法 | `Sword_Idle` | 持剑备战待机 | 循环 |
| `attack.glb` | 战斗与施法 | `Sword_Attack` | 近战挥砍斩击 | 单次归位 |
| `punch_jab.glb` | 战斗与施法 | `Punch_Jab` | 格斗快速刺拳 | 单次归位 |
| `punch_cross.glb` | 战斗与施法 | `Punch_Cross` | 转腰重直拳击打 | 单次归位 |
| `cast.glb` | 战斗与施法 | `Spell_Simple_Shoot` | 蓄力释放法术 | 单次归位 |
| `spell_idle.glb` | 战斗与施法 | `Spell_Simple_Idle_Loop` | 魔法蓄力待机 | 循环 |
| `shoot.glb` | 战斗与施法 | `Pistol_Shoot` | 举枪瞄准射击 | 单次归位 |
| `hit.glb` | 受击与倒地 | `Hit_Chest` | 受击后仰硬直 | 单次归位 |
| `hit_head.glb` | 受击与倒地 | `Hit_Head` | 头部受创震退 | 单次归位 |
| `death.glb` | 受击与倒地 | `Death01` | 战败踉跄倒地 | 单次定格 |
| `interact.glb` | 交互与日常 | `Interact` | 伸手交互拾取 | 单次归位 |
| `sit.glb` | 交互与日常 | `Sitting_Idle_Loop` | 坐姿休息待机 | 循环 |
| `dance.glb` | 交互与日常 | `Dance_Loop` | 欢快节拍庆祝跳舞 | 循环 |

如需重新生成或增补其他动作，可运行：

```bash
npx tsx scripts/import_cc0_motions.ts
```
