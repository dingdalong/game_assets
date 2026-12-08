#!/usr/bin/env python3
"""自动校验项目经验库（LESSONS.md、docs/lessons/*.md 与本地临时草稿）。"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
LESSONS_INDEX = ROOT / "LESSONS.md"
LESSONS_DIR = ROOT / "docs" / "lessons"
SESSIONS_DIR = ROOT / ".agents" / "experience" / "sessions"

LINK_RE = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$", re.M)
ANCHOR_RE = re.compile(r'<a\s+id="([^"]+)"\s*>')
SECTION_SPLIT_RE = re.compile(r"(?=^###\s+L-\d{3,}\b)", re.M)
SECTION_RE = re.compile(
    r"^###\s+(L-\d{3,})\s+([^\n]+)\n\n(.+?)\n\n(Verified|Promoted)\s+·\s+Seen:\s+(\d+)×\s+\(([^)]+)\)\s*$",
    re.S,
)
LC_RE = re.compile(r"\*\*LC-(\d{3,})\*\*.*?\(([^)]+#l-(\d{3,}))\)")
NEXT_ID_RE = re.compile(r"^下一编号：L-(\d{3,})$", re.M)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def collect_anchors(path: Path) -> set[str]:
    text = path.read_text(encoding="utf-8")
    anchors = {a.lower() for a in ANCHOR_RE.findall(text)}
    for _, title in HEADING_RE.findall(text):
        slug = re.sub(r"[`*_~()（）【】「」、，。：:；;？！?!./\\]", "", title.strip().lower())
        anchors.add(re.sub(r"\s+", "-", slug))
        slug2 = re.sub(r"[^\w\u4e00-\u9fff -]", "", title.strip().lower()).replace(" ", "-")
        anchors.add(slug2)
    return anchors


def check_newlines(path: Path, errors: list[str]) -> str:
    raw = path.read_bytes()
    rel = path.relative_to(ROOT)
    if b"\r\n" in raw:
        errors.append(f"换行符不是 LF：{rel}")
    if raw and (not raw.endswith(b"\n") or raw.endswith(b"\n\n")):
        errors.append(f"文件末尾必须有且仅有一个换行符：{rel}")
    return raw.decode("utf-8")


def check_links(path: Path, text: str, anchor_cache: dict[Path, set[str]], errors: list[str]) -> None:
    rel = path.relative_to(ROOT)
    for match in LINK_RE.finditer(text):
        target = match.group(2)
        if target.startswith(("http://", "https://", "mailto:")):
            continue
        if target.startswith("#"):
            target_path = path
            fragment = target[1:]
        else:
            parts = target.split("#", 1)
            target_path = (path.parent / parts[0]).resolve()
            fragment = parts[1] if len(parts) > 1 else None
        if not target_path.exists():
            line_no = text[: match.start()].count("\n") + 1
            errors.append(f"失效文件路径：{rel}:{line_no} -> {target}")
            continue
        if fragment and target_path.is_file():
            anchors = anchor_cache.setdefault(target_path, collect_anchors(target_path))
            if fragment.lower() not in anchors:
                line_no = text[: match.start()].count("\n") + 1
                errors.append(f"失效锚点：{rel}:{line_no} -> {target}")


def main() -> int:
    errors: list[str] = []
    anchor_cache: dict[Path, set[str]] = {}

    if not LESSONS_INDEX.is_file():
        print("错误：缺少根目录 LESSONS.md", file=sys.stderr)
        return 1

    index_text = check_newlines(LESSONS_INDEX, errors)
    check_links(LESSONS_INDEX, index_text, anchor_cache, errors)

    lesson_files = sorted(LESSONS_DIR.glob("*.md"))
    if not lesson_files:
        errors.append("docs/lessons/ 下没有主题文件")

    indexed_topics = {
        (LESSONS_INDEX.parent / m.group(2).split("#", 1)[0]).resolve()
        for m in LINK_RE.finditer(index_text)
        if not m.group(2).startswith(("http://", "https://", "mailto:", "#"))
    }

    entries: dict[str, list[tuple[Path, str, int, list[str]]]] = {}
    promoted_ids: set[str] = set()

    for path in lesson_files:
        text = check_newlines(path, errors)
        check_links(path, text, anchor_cache, errors)
        rel = path.relative_to(ROOT)

        if path.resolve() not in indexed_topics:
            errors.append(f"主题文件未在 LESSONS.md 索引：{rel}")

        anchors = {a.lower() for a in ANCHOR_RE.findall(text)}
        sections = [s for s in SECTION_SPLIT_RE.split(text) if s.startswith("### L-")]
        for raw_section in sections:
            # 去掉下一条条目顶部的 <a id="..."> 锚点行
            section = re.sub(r'\n+<a\s+id="[^"]+"\s*></a>\s*$', "", raw_section.strip())
            match = SECTION_RE.match(section)
            if not match:
                first_line = section.splitlines()[0]
                errors.append(f"条目格式不符合模板：{rel} -> {first_line}")
                continue
            lid, _title, _body, status, count_str, dates_raw = match.groups()
            dates = [d.strip() for d in dates_raw.split(",") if d.strip()]
            seen_count = int(count_str)

            if lid.lower() not in anchors:
                errors.append(f'缺少小写编号锚点 <a id="{lid.lower()}"></a>：{rel} {lid}')
            if any(not DATE_RE.match(d) for d in dates):
                errors.append(f"日期格式必须为 YYYY-MM-DD：{rel} {lid}（{dates}）")
            if seen_count != len(dates):
                errors.append(f"Seen 次数与日期数不一致：{rel} {lid}（{seen_count}× vs {dates}）")
            if len(set(dates)) != len(dates):
                errors.append(f"存在重复日期：{rel} {lid}（{dates}）")
            if status == "Promoted":
                promoted_ids.add(lid)
                if seen_count < 3:
                    errors.append(f"Promoted 条目复现日期不足 3 个：{rel} {lid}")
            elif seen_count >= 3:
                errors.append(f"复现日期已达 {seen_count} 个但未升级为 Promoted：{rel} {lid}")

            entries.setdefault(lid, []).append((path, status, seen_count, dates))

    for lid, locs in sorted(entries.items()):
        if len(locs) > 1:
            files = ", ".join(str(p.relative_to(ROOT)) for p, _, _, _ in locs)
            errors.append(f"重复编号 {lid}：{files}")

    max_id = max((int(k.split("-")[1]) for k in entries), default=0)
    next_match = NEXT_ID_RE.search(index_text)
    if not next_match:
        errors.append("LESSONS.md 缺少顶部的「下一编号：L-NNN」游标")
    else:
        next_num = int(next_match.group(1))
        if next_num <= max_id:
            errors.append(f"LESSONS.md 下一编号（L-{next_num:03d}）必须大于当前最大编号（L-{max_id:03d}）")

    lc_ids: set[str] = set()
    for match in LC_RE.finditer(index_text):
        lc_num, _link, target_num = match.groups()
        if lc_num != target_num:
            errors.append(f"强制检查编号与目标不一致：LC-{lc_num} -> #l-{target_num}")
        lid = f"L-{lc_num}"
        lc_ids.add(lid)
        if lid not in promoted_ids:
            errors.append(f"LESSONS.md 中的 LC-{lc_num} 对应的 {lid} 不是 Promoted 状态或不存在")

    for lid in sorted(promoted_ids - lc_ids):
        errors.append(f"Promoted 条目 {lid} 尚未在 LESSONS.md 的「强制检查」中登记")

    try:
        grep_proc = subprocess.run(
            [
                "git",
                "grep",
                "--untracked",
                "-I",
                "-n",
                "-w",
                "-E",
                r"L-[0-9]{3,}",
                "--",
                ":!LESSONS.md",
                ":!docs/lessons/*",
                ":!.agents/skills/task-experience-loop/*",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        if grep_proc.returncode == 0:
            for line in grep_proc.stdout.splitlines():
                for ref in re.findall(r"(?<![A-Za-z0-9_-])L-\d{3,}(?![A-Za-z0-9_-])", line):
                    if ref not in entries:
                        errors.append(f"存在失效的经验编号引用：{line}（缺少 {ref}）")
        elif grep_proc.returncode != 1:
            detail = grep_proc.stderr.strip() or f"exit {grep_proc.returncode}"
            errors.append(f"执行 git grep 失败（退出码 {grep_proc.returncode}）：{detail}")
    except OSError as exc:
        errors.append(f"执行 git grep 失败：{exc}")

    if SESSIONS_DIR.is_dir():
        for draft in sorted(SESSIONS_DIR.glob("*.md")):
            draft_text = draft.read_text(encoding="utf-8")
            if not re.search(r"^- 状态[：:]\s*In progress\b", draft_text, re.M):
                errors.append(
                    f"存在未清理的已完成临时草稿（请核对后删除）：{draft.relative_to(ROOT)}"
                )

    if errors:
        print(f"经验库自检失败（共 {len(errors)} 项）：", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"经验库自检通过：{len(entries)} 条有效经验，"
        f"{len(promoted_ids)} 条强制检查，最大编号 L-{max_id:03d}，"
        f"下一编号 L-{next_match.group(1)}。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
