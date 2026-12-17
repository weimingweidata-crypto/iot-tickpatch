"""知识检索器：SQLite FTS5 + PostgreSQL 多词 ILIKE 双引擎兼容，空索引自动初始化。"""
from __future__ import annotations

import re

from app.ai.domain.ports import KnowledgeChunk
from app.infrastructure.ai.orm_models import AiKnowledgeChunkModel, AiKnowledgeDocModel
from app.infrastructure.db import AsyncSessionLocal, is_sqlite_engine
from sqlalchemy import func, or_, select, text

_SPLIT_RE = re.compile(r"[\s,，。？！?!、；;:：/\\|]+")


def _extract_terms(query: str) -> list[str]:
    terms = [t.strip() for t in _SPLIT_RE.split(query) if len(t.strip()) >= 2]
    if not terms and query.strip():
        terms = [query.strip()]
    return list(dict.fromkeys(terms))[:6]


class Fts5KnowledgeRetriever:
    async def search(self, query: str, top_k: int, owner_id: str) -> list[KnowledgeChunk]:
        query = (query or "").strip()
        if not query:
            return []

        # 若知识库尚为空，自动执行一次索引构建，保证开箱即用
        async with AsyncSessionLocal() as check_session:
            cnt = (await check_session.execute(select(func.count(AiKnowledgeChunkModel.id)))).scalar() or 0
        if cnt == 0:
            try:
                from app.infrastructure.ai.knowledge.indexer import rebuild_knowledge_index

                await rebuild_knowledge_index(force=False)
            except Exception:
                pass

        async with AsyncSessionLocal() as session:
            rows: list[tuple] = []
            # 1. SQLite 优先走 FTS5 bm25 全文检索
            if is_sqlite_engine() and len(query) >= 3:
                safe = query.replace('"', '""')
                try:
                    rows = (
                        await session.execute(
                            text(
                                "SELECT f.title, f.heading, f.content, d.source_path, bm25(ai_knowledge_chunk_fts) AS score "
                                "FROM ai_knowledge_chunk_fts f JOIN ai_knowledge_doc d ON d.title = f.title "
                                "WHERE ai_knowledge_chunk_fts MATCH :q ORDER BY score LIMIT :k"
                            ),
                            {"q": f'"{safe}"', "k": top_k},
                        )
                    ).fetchall()
                except Exception:
                    await session.rollback()
                    rows = []

            # 2. PostgreSQL 或 SQLite 短词/无命中：统一走 ORM 多关键词匹配（防 PG 事务中止）
            if not rows:
                terms = _extract_terms(query)
                conds = []
                for term in terms:
                    pat = f"%{term}%"
                    conds.append(AiKnowledgeChunkModel.heading.ilike(pat))
                    conds.append(AiKnowledgeChunkModel.content.ilike(pat))
                    conds.append(AiKnowledgeDocModel.title.ilike(pat))
                stmt = (
                    select(
                        AiKnowledgeDocModel.title,
                        AiKnowledgeChunkModel.heading,
                        AiKnowledgeChunkModel.content,
                        AiKnowledgeDocModel.source_path,
                    )
                    .join(AiKnowledgeDocModel, AiKnowledgeDocModel.id == AiKnowledgeChunkModel.doc_id)
                    .where(or_(*conds))
                    .limit(max(top_k * 4, 20))
                )
                candidates = (await session.execute(stmt)).all()
                # 按关键词命中次数（标题双倍权重）排序，取 Top-K
                scored: list[tuple[int, tuple]] = []
                for r in candidates:
                    t_title = (r[0] or "").lower()
                    t_head = (r[1] or "").lower()
                    t_body = (r[2] or "").lower()
                    score = 0
                    for term in terms:
                        tl = term.lower()
                        if tl in t_head or tl in t_title:
                            score += 3
                        if tl in t_body:
                            score += 1
                    scored.append((score, r))
                scored.sort(key=lambda x: x[0], reverse=True)
                rows = [r for _, r in scored[:top_k]]

            return [KnowledgeChunk(heading=r[1] or r[0] or "", content=r[2] or "", source_path=r[3] or "") for r in rows]
