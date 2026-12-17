from __future__ import annotations

from typing import Any

from app.application.helpers import coerce_int_id, record_platform_audit
from app.domain.common import ActorContext, DomainError, utc_now
from app.domain.tag import sanitize_tag_name
from app.infrastructure.orm.models import MemberProfileModel, ProjectModel, TagGroupModel, TagModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession


async def _get_or_create_group(session: AsyncSession, group_name: str, default_sort: int = 50) -> TagGroupModel:
    existing = await session.scalar(select(TagGroupModel).where(TagGroupModel.name == group_name))
    if existing:
        return existing
    grp = TagGroupModel(name=group_name, sort=default_sort)
    session.add(grp)
    await session.flush()
    return grp


class TagService:
    @staticmethod
    async def list_groups(session: AsyncSession) -> list[str]:
        rows = (await session.execute(select(TagGroupModel).order_by(TagGroupModel.sort.asc(), TagGroupModel.name.asc()))).scalars().all()
        return [r.name for r in rows]

    @staticmethod
    async def create_group(session: AsyncSession, actor: ActorContext, name: str) -> str:
        clean = sanitize_tag_name(name)
        if not clean:
            raise DomainError("INVALID_NAME", "分组名称不能为空", status_code=400)
        exists = await session.scalar(select(TagGroupModel).where(TagGroupModel.name == clean))
        if exists:
            raise DomainError("GROUP_EXISTS", "该分组名称已存在", status_code=409)
        max_sort = await session.scalar(select(func.coalesce(func.max(TagGroupModel.sort), 0)))
        session.add(TagGroupModel(name=clean, sort=(max_sort or 0) + 1))
        await record_platform_audit(session, operator_id=actor.employee_id, action="CREATE", module="TAG", target_key="GROUP", target_name=clean, summary=f"新增标签分组「{clean}」")
        await session.commit()
        return clean

    @staticmethod
    async def list_tags(session: AsyncSession, group_name: str = "ALL") -> list[dict[str, Any]]:
        groups = list((await session.execute(select(TagGroupModel))).scalars().all())
        group_name_by_id = {g.id: g.name for g in groups}
        group_id_by_name = {g.name: g.id for g in groups}

        stmt = select(TagModel).order_by(TagModel.sort.asc(), TagModel.id.asc())
        if group_name and group_name != "ALL":
            gid = group_id_by_name.get(group_name)
            if gid is None:
                return []
            stmt = stmt.where(TagModel.group_id == gid)
        tags = list((await session.execute(stmt)).scalars().all())
        profs = list((await session.execute(select(MemberProfileModel))).scalars().all())
        projs = list((await session.execute(select(ProjectModel))).scalars().all())

        out = []
        for t in tags:
            u_cnt = sum(1 for p in profs if t.id in (p.tag_ids or []))
            p_cnt = sum(1 for p in projs if t.id in (p.tag_ids or []))
            out.append({
                "id": t.id,
                "name": t.name,
                "groupId": t.group_id,
                "group": group_name_by_id.get(t.group_id, "通用分组"),
                "color": t.color,
                "sort": t.sort,
                "userCount": u_cnt,
                "projectCount": p_cnt,
            })
        return out

    @staticmethod
    async def create_tag(session: AsyncSession, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        name = sanitize_tag_name(payload.get("name", ""))
        if not name:
            raise DomainError("INVALID_NAME", "标签名称不能为空", status_code=400)
        dup = await session.scalar(select(TagModel).where(TagModel.name == name))
        if dup:
            raise DomainError("TAG_EXISTS", "标签名称已存在（全局唯一）", status_code=409)
        group_name = sanitize_tag_name(payload.get("group", "通用分组")) or "通用分组"
        grp = await _get_or_create_group(session, group_name)
        max_sort = await session.scalar(select(func.coalesce(func.max(TagModel.sort), -1)))
        m = TagModel(name=name, group_id=grp.id, color=int(payload.get("color", 0)), sort=(max_sort or 0) + 1, created_at=utc_now())
        session.add(m)
        await session.flush()
        await record_platform_audit(session, operator_id=actor.employee_id, action="CREATE", module="TAG", target_key=str(m.id), target_name=name, summary=f"创建全局标签「{name}」")
        await session.commit()
        return {"id": m.id, "name": m.name, "groupId": grp.id, "group": grp.name, "color": m.color, "sort": m.sort, "userCount": 0, "projectCount": 0}

    @staticmethod
    async def update_tag(session: AsyncSession, tag_id: int | str, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        tid = coerce_int_id(tag_id)
        m = await session.get(TagModel, tid) if tid is not None else None
        if not m:
            raise DomainError("TAG_NOT_FOUND", "标签不存在", status_code=404)
        if "name" in payload and payload["name"] is not None:
            name = sanitize_tag_name(payload["name"])
            dup = await session.scalar(select(TagModel).where(TagModel.name == name, TagModel.id != m.id))
            if dup:
                raise DomainError("TAG_EXISTS", "标签名称已存在（全局唯一）", status_code=409)
            m.name = name
        grp_name = None
        if "group" in payload and payload["group"] is not None:
            g_clean = sanitize_tag_name(payload["group"]) or "通用分组"
            grp = await _get_or_create_group(session, g_clean)
            m.group_id = grp.id
            grp_name = grp.name
        if "color" in payload and payload["color"] is not None:
            m.color = int(payload["color"])
        if "sort" in payload and payload["sort"] is not None:
            m.sort = int(payload["sort"])
        if grp_name is None:
            g_obj = await session.get(TagGroupModel, m.group_id)
            grp_name = g_obj.name if g_obj else "通用分组"
        await record_platform_audit(session, operator_id=actor.employee_id, action="UPDATE", module="TAG", target_key=str(m.id), target_name=m.name, summary=f"更新标签「{m.name}」")
        await session.commit()
        return {"id": m.id, "name": m.name, "groupId": m.group_id, "group": grp_name, "color": m.color, "sort": m.sort}

    @staticmethod
    async def delete_tag(session: AsyncSession, tag_id: int | str, actor: ActorContext) -> None:
        tid = coerce_int_id(tag_id)
        m = await session.get(TagModel, tid) if tid is not None else None
        if not m:
            raise DomainError("TAG_NOT_FOUND", "标签不存在", status_code=404)
        name = m.name
        await session.delete(m)
        await record_platform_audit(session, operator_id=actor.employee_id, action="DELETE", module="TAG", target_key=str(m.id), target_name=name, summary=f"删除全局标签「{name}」")
        await session.commit()
