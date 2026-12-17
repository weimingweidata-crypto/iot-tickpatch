"""幂等落库「工种」标签分组及其初始标签（供统计页「按工种标签分布」使用）。

用法：cd backend && .venv/bin/python scripts/seed_job_tags.py
重复执行安全：已存在的分组 / 标签会跳过。
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.application.tag_svc import TagService  # noqa: E402
from app.config import settings  # noqa: E402
from app.domain.common import ActorContext, Channel  # noqa: E402
from app.infrastructure.db import AsyncSessionLocal  # noqa: E402

# 初始工种清单（之后可在「配置管理 → 标签」页随意增删）
TAG_STYLE_COUNT = 9  # 与前端 TAG_STYLES 长度一致
JOB_TAGS = ["前端开发", "后端开发", "移动端开发", "嵌入式开发", "测试工程师", "硬件工程师", "产品设计", "项目管理", "其他"]


async def seed(session) -> dict[str, int]:
    group_name = settings.job_tag_group_name
    actor = ActorContext(
        employee_id="SYSTEM",
        employee_name="系统自动",
        role="技术负责人",
        channel=Channel.SYSTEM,
        client_name="seed",
        request_id="",
    )
    group_created = 0 if group_name in await TagService.list_groups(session) else 1
    all_tags = await TagService.list_tags(session)  # 标签名全局唯一，按全库判重
    existing = {t["name"]: t for t in all_tags}
    created = 0
    recolored = 0
    for idx, name in enumerate(JOB_TAGS):
        color = idx % TAG_STYLE_COUNT
        if name not in existing:
            await TagService.create_tag(session, actor, {"name": name, "group": group_name, "color": color})
            created += 1
            continue
        t = existing[name]
        if t["group"] == group_name and t["color"] != color:
            await TagService.update_tag(session, t["id"], actor, {"color": color})
            recolored += 1
    await session.commit()
    return {"group_created": group_created, "tags_created": created, "tags_recolored": recolored}


async def main() -> None:
    async with AsyncSessionLocal() as session:
        print(await seed(session))


if __name__ == "__main__":
    asyncio.run(main())
