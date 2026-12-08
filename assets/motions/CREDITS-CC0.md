# 内置 3D 骨骼动作资产许可声明（CC0 1.0 公有领域）

本目录（`assets/motions/`）内置的 8 个核心人形 3D 骨骼动作 `.glb` 文件均提取自以下开源公有领域动作库（仅保留纯骨骼与标准无压缩动画轨道，已剥离网格与贴图）：

- **原始作者与资产包**：Quaternius — *Universal Animation Library (Standard)*
- **上游镜像仓库**：[J-Ponzo/gltf-universal-animation-library](https://github.com/J-Ponzo/gltf-universal-animation-library)
- **许可协议**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（公有领域献辞，允许个人及商业项目自由复制、修改、重渲染与随工具二次分发，无版权归属限制）

## 包含动作

| 本地文件 | 上游动作名 | 动作说明 | 播放模式 |
| --- | --- | --- | --- |
| `idle.glb` | `Idle_Loop` | 站立呼吸待机 | 循环 |
| `walk.glb` | `Walk_Loop` | 常规游戏行走 | 循环 |
| `run.glb` | `Sprint_Loop` | 前倾疾跑冲刺 | 循环 |
| `attack.glb` | `Sword_Attack` | 近战挥砍斩击 | 单次归位 |
| `cast.glb` | `Spell_Simple_Shoot` | 蓄力释放法术 | 单次归位 |
| `roll.glb` | `Roll` | 低身前滚闪避 | 单次归位 |
| `hit.glb` | `Hit_Chest` | 受击后仰硬直 | 单次归位 |
| `death.glb` | `Death01` | 战败踉跄倒地 | 单次定格 |

如需重新生成或增补其他动作，可运行：

```bash
npx tsx scripts/import_cc0_motions.ts
```
